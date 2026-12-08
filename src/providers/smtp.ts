import { ProviderError } from "./types.ts";
import { LineConn, type Connector } from "./socket.ts";

export interface SmtpConfig {
  host: string;
  port: number; // 465 (implicit TLS). Supabase Edge Functions block outbound 25 and 587.
  username: string;
  password: string;
  heloName: string;
  timeoutMs?: number;
}

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

async function reply(c: LineConn): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  for (;;) {
    const line = await c.readLine();
    lines.push(line);
    if (!/^\d{3}-/.test(line)) break;
  }
  const code = Number(lines.at(-1)!.slice(0, 3));
  if (!Number.isFinite(code)) throw new ProviderError("network", `Unexpected SMTP reply: ${lines.at(-1)!.slice(0, 120)}`);
  return { code, text: lines.map((l) => l.slice(4)).join(" ") };
}

function fail(stage: string, r: { code: number; text: string }): never {
  const msg = `SMTP ${stage} refused: ${r.code} ${r.text.slice(0, 200)}`;
  if (r.code === 535 || r.code === 534 || r.code === 530) throw new ProviderError("auth", msg, r.code);
  if (r.code >= 400 && r.code < 500) throw new ProviderError("unavailable", msg, r.code);
  throw new ProviderError("rejected", msg, r.code);
}

async function login(c: LineConn, cfg: SmtpConfig) {
  const greet = await reply(c);
  if (greet.code !== 220) fail("greeting", greet);
  await c.write(`EHLO ${cfg.heloName}\r\n`);
  const ehlo = await reply(c);
  if (ehlo.code !== 250) fail("EHLO", ehlo);
  await c.write(`AUTH PLAIN ${b64(`\0${cfg.username}\0${cfg.password}`)}\r\n`);
  const auth = await reply(c);
  if (auth.code !== 235) fail("login", auth);
}

/** Check the SMTP login without sending anything (used when the owner grants send permission). */
export async function smtpTestLogin(connector: Connector, cfg: SmtpConfig): Promise<void> {
  const c = await LineConn.open(connector, cfg.host, cfg.port, cfg.timeoutMs ?? 30000);
  try {
    await login(c, cfg);
    await c.write("QUIT\r\n").catch(() => {});
  } finally {
    c.close();
  }
}

/**
 * Submit one message. Errors before the final "." of DATA mean the server never accepted the
 * message: they are reported as "unavailable"/"rejected"/"auth" (safe to retry or fix). A lost
 * connection or timeout *after* the final "." is ambiguous — the server may have accepted it — and
 * is reported as "timeout"/"network" so the send engine never resends it blindly.
 */
export async function smtpSend(connector: Connector, cfg: SmtpConfig, envelope: { from: string; to: string[] }, message: string): Promise<string> {
  for (const a of [envelope.from, ...envelope.to]) {
    if (!/^[^\s<>@]+@[^\s<>@]+$/.test(a)) throw new ProviderError("rejected", `Invalid address: ${a.slice(0, 80)}`);
  }
  if (!envelope.to.length) throw new ProviderError("rejected", "No recipients");
  let committed = false;
  let c: LineConn | null = null;
  try {
    c = await LineConn.open(connector, cfg.host, cfg.port, cfg.timeoutMs ?? 30000);
    await login(c, cfg);
    await c.write(`MAIL FROM:<${envelope.from}>\r\n`);
    const mf = await reply(c);
    if (mf.code !== 250) fail("sender", mf);
    for (const rcpt of envelope.to) {
      await c.write(`RCPT TO:<${rcpt}>\r\n`);
      const r = await reply(c);
      if (r.code !== 250 && r.code !== 251) fail(`recipient ${rcpt}`, r);
    }
    await c.write("DATA\r\n");
    const d = await reply(c);
    if (d.code !== 354) fail("DATA", d);
    // Normalise to CRLF and dot-stuff lines that start with ".".
    const body = message.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    await c.write(`${body}${body.endsWith("\r\n") ? "" : "\r\n"}.\r\n`);
    committed = true;
    const done = await reply(c);
    if (done.code !== 250) {
      committed = false; // the server answered: it did not take the message
      fail("message", done);
    }
    await c.write("QUIT\r\n").catch(() => {});
    return `${done.code} ${done.text}`.slice(0, 300);
  } catch (e) {
    if (e instanceof ProviderError && e.ambiguous && !committed) {
      // Never reached the end of DATA: the message was not accepted.
      throw new ProviderError("unavailable", `${e.message} (before the message was submitted)`);
    }
    throw e;
  } finally {
    c?.close();
  }
}
