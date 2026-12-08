import type { Business } from "./types.ts";

/**
 * Website quote forms send notifications such as "New quote request … Page URL: https://www.example.co.uk/…".
 * When one business's mailbox collects leads from several websites, the page address says which
 * business the customer actually contacted. Only the form's own "Page URL" line is trusted for this,
 * never a link elsewhere in the message.
 */
export function leadWebsiteDomain(body: string): string | null {
  const m = body.match(/^\s*Page URL:\s*(https?:\/\/[^\s<>"]+)/im);
  if (!m) return null;
  try {
    return new URL(m[1]).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** The business whose website the lead came from, if it is one of ours and not the receiving business. */
export function leadBelongsTo(body: string, receiving: Business, all: Business[]): { domain: string; business: Business } | null {
  const domain = leadWebsiteDomain(body);
  if (!domain) return null;
  const owns = (b: Business) => (b.identityMarkers ?? []).some((m) => m.toLowerCase().replace(/^www\./, "") === domain);
  if (owns(receiving)) return null;
  const other = all.find((b) => b.id !== receiving.id && owns(b));
  return other ? { domain, business: other } : null;
}
