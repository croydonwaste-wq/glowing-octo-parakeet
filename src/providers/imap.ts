import type { EmailAccount, FinalEmail, MailServerSettings } from "../core/types.ts";
import { ProviderError, type MailProvider, type ParsedMessage, type SendOptions } from "./types.ts";
import { LineConn, type Connector } from "./socket.ts";
import { buildMime, htmlToText, parseAddress, parseAddressList } from "./mime.ts";
import { findPart, parseRawMessage } from "./mime-parse.ts";
import { smtpSend, smtpTestLogin } from "./smtp.ts";

/**
 * IMAP + SMTP mailboxes (e.g. cPanel / A2 Hosting). Reading uses IMAP over implicit TLS (993) and
 * only ever EXAMINEs folders (read-only) and fetches with BODY.PEEK, so messages are never marked
 * read, moved or deleted. Sending uses SMTP over implicit TLS (465), then saves a copy in Sent.
 *
 * There is no push: new mail is picked up by the scheduler's poll.
 */

export interface PasswordSource {
  /** The mailbox password stored for this purpose, or null if that permission was never granted. */
  password(account: EmailAccount, purpose: "read" | "send"): Promise<string | null>;
}

interface Untagged {
  line: string;
  literals: Uint8Array[];
}

const quote = (s: string) => `"${s.replace(/["\\]/g, "\\$&")}"`;
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

export class ImapSession {
  private n = 0;
  private constructor(private c: LineConn) {}

  static async open(connector: Connector, s: MailServerSettings, password: string, timeoutMs = 30000): Promise<ImapSession> {
    const c = await LineConn.open(connector, s.imapHost, s.imapPort, timeoutMs);
    const session = new ImapSession(c);
    try {
      const greet = await c.readLine();
      if (!/^\* (OK|PREAUTH)/i.test(greet)) throw new ProviderError("unavailable", `IMAP server refused the connection: ${greet.slice(0, 120)}`);
      if (!/^\* PREAUTH/i.test(greet)) await session.authenticate(s.username, password);
      return session;
    } catch (e) {
      c.close();
      throw e;
    }
  }

  private async authenticate(user: string, password: string) {
    const tag = this.tag();
    await this.c.write(`${tag} AUTHENTICATE PLAIN\r\n`);
    const cont = await this.c.readLine();
    if (!cont.startsWith("+")) {
      if (cont.startsWith(tag) && / NO /i.test(cont)) throw new ProviderError("auth", "IMAP login failed");
      throw new ProviderError("unavailable", `IMAP AUTHENTICATE not accepted: ${cont.slice(0, 120)}`);
    }
    await this.c.write(`${b64(`\0${user}\0${password}`)}\r\n`);
    const r = await this.finish(tag);
    if (r.status !== "OK") throw new ProviderError("auth", "IMAP login failed (check the username and password)");
  }

  private tag() {
    return `A${++this.n}`;
  }

  private async readUntagged(first: string): Promise<Untagged> {
    let line = first;
    const literals: Uint8Array[] = [];
    for (;;) {
      const m = line.match(/\{(\d+)\}$/);
      if (!m) break;
      literals.push(await this.c.readBytes(Number(m[1])));
      line = `${line}\u0000${await this.c.readLine()}`;
    }
    return { line, literals };
  }

  private async finish(tag: string): Promise<{ status: string; text: string; untagged: Untagged[] }> {
    const untagged: Untagged[] = [];
    for (;;) {
      const line = await this.c.readLine();
      if (line.startsWith(`${tag} `)) {
        const [, status = "", text = ""] = line.match(/^\S+ (\S+) ?(.*)$/) ?? [];
        return { status: status.toUpperCase(), text, untagged };
      }
      if (line.startsWith("* ")) {
        const u = await this.readUntagged(line);
        if (/^\* BYE/i.test(u.line)) throw new ProviderError("network", `IMAP server closed the session: ${u.line.slice(0, 120)}`);
        untagged.push(u);
      }
      // "+" continuations are only expected inside AUTHENTICATE/APPEND, handled by their callers.
    }
  }

  async cmd(command: string) {
    const tag = this.tag();
    await this.c.write(`${tag} ${command}\r\n`);
    const r = await this.finish(tag);
    if (r.status !== "OK") throw new ProviderError(r.status === "NO" ? "rejected" : "unavailable", `IMAP ${command.split(" ").slice(0, 2).join(" ")}: ${r.status} ${r.text.slice(0, 160)}`);
    return r;
  }

  /** Read-only open of a folder. */
  async examine(folder: string): Promise<{ uidValidity: string; uidNext?: number; exists: number }> {
    const r = await this.cmd(`EXAMINE ${quote(folder)}`);
    const all = r.untagged.map((u) => u.line).join("\n") + "\n" + r.text;
    const uidValidity = all.match(/UIDVALIDITY (\d+)/i)?.[1];
    if (!uidValidity) throw new ProviderError("unavailable", "IMAP server did not report UIDVALIDITY");
    const uidNext = all.match(/UIDNEXT (\d+)/i)?.[1];
    const exists = all.match(/^\* (\d+) EXISTS/im)?.[1];
    return { uidValidity, uidNext: uidNext ? Number(uidNext) : undefined, exists: Number(exists ?? 0) };
  }

  async search(criteria: string): Promise<number[]> {
    const r = await this.cmd(`UID SEARCH ${criteria}`);
    const out: number[] = [];
    for (const u of r.untagged) {
      const m = u.line.match(/^\* SEARCH ?(.*)$/i);
      if (m) out.push(...m[1].split(/\s+/).filter(Boolean).map(Number));
    }
    return out.sort((a, b) => a - b);
  }

  /** UID FETCH one message; returns the untagged lines and literals for that UID. */
  async fetch(uid: number, items: string): Promise<Untagged | null> {
    const r = await this.cmd(`UID FETCH ${uid} (${items})`);
    return r.untagged.find((u) => /^\* \d+ FETCH/i.test(u.line) && new RegExp(`UID ${uid}\\b`).test(u.line)) ?? r.untagged.find((u) => /^\* \d+ FETCH/i.test(u.line)) ?? null;
  }

  async list(): Promise<{ flags: string[]; name: string }[]> {
    const r = await this.cmd(`LIST "" "*"`);
    const out: { flags: string[]; name: string }[] = [];
    for (const u of r.untagged) {
      const m = u.line.match(/^\* LIST \(([^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (.*)$/i);
      if (!m) continue;
      let name = m[2].trim();
      if (name.includes("\u0000")) name = new TextDecoder().decode(u.literals[0] ?? new Uint8Array());
      else if (name.startsWith('"')) name = name.slice(1, -1).replace(/\\(.)/g, "$1");
      out.push({ flags: m[1].split(/\s+/).filter(Boolean), name });
    }
    return out;
  }

  async append(folder: string, message: string, flags = "(\\Seen)"): Promise<string | undefined> {
    const bytes = new TextEncoder().encode(message.replace(/\r?\n/g, "\r\n"));
    const tag = this.tag();
    await this.c.write(`${tag} APPEND ${quote(folder)} ${flags} {${bytes.length}}\r\n`);
    const cont = await this.c.readLine();
    if (!cont.startsWith("+")) throw new ProviderError("rejected", `IMAP APPEND refused: ${cont.slice(0, 160)}`);
    await this.c.write(bytes);
    await this.c.write("\r\n");
    const r = await this.finish(tag);
    if (r.status !== "OK") throw new ProviderError("rejected", `IMAP APPEND: ${r.status} ${r.text.slice(0, 160)}`);
    const m = r.text.match(/APPENDUID (\d+) (\d+)/i);
    return m ? `${m[1]}:${m[2]}` : undefined;
  }

  async logout() {
    await this.cmd("LOGOUT").catch(() => {});
    this.c.close();
  }

  close() {
    this.c.close();
  }
}

/** Gmail/Graph give a thread id; IMAP doesn't, so use the conversation's root Message-ID. */
export function imapThreadId(headers: Record<string, string>, fallback: string): string {
  const ids = (v?: string) => (v ?? "").match(/<[^<>\s]+>/g) ?? [];
  const root = ids(headers["references"])[0] ?? ids(headers["in-reply-to"])[0] ?? ids(headers["message-id"])[0];
  return (root ?? `<${fallback}>`).toLowerCase();
}

function parseInternalDate(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const t = Date.parse(s.replace(/^(\d{1,2})-(\w{3})-(\d{4})/, "$1 $2 $3"));
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function parseCursor(c?: string): { v: string; uid: number } | null {
  const m = c?.match(/^(\d+):(\d+)$/);
  return m ? { v: m[1], uid: Number(m[2]) } : null;
}

/** Folders to watch. INBOX is always included. */
export function watchedFolders(s?: MailServerSettings): string[] {
  return ["INBOX", ...(s?.watchFolders ?? []).filter((f) => f && f.toUpperCase() !== "INBOX")];
}

/**
 * Per-folder cursors. A single "uidvalidity:uid" (the original format) is the INBOX cursor; with more
 * folders the cursor is JSON: {"INBOX":"1700:5","INBOX.do7":"1801:12"}.
 */
export function parseCursors(c?: string): Record<string, string> {
  if (!c) return {};
  if (c.startsWith("{")) {
    try {
      return JSON.parse(c) as Record<string, string>;
    } catch {
      return {};
    }
  }
  return { INBOX: c };
}
function formatCursors(m: Record<string, string>): string {
  const keys = Object.keys(m);
  return keys.length === 1 && keys[0] === "INBOX" ? m.INBOX : JSON.stringify(m);
}

/** Message ids: "v:uid" for INBOX (original format), "<folder>/v:uid" for other folders. */
export function parseMessageId(id: string): { folder: string; v: string; uid: number } | null {
  const slash = id.lastIndexOf("/");
  const folder = slash >= 0 ? decodeURIComponent(id.slice(0, slash)) : "INBOX";
  const c = parseCursor(slash >= 0 ? id.slice(slash + 1) : id);
  return c ? { folder, ...c } : null;
}
const messageId = (folder: string, v: string, uid: number) => (folder === "INBOX" ? `${v}:${uid}` : `${encodeURIComponent(folder)}/${v}:${uid}`);

export interface ImapOptions {
  timeoutMs?: number;
  /** Larger messages are not downloaded; the owner is told to read them in the mailbox. */
  maxMessageBytes?: number;
  maxBatch?: number;
}

export class ImapSmtpProvider implements MailProvider {
  readonly sentFolderAuthoritative = false;
  private sentFolders = new Map<string, string>();

  constructor(private passwords: PasswordSource, private connector: Connector, private opts: ImapOptions = {}) {}

  private settings(account: EmailAccount): MailServerSettings {
    if (account.provider !== "imap" || !account.server) throw new ProviderError("rejected", "This inbox has no IMAP/SMTP server settings");
    return account.server;
  }

  private async session(account: EmailAccount, purpose: "read" | "send") {
    const pw = await this.passwords.password(account, purpose);
    if (!pw) throw new ProviderError("auth", purpose === "send" ? "Send permission has not been granted for this inbox" : "This inbox is not connected");
    return ImapSession.open(this.connector, this.settings(account), pw, this.opts.timeoutMs ?? 30000);
  }

  private async withSession<T>(account: EmailAccount, purpose: "read" | "send", fn: (s: ImapSession) => Promise<T>): Promise<T> {
    const s = await this.session(account, purpose);
    try {
      return await fn(s);
    } finally {
      await s.logout();
    }
  }

  /** Where "now" is in the inbox. Used at connection time so earlier mail is never imported. */
  async startCursor(account: EmailAccount): Promise<string> {
    return this.withSession(account, "read", async (s) => {
      const box = await s.examine("INBOX");
      const last = box.uidNext ? box.uidNext - 1 : (await s.search("ALL")).at(-1) ?? 0;
      return `${box.uidValidity}:${last}`;
    });
  }

  /** All folders on the server, for the owner to choose which to watch. */
  async listFolders(account: EmailAccount): Promise<string[]> {
    return this.withSession(account, "read", async (s) => (await s.list()).filter((b) => !b.flags.some((f) => /^\\noselect$/i.test(f))).map((b) => b.name));
  }

  async listNew(account: EmailAccount) {
    return this.withSession(account, "read", async (s) => {
      const cursors = parseCursors(account.cursor);
      const next: Record<string, string> = {};
      const messageIds: string[] = [];
      let budget = this.opts.maxBatch ?? 25;
      for (const folder of watchedFolders(account.server)) {
        let box;
        try {
          box = await s.examine(folder);
        } catch (e) {
          // A watched folder that was renamed or deleted must not stop the inbox being read.
          if (e instanceof ProviderError && e.kind === "rejected" && folder !== "INBOX") continue;
          throw e;
        }
        const cur = parseCursor(cursors[folder]);
        if (!cur || cur.v !== box.uidValidity) {
          // First poll of this folder, or the server renumbered it: start from now, never import old mail.
          const last = box.uidNext ? box.uidNext - 1 : (await s.search("ALL")).at(-1) ?? 0;
          next[folder] = `${box.uidValidity}:${last}`;
          continue;
        }
        const uids = budget > 0 ? (await s.search(`UID ${cur.uid + 1}:*`)).filter((u) => u > cur.uid).slice(0, budget) : [];
        budget -= uids.length;
        messageIds.push(...uids.map((u) => messageId(folder, box.uidValidity, u)));
        next[folder] = `${box.uidValidity}:${uids.at(-1) ?? cur.uid}`;
      }
      return { messageIds, cursor: formatCursors(next) };
    });
  }

  private async fetchRaw(s: ImapSession, providerMessageId: string) {
    const id = parseMessageId(providerMessageId);
    if (!id) throw new ProviderError("not_found", "Bad IMAP message id");
    const box = await s.examine(id.folder);
    if (box.uidValidity !== id.v) throw new ProviderError("not_found", "Mailbox was renumbered; message no longer addressable");
    const meta = await s.fetch(id.uid, "UID RFC822.SIZE INTERNALDATE");
    if (!meta) throw new ProviderError("not_found", "Message not found");
    const size = Number(meta.line.match(/RFC822\.SIZE (\d+)/i)?.[1] ?? 0);
    const internal = meta.line.match(/INTERNALDATE "([^"]+)"/i)?.[1];
    const max = this.opts.maxMessageBytes ?? 15_000_000;
    const oversize = size > max;
    const body = await s.fetch(id.uid, oversize ? "UID BODY.PEEK[HEADER]" : "UID BODY.PEEK[]");
    const raw = body?.literals[0];
    if (!raw) throw new ProviderError("not_found", "Message body not returned");
    return { raw, size, internal, oversize, uid: id.uid };
  }

  async getMessage(account: EmailAccount, providerMessageId: string): Promise<ParsedMessage> {
    return this.withSession(account, "read", async (s) => {
      const { raw, size, internal, oversize } = await this.fetchRaw(s, providerMessageId);
      const p = parseRawMessage(raw);
      const h = p.headers;
      const attachments: ParsedMessage["attachments"] = p.attachments.map((a) => ({ filename: a.filename, mimeType: a.mimeType, size: a.size, providerAttachmentId: a.path }));
      // Oversize mail is flagged as an oversize attachment, which the attachment screen blocks.
      if (oversize) attachments.push({ filename: "(message too large to download)", mimeType: "application/octet-stream", size });
      const replyTo = h["reply-to"];
      return {
        providerMessageId,
        providerThreadId: imapThreadId(h, providerMessageId),
        rfcMessageId: h["message-id"]?.match(/<[^>]+>/)?.[0],
        references: (h["references"] ?? "").match(/<[^<>\s]+>/g) ?? [],
        from: parseAddress(h["from"] ?? ""),
        to: parseAddressList(h["to"]),
        cc: parseAddressList(h["cc"]),
        replyTo: replyTo ? parseAddress(replyTo).address : undefined,
        subject: h["subject"] || "(no subject)",
        bodyText: oversize
          ? `[This email is ${(size / 1_000_000).toFixed(1)} MB, too large to process automatically. Please read it in the mailbox.]`
          : p.text || htmlToText(p.html),
        receivedAt: parseInternalDate(internal) ?? parseInternalDate(h["date"]) ?? new Date().toISOString(),
        headers: h,
        attachments,
        labels: [parseMessageId(providerMessageId)?.folder ?? "INBOX"],
      };
    });
  }

  async getAttachment(account: EmailAccount, providerMessageId: string, attachmentId: string): Promise<Uint8Array> {
    return this.withSession(account, "read", async (s) => {
      const { raw, oversize } = await this.fetchRaw(s, providerMessageId);
      if (oversize) throw new ProviderError("rejected", "Message too large to download");
      const part = findPart(parseRawMessage(raw).root, attachmentId);
      if (!part) throw new ProviderError("not_found", "Attachment not found");
      return part.body;
    });
  }

  /** IMAP has no push here; the scheduler polls. Nothing to renew. */
  async renewWatch(_account: EmailAccount) {
    return { expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString() };
  }

  private async sentFolder(account: EmailAccount, s: ImapSession): Promise<string> {
    if (account.server?.sentFolder) return account.server.sentFolder;
    const cached = this.sentFolders.get(account.id);
    if (cached) return cached;
    const boxes = await s.list();
    const found = boxes.find((b) => b.flags.some((f) => f.toLowerCase() === "\\sent")) ?? boxes.find((b) => /^(inbox[./])?sent( items| messages)?$/i.test(b.name));
    if (!found) throw new ProviderError("not_found", "No Sent folder found on the mail server");
    this.sentFolders.set(account.id, found.name);
    return found.name;
  }

  async send(account: EmailAccount, final: FinalEmail, opts: SendOptions) {
    const cfg = this.settings(account);
    if (!account.sendEnabled) throw new ProviderError("auth", "Send permission has not been granted for this inbox");
    const pw = await this.passwords.password(account, "send");
    if (!pw) throw new ProviderError("auth", "Send permission has not been granted for this inbox");
    if (final.from.toLowerCase() !== account.address.toLowerCase()) throw new ProviderError("rejected", "From address does not match this inbox");
    const mime = buildMime(final, { rfcMessageId: opts.rfcMessageId, inReplyTo: opts.inReplyToRfcId, references: opts.references, attachments: opts.attachments, fromName: account.displayName });
    // Bcc recipients go in the envelope only, never in the transmitted headers.
    const transmitted = mime.replace(/^Bcc: .*\r\n/m, "");
    const rcpts = [...final.to, ...final.cc, ...final.bcc].map((a) => parseAddress(a).address);
    const accepted = await smtpSend(this.connector, { host: cfg.smtpHost, port: cfg.smtpPort, username: cfg.username, password: pw, heloName: account.address.split("@")[1] ?? "localhost", timeoutMs: this.opts.timeoutMs }, { from: account.address, to: [...new Set(rcpts)] }, transmitted);
    // SMTP does not keep a copy: save one in Sent so the owner sees it and findSent can locate it.
    let note = `Accepted by SMTP server: ${accepted}`;
    let providerMessageId = `smtp:${opts.rfcMessageId}`;
    try {
      const appended = await this.withSession(account, "send", async (s) => s.append(await this.sentFolder(account, s), mime));
      if (appended) providerMessageId = `sent:${appended}`;
      note += "; copy saved to Sent";
    } catch (e) {
      note += `; copy NOT saved to Sent (${(e as Error).message})`;
    }
    return { providerMessageId, raw: note };
  }

  async findSent(account: EmailAccount, opts: { rfcMessageId: string; approvalRef: string }) {
    if (!/^<[^<>"\s\\]+>$/.test(opts.rfcMessageId)) return null;
    return this.withSession(account, "send", async (s) => {
      const folder = await this.sentFolder(account, s);
      const box = await s.examine(folder);
      const uids = await s.search(`HEADER Message-ID ${quote(opts.rfcMessageId)}`);
      return uids.length ? { providerMessageId: `sent:${box.uidValidity}:${uids[0]}` } : null;
    });
  }
}

/** Connection checks run when the owner connects the inbox or grants send permission. Nothing is read or sent. */
export async function testImapLogin(connector: Connector, s: MailServerSettings, password: string, timeoutMs = 30000) {
  const session = await ImapSession.open(connector, s, password, timeoutMs);
  try {
    const box = await session.examine("INBOX");
    const last = box.uidNext ? box.uidNext - 1 : (await session.search("ALL")).at(-1) ?? 0;
    return { cursor: `${box.uidValidity}:${last}` };
  } finally {
    await session.logout();
  }
}

export async function testSmtpLogin(connector: Connector, s: MailServerSettings, address: string, password: string, timeoutMs = 30000) {
  await smtpTestLogin(connector, { host: s.smtpHost, port: s.smtpPort, username: s.username, password, heloName: address.split("@")[1] ?? "localhost", timeoutMs });
}
