import type { TurnState } from "./types.ts";

/**
 * Deterministic WhatsApp turn workflow (brief, phase 49). Mirrored by the `wa_turn_transitions`
 * table and the `enforce_wa_turn_transition` trigger — a test checks they are identical.
 *
 * There is no path to "sending" that skips "approved" (a person) or "automatically_authorised"
 * (the permission engine), and the send engine re-verifies the approval record before it sends.
 */
export const WA_TRANSITIONS: Record<TurnState, readonly TurnState[]> = {
  received: ["awaiting_more_messages", "queued", "no_reply_required", "human_takeover", "automation_paused", "closed"],
  awaiting_more_messages: ["queued", "superseded", "human_takeover", "automation_paused", "no_reply_required"],
  queued: ["analysing", "superseded", "human_takeover", "automation_paused", "no_reply_required"],
  analysing: ["classified", "queued", "awaiting_approval", "superseded", "human_takeover", "automation_paused", "no_reply_required"],
  classified: ["response_generated", "awaiting_approval", "no_reply_required", "superseded", "human_takeover", "automation_paused"],
  response_generated: ["compliance_checked", "awaiting_approval", "superseded", "human_takeover", "automation_paused"],
  compliance_checked: ["awaiting_approval", "automatically_authorised", "superseded", "human_takeover", "automation_paused"],
  awaiting_approval: ["approved", "queued", "superseded", "human_takeover", "automation_paused", "no_reply_required", "closed"],
  approved: ["queued_for_sending", "awaiting_approval", "superseded", "human_takeover"],
  automatically_authorised: ["queued_for_sending", "awaiting_approval", "superseded", "human_takeover", "automation_paused"],
  queued_for_sending: ["sending", "awaiting_approval", "failed", "superseded", "human_takeover", "automation_paused"],
  sending: ["sent", "sent_sandbox", "failed"],
  sent: ["closed"],
  sent_sandbox: ["closed"],
  failed: ["queued_for_sending", "awaiting_approval", "closed", "human_takeover"],
  human_takeover: ["queued", "awaiting_approval", "closed"],
  automation_paused: ["queued", "awaiting_approval", "human_takeover", "closed"],
  no_reply_required: ["queued", "awaiting_approval", "closed"],
  superseded: ["closed"],
  closed: [],
};

export class WaTransitionError extends Error {
  constructor(public from: TurnState, public to: TurnState) {
    super(`Illegal WhatsApp turn transition ${from} → ${to}`);
  }
}

export function canWaTransition(from: TurnState, to: TurnState): boolean {
  return WA_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertWaTransition(from: TurnState, to: TurnState): void {
  if (!canWaTransition(from, to)) throw new WaTransitionError(from, to);
}

/** Turns a person needs to look at. */
export const WA_OPEN_STATES: readonly TurnState[] = ["awaiting_approval", "approved", "failed", "human_takeover", "automation_paused"];

/** Turns still being worked on by the system — a new customer message supersedes these. */
export const WA_SUPERSEDABLE: readonly TurnState[] = [
  "received", "awaiting_more_messages", "queued", "analysing", "classified", "response_generated", "compliance_checked",
  "awaiting_approval", "approved", "automatically_authorised", "queued_for_sending",
];
