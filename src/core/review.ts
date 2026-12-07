import type { ReviewCategory, ReviewCheck } from "./types.ts";
import type { Quote } from "./quotation.ts";
import { HIGH_RISK_FLAGS } from "./safety.ts";

export interface ReviewEvidence {
  businessConfirmed: boolean;
  requirementsUnderstood: boolean;
  missingForQuote: string[];
  quote: Quote | null;
  quoteNeeded: boolean;
  availabilityVerified: boolean;
  datesMentioned: boolean;
  historyReviewed: boolean;
  createsFinancialCommitment: boolean;
  createsContractualCommitment: boolean;
  technicalOrLegalUncertainty: boolean;
  riskFlags: string[];
  draftBlocks: string[];
  aiUncertainties: string[];
}

/**
 * Evidence-based review category. No percentages: each check is a concrete yes/no the owner can
 * see. Whatever the result, every draft still requires explicit approval.
 */
export function assessReview(e: ReviewEvidence): { category: ReviewCategory; checks: ReviewCheck[] } {
  // Estimates and "from" prices come from approved rules and are labelled as such to the customer,
  // so they are acceptable — but flagged for a closer look.
  const quoteOk =
    !e.quoteNeeded || (e.quote != null && ["calculated", "previously_agreed", "estimate", "starting_price"].includes(e.quote.status));
  const quoteSoft = e.quote != null && ["estimate", "starting_price"].includes(e.quote.status);
  const checks: ReviewCheck[] = [
    { key: "business", label: "Business identity confirmed from receiving account", ok: e.businessConfirmed },
    { key: "requirements", label: "Customer requirements understood", ok: e.requirementsUnderstood },
    {
      key: "information",
      label: "Enough information to proceed",
      ok: e.missingForQuote.length === 0,
      detail: e.missingForQuote.length ? `Missing: ${e.missingForQuote.join(", ")}` : undefined,
    },
    {
      key: "pricing",
      label: "Pricing verified against approved rules",
      ok: quoteOk,
      detail: e.quote ? `Quote status: ${e.quote.status.replace(/_/g, " ")}` : e.quoteNeeded ? "No quote calculated" : "Not needed",
    },
    { key: "availability", label: e.availabilityVerified ? "Availability confirmed by owner" : "No unverified availability offered", ok: !e.datesMentioned || e.availabilityVerified, detail: e.datesMentioned && !e.availabilityVerified ? "Dates discussed but no verified availability" : undefined },
    { key: "history", label: "Previous correspondence reviewed", ok: e.historyReviewed },
    { key: "financial", label: "No unreviewed financial commitment", ok: !e.createsFinancialCommitment || quoteOk },
    { key: "contractual", label: "No contractual commitment", ok: !e.createsContractualCommitment },
    { key: "uncertainty", label: "No technical or legal uncertainty", ok: !e.technicalOrLegalUncertainty },
    { key: "risk", label: "No high-risk flags", ok: !e.riskFlags.some((r) => HIGH_RISK_FLAGS.has(r)), detail: e.riskFlags.join(", ") || undefined },
    { key: "validation", label: "Draft passed safety validation", ok: e.draftBlocks.length === 0, detail: e.draftBlocks.join("; ") || undefined },
  ];

  let category: ReviewCategory;
  if (e.riskFlags.some((r) => HIGH_RISK_FLAGS.has(r)) || e.createsContractualCommitment) category = "high_risk";
  else if (!e.businessConfirmed || !e.requirementsUnderstood) category = "insufficient_information";
  else if (e.draftBlocks.length || !quoteOk || (e.datesMentioned && !e.availabilityVerified) || e.technicalOrLegalUncertainty)
    category = "owner_input_required";
  else if (e.missingForQuote.length || e.aiUncertainties.length || quoteSoft) category = "minor_clarification";
  else category = "ready_for_approval";
  return { category, checks };
}
