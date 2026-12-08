import { ProviderError } from "./types.ts";

/**
 * A byte stream to a mail server. In production this wraps `Deno.connectTls` (see
 * supabase/functions/_shared/runtime.ts); tests use an in-memory fake server.
 */
export interface Conn {
  read(buf: Uint8Array): Promise<number | null>;
  write(data: Uint8Array): Promise<number>;
  close(): void;
}

/** Opens an implicit-TLS connection (IMAPS 993, SMTPS 465). Certificates are always verified. */
export type Connector = (host: string, port: number) => Promise<Conn>;

const enc = new TextEncoder();
const dec = new TextDecoder();

function concat(a: Uint8Array, b: Uint8Array) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Line- and length-oriented reader with a per-operation timeout. */
export class LineConn {
  private buf = new Uint8Array(0);
  private closed = false;

  constructor(private conn: Conn, private timeoutMs: number) {}

  static async open(connector: Connector, host: string, port: number, timeoutMs: number) {
    let conn: Conn;
    try {
      conn = await withTimeout(connector(host, port), timeoutMs, `connect to ${host}:${port}`);
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError("network", `Could not connect to ${host}:${port}: ${(e as Error)?.message ?? e}`);
    }
    return new LineConn(conn, timeoutMs);
  }

  private async fill(): Promise<void> {
    const chunk = new Uint8Array(16384);
    let n: number | null;
    try {
      n = await withTimeout(this.conn.read(chunk), this.timeoutMs, "read");
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError("network", `Connection error: ${(e as Error)?.message ?? e}`);
    }
    if (n === null) {
      this.closed = true;
      throw new ProviderError("network", "Server closed the connection");
    }
    this.buf = concat(this.buf, chunk.subarray(0, n));
  }

  /** Next CRLF-terminated line, without the CRLF. */
  async readLine(maxLen = 1_000_000): Promise<string> {
    for (;;) {
      const i = this.buf.indexOf(10);
      if (i >= 0) {
        const line = this.buf.subarray(0, i > 0 && this.buf[i - 1] === 13 ? i - 1 : i);
        const s = dec.decode(line);
        this.buf = this.buf.subarray(i + 1);
        return s;
      }
      if (this.buf.length > maxLen) throw new ProviderError("network", "Server line too long");
      await this.fill();
    }
  }

  /** Exactly n bytes (IMAP literals). */
  async readBytes(n: number): Promise<Uint8Array> {
    while (this.buf.length < n) await this.fill();
    const out = this.buf.slice(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  async write(data: string | Uint8Array): Promise<void> {
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    try {
      let off = 0;
      while (off < bytes.length) off += await withTimeout(this.conn.write(bytes.subarray(off)), this.timeoutMs, "write");
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError("network", `Connection error: ${(e as Error)?.message ?? e}`);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.conn.close();
    } catch {
      /* already closed */
    }
  }
}

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, reject) => {
      t = setTimeout(() => reject(new ProviderError("timeout", `Timed out (${what})`)), ms);
    }),
  ]);
}
