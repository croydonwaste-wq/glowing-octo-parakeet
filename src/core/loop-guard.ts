import type { InboundEmail } from "./types.ts";

export interface LoopGuardContext {
  /** Addresses of every connected account across all businesses. */
  ownAddresses: string[];
  /** How many emails this sender has sent us in the last hour. */
  recentFromSender: number;
  maxPerSenderPerHour?: number;
}

export interface LoopGuardResult {
  analyse: boolean;
  needsReply: boolean;
  reason?: string;
  categoryHint?: "marketing" | "spam" | "no_response_required";
}

const AUTOMATED_SENDER = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?|alerts?|automated|system)([+.\-_].*)?@/i;
const AUTOREPLY_SUBJECT = /^(auto(matic)?[ -]?(reply|response)|out of (the )?office|ooo\b|delivery status notification|undeliverable|mail delivery (failed|subsystem)|returned mail|read:|accepted:|declined:)/i;

/**
 * Stops email loops and pointless drafts before any AI call is made:
 * auto-replies, bounces, bulk/list mail, our own outgoing mail and sender floods.
 */
export function loopGuard(email: Pick<InboundEmail, "from" | "subject" | "headers">, ctx: LoopGuardContext): LoopGuardResult {
  const h = Object.fromEntries(Object.entries(email.headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const from = email.from.address.toLowerCase();

  if (ctx.ownAddresses.map((a) => a.toLowerCase()).includes(from))
    return { analyse: false, needsReply: false, reason: "Sent from one of our own connected accounts", categoryHint: "no_response_required" };

  const autoSubmitted = h["auto-submitted"];
  if (autoSubmitted && autoSubmitted.toLowerCase() !== "no")
    return { analyse: false, needsReply: false, reason: `Auto-Submitted: ${autoSubmitted}`, categoryHint: "no_response_required" };
  if (h["x-autoreply"] || h["x-autorespond"] || h["x-auto-response-suppress"]?.match(/all|oof|autoreply/i))
    return { analyse: false, needsReply: false, reason: "Auto-reply header present", categoryHint: "no_response_required" };
  if (AUTOREPLY_SUBJECT.test(email.subject.trim()))
    return { analyse: false, needsReply: false, reason: "Auto-reply / bounce subject", categoryHint: "no_response_required" };
  if (AUTOMATED_SENDER.test(from))
    return { analyse: false, needsReply: false, reason: "Automated sender address", categoryHint: "no_response_required" };

  const precedence = h["precedence"]?.toLowerCase();
  if (precedence && ["bulk", "junk", "list"].includes(precedence))
    return { analyse: false, needsReply: false, reason: `Precedence: ${precedence}`, categoryHint: "marketing" };
  if (h["list-unsubscribe"] || h["list-id"])
    return { analyse: false, needsReply: false, reason: "Mailing-list / marketing email", categoryHint: "marketing" };

  const max = ctx.maxPerSenderPerHour ?? 8;
  if (ctx.recentFromSender >= max)
    return { analyse: false, needsReply: false, reason: `Sender exceeded ${max} emails/hour — held for owner review`, categoryHint: "spam" };

  return { analyse: true, needsReply: true };
}
