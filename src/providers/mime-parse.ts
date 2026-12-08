/**
 * Parser for raw RFC 5322 / MIME messages, as fetched over IMAP. Handles header folding, RFC 2047
 * encoded words, RFC 2231 filenames, multipart nesting, base64 and quoted-printable, and common
 * charsets. Attachments are described (name, type, size, part path) but never interpreted.
 */

export interface MimePart {
  path: string; // IMAP-style part number: "1", "1.2" ...
  headers: Record<string, string>; // lower-case names
  contentType: string;
  params: Record<string, string>;
  disposition?: string;
  filename?: string;
  body: Uint8Array; // decoded transfer encoding
  children: MimePart[];
}

export interface ParsedRaw {
  headers: Record<string, string>; // lower-case names; repeated headers joined with ", "
  text: string;
  html: string;
  attachments: { filename: string; mimeType: string; size: number; path: string }[];
  root: MimePart;
}

const latin1 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};
const bytesOf = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

export function decodeCharset(bytes: Uint8Array, charset = "utf-8"): string {
  const cs = charset.trim().toLowerCase().replace(/^"|"$/g, "") || "utf-8";
  try {
    return new TextDecoder(cs === "us-ascii" ? "utf-8" : cs).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function decodeBase64(s: string): Uint8Array {
  let clean = s.replace(/[^A-Za-z0-9+/]/g, "");
  if (clean.length % 4 === 1) clean = clean.slice(0, -1); // a lone trailing character carries no whole byte
  try {
    return bytesOf(atob(clean.padEnd(Math.ceil(clean.length / 4) * 4, "=")));
  } catch {
    return new Uint8Array(0);
  }
}

function decodeQP(s: string, header = false): Uint8Array {
  if (header) s = s.replace(/_/g, " ");
  s = s.replace(/=\r?\n/g, "");
  return bytesOf(s.replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
}

/** RFC 2047 encoded words. Input is a latin1 "byte string"; raw 8-bit UTF-8 headers are also handled. */
export function decodeHeaderValue(v: string): string {
  const raw = /[\x80-\xff]/.test(v) ? decodeCharset(bytesOf(v)) : v;
  return raw
    .replace(/(=\?[^?]+\?[bqBQ]\?[^?]*\?=)\s+(?==\?)/g, "$1")
    .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([bqBQ])\?([^?]*)\?=/g, (_, cs, enc, text) => decodeCharset(enc.toUpperCase() === "B" ? decodeBase64(text) : decodeQP(text, true), cs));
}

function parseHeaders(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  const unfolded = block.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    out[name] = out[name] ? `${out[name]}, ${value}` : value;
  }
  return out;
}

/** "type/sub; a=b; c="d"" → value + params (RFC 2231 name*=charset''pct-encoded supported). */
export function parseParams(v: string | undefined): { value: string; params: Record<string, string> } {
  if (!v) return { value: "", params: {} };
  const parts: string[] = [];
  let cur = "";
  let q = false;
  for (const ch of v) {
    if (ch === '"') q = !q;
    if (ch === ";" && !q) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  const continued: Record<string, string[]> = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf("=");
    if (i < 0) continue;
    const k = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, "$1");
    const m = k.match(/^([^*]+)\*(\d+)\*?$/);
    if (m) (continued[m[1]] ??= [])[Number(m[2])] = val;
    else if (k.endsWith("*")) params[k.slice(0, -1)] = rfc2231(val);
    else params[k] = val;
  }
  for (const [k, vals] of Object.entries(continued)) params[k] ??= rfc2231(vals.join(""));
  return { value: parts[0].trim().toLowerCase(), params };
}

function rfc2231(v: string) {
  const m = v.match(/^([^']*)'[^']*'(.*)$/);
  if (!m) return v;
  try {
    return decodeCharset(bytesOf(m[2].replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))), m[1] || "utf-8");
  } catch {
    return m[2];
  }
}

function splitHeaderBody(s: string): [string, string] {
  const m = s.match(/\r?\n\r?\n/);
  if (!m || m.index === undefined) return [s, ""];
  return [s.slice(0, m.index), s.slice(m.index + m[0].length)];
}

function parsePart(s: string, path: string, depth: number): MimePart {
  const [h, b] = splitHeaderBody(s);
  const headers = parseHeaders(h);
  const ct = parseParams(headers["content-type"] ?? "text/plain");
  const cd = parseParams(headers["content-disposition"]);
  const filename = cd.params.filename ?? ct.params.name;
  const part: MimePart = {
    path,
    headers,
    contentType: ct.value || "text/plain",
    params: ct.params,
    disposition: cd.value || undefined,
    filename: filename ? decodeHeaderValue(filename) : undefined,
    body: new Uint8Array(0),
    children: [],
  };
  if (part.contentType.startsWith("multipart/") && ct.params.boundary && depth < 10) {
    const boundary = `--${ct.params.boundary}`;
    const segments = b.split(new RegExp(`\\r?\\n?${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:--)?[ \\t]*\\r?\\n?`));
    // segments[0] is the preamble; the last is the epilogue after the closing boundary.
    const bodies = segments.slice(1).filter((x, i, arr) => i < arr.length - 1 || x.trim() !== "");
    part.children = bodies.map((x, i) => parsePart(x, path ? `${path}.${i + 1}` : String(i + 1), depth + 1));
    return part;
  }
  const te = (headers["content-transfer-encoding"] ?? "").trim().toLowerCase();
  part.body = te === "base64" ? decodeBase64(b) : te === "quoted-printable" ? decodeQP(b) : bytesOf(b);
  return part;
}

export function parseRawMessage(raw: Uint8Array): ParsedRaw {
  const s = latin1(raw);
  const top = parsePart(s, "", 0);
  // A single-part message's body is part "1" in IMAP numbering.
  if (!top.children.length) top.path = "1";
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(top.headers)) headers[k] = decodeHeaderValue(v);
  let text = "";
  let html = "";
  const attachments: ParsedRaw["attachments"] = [];
  const walk = (p: MimePart) => {
    if (p.children.length) return p.children.forEach(walk);
    const isAttachment = p.disposition === "attachment" || (!!p.filename && !p.contentType.startsWith("text/")) || (!!p.filename && p.disposition !== "inline");
    if (isAttachment || p.contentType === "message/rfc822") {
      attachments.push({ filename: p.filename ?? (p.contentType === "message/rfc822" ? "attached-message.eml" : "attachment"), mimeType: p.contentType, size: p.body.length, path: p.path });
    } else if (p.contentType === "text/plain" && !text) text = decodeCharset(p.body, p.params.charset);
    else if (p.contentType === "text/html" && !html) html = decodeCharset(p.body, p.params.charset);
  };
  walk(top);
  return { headers, text, html, attachments, root: top };
}

export function findPart(root: MimePart, path: string): MimePart | null {
  if (root.path === path) return root;
  for (const c of root.children) {
    const f = findPart(c, path);
    if (f) return f;
  }
  return null;
}
