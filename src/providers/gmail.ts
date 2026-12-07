import type { EmailAccount, FinalEmail } from "../core/types.ts";
import { ProviderError, type MailProvider, type ParsedMessage, type SendOptions } from "./types.ts";
import { buildMime, base64Url, fromBase64Url, htmlToText, parseAddress, parseAddressList } from "./mime.ts";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

/**
 * Scopes. Reading uses gmail.readonly; sending uses gmail.send. They are requested as two
 * separate grants so read-only monitoring can run without send permission ever being granted.
 */
export const GMAIL_READ_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"];
export const GMAIL_SEND_SCOPES = ["https://www.googleapis.com/auth/gmail.send"];

export interface TokenSource {
  /** Returns a valid access token for the account and purpose, refreshing as needed. */
  accessToken(account: EmailAccount, purpose: "read" | "send"): Promise<string>;
}

interface GmailPart {
  mimeType: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate: string;
  payload: GmailPart;
}

/** Turn Gmail's message resource into our provider-neutral shape. Exported for tests. */
export function parseGmailMessage(m: GmailMessage): ParsedMessage {
  const headers: Record<string, string> = {};
  for (const h of m.payload.headers ?? []) headers[h.name] = h.value;
  const get = (n: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1];
  let text = "";
  let html = "";
  const attachments: ParsedMessage["attachments"] = [];
  const walk = (p: GmailPart) => {
    if (p.filename && p.body?.attachmentId) {
      attachments.push({ filename: p.filename, mimeType: p.mimeType, size: p.body.size ?? 0, providerAttachmentId: p.body.attachmentId });
    } else if (p.mimeType === "text/plain" && p.body?.data && !text) {
      text = new TextDecoder().decode(fromBase64Url(p.body.data));
    } else if (p.mimeType === "text/html" && p.body?.data && !html) {
      html = new TextDecoder().decode(fromBase64Url(p.body.data));
    }
    p.parts?.forEach(walk);
  };
  walk(m.payload);
  const replyTo = get("Reply-To");
  return {
    providerMessageId: m.id,
    providerThreadId: m.threadId,
    rfcMessageId: get("Message-ID") ?? get("Message-Id"),
    references: (get("References") ?? "").split(/\s+/).filter(Boolean),
    from: parseAddress(get("From") ?? ""),
    to: parseAddressList(get("To")),
    cc: parseAddressList(get("Cc")),
    replyTo: replyTo ? parseAddress(replyTo).address : undefined,
    subject: get("Subject") ?? "(no subject)",
    bodyText: text || htmlToText(html),
    receivedAt: new Date(Number(m.internalDate)).toISOString(),
    headers,
    attachments,
    labels: m.labelIds,
  };
}

export class GmailProvider implements MailProvider {
  constructor(private tokens: TokenSource, private fetchImpl: typeof fetch = fetch, private timeoutMs = 20000, private pubsubTopic?: string) {}

  private async call<T>(account: EmailAccount, purpose: "read" | "send", path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.tokens.accessToken(account, purpose);
    let res: Response;
    try {
      res = await this.fetchImpl(`${API}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      throw new ProviderError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", (e as Error).message);
    }
    if (res.status === 401 || res.status === 403) throw new ProviderError("auth", `Gmail ${res.status}`, res.status);
    if (res.status === 404) throw new ProviderError("not_found", "Gmail 404", 404);
    if (res.status === 429) throw new ProviderError("rate_limited", "Gmail rate limit", 429);
    if (res.status >= 500) throw new ProviderError("network", `Gmail ${res.status}`, res.status);
    if (!res.ok) throw new ProviderError("rejected", `Gmail ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
    return (await res.json()) as T;
  }

  async listNew(account: EmailAccount) {
    if (!account.cursor) {
      // First run: start from "now" — historical mail is never bulk-imported implicitly.
      const profile = await this.call<{ historyId: string }>(account, "read", "/profile");
      return { messageIds: [], cursor: profile.historyId };
    }
    const ids: string[] = [];
    let pageToken: string | undefined;
    let cursor = account.cursor;
    try {
      await this.call(account, "read", `/history?${new URLSearchParams({ startHistoryId: account.cursor, maxResults: "1" })}`);
    } catch (e) {
      // History expired (Gmail keeps roughly a week). Recover from the last successful sync time only.
      if (!(e instanceof ProviderError) || e.kind !== "not_found") throw e;
      const since = Math.floor(new Date(account.lastSyncAt ?? account.connectedAt ?? Date.now()).getTime() / 1000);
      const r = await this.call<{ messages?: { id: string }[] }>(account, "read", `/messages?${new URLSearchParams({ q: `in:inbox after:${since}`, maxResults: "200" })}`);
      const profile = await this.call<{ historyId: string }>(account, "read", "/profile");
      return { messageIds: (r.messages ?? []).map((m) => m.id), cursor: profile.historyId };
    }
    do {
      const q = new URLSearchParams({ startHistoryId: account.cursor, historyTypes: "messageAdded", labelId: "INBOX" });
      if (pageToken) q.set("pageToken", pageToken);
      const r = await this.call<{ history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[]; historyId: string; nextPageToken?: string }>(account, "read", `/history?${q}`);
      for (const h of r.history ?? []) for (const a of h.messagesAdded ?? []) if (!ids.includes(a.message.id)) ids.push(a.message.id);
      cursor = r.historyId;
      pageToken = r.nextPageToken;
    } while (pageToken);
    return { messageIds: ids, cursor };
  }

  async getMessage(account: EmailAccount, id: string) {
    return parseGmailMessage(await this.call<GmailMessage>(account, "read", `/messages/${encodeURIComponent(id)}?format=full`));
  }

  async getAttachment(account: EmailAccount, messageId: string, attachmentId: string) {
    const r = await this.call<{ data: string }>(account, "read", `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
    return fromBase64Url(r.data);
  }

  async renewWatch(account: EmailAccount) {
    if (!this.pubsubTopic) throw new ProviderError("rejected", "GMAIL_PUBSUB_TOPIC not configured");
    const r = await this.call<{ historyId: string; expiration: string }>(account, "read", "/watch", {
      method: "POST",
      body: JSON.stringify({ topicName: this.pubsubTopic, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }),
    });
    return { expiresAt: new Date(Number(r.expiration)).toISOString(), cursor: account.cursor ?? r.historyId };
  }

  async send(account: EmailAccount, final: FinalEmail, opts: SendOptions) {
    const mime = buildMime(final, { rfcMessageId: opts.rfcMessageId, inReplyTo: opts.inReplyToRfcId, references: opts.references, attachments: opts.attachments, fromName: account.displayName });
    const r = await this.call<{ id: string; threadId: string }>(account, "send", "/messages/send", {
      method: "POST",
      body: JSON.stringify({ raw: base64Url(new TextEncoder().encode(mime)), threadId: final.providerThreadId }),
    });
    return { providerMessageId: r.id, raw: `gmail id=${r.id} thread=${r.threadId}` };
  }

  async findSent(account: EmailAccount, opts: { rfcMessageId: string }) {
    const q = new URLSearchParams({ q: `in:sent rfc822msgid:${opts.rfcMessageId.replace(/[<>]/g, "")}` });
    const r = await this.call<{ messages?: { id: string }[] }>(account, "read", `/messages?${q}`);
    return r.messages?.[0] ? { providerMessageId: r.messages[0].id } : null;
  }
}

/** Gmail Pub/Sub push body → { emailAddress, historyId }. */
export function decodeGmailPush(body: { message?: { data?: string } }): { emailAddress: string; historyId: string } | null {
  if (!body.message?.data) return null;
  try {
    return JSON.parse(new TextDecoder().decode(fromBase64Url(body.message.data)));
  } catch {
    return null;
  }
}
