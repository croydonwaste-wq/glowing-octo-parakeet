import type { Id, IsoDate } from "./types.ts";

export type FollowUpTrigger = "quote_sent" | "info_requested" | "booking_proposed" | "commercial_proposal_sent" | "invoice_overdue";

export interface FollowUpRule {
  id: Id;
  businessId: Id | "*";
  trigger: FollowUpTrigger;
  /** Delay after the trigger (or after the previous follow-up). */
  afterHours?: number;
  afterWorkingDays?: number;
  /** 1 = first follow-up, 2 = second… */
  sequence: number;
  active: boolean;
}

export const DEFAULT_FOLLOW_UP_RULES: FollowUpRule[] = [
  { id: "fu-quote-1", businessId: "*", trigger: "quote_sent", afterHours: 48, sequence: 1, active: true },
  { id: "fu-quote-2", businessId: "*", trigger: "quote_sent", afterHours: 24 * 7, sequence: 2, active: true },
  { id: "fu-info-1", businessId: "*", trigger: "info_requested", afterHours: 48, sequence: 1, active: true },
  { id: "fu-booking-1", businessId: "*", trigger: "booking_proposed", afterHours: 24, sequence: 1, active: true },
  { id: "fu-commercial-1", businessId: "*", trigger: "commercial_proposal_sent", afterWorkingDays: 3, sequence: 1, active: true },
  // Invoice reminders are off by default: they must follow the business's approved payment terms.
  { id: "fu-invoice-1", businessId: "*", trigger: "invoice_overdue", afterWorkingDays: 7, sequence: 1, active: false },
];

export interface OpenLoop {
  threadKey: string;
  businessId: Id;
  trigger: FollowUpTrigger;
  /** When our message that started the wait was sent (provider-confirmed). */
  sentAt: IsoDate;
  followUpsSent: number;
  lastFollowUpAt?: IsoDate;
  customerRepliedAfter: boolean;
  /** Inbound message ids already in the thread when we sent; anything else is a customer reply. */
  knownInboundIds?: string[];
  closed: boolean;
  bookingConfirmed: boolean;
  invoicePaid: boolean;
  customerDeclined: boolean;
  doNotContact: boolean;
}

export type StopReason =
  | "customer_replied"
  | "customer_declined"
  | "booking_confirmed"
  | "invoice_paid"
  | "owner_closed"
  | "do_not_contact"
  | "sequence_complete";

export function stopReason(loop: OpenLoop, rules: FollowUpRule[]): StopReason | null {
  if (loop.doNotContact) return "do_not_contact";
  if (loop.customerRepliedAfter) return "customer_replied";
  if (loop.customerDeclined) return "customer_declined";
  if (loop.bookingConfirmed) return "booking_confirmed";
  if (loop.invoicePaid) return "invoice_paid";
  if (loop.closed) return "owner_closed";
  const remaining = applicable(rules, loop).filter((r) => r.sequence > loop.followUpsSent);
  if (!remaining.length) return "sequence_complete";
  return null;
}

function applicable(rules: FollowUpRule[], loop: OpenLoop) {
  return rules
    .filter((r) => r.active && r.trigger === loop.trigger && (r.businessId === "*" || r.businessId === loop.businessId))
    .sort((a, b) => a.sequence - b.sequence);
}

export function addWorkingDays(from: Date, days: number, holidays: string[] = []): Date {
  const d = new Date(from);
  let added = 0;
  while (added < days) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    if (holidays.includes(d.toISOString().slice(0, 10))) continue;
    added++;
  }
  return d;
}

/** Returns the follow-up rule now due for this loop, or null. Follow-ups are drafts — they still need approval. */
export function dueFollowUp(loop: OpenLoop, rules: FollowUpRule[], now: Date, holidays: string[] = []): FollowUpRule | null {
  if (stopReason(loop, rules)) return null;
  const next = applicable(rules, loop).find((r) => r.sequence === loop.followUpsSent + 1);
  if (!next) return null;
  const anchor = new Date(loop.lastFollowUpAt ?? loop.sentAt);
  const dueAt = next.afterWorkingDays != null ? addWorkingDays(anchor, next.afterWorkingDays, holidays) : new Date(anchor.getTime() + (next.afterHours ?? 48) * 3600_000);
  return now >= dueAt ? next : null;
}
