import type { Approval, FinalEmail, InboundEmail } from "./types.ts";

/** Lower-case, trim and de-duplicate addresses; order is not material so it is sorted. */
export function normaliseAddresses(list: string[]): string[] {
  return [...new Set(list.map((a) => a.trim().toLowerCase()).filter(Boolean))].sort();
}

/**
 * Canonical, order-stable serialisation of exactly what will leave the building.
 * Every field that the owner sees on the approval screen is included, so any change to
 * recipients, subject, body, attachments, quotation or booking commitments changes the hash.
 */
export function canonicalise(final: FinalEmail): string {
  const canonical = {
    accountId: final.accountId,
    from: final.from.trim().toLowerCase(),
    to: normaliseAddresses(final.to),
    cc: normaliseAddresses(final.cc),
    bcc: normaliseAddresses(final.bcc),
    subject: final.subject.replace(/\s+/g, " ").trim(),
    // Body whitespace at line ends is not visible, everything else is material.
    bodyText: final.bodyText.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trimEnd(),
    attachments: [...final.attachments]
      .map((a) => ({ filename: a.filename, sha256: a.sha256.toLowerCase(), size: a.size }))
      .sort((a, b) => (a.sha256 + a.filename).localeCompare(b.sha256 + b.filename)),
    inReplyTo: final.inReplyToProviderMessageId ?? null,
    thread: final.providerThreadId ?? null,
    quotationTotalPence: final.quotationTotalPence,
    bookingCommitments: [...final.bookingCommitments].map((c) => c.trim()).sort(),
  };
  return JSON.stringify(canonical);
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function hashFinalEmail(final: FinalEmail): Promise<string> {
  return sha256Hex(canonicalise(final));
}

/**
 * Fingerprint of the customer side of the conversation. If a new inbound message lands after
 * the owner approved a reply, the approval is stale: the reply may no longer make sense.
 */
export function threadFingerprint(inboundInThread: Pick<InboundEmail, "providerMessageId">[]): Promise<string> {
  return sha256Hex(inboundInThread.map((m) => m.providerMessageId).sort().join("|"));
}

export interface ApprovalCheckInput {
  approval: Approval | null | undefined;
  currentFinal: FinalEmail;
  currentThreadFingerprint: string;
  now: Date;
  /** Address of the connected account the email will actually be sent from. */
  sendingAccountAddress: string;
  sendingAccountBusinessId: string;
  draftBusinessId: string;
}

/** Returns a list of reasons the send must be refused. Empty list = approval is valid for this exact email. */
export async function verifyApproval(input: ApprovalCheckInput): Promise<string[]> {
  const reasons: string[] = [];
  const { approval } = input;
  if (!approval) return ["No approval record exists for this draft version."];
  if (approval.revokedAt) reasons.push("Approval was revoked.");
  if (new Date(approval.expiresAt).getTime() <= input.now.getTime()) reasons.push("Approval has expired.");
  const hash = await hashFinalEmail(input.currentFinal);
  if (hash !== approval.contentHash)
    reasons.push("Email content, recipients, attachments or quotation changed after approval.");
  if (input.currentThreadFingerprint !== approval.threadFingerprint)
    reasons.push("A new customer message arrived in this thread after approval.");
  if (input.currentFinal.from.trim().toLowerCase() !== input.sendingAccountAddress.trim().toLowerCase())
    reasons.push("Sending address does not match the connected account.");
  if (input.sendingAccountBusinessId !== input.draftBusinessId)
    reasons.push("Sending account belongs to a different business than the draft.");
  if (input.currentFinal.to.length === 0) reasons.push("No recipient.");
  return reasons;
}

/** Which material fields differ — used to explain to the owner why approval was invalidated. */
export function materialChanges(a: FinalEmail, b: FinalEmail): string[] {
  const changes: string[] = [];
  const eq = (x: string[], y: string[]) => JSON.stringify(normaliseAddresses(x)) === JSON.stringify(normaliseAddresses(y));
  if (a.from.toLowerCase() !== b.from.toLowerCase() || a.accountId !== b.accountId) changes.push("sending account");
  if (!eq(a.to, b.to)) changes.push("recipients");
  if (!eq(a.cc, b.cc)) changes.push("CC");
  if (!eq(a.bcc, b.bcc)) changes.push("BCC");
  if (a.subject.trim() !== b.subject.trim()) changes.push("subject");
  if (a.bodyText.trim() !== b.bodyText.trim()) changes.push("body");
  if (JSON.stringify(a.attachments.map((x) => x.sha256).sort()) !== JSON.stringify(b.attachments.map((x) => x.sha256).sort()))
    changes.push("attachments");
  if (a.quotationTotalPence !== b.quotationTotalPence) changes.push("quotation");
  if (JSON.stringify([...a.bookingCommitments].sort()) !== JSON.stringify([...b.bookingCommitments].sort()))
    changes.push("booking commitments");
  return changes;
}
