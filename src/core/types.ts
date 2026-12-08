// Shared domain types. Pure TypeScript: runs in the browser, Node (tests) and Deno (Supabase Edge Functions).

export type Id = string;
export type IsoDate = string;
/** Money is always held as integer pence to avoid floating-point drift. */
export type Pence = number;

export const EMAIL_STATES = [
  "received",
  "queued_for_analysis",
  "analysing",
  "classified",
  "draft_generated",
  "awaiting_approval",
  "owner_input_required",
  "editing",
  "approved",
  "queued_for_sending",
  "sending",
  "sent",
  "sent_sandbox",
  "sending_failed",
  "rejected",
  "snoozed",
  "no_reply_required",
  "closed",
] as const;
export type EmailState = (typeof EMAIL_STATES)[number];

export const PRIORITIES = ["critical", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const CATEGORIES = [
  "new_enquiry",
  "quotation_request",
  "quotation_follow_up",
  "booking_request",
  "booking_confirmation",
  "booking_amendment",
  "booking_cancellation",
  "emergency",
  "commercial",
  "residential",
  "complaint",
  "invoice_request",
  "outstanding_payment",
  "payment_confirmation",
  "supplier",
  "insurance",
  "legal",
  "regulatory",
  "customer_review",
  "data_protection_request",
  "payment_details_change",
  "general_admin",
  "marketing",
  "spam",
  "no_response_required",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const VERTICALS = [
  "waste_collection",
  "commercial_waste",
  "plumbing_heating",
  "electrical",
  "scrap_vehicle",
  "vehicle_recovery",
  "window_gutter_cleaning",
  "locksmith",
  "other",
] as const;
export type Vertical = (typeof VERTICALS)[number];

export const REVIEW_CATEGORIES = [
  "ready_for_approval",
  "minor_clarification",
  "owner_input_required",
  "high_risk",
  "insufficient_information",
] as const;
export type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];

export const CUSTOMER_TYPES = [
  "domestic",
  "commercial",
  "landlord",
  "letting_agent",
  "property_management",
  "supplier",
  "existing_customer",
  "complainant",
  "unknown",
] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

export type VatStatus = "registered" | "not_registered" | "unknown";

export interface BusinessProfile {
  tradingName: string;
  registeredName?: string;
  companyNumber?: string;
  /** Registered office address (limited companies). */
  registeredOffice?: string;
  vatNumber?: string;
  vatStatus: VatStatus;
  /** VAT rate in basis points (2000 = 20%). Only used when vatStatus is "registered". */
  vatRateBp?: number;
  email?: string;
  phone?: string;
  whatsapp?: string;
  website?: string;
  operatingHours?: string;
  serviceArea?: string;
  servicesOffered: string[];
  servicesNotOffered: string[];
  paymentTerms?: string;
  cancellationPolicy?: string;
  bookingPolicy?: string;
  accreditations: string[];
  /** e.g. waste carrier registration number — must be verified by the owner, never generated. */
  licences: string[];
  insurance?: string;
  customerServicePolicy?: string;
  writingStyle?: string;
  signature: string;
  escalationRules?: string;
  /** Verified Google review link for this business (owner-entered). Used only in review requests. */
  reviewLink?: string;
}

export interface Business {
  id: Id;
  slug: string;
  name: string;
  vertical: Vertical;
  /** Only owner-confirmed businesses are active; inactive businesses are never processed. */
  active: boolean;
  profile: BusinessProfile;
  /** Other identifiers that must never appear in another business's email (domains, phones, aliases). */
  identityMarkers: string[];
  updatedAt: IsoDate;
}

export interface KnowledgeEntry {
  id: Id;
  businessId: Id;
  kind: "faq" | "policy" | "service" | "template" | "note";
  title: string;
  body: string;
  version: number;
  approved: boolean;
  updatedAt: IsoDate;
  updatedBy: Id | null;
}

export type ProviderKind = "gmail" | "microsoft" | "imap";

/** Server details for an IMAP/SMTP mailbox (e.g. cPanel hosting). Not secret; the password lives in Vault. */
export interface MailServerSettings {
  imapHost: string;
  imapPort: number; // 993, implicit TLS
  smtpHost: string;
  smtpPort: number; // 465, implicit TLS
  username: string;
  /** Sent folder name, if not discovered automatically (cPanel/Dovecot usually "INBOX.Sent"). */
  sentFolder?: string;
  /** Extra folders to watch besides INBOX (e.g. "INBOX.do7" where a mail rule files enquiries). */
  watchFolders?: string[];
}

export interface EmailAccount {
  id: Id;
  businessId: Id;
  provider: ProviderKind;
  address: string;
  displayName: string;
  /** Account is only read when the owner has explicitly authorised it. */
  authorised: boolean;
  status: "connected" | "token_expired" | "disconnected" | "error";
  /** When monitoring began. Earlier mail is "historical" and needs separate owner approval. */
  connectedAt?: IsoDate;
  lastSyncAt?: IsoDate;
  watchExpiresAt?: IsoDate;
  /** Provider subscription id (Microsoft Graph) so renewals extend rather than duplicate. */
  watchId?: string;
  cursor?: string; // Gmail historyId, Graph delta link, or IMAP "uidvalidity:lastUid"
  /** IMAP/SMTP accounts only. */
  server?: MailServerSettings;
  /** Whether send permission has been granted (separately from reading). */
  sendEnabled?: boolean;
}

export interface AttachmentMeta {
  id: Id;
  filename: string;
  mimeType: string;
  size: number;
  sha256?: string;
  providerAttachmentId?: string;
  /** "clean" | "blocked" — blocked attachments are never opened or sent to the AI. */
  scanStatus: "pending" | "clean" | "blocked";
  scanReason?: string;
}

export interface InboundEmail {
  id: Id;
  accountId: Id;
  businessId: Id;
  providerMessageId: string;
  providerThreadId: string;
  rfcMessageId?: string;
  references?: string[];
  from: { name?: string; address: string };
  to: string[];
  cc: string[];
  replyTo?: string;
  subject: string;
  bodyText: string;
  receivedAt: IsoDate;
  headers: Record<string, string>;
  attachments: AttachmentMeta[];
  state: EmailState;
  priority: Priority;
  categories: Category[];
  summary?: string;
  customerType?: CustomerType;
  riskFlags: string[];
  snoozedUntil?: IsoDate;
  assignedTo?: Id | null;
  stateChangedAt: IsoDate;
  stateChangedBy: Id | "system";
}

export interface FinalEmail {
  accountId: Id;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  attachments: { filename: string; sha256: string; size: number }[];
  inReplyToProviderMessageId?: string;
  providerThreadId?: string;
  quotationTotalPence: Pence | null;
  bookingCommitments: string[];
}

export interface DraftVersion {
  id: Id;
  draftId: Id;
  version: number;
  author: "ai" | Id; // "ai" or the user id that edited it
  final: FinalEmail;
  contentHash: string;
  createdAt: IsoDate;
  /** Hard blocks stop approval until resolved (e.g. AI invented a price). */
  blocks: string[];
  warnings: string[];
}

export interface Draft {
  id: Id;
  emailId: Id;
  businessId: Id;
  currentVersionId: Id;
  reviewCategory: ReviewCategory;
  reviewChecklist: ReviewCheck[];
  uncertainties: string[];
  missingInformation: string[];
  suggestedNextSteps: string[];
  quotationId: Id | null;
  createdAt: IsoDate;
}

export interface ReviewCheck {
  key: string;
  label: string;
  ok: boolean;
  detail?: string;
}

export interface Approval {
  id: Id;
  draftVersionId: Id;
  contentHash: string;
  approvedBy: Id;
  approvedAt: IsoDate;
  expiresAt: IsoDate;
  revokedAt?: IsoDate;
  /** Hash of the inbound thread state at approval time — if a new customer message arrives, approval is stale. */
  threadFingerprint: string;
}

export type SendStatus = "claimed" | "submitted" | "confirmed" | "simulated" | "failed" | "unknown";

export interface SendRecord {
  id: Id;
  approvalId: Id;
  draftVersionId: Id;
  idempotencyKey: string;
  rfcMessageId: string;
  status: SendStatus;
  providerMessageId?: string;
  providerResponse?: string;
  attempts: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface AuditEvent {
  id: Id;
  at: IsoDate;
  actor: Id | "system" | "ai";
  businessId: Id | null;
  entity: string;
  entityId: Id;
  action: string;
  detail?: Record<string, unknown>;
}

export interface SystemSettings {
  /** "sandbox" never contacts a provider's send endpoint. "live" requires explicit owner authorisation. */
  sendingMode: "sandbox" | "live";
  liveSendingAuthorisedBy?: Id;
  liveSendingAuthorisedAt?: IsoDate;
  /** Owner-controlled kill switch: stops all AI processing (ingest still records emails). */
  aiPaused: boolean;
  monthlyAiBudgetPence: Pence;
  approvalTtlMinutes: number;
  historicalImportApproved: boolean;
}
