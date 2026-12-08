import type { IsoDate } from "../types.ts";
import type { TemplateCategory, WaContact, WaConversation, WaFinalMessage, WaNumber, WaTemplate } from "./types.ts";

/**
 * WhatsApp messaging compliance engine (brief, phase 39). Runs before every send, after every check
 * in the draft and permission engines, and again inside the send engine.
 *
 * Rules (Meta WhatsApp Business Platform documentation, checked December 2026):
 *  - A customer service window opens for 24 hours each time the customer messages the business.
 *    Free-form (non-template) messages may only be sent inside it.
 *  - Outside the window only an approved message template may be sent.
 *  - Marketing templates need the customer's opt-in to receive marketing on WhatsApp.
 *  - Customers who opt out are not messaged again (we also block utility templates; a person can still
 *    reply by hand inside the window if the customer writes again).
 *  - Only templates whose Meta status is APPROVED can be sent.
 *  - The number must be connected, in good standing, and enabled for sending by the owner.
 * Pricing (per delivered message since 1 July 2025; service messages beyond 1,000/month per number are
 * charged since 1 October 2026) is estimated separately in cost.ts; it never relaxes these rules.
 */

export const SERVICE_WINDOW_MS = 24 * 3600_000;

export function windowOpen(conversation: Pick<WaConversation, "lastInboundAt">, now: Date): boolean {
  if (!conversation.lastInboundAt) return false;
  return now.getTime() - new Date(conversation.lastInboundAt).getTime() < SERVICE_WINDOW_MS;
}

export function windowClosesAt(conversation: Pick<WaConversation, "lastInboundAt">): IsoDate | null {
  return conversation.lastInboundAt ? new Date(new Date(conversation.lastInboundAt).getTime() + SERVICE_WINDOW_MS).toISOString() : null;
}

export interface ComplianceInput {
  final: WaFinalMessage;
  number: WaNumber;
  contact: WaContact;
  conversation: WaConversation;
  template?: WaTemplate | null;
  now: Date;
  /** The message is a direct reply to something the customer just said (not business-initiated). */
  isReply: boolean;
}

export interface ComplianceResult {
  allowed: boolean;
  reasons: string[];
  /** Billing category Meta will apply, for cost tracking. */
  billing: "service" | TemplateCategory;
  windowOpen: boolean;
}

/** Words that make a "utility" template promotional (Meta would re-categorise it as marketing). */
const PROMOTIONAL = /\b(offer|discount|sale|deal|% off|save £?|limited time|special price|promo(tion)?|book now and|free gift|voucher|black friday|christmas special|exclusive)\b/i;

export function looksPromotional(text: string): boolean {
  return PROMOTIONAL.test(text);
}

export function checkCompliance(i: ComplianceInput): ComplianceResult {
  const reasons: string[] = [];
  const open = windowOpen(i.conversation, i.now);
  let billing: ComplianceResult["billing"] = "service";

  if (i.number.status !== "connected") reasons.push(`WhatsApp number is ${i.number.status}.`);
  if (!i.number.authorised) reasons.push("WhatsApp number is not authorised by the owner.");
  if (!i.number.sendEnabled) reasons.push("Sending has not been enabled for this WhatsApp number.");
  if (i.number.qualityRating === "RED") reasons.push("Number quality rating is RED — automatic and template sending paused until reviewed.");
  if (i.final.numberId !== i.number.id) reasons.push("Message is not addressed from this number.");
  if (i.final.from.replace(/\D/g, "") !== i.number.displayPhone.replace(/\D/g, "")) reasons.push("Sending number does not match the connected number.");
  if (i.final.to.replace(/\D/g, "") !== i.contact.waId.replace(/\D/g, "")) reasons.push("Recipient is not this conversation's customer.");
  if (i.contact.businessId !== i.number.businessId || i.conversation.businessId !== i.number.businessId)
    reasons.push("Customer, conversation and number belong to different businesses.");

  if (i.contact.optedOut && !i.final.actions.every((a) => a === "opt_out_confirmation"))
    reasons.push("Customer has opted out of WhatsApp messages.");

  if (i.final.kind === "text") {
    if (!open) reasons.push("The 24-hour customer service window is closed: only an approved template can be sent.");
  } else {
    const t = i.template;
    if (!t || !i.final.template) reasons.push("Template not found.");
    else {
      billing = t.category;
      if (t.businessId !== i.number.businessId) reasons.push("Template belongs to another business.");
      if (t.name !== i.final.template.name || t.language !== i.final.template.language) reasons.push("Template name or language does not match.");
      if (t.metaStatus !== "APPROVED") reasons.push(`Template status at Meta is ${t.metaStatus}, not APPROVED.`);
      if (!t.active) reasons.push("Template is inactive.");
      if (t.category !== i.final.template.category) reasons.push("Template category changed at Meta — review before sending.");
      const placeholders = (t.body.match(/\{\{\d+\}\}/g) ?? []).length;
      if (i.final.template.variables.length !== placeholders) reasons.push(`Template needs ${placeholders} values, got ${i.final.template.variables.length}.`);
      if (i.final.template.variables.some((v) => !v.trim() || /[\n\t]|\s{5,}/.test(v))) reasons.push("Template values must be non-empty single lines (Meta rule).");
      if (t.category === "MARKETING") {
        if (!i.contact.marketingOptIn) reasons.push("Customer has not opted in to marketing messages.");
        if (!i.isReply) reasons.push("Marketing templates are never sent automatically to individuals (no unsolicited marketing).");
      }
      if (t.category === "UTILITY" && looksPromotional(renderTemplate(t.body, i.final.template.variables)))
        reasons.push("Utility template contains promotional wording — Meta treats that as marketing.");
    }
  }
  if (i.final.body.length > 4096) reasons.push("Message is longer than WhatsApp's 4,096-character limit.");
  return { allowed: reasons.length === 0, reasons, billing, windowOpen: open };
}

export function renderTemplate(body: string, variables: string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_, n) => variables[Number(n) - 1] ?? `{{${n}}}`);
}

/** Customer opt-out / opt-in recognition. Opt-out is honoured immediately and deterministically. */
const OPT_OUT = /^\s*(stop|unsubscribe|opt[ -]?out|stop (messaging|texting|contacting) me|don'?t (message|text|contact) me( again)?|remove me|no more messages)\s*[.!]*\s*$/i;
const OPT_OUT_INLINE = /\b(stop (messaging|texting|contacting|whatsapping) me|do not (message|contact|text) me|don'?t (message|contact|text) me (again|any ?more)|remove (me|my number) from (your|the) (list|system))\b/i;
const OPT_IN_MARKETING = /^\s*(start|subscribe|yes,? (send me )?offers)\s*[.!]*\s*$/i;

export function detectOptOut(text: string): boolean {
  return OPT_OUT.test(text) || OPT_OUT_INLINE.test(text);
}
export function detectMarketingOptIn(text: string): boolean {
  return OPT_IN_MARKETING.test(text);
}

/** Customer asks for a person. Honoured by pausing the AI for the conversation and alerting the team. */
const HUMAN_REQUEST = /\b(speak|talk|chat) (to|with) (a |an |the )?(real |actual )?(person|human|someone|somebody|manager|owner|member of (staff|the team))\b|\b(real|actual) (person|human)\b|\bhuman please\b|\bnot a bot\b/i;
const AI_QUESTION = /\bare you (a |an )?(bot|robot|ai|computer|machine|human|real( person)?)\b|\bis this (a |an )?(bot|automated|ai)\b|\b(am i|are we) (talking|speaking|chatting) (to|with) (a |an )?(bot|robot|ai|computer|machine|real person|human|person)\b/i;

/** Customer asks whether they are talking to a machine — always answered truthfully. */
export function detectAiQuestion(text: string): boolean {
  return AI_QUESTION.test(text);
}

export function detectHumanRequest(text: string): boolean {
  return HUMAN_REQUEST.test(text);
}
