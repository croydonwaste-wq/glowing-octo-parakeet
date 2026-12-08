import type { Id } from "../types.ts";

/**
 * Document delivery checks (brief, phase 21). Documents (waste transfer notes, invoices, gas safety
 * certificates…) come only from a verified store — e.g. WasteWise Pro's issued WTN PDFs or Xero —
 * and are never generated here. Before a document is attached, every check must pass.
 */
export interface StoredDocument {
  ref: string; // e.g. WTN-CW-2026-000123
  kind: "waste_transfer_note" | "invoice" | "quotation" | "gas_safety_certificate" | "booking_confirmation" | "commercial_proposal" | "photo" | "other";
  businessId: Id;
  jobReference: string;
  /** Customer identity the document was issued to. */
  customerPhone?: string;
  customerEmail?: string;
  filename: string;
  mimeType: string;
  sha256: string;
  size: number;
  issued: boolean; // final/issued, not a draft
  /** Owner has allowed this kind of document to be shared over WhatsApp. */
  shareableOnWhatsApp: boolean;
  source: "wastewise" | "xero" | "upload" | "other";
}

export interface DocumentCheckInput {
  doc: StoredDocument;
  businessId: Id;
  customerWaId: string;
  jobReference: string;
  /** Customer has been verified as the recipient (phone matches the job record, or owner confirmed). */
  recipientVerifiedBy?: "phone_match" | "owner";
}

export function verifyDocumentSend(i: DocumentCheckInput): string[] {
  const r: string[] = [];
  const digits = (s?: string) => (s ?? "").replace(/\D/g, "").replace(/^0/, "44");
  if (i.doc.businessId !== i.businessId) r.push("Document belongs to another business.");
  if (i.doc.jobReference !== i.jobReference) r.push("Document is for a different job.");
  if (!i.doc.issued) r.push("Document is not issued (draft documents are never sent).");
  if (!i.doc.shareableOnWhatsApp) r.push("This document type is not approved for WhatsApp.");
  if (!i.doc.sha256 || !/^[0-9a-f]{64}$/i.test(i.doc.sha256)) r.push("Document has no integrity hash.");
  const phoneMatch = i.doc.customerPhone ? digits(i.doc.customerPhone) === digits(i.customerWaId) : false;
  if (!phoneMatch && i.recipientVerifiedBy !== "owner") r.push("Recipient's WhatsApp number does not match the customer on the job — owner must confirm.");
  if (/\.(exe|js|bat|cmd|scr|docm|xlsm|html?)$/i.test(i.doc.filename)) r.push("File type not allowed.");
  return r;
}
