import { moneyMentions } from "./validators.ts";

/**
 * Controlled learning from owner edits. Nothing here changes prices or policies by itself:
 * edits are classified, general style preferences become *suggestions*, and anything about
 * prices, dates or policy is treated as one-off unless the owner explicitly promotes it.
 */

export type FeedbackScope = "style_general" | "business_policy_candidate" | "customer_specific" | "one_off_pricing" | "temporary_availability";

export interface FeedbackItem {
  kind: string;
  scope: FeedbackScope;
  detail: string;
  /** Requires the owner to approve before it affects future drafts. */
  requiresApproval: boolean;
}

const DATE_RE = /\b(mon|tues|wednes|thurs|fri|satur|sun)day\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b\d{1,2}[/.]\d{1,2}([/.]\d{2,4})?\b|\b\d{1,2}(:\d{2})?\s?(am|pm)\b/gi;

const firstLine = (t: string) => t.trim().split("\n")[0]?.trim() ?? "";
const lastLines = (t: string, n = 3) => t.trim().split("\n").slice(-n).join("\n").trim();

export function analyseEdit(original: string, edited: string): FeedbackItem[] {
  const items: FeedbackItem[] = [];
  const ow = original.split(/\s+/).filter(Boolean).length;
  const ew = edited.split(/\s+/).filter(Boolean).length;
  if (ow > 0 && ew / ow < 0.75)
    items.push({ kind: "length", scope: "style_general", detail: `Shortened by ${Math.round((1 - ew / ow) * 100)}%`, requiresApproval: true });
  if (ow > 0 && ew / ow > 1.33)
    items.push({ kind: "length", scope: "style_general", detail: `Lengthened by ${Math.round((ew / ow - 1) * 100)}%`, requiresApproval: true });

  if (firstLine(original) !== firstLine(edited))
    items.push({ kind: "greeting", scope: "style_general", detail: `Greeting changed to "${firstLine(edited).slice(0, 60)}"`, requiresApproval: true });

  const om = moneyMentions(original).sort().join(",");
  const em = moneyMentions(edited).sort().join(",");
  if (om !== em)
    items.push({ kind: "pricing", scope: "one_off_pricing", detail: `Prices changed (${om || "none"} → ${em || "none"} pence). Treated as one-off; promote to a pricing rule only if permanent.`, requiresApproval: true });

  const od = (original.match(DATE_RE) ?? []).join(",").toLowerCase();
  const ed = (edited.match(DATE_RE) ?? []).join(",").toLowerCase();
  if (od !== ed)
    items.push({ kind: "availability", scope: "temporary_availability", detail: "Dates/times changed — treated as availability for this job only", requiresApproval: false });

  if (lastLines(original) !== lastLines(edited))
    items.push({ kind: "signoff", scope: "business_policy_candidate", detail: "Sign-off or signature changed", requiresApproval: true });

  const exclam = (t: string) => (t.match(/!/g) ?? []).length;
  if (exclam(original) > 0 && exclam(edited) === 0)
    items.push({ kind: "tone", scope: "style_general", detail: "Removed exclamation marks (less enthusiastic tone)", requiresApproval: true });

  const sorry = (t: string) => (t.match(/\b(sorry|apologi[sz]e)/gi) ?? []).length;
  if (sorry(edited) < sorry(original))
    items.push({ kind: "tone", scope: "style_general", detail: "Removed apology", requiresApproval: true });

  return items;
}

/** A style preference only becomes a suggestion once the owner has made the same kind of edit repeatedly. */
export function recurringPreferences(history: FeedbackItem[][], minOccurrences = 3): string[] {
  const counts = new Map<string, number>();
  for (const edit of history)
    for (const i of edit) if (i.scope === "style_general") counts.set(i.kind + ":" + i.detail.split(" ")[0], (counts.get(i.kind + ":" + i.detail.split(" ")[0]) ?? 0) + 1);
  return [...counts.entries()].filter(([, n]) => n >= minOccurrences).map(([k]) => k);
}
