import type { Pence } from "../types.ts";
import { HIGH_RISK_FLAGS } from "../safety.ts";
import { moneyMentions } from "../validators.ts";
import type { Quote } from "../quotation.ts";
import type { AutomationMode, PermissionEntry, WaAction, WaAutomationSettings, WaFinalMessage } from "./types.ts";

/**
 * Automation permission register (brief, phase 5). Defaults:
 *  - Mode 1: nothing customer-facing is sent automatically.
 *  - Mode 2: routine, low-risk messages (greeting, asking for photos/details, approved FAQs, hours…).
 *  - Mode 3: additionally fixed-price quotes from deterministic rules, verified reminders, follow-ups,
 *    approved documents and review requests — each only if the owner also switches it on.
 *  - null: never automatic, whatever the mode (refunds, complaints, discounts, legal…).
 * Every new business starts in mode 1 with each action switched OFF; the owner must opt in.
 */
export const DEFAULT_PERMISSIONS: PermissionEntry[] = (
  [
    ["greeting", 2],
    ["request_photos", 2],
    ["request_details", 2],
    ["faq_answer", 2],
    ["service_information", 2],
    ["operating_hours", 2],
    ["payment_procedure", 2],
    ["human_handover_ack", 2],
    ["opt_out_confirmation", 2],
    ["safety_guidance", null], // sent via the separate "safety guidance immediately" switch, fixed text only
    ["fixed_price_quote", 3],
    ["appointment_reminder", 3],
    ["quote_follow_up", 3],
    ["document_delivery", 3],
    ["review_request", 3],
    ["booking_confirmation", 3],
    ["unverified_quote", null],
    ["bespoke_pricing", null],
    ["discount", null],
    ["commercial_terms", null],
    ["booking_proposal", null],
    ["appointment_cancellation", null],
    ["refund_or_compensation", null],
    ["complaint_response", null],
    ["legal_response", null],
    ["payment_details", null],
    ["technical_advice", null],
    ["other", null],
  ] as [WaAction, AutomationMode | null][]
).map(([action, autoFromMode]) => ({ action, autoFromMode, enabled: false }));

export function defaultAutomationSettings(businessId: string, now = new Date().toISOString()): WaAutomationSettings {
  return {
    businessId,
    mode: 1,
    paused: false,
    permissions: DEFAULT_PERMISSIONS.map((p) => ({ ...p })),
    batchQuietSeconds: 10,
    batchMaxWaitSeconds: 60,
    sendSafetyGuidanceImmediately: false,
    disclosureText: "You're chatting with our automated assistant. A member of the team can take over at any time — just ask.",
    safetyTextsApproved: false,
    maxAutoPerConversationPerHour: 4,
    updatedAt: now,
  };
}

/** Actions that can never be automatic, even if a stored register says otherwise (defence in depth). */
export const NEVER_AUTOMATIC = new Set<WaAction>([
  "unverified_quote", "bespoke_pricing", "discount", "commercial_terms", "booking_proposal", "appointment_cancellation",
  "refund_or_compensation", "complaint_response", "legal_response", "payment_details", "technical_advice", "other",
]);

/** Risk flags that always require a person, on top of the shared HIGH_RISK_FLAGS. */
const WA_HOLD_FLAGS = new Set([
  ...HIGH_RISK_FLAGS,
  "human_requested",
  "translation_uncertain",
  "transcription_uncertain",
  "other_business_lead",
  "photo_estimate_uncertain",
  "do_not_contact",
  "serious_water_leak",
]);

const DISCOUNT = /\b(discount|money off|reduc(e|ed|tion) (the )?price|cheaper|knock (some|£?\d+) off|special (price|offer)|% off)\b/i;
const BOOKING = /\b((booked|confirmed|scheduled) (you )?(in )?(for|on|at)|(booking|appointment|collection|visit) (is|has been) (booked|confirmed|scheduled)|see you (on|at|tomorrow)|we('| wi)ll (be|come|arrive|attend|collect) (on|at|tomorrow|today|between))\b/i;
const CANCEL = /\b(cancel(l?ed|l?ation)?)\b/i;
const REFUND = /\b(refund|compensat|money back|reimburs)/i;
const BANK = /\b(sort code|account number|bank details|iban)\b/i;
const LEGAL = /\b(liab(le|ility)|legal|solicitor|court|claim)\b/i;
const REVIEW = /\b(google review|leave (us )?a review|review link)\b/i;

/** Derive actions from the text itself — the model's own labels are never trusted alone. */
export function deriveActions(final: Pick<WaFinalMessage, "body" | "quotationTotalPence" | "bookingCommitments" | "attachments" | "kind">): WaAction[] {
  const a = new Set<WaAction>();
  const t = final.body;
  if (final.quotationTotalPence != null || moneyMentions(t).length) a.add("fixed_price_quote");
  if (DISCOUNT.test(t)) a.add("discount");
  if (final.bookingCommitments.length || BOOKING.test(t)) a.add("booking_confirmation");
  if (CANCEL.test(t)) a.add("appointment_cancellation");
  if (REFUND.test(t)) a.add("refund_or_compensation");
  if (BANK.test(t)) a.add("payment_details");
  if (LEGAL.test(t)) a.add("legal_response");
  if (REVIEW.test(t)) a.add("review_request");
  if (final.attachments.length) a.add("document_delivery");
  return [...a];
}

export interface AutoDecisionInput {
  settings: WaAutomationSettings;
  final: WaFinalMessage;
  /** Validation blocks/warnings from checkDraft. Any block → approval. */
  blocks: string[];
  warnings: string[];
  riskFlags: string[];
  quote: Quote | null;
  /** Owner has authorised live automatic sending system-wide. */
  liveAutomationAuthorised: boolean;
  killSwitch: boolean;
  /** Conversation-level control (manual / draft_only stops automation). */
  control: "ai" | "draft_only" | "manual";
  customerAiPaused: boolean;
  openComplaint: boolean;
  autoSentLastHour: number;
  /** The quote shown matches a verified booking/quote figure computed by the rules engine. */
  allowedAmounts: Set<Pence>;
  /** Owner-confirmed booking exists for any booking statement. */
  bookingVerified: boolean;
  complianceAllowed: boolean;
  aiUncertainties: string[];
}

export interface AutoDecision {
  auto: boolean;
  reasons: string[];
}

/**
 * Decide whether a message may go without a person approving it. Returns reasons when it may not.
 * Conservative by construction: anything unknown or uncertain means "ask the owner".
 */
export function decideAutomation(i: AutoDecisionInput): AutoDecision {
  const r: string[] = [];
  const s = i.settings;
  if (i.killSwitch) r.push("Emergency stop is on.");
  if (s.paused) r.push("AI is paused for this business.");
  if (s.mode === 1) r.push("Business is in mode 1 (approval only).");
  if (s.mode > 1 && (!s.modeAuthorisedBy || !s.modeAuthorisedAt)) r.push("Automation mode was not authorised by the owner.");
  if (!i.liveAutomationAuthorised) r.push("Automatic sending has not been authorised for live use.");
  if (i.control !== "ai") r.push(i.control === "manual" ? "A person has taken over this conversation." : "Conversation is in draft-only mode.");
  if (i.customerAiPaused) r.push("AI is paused for this customer.");
  if (i.openComplaint) r.push("Unresolved complaint: routine automation paused.");
  if (i.blocks.length) r.push(`Draft has blocks: ${i.blocks.join("; ")}`);
  // Cosmetic warnings (length, formatting) don't hold a message; anything else does.
  const material = i.warnings.filter((w) => !/\b(long|emoji|bold|bullet)\b/i.test(w));
  if (material.length) r.push(`Draft has warnings: ${material.join("; ")}`);
  const held = i.riskFlags.filter((f) => WA_HOLD_FLAGS.has(f));
  if (held.length) r.push(`Needs a person: ${held.join(", ")}.`);
  if (i.aiUncertainties.length) r.push(`AI is unsure: ${i.aiUncertainties.slice(0, 3).join("; ")}`);
  if (!i.complianceAllowed) r.push("Messaging rules do not allow this message to be sent now.");
  if (i.autoSentLastHour >= s.maxAutoPerConversationPerHour) r.push("Automatic message limit for this conversation reached.");

  const actions = new Set<WaAction>([...i.final.actions, ...deriveActions(i.final)]);
  if (!actions.size) actions.add("other");
  for (const action of actions) {
    const p = s.permissions.find((x) => x.action === action);
    if (NEVER_AUTOMATIC.has(action) || !p || p.autoFromMode == null) { r.push(`"${label(action)}" always needs approval.`); continue; }
    if (s.mode < p.autoFromMode) r.push(`"${label(action)}" needs mode ${p.autoFromMode}.`);
    if (!p.enabled) r.push(`"${label(action)}" is not switched on for automatic sending.`);
  }

  // Money: only deterministic, verified fixed prices, and every figure must come from the rules engine.
  const amounts = moneyMentions(i.final.body);
  if (amounts.length || i.final.quotationTotalPence != null) {
    if (!i.quote || i.quote.status !== "calculated" || i.quote.confidence !== "verified") r.push("Price is not a verified fixed price from approved rules.");
    if (amounts.some((x) => !i.allowedAmounts.has(x))) r.push("Message mentions an amount not produced by the pricing rules.");
  }
  if ((actions.has("booking_confirmation") || actions.has("appointment_reminder")) && !i.bookingVerified) r.push("Appointment details are not verified by the owner or a calendar integration.");
  return { auto: r.length === 0, reasons: [...new Set(r)] };
}

export const label = (a: WaAction) => a.replace(/_/g, " ");
