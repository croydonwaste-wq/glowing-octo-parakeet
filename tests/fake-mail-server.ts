import type { Conn, Connector } from "../src/providers/socket.ts";

/**
 * In-memory IMAP + SMTP server for tests. It speaks just enough of each protocol for the
 * provider, records every command, and can simulate failures (bad password, dropped connection
 * before or after the end of SMTP DATA).
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

class Pipe implements Conn {
  private out: Uint8Array[] = [];
  private waiting: (() => void) | null = null;
  private closed = false;
  private inbuf = new Uint8Array(0);
  literalWanted = 0;
  constructor(private onLine: (line: string) => void, private onLiteral: (b: Uint8Array) => void) {}
  push(s: string | Uint8Array) {
    if (this.closed) return;
    this.out.push(typeof s === "string" ? enc.encode(s) : s);
    this.waiting?.();
  }
  drop() {
    this.closed = true;
    this.waiting?.();
  }
  async read(buf: Uint8Array): Promise<number | null> {
    while (!this.out.length && !this.closed) await new Promise<void>((r) => (this.waiting = r));
    this.waiting = null;
    if (!this.out.length) return null;
    const chunk = this.out[0];
    const n = Math.min(buf.length, chunk.length);
    buf.set(chunk.subarray(0, n));
    if (n < chunk.length) this.out[0] = chunk.subarray(n);
    else this.out.shift();
    return n;
  }
  async write(data: Uint8Array): Promise<number> {
    if (this.closed) throw new Error("Broken pipe");
    const merged = new Uint8Array(this.inbuf.length + data.length);
    merged.set(this.inbuf);
    merged.set(data, this.inbuf.length);
    this.inbuf = merged;
    for (;;) {
      if (this.literalWanted) {
        if (this.inbuf.length < this.literalWanted) break;
        const lit = this.inbuf.slice(0, this.literalWanted);
        this.inbuf = this.inbuf.subarray(this.literalWanted);
        this.literalWanted = 0;
        this.onLiteral(lit);
        continue;
      }
      const i = this.inbuf.indexOf(10);
      if (i < 0) break;
      const line = dec.decode(this.inbuf.subarray(0, i)).replace(/\r$/, "");
      this.inbuf = this.inbuf.subarray(i + 1);
      this.onLine(line);
      if (this.closed) break;
    }
    return data.length;
  }
  close() {
    this.closed = true;
    this.waiting?.();
  }
}

export interface Mailbox {
  uidValidity: number;
  uidNext: number;
  messages: { uid: number; raw: string; date: string; flags: string[] }[];
}

export class FakeMailServer {
  users: Record<string, string> = { "info@croydonwaste.co.uk": "correct horse" };
  boxes: Record<string, Mailbox> = {
    INBOX: { uidValidity: 1700, uidNext: 1, messages: [] },
    "INBOX.Sent": { uidValidity: 1800, uidNext: 1, messages: [] },
    "INBOX.do7": { uidValidity: 1900, uidNext: 1, messages: [] },
  };
  imapLog: string[] = [];
  smtpLog: string[] = [];
  delivered: { from: string; to: string[]; data: string }[] = [];
  /** SMTP failure simulation. */
  smtpMode: "ok" | "drop_at_data_command" | "drop_after_data_end" | "reject_rcpt" | "tempfail_mail" = "ok";
  connections: { host: string; port: number }[] = [];

  deliver(raw: string, date = "08-Dec-2026 10:00:00 +0000", box = "INBOX") {
    const b = this.boxes[box];
    b.messages.push({ uid: b.uidNext++, raw: raw.replace(/\r?\n/g, "\r\n"), date, flags: [] });
  }

  connector: Connector = async (host, port) => {
    this.connections.push({ host, port });
    if (port === 993) return this.imap();
    if (port === 465) return this.smtp();
    throw new Error("connection refused");
  };

  private imap(): Conn {
    let selected: Mailbox | null = null;
    let authTag: string | null = null;
    let append: { tag: string; box: string } | null = null;
    let authed = false;
    const pipe: Pipe = new Pipe(
      (line) => {
        if (authTag) {
          const [, user, pass] = atob(line).split("\0");
          const ok = this.users[user] === pass;
          authed = ok;
          pipe.push(ok ? `${authTag} OK Logged in\r\n` : `${authTag} NO [AUTHENTICATIONFAILED] Authentication failed.\r\n`);
          authTag = null;
          return;
        }
        if (line === "") return; // CRLF after an APPEND literal
        this.imapLog.push(line.replace(/AUTHENTICATE PLAIN.*/, "AUTHENTICATE PLAIN"));
        const [tag, ...rest] = line.split(" ");
        const cmd = rest.join(" ");
        const upper = cmd.toUpperCase();
        if (upper === "AUTHENTICATE PLAIN") {
          authTag = tag;
          pipe.push("+ \r\n");
          return;
        }
        if (!authed && upper !== "LOGOUT") return pipe.push(`${tag} NO Not logged in\r\n`);
        if (upper.startsWith("EXAMINE ") || upper.startsWith("SELECT ")) {
          const name = cmd.slice(cmd.indexOf(" ") + 1).replace(/^"|"$/g, "");
          selected = this.boxes[name] ?? null;
          if (!selected) return pipe.push(`${tag} NO Mailbox doesn't exist\r\n`);
          pipe.push(`* ${selected.messages.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY ${selected.uidValidity}] UIDs valid\r\n* OK [UIDNEXT ${selected.uidNext}] Predicted next UID\r\n${tag} OK [READ-ONLY] Examine completed\r\n`);
          return;
        }
        if (upper.startsWith("UID SEARCH ")) {
          const crit = cmd.slice(11);
          let uids: number[] = [];
          const box = selected!;
          if (/^ALL$/i.test(crit)) uids = box.messages.map((m) => m.uid);
          else if (/^UID (\d+):\*$/i.test(crit)) {
            const from = Number(crit.match(/(\d+)/)![1]);
            uids = box.messages.filter((m) => m.uid >= from).map((m) => m.uid);
            // RFC 3501: "n:*" always includes the highest UID, even if below n.
            if (!uids.length && box.messages.length) uids = [box.messages.at(-1)!.uid];
          } else if (/^HEADER Message-ID "(.+)"$/i.test(crit)) {
            const id = crit.match(/"(.+)"/)![1];
            uids = box.messages.filter((m) => m.raw.includes(`Message-ID: ${id}`)).map((m) => m.uid);
          }
          pipe.push(`* SEARCH${uids.map((u) => ` ${u}`).join("")}\r\n${tag} OK Search completed\r\n`);
          return;
        }
        if (upper.startsWith("UID FETCH ")) {
          const uid = Number(cmd.split(" ")[2]);
          const seq = selected!.messages.findIndex((m) => m.uid === uid) + 1;
          const m = selected!.messages[seq - 1];
          if (!m) return pipe.push(`${tag} OK Fetch completed\r\n`);
          const bytes = enc.encode(m.raw);
          if (/RFC822\.SIZE/i.test(cmd)) pipe.push(`* ${seq} FETCH (UID ${uid} RFC822.SIZE ${bytes.length} INTERNALDATE "${m.date}")\r\n`);
          else if (/BODY\.PEEK\[HEADER\]/i.test(cmd)) {
            const h = enc.encode(m.raw.split("\r\n\r\n")[0] + "\r\n\r\n");
            pipe.push(`* ${seq} FETCH (UID ${uid} BODY[HEADER] {${h.length}}\r\n`);
            pipe.push(h);
            pipe.push(")\r\n");
          } else if (/BODY\.PEEK\[\]/i.test(cmd)) {
            pipe.push(`* ${seq} FETCH (UID ${uid} BODY[] {${bytes.length}}\r\n`);
            pipe.push(bytes);
            pipe.push(")\r\n");
          }
          pipe.push(`${tag} OK Fetch completed\r\n`);
          return;
        }
        if (upper.startsWith("LIST ")) {
          pipe.push(`* LIST (\\HasNoChildren) "." INBOX\r\n* LIST (\\HasNoChildren \\Sent) "." "INBOX.Sent"\r\n* LIST (\\HasNoChildren \\Trash) "." INBOX.Trash\r\n* LIST (\\HasNoChildren) "." INBOX.do7\r\n${tag} OK List completed\r\n`);
          return;
        }
        if (upper.startsWith("APPEND ")) {
          const m = cmd.match(/^APPEND "([^"]+)" \(([^)]*)\) \{(\d+)\}$/i)!;
          append = { tag, box: m[1] };
          pipe.literalWanted = Number(m[3]);
          pipe.push("+ OK\r\n");
          return;
        }
        if (upper === "LOGOUT") {
          pipe.push(`* BYE Logging out\r\n${tag} OK Logout completed\r\n`);
          pipe.drop();
          return;
        }
        pipe.push(`${tag} BAD Unknown command\r\n`);
      },
      (literal) => {
        const a = append!;
        const box = this.boxes[a.box];
        const uid = box.uidNext++;
        box.messages.push({ uid, raw: dec.decode(literal), date: "08-Dec-2026 10:05:00 +0000", flags: ["\\Seen"] });
        this.imapLog.push(`APPEND-DATA ${a.box}`);
        pipe.push(`${a.tag} OK [APPENDUID ${box.uidValidity} ${uid}] Append completed\r\n`);
        append = null;
      },
    );
    pipe.push("* OK [CAPABILITY IMAP4rev1 SASL-IR AUTH=PLAIN UIDPLUS] Dovecot ready.\r\n");
    return pipe;
  }

  private smtp(): Conn {
    let inData = false;
    let data: string[] = [];
    let from = "";
    let to: string[] = [];
    let authed = false;
    const pipe: Pipe = new Pipe(
      (line) => {
        if (inData) {
          if (line === ".") {
            inData = false;
            if (this.smtpMode === "drop_after_data_end") {
              this.delivered.push({ from, to, data: data.join("\r\n") });
              return pipe.drop();
            }
            this.delivered.push({ from, to, data: data.join("\r\n") });
            pipe.push("250 OK id=1abc-000\r\n");
            return;
          }
          data.push(line.startsWith("..") ? line.slice(1) : line);
          return;
        }
        this.smtpLog.push(line.startsWith("AUTH ") ? "AUTH PLAIN ***" : line);
        const u = line.toUpperCase();
        if (u.startsWith("EHLO ")) return pipe.push("250-mail.example Hello\r\n250-SIZE 52428800\r\n250 AUTH PLAIN LOGIN\r\n");
        if (u.startsWith("AUTH PLAIN ")) {
          const [, user, pass] = atob(line.slice(11)).split("\0");
          authed = this.users[user] === pass;
          return pipe.push(authed ? "235 Authentication succeeded\r\n" : "535 Incorrect authentication data\r\n");
        }
        if (!authed && !u.startsWith("QUIT")) return pipe.push("530 Authentication required\r\n");
        if (u.startsWith("MAIL FROM:")) {
          if (this.smtpMode === "tempfail_mail") return pipe.push("451 Temporary local problem\r\n");
          from = line.match(/<(.*)>/)![1];
          to = [];
          return pipe.push("250 OK\r\n");
        }
        if (u.startsWith("RCPT TO:")) {
          if (this.smtpMode === "reject_rcpt") return pipe.push("550 No such recipient\r\n");
          to.push(line.match(/<(.*)>/)![1]);
          return pipe.push("250 Accepted\r\n");
        }
        if (u === "DATA") {
          if (this.smtpMode === "drop_at_data_command") return pipe.drop();
          inData = true;
          data = [];
          return pipe.push("354 Enter message, ending with \".\" on a line by itself\r\n");
        }
        if (u === "QUIT") {
          pipe.push("221 closing connection\r\n");
          return pipe.drop();
        }
        pipe.push("500 Unrecognised command\r\n");
      },
      () => {},
    );
    pipe.push("220 mail.example ESMTP Exim\r\n");
    return pipe;
  }
}
