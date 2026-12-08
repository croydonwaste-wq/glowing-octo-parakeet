import type { Category } from "../types.ts";
import type { ConversationStage, WaConversation, WaMessage } from "./types.ts";

/**
 * Conversation memory and classification (brief, phases 9–10). Facts only ever come from what the
 * customer wrote (extracted by the AI, then checked against the text here) or from the owner.
 */

/** Keep an extracted fact only if its value actually appears in what the customer sent (stops invented postcodes/registrations). */
export function groundedFacts(extracted: Record<string, string>, customerText: string): { kept: Record<string, string>; dropped: string[] } {
  const hay = normalise(customerText);
  const kept: Record<string, string> = {};
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(extracted)) {
    if (!v?.trim()) continue;
    // Free-text descriptions (problem, condition…) are summaries; identifiers must be verbatim.
    if (IDENTIFIER_KEYS.has(k) && !hay.includes(normalise(v))) { dropped.push(k); continue; }
    kept[k] = v.trim().slice(0, 200);
  }
  return { kept, dropped };
}

const IDENTIFIER_KEYS = new Set(["postcode", "registration", "fault_code", "boiler_model", "address", "business_name", "email"]);
const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Merge new facts; a later customer statement replaces an earlier one (requirements change). */
export function mergeFacts(existing: Record<string, string>, incoming: Record<string, string>): { facts: Record<string, string>; changed: string[] } {
  const facts = { ...existing };
  const changed: string[] = [];
  for (const [k, v] of Object.entries(incoming)) {
    if (facts[k] !== v) changed.push(k);
    facts[k] = v;
  }
  return { facts, changed };
}

const ORDER: ConversationStage[] = ["new_enquiry", "awaiting_information", "qualified_lead", "quotation_prepared", "quotation_sent", "quotation_accepted", "booking_proposed", "booking_confirmed", "job_completed", "payment_received", "review_requested", "closed"];

/**
 * Advance the CRM stage. The AI may move a conversation forward only up to "quotation_accepted";
 * booking, completion, payment and review stages need the owner or a verified integration.
 */
export function nextStage(current: ConversationStage, proposed: ConversationStage, source: "ai" | "owner" | "integration" | "system"): ConversationStage {
  if (current === "closed" || current === "unsuccessful") return source === "owner" ? proposed : current;
  const verifiedOnly: ConversationStage[] = ["booking_confirmed", "job_completed", "payment_received", "review_requested"];
  if (source === "ai" && verifiedOnly.includes(proposed)) return current;
  if (proposed === "unsuccessful" || proposed === "closed") return source === "ai" ? current : proposed;
  return ORDER.indexOf(proposed) > ORDER.indexOf(current) ? proposed : current;
}

/** WhatsApp conversation tags (multi-label). */
export function deriveTags(conv: Pick<WaConversation, "photoCount" | "openComplaint" | "stage">, categories: Category[], extra: string[]): string[] {
  const t = new Set<string>(categories.map((c) => c.replace(/_/g, " ")));
  if (conv.openComplaint) t.add("complaint");
  if (conv.stage === "awaiting_information") t.add(conv.photoCount ? "awaiting further information" : "awaiting photographs");
  for (const e of extra) t.add(e);
  return [...t].slice(0, 12);
}

/** Customer text for one batch, in order, with media described (captions, transcripts, locations). */
export function batchText(messages: WaMessage[]): string {
  return messages
    .map((m) => {
      switch (m.type) {
        case "text": return m.text;
        case "image": return `[photo${m.media?.caption ? `: "${m.media.caption}"` : ""}]`;
        case "video": return `[video${m.media?.caption ? `: "${m.media.caption}"` : ""}]`;
        case "audio":
          return m.media?.transcript ? `[voice note, transcribed${m.media.transcript.uncertain.length ? " — some words unclear" : ""}]: ${m.media.transcript.text}` : "[voice note — not transcribed]";
        case "document": return `[document: ${m.media?.filename ?? "file"}${m.media?.caption ? ` — "${m.media.caption}"` : ""}]`;
        case "location": return `[shared location${m.location?.name ? `: ${m.location.name}` : ""}${m.location?.address ? `, ${m.location.address}` : ""}${m.location ? ` (${m.location.latitude.toFixed(5)}, ${m.location.longitude.toFixed(5)})` : ""}]`;
        case "contacts": return `[contact card: ${(m.contacts ?? []).map((c) => c.name).join(", ")}]`;
        case "button": case "interactive": return `[tapped: ${m.reply?.title ?? m.text}]`;
        case "reaction": return `[reacted ${m.text}]`;
        default: return m.text || `[${m.type}]`;
      }
    })
    .filter(Boolean)
    .join("\n");
}
