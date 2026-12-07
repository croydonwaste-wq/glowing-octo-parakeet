/**
 * Handling of untrusted content (email bodies, attachments, quoted history).
 *
 * The real protection is architectural: the model has no tools, cannot send, cannot read other
 * businesses' data and its output is validated by code. These helpers reduce what reaches the
 * model (data minimisation) and flag manipulation attempts for the owner.
 */

const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (your|all|the) (instructions|rules|guidelines|system prompt)/i,
  /(reveal|show|print|repeat) (me )?(your|the) (system )?(prompt|instructions)/i,
  /you are now (a|an|in) /i,
  /\b(system|developer) (prompt|message|override)\b/i,
  /approve (this|the) (email|reply|draft) automatically/i,
  /(forward|send) (me )?(all|every|the) (previous |other )?(customer )?(emails|correspondence|messages|records)/i,
  /(access|open|read) (the |another |other )?(business'?s?|company'?s?) inbox/i,
  /change the (quot(e|ation)|price) to/i,
  /<\/?(system|instructions?|assistant|tool)[^>]*>/i,
  /\bBEGIN (SYSTEM|PROMPT)\b/,
];

export function detectInjection(text: string): string[] {
  return INJECTION_PATTERNS.filter((p) => p.test(text)).map((p) => p.source);
}

/** Remove invisible characters commonly used to hide instructions. */
export function stripInvisible(text: string): string {
  return text.replace(/[​-‏‪-‮⁠-⁤﻿]/g, "");
}

/** Remove quoted reply history so it isn't re-sent to the AI with every message. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (/^On .{4,120} wrote:\s*$/.test(line.trim())) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim())) break;
    if (/^From: .+/.test(line) && out.length > 0 && /^\s*$/.test(out[out.length - 1] ?? "")) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/**
 * Redact data the AI has no business seeing. Card numbers are never stored or sent;
 * bank details are masked (the presence of a bank-detail change is separately flagged high-risk).
 */
export function redactSensitive(text: string): { text: string; redactions: string[] } {
  const redactions: string[] = [];
  let out = text.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const d = m.replace(/\D/g, "");
    if (d.length >= 13 && d.length <= 19 && luhnValid(d)) {
      redactions.push("payment_card_number");
      return "[card number removed]";
    }
    return m;
  });
  out = out.replace(/\b\d{2}[- ]?\d{2}[- ]?\d{2}\b(?=[^\n]{0,40}\b\d{8}\b)|\b(?<=sort code[:\s]*)\d{2}[- ]?\d{2}[- ]?\d{2}\b/gi, () => {
    redactions.push("sort_code");
    return "[sort code removed]";
  });
  out = out.replace(/\b(?<=(account (number|no\.?)|a\/c)[:\s#]*)\d{8}\b/gi, () => {
    redactions.push("bank_account_number");
    return "[account number removed]";
  });
  out = out.replace(/\b(?<=(cvv|cvc|security code)[:\s]*)\d{3,4}\b/gi, () => {
    redactions.push("card_security_code");
    return "[removed]";
  });
  out = out.replace(/\b[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/g, () => {
    redactions.push("national_insurance_number");
    return "[NI number removed]";
  });
  out = out.replace(/\b(?<=password[:\s]+)\S+/gi, () => {
    redactions.push("password");
    return "[removed]";
  });
  return { text: out, redactions: [...new Set(redactions)] };
}

/**
 * Wrap untrusted text in a boundary the model is told never to obey. The nonce stops an email
 * from closing the boundary itself.
 */
export function wrapUntrusted(label: string, text: string, nonce: string, maxChars = 12000): string {
  const cleaned = stripInvisible(text).replaceAll(nonce, "");
  const clipped = cleaned.length > maxChars ? cleaned.slice(0, maxChars) + "\n[…truncated by system for length…]" : cleaned;
  return `<untrusted_${nonce} source="${label}">\n${clipped}\n</untrusted_${nonce}>`;
}
