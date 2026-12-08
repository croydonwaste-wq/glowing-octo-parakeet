import { sha256Hex } from "../approval.ts";
import type { WaApproval, WaFinalMessage } from "./types.ts";

/** Canonical form of exactly what will be sent. Any change to recipient, number, text, template, attachments, price or booking changes the hash. */
export function canonicaliseWa(f: WaFinalMessage): string {
  return JSON.stringify({
    numberId: f.numberId,
    from: f.from.replace(/\D/g, ""),
    to: f.to.replace(/\D/g, ""),
    kind: f.kind,
    body: f.body.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trimEnd(),
    template: f.template ? { name: f.template.name, language: f.template.language, category: f.template.category, variables: f.template.variables.map((v) => v.trim()) } : null,
    attachments: [...f.attachments].map((a) => ({ filename: a.filename, sha256: a.sha256.toLowerCase(), size: a.size, mimeType: a.mimeType, ref: a.documentRef ?? null })).sort((a, b) => (a.sha256 + a.filename).localeCompare(b.sha256 + b.filename)),
    replyTo: f.replyToWamid ?? null,
    quotationTotalPence: f.quotationTotalPence,
    bookingCommitments: [...f.bookingCommitments].map((c) => c.trim()).sort(),
    actions: [...new Set(f.actions)].sort(),
  });
}

export const hashWaFinal = (f: WaFinalMessage) => sha256Hex(canonicaliseWa(f));

/** Fingerprint of the customer's side of the conversation: a new customer message makes earlier approvals stale. */
export const conversationFingerprint = (inboundIds: string[]) => sha256Hex([...inboundIds].sort().join("|"));

export interface WaApprovalCheck {
  approval: WaApproval | null | undefined;
  final: WaFinalMessage;
  currentFingerprint: string;
  now: Date;
}

export async function verifyWaApproval(c: WaApprovalCheck): Promise<string[]> {
  const r: string[] = [];
  const a = c.approval;
  if (!a) return ["No approval exists for this message version."];
  if (a.revokedAt) r.push("Approval was revoked.");
  if (new Date(a.expiresAt).getTime() <= c.now.getTime()) r.push("Approval has expired.");
  if ((await hashWaFinal(c.final)) !== a.contentHash) r.push("Message, recipient, number, attachments or price changed after approval.");
  if (a.conversationFingerprint !== c.currentFingerprint) r.push("The customer sent a new message after approval.");
  return r;
}
