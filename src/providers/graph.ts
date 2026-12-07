import type { EmailAccount, FinalEmail } from "../core/types.ts";
import { ProviderError, type MailProvider, type ParsedMessage, type SendOptions } from "./types.ts";
import { base64, htmlToText } from "./mime.ts";
import type { TokenSource } from "./gmail.ts";

const API = "https://graph.microsoft.com/v1.0/me";

/** Mail.Read for monitoring; Mail.Send is granted separately and only used by the send engine. */
export const GRAPH_READ_SCOPES = ["offline_access", "User.Read", "Mail.Read"];
export const GRAPH_SEND_SCOPES = ["offline_access", "Mail.ReadWrite", "Mail.Send"];

/** Custom MAPI property used to tag outgoing messages with our approval reference (filterable in Sent Items). */
const APPROVAL_PROP = "String {6f3b1f7e-4c1a-4f0e-9a7e-2b6f9b0e5c11} Name MailroomApprovalRef";

interface GraphMessage {
  id: string;
  conversationId: string;
  internetMessageId?: string;
  receivedDateTime: string;
  subject?: string;
  from?: { emailAddress: { name?: string; address: string } };
  toRecipients?: { emailAddress: { address: string } }[];
  ccRecipients?: { emailAddress: { address: string } }[];
  replyTo?: { emailAddress: { address: string } }[];
  body?: { contentType: "text" | "html"; content: string };
  internetMessageHeaders?: { name: string; value: string }[];
  hasAttachments?: boolean;
  attachments?: { id: string; name: string; contentType: string; size: number; "@odata.type": string }[];
  parentFolderId?: string;
  isDraft?: boolean;
}

export function parseGraphMessage(m: GraphMessage): ParsedMessage {
  const headers: Record<string, string> = {};
  for (const h of m.internetMessageHeaders ?? []) headers[h.name] = h.value;
  const body = m.body?.contentType === "html" ? htmlToText(m.body.content) : m.body?.content ?? "";
  return {
    providerMessageId: m.id,
    providerThreadId: m.conversationId,
    rfcMessageId: m.internetMessageId,
    references: (headers["References"] ?? "").split(/\s+/).filter(Boolean),
    from: { name: m.from?.emailAddress.name, address: (m.from?.emailAddress.address ?? "").toLowerCase() },
    to: (m.toRecipients ?? []).map((r) => r.emailAddress.address.toLowerCase()),
    cc: (m.ccRecipients ?? []).map((r) => r.emailAddress.address.toLowerCase()),
    replyTo: m.replyTo?.[0]?.emailAddress.address.toLowerCase(),
    subject: m.subject ?? "(no subject)",
    bodyText: body,
    receivedAt: new Date(m.receivedDateTime).toISOString(),
    headers,
    attachments: (m.attachments ?? []).filter((a) => a["@odata.type"] === "#microsoft.graph.fileAttachment").map((a) => ({ filename: a.name, mimeType: a.contentType, size: a.size, providerAttachmentId: a.id })),
    labels: m.isDraft ? ["DRAFT"] : [],
  };
}

export class GraphProvider implements MailProvider {
  constructor(private tokens: TokenSource, private fetchImpl: typeof fetch = fetch, private timeoutMs = 20000, private notificationUrl?: string, private clientStateFor?: (a: EmailAccount) => Promise<string>) {}

  private async call<T>(account: EmailAccount, purpose: "read" | "send", url: string, init: RequestInit = {}): Promise<T> {
    const token = await this.tokens.accessToken(account, purpose);
    let res: Response;
    try {
      res = await this.fetchImpl(url.startsWith("http") ? url : `${API}${url}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      throw new ProviderError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", (e as Error).message);
    }
    if (res.status === 401 || res.status === 403) throw new ProviderError("auth", `Graph ${res.status}`, res.status);
    if (res.status === 404) throw new ProviderError("not_found", "Graph 404", 404);
    if (res.status === 429) throw new ProviderError("rate_limited", "Graph throttled", 429);
    if (res.status >= 500) throw new ProviderError("network", `Graph ${res.status}`, res.status);
    if (!res.ok) throw new ProviderError("rejected", `Graph ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
    if (res.status === 202 || res.status === 204) return {} as T;
    return (await res.json()) as T;
  }

  async listNew(account: EmailAccount) {
    // Delta query on the Inbox. First call (no cursor) only establishes the starting point.
    let url = account.cursor ?? `${API}/mailFolders/inbox/messages/delta?$select=id&changeType=created`;
    const ids: string[] = [];
    let cursor = account.cursor ?? "";
    const first = !account.cursor;
    for (;;) {
      const r = await this.call<{ value: { id: string; "@removed"?: unknown }[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string }>(account, "read", url);
      if (!first) for (const v of r.value) if (!v["@removed"] && !ids.includes(v.id)) ids.push(v.id);
      if (r["@odata.nextLink"]) url = r["@odata.nextLink"];
      else {
        cursor = r["@odata.deltaLink"] ?? cursor;
        break;
      }
    }
    return { messageIds: ids, cursor };
  }

  async getMessage(account: EmailAccount, id: string) {
    const m = await this.call<GraphMessage>(account, "read", `/messages/${encodeURIComponent(id)}?$select=id,conversationId,internetMessageId,receivedDateTime,subject,from,toRecipients,ccRecipients,replyTo,body,internetMessageHeaders,hasAttachments,isDraft&$expand=attachments($select=id,name,contentType,size)`);
    return parseGraphMessage(m);
  }

  async getAttachment(account: EmailAccount, messageId: string, attachmentId: string) {
    const a = await this.call<{ contentBytes: string }>(account, "read", `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
    return Uint8Array.from(atob(a.contentBytes), (c) => c.charCodeAt(0));
  }

  async renewWatch(account: EmailAccount) {
    if (!this.notificationUrl || !this.clientStateFor) throw new ProviderError("rejected", "Graph notification URL/clientState not configured");
    // Mail subscriptions last at most ~3 days (4230 minutes); renew well before.
    const expiresAt = new Date(Date.now() + 4000 * 60_000).toISOString();
    if (account.watchId) {
      try {
        await this.call(account, "read", `https://graph.microsoft.com/v1.0/subscriptions/${encodeURIComponent(account.watchId)}`, { method: "PATCH", body: JSON.stringify({ expirationDateTime: expiresAt }) });
        return { expiresAt, watchId: account.watchId };
      } catch (e) {
        if (!(e instanceof ProviderError) || e.kind !== "not_found") throw e; // expired: create a new one
      }
    }
    const sub = await this.call<{ id: string }>(account, "read", "https://graph.microsoft.com/v1.0/subscriptions", {
      method: "POST",
      body: JSON.stringify({ changeType: "created", notificationUrl: this.notificationUrl, resource: "me/mailFolders('inbox')/messages", expirationDateTime: expiresAt, clientState: await this.clientStateFor(account) }),
    });
    return { expiresAt, watchId: sub.id };
  }

  async send(account: EmailAccount, final: FinalEmail, opts: SendOptions) {
    // createReply keeps the conversation thread; we then overwrite it with the exact approved content.
    const draft = final.inReplyToProviderMessageId
      ? await this.call<{ id: string }>(account, "send", `/messages/${encodeURIComponent(final.inReplyToProviderMessageId)}/createReply`, { method: "POST", body: "{}" })
      : await this.call<{ id: string }>(account, "send", `/messages`, { method: "POST", body: "{}" });
    const rcpt = (xs: string[]) => xs.map((address) => ({ emailAddress: { address } }));
    await this.call(account, "send", `/messages/${draft.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        subject: final.subject,
        body: { contentType: "text", content: final.bodyText },
        toRecipients: rcpt(final.to),
        ccRecipients: rcpt(final.cc),
        bccRecipients: rcpt(final.bcc),
        singleValueExtendedProperties: [{ id: APPROVAL_PROP, value: opts.approvalRef }],
      }),
    });
    for (const a of opts.attachments) {
      await this.call(account, "send", `/messages/${draft.id}/attachments`, {
        method: "POST",
        body: JSON.stringify({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.filename, contentType: a.mimeType, contentBytes: base64(a.content) }),
      });
    }
    await this.call(account, "send", `/messages/${draft.id}/send`, { method: "POST" });
    return { providerMessageId: draft.id, raw: "graph 202 accepted" };
  }

  async findSent(account: EmailAccount, opts: { approvalRef: string }) {
    const filter = encodeURIComponent(`singleValueExtendedProperties/Any(ep: ep/id eq '${APPROVAL_PROP}' and ep/value eq '${opts.approvalRef.replace(/'/g, "''")}')`);
    const r = await this.call<{ value: { id: string }[] }>(account, "read", `/mailFolders/sentitems/messages?$filter=${filter}&$select=id`);
    return r.value[0] ? { providerMessageId: r.value[0].id } : null;
  }
}
