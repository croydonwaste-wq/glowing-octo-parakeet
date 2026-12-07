import type { EmailState } from "./types.ts";

/**
 * Deterministic email workflow. The same table is mirrored by the database trigger
 * `enforce_email_state_transition` (supabase/migrations) — keep both in step.
 *
 * Note there is no path from draft_generated / awaiting_approval to sent without passing
 * through `approved` → `queued_for_sending` → `sending`, and the send engine additionally
 * requires a valid approval record before it will leave `approved`.
 */
export const TRANSITIONS: Record<EmailState, readonly EmailState[]> = {
  received: ["queued_for_analysis", "no_reply_required", "closed"],
  queued_for_analysis: ["analysing", "no_reply_required", "closed"],
  analysing: ["classified", "queued_for_analysis", "owner_input_required", "no_reply_required"],
  classified: ["draft_generated", "owner_input_required", "no_reply_required"],
  draft_generated: ["awaiting_approval", "owner_input_required"],
  awaiting_approval: ["editing", "approved", "rejected", "snoozed", "no_reply_required", "owner_input_required", "queued_for_analysis", "closed"],
  owner_input_required: ["editing", "approved", "rejected", "snoozed", "no_reply_required", "queued_for_analysis", "closed"],
  editing: ["awaiting_approval", "owner_input_required", "approved", "rejected"],
  approved: ["queued_for_sending", "editing", "awaiting_approval"],
  queued_for_sending: ["sending", "awaiting_approval", "sending_failed"],
  sending: ["sent", "sent_sandbox", "sending_failed"],
  sent: ["closed", "queued_for_analysis"],
  sent_sandbox: ["closed", "queued_for_analysis"],
  sending_failed: ["queued_for_sending", "awaiting_approval", "closed"],
  rejected: ["queued_for_analysis", "editing", "closed", "no_reply_required"],
  snoozed: ["awaiting_approval", "owner_input_required", "closed"],
  no_reply_required: ["queued_for_analysis", "awaiting_approval", "closed"],
  closed: ["queued_for_analysis"],
};

export class TransitionError extends Error {
  constructor(public from: EmailState, public to: EmailState) {
    super(`Illegal email state transition ${from} → ${to}`);
  }
}

export function canTransition(from: EmailState, to: EmailState): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(from: EmailState, to: EmailState): void {
  if (!canTransition(from, to)) throw new TransitionError(from, to);
}

/** States in which the owner still has work to do. */
export const OPEN_STATES: readonly EmailState[] = [
  "awaiting_approval",
  "owner_input_required",
  "editing",
  "approved",
  "sending_failed",
];
