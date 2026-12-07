import type { FinalEmail } from "../core/types.ts";
import type { OutgoingAttachment } from "./types.ts";

const enc = new TextEncoder();

export function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const base64Url = (bytes: Uint8Array) => base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function fromBase64Url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/** RFC 2047 encoded-word for non-ASCII header values. */
export function encodeHeader(v: string): string {
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${base64(enc.encode(v))}?=`;
}

const wrap76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n");
const safeHeader = (v: string) => v.replace(/[\r\n]+/g, " ");

/**
 * Build the exact RFC 5322 message that was approved. Headers include our own Message-ID so a
 * timed-out send can be found in the Sent folder before any retry, and threading headers so the
 * reply lands in the customer's existing conversation.
 */
export function buildMime(final: FinalEmail, opts: { rfcMessageId: string; inReplyTo?: string; references?: string[]; attachments: OutgoingAttachment[]; date?: Date; fromName?: string }): string {
  const boundary = `mr_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
  const headers = [
    `From: ${opts.fromName ? `${encodeHeader(safeHeader(opts.fromName))} <${final.from}>` : final.from}`,
    `To: ${final.to.map(safeHeader).join(", ")}`,
    final.cc.length ? `Cc: ${final.cc.map(safeHeader).join(", ")}` : "",
    final.bcc.length ? `Bcc: ${final.bcc.map(safeHeader).join(", ")}` : "",
    `Subject: ${encodeHeader(safeHeader(final.subject))}`,
    `Date: ${(opts.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${opts.rfcMessageId}`,
    opts.inReplyTo ? `In-Reply-To: ${opts.inReplyTo}` : "",
    opts.references?.length ? `References: ${opts.references.join(" ")}` : "",
    "MIME-Version: 1.0",
  ].filter(Boolean);
  const textPart = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap76(base64(enc.encode(final.bodyText)))].join("\r\n");
  if (!opts.attachments.length) return [...headers, textPart].join("\r\n");
  const parts = [
    `--${boundary}\r\n${textPart}`,
    ...opts.attachments.map((a) =>
      [`--${boundary}`, `Content-Type: ${a.mimeType}; name="${encodeHeader(a.filename)}"`, `Content-Disposition: attachment; filename="${encodeHeader(a.filename)}"`, "Content-Transfer-Encoding: base64", "", wrap76(base64(a.content))].join("\r\n"),
    ),
    `--${boundary}--`,
  ];
  return [...headers, `Content-Type: multipart/mixed; boundary="${boundary}"`, "", ...parts].join("\r\n");
}

/** Very small HTML → text conversion for HTML-only emails. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseAddress(v: string): { name?: string; address: string } {
  const m = v.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || undefined, address: m[2].trim().toLowerCase() };
  return { address: v.trim().toLowerCase() };
}

export function parseAddressList(v: string | undefined): string[] {
  if (!v) return [];
  return v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => parseAddress(x).address).filter((a) => a.includes("@"));
}
