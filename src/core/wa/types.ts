// WhatsApp channel domain types. Pure TypeScript: runs in the browser, Node (tests) and Deno (Edge Functions).
// Shares businesses, pricing rules, safety rules, validators and approvals hashing with the email channel.
import type { Category, Id, IsoDate, Pence, Priority, ReviewCategory, ReviewCheck } from "../types.ts";

/** Automation modes (brief, phase 5). Every business starts in mode 1. */
export type AutomationMode = 1 | 2 | 3;

/**
 * What a customer-facing message does. The AI proposes one; code re-derives it from the content
 * and the stricter of the two is used. Permission is granted per action in the permission register.
 */
export const WA_ACTIONS = [
  "greeting",
  "request_photos",
  "request_details", // postcode, address, registration, boiler details…
  "faq_answer",
  "service_information",
  "operating_hours",
  "payment_procedure",
  "safety_guidance", // owner-approved fixed text only
  "human_handover_ack", // "a member of the team will reply"
  "opt_out_confirmation",
  "fixed_price_quote", // mode 3 only, deterministic rule
  "unverified_quote",
  "bespoke_pricing",
  "discount",
  "commercial_terms",
  "booking_proposal",
  "booking_confirmation",
  "appointment_reminder",
  "appointment_cancellation",
  "quote_follow_up",
  "document_delivery",
  "review_request",
  "refund_or_compensation",
  "complaint_response",
  "legal_response",
  "payment_details",
  "technical_advice",
  "other",
] as const;
export type WaAction = (typeof WA_ACTIONS)[number];

export interface PermissionEntry {
  action: WaAction;
  /** Lowest mode in which this action may be sent without a person approving it. null = never automatic. */
  autoFromMode: AutomationMode | null;
  /** Owner has explicitly switched this action on for automatic sending (in addition to the mode). */
  enabled: boolean;
}

export interface WaAutomationSettings {
  businessId: Id;
  mode: AutomationMode;
  /** "Pause AI for this business": nothing is drafted or sent automatically; messages are only recorded. */
  paused: boolean;
  /** Set when the owner moves the business out of mode 1 — who and when (backend-checked). */
  modeAuthorisedBy?: Id;
  modeAuthorisedAt?: IsoDate;
  permissions: PermissionEntry[];
  /** Quiet period after the customer's last message before replying (seconds). */
  batchQuietSeconds: number;
  /** Never wait longer than this after the first message of a batch (seconds). */
  batchMaxWaitSeconds: number;
  /** Send the owner-approved safety text immediately when danger is detected (any mode). Off by default. */
  sendSafetyGuidanceImmediately: boolean;
  /** Text added the first time the automated assistant writes in a conversation. */
  disclosureText: string;
  /** Owner-approved safety texts keyed by safety guidance key. Empty = use the built-in verified wording after owner approval. */
  safetyTextsApproved: boolean;
  /** Maximum automatic messages per conversation per hour (loop protection). */
  maxAutoPerConversationPerHour: number;
  updatedAt: IsoDate;
}

/** A WhatsApp Business number connected through the official Cloud API. */
export interface WaNumber {
  id: Id;
  businessId: Id;
  /** Meta phone number id (Cloud API path parameter). Not secret. */
  phoneNumberId: string;
  /** WhatsApp Business Account id. */
  wabaId: string;
  displayPhone: string; // E.164 without +, e.g. 447700900123
  verifiedName?: string;
  /** Connected via coexistence: the owner keeps using the WhatsApp Business app on the same number. */
  coexistence: boolean;
  /** Owner has authorised the system to read this number's messages. */
  authorised: boolean;
  /** Owner has separately authorised sending from this number. */
  sendEnabled: boolean;
  status: "pending" | "connected" | "token_expired" | "restricted" | "disconnected" | "error";
  qualityRating?: "GREEN" | "YELLOW" | "RED" | "UNKNOWN";
  messagingLimitTier?: string;
  connectedAt?: IsoDate;
  lastWebhookAt?: IsoDate;
  lastError?: string;
}

export interface WaContact {
  id: Id;
  businessId: Id;
  /** Customer WhatsApp id (phone in international format, digits only). */
  waId: string;
  profileName?: string;
  /** Name the customer gave in conversation (never inferred). */
  name?: string;
  email?: string;
  /** Customer asked not to be contacted on WhatsApp. Blocks every business-initiated message. */
  optedOut: boolean;
  optedOutAt?: IsoDate;
  /** Explicit opt-in to marketing templates (separate from service messages). */
  marketingOptIn: boolean;
  marketingOptInAt?: IsoDate;
  /** Detected preferred language (BCP-47). Default en-GB. */
  language: string;
  /** AI paused for this customer across all conversations. */
  aiPaused: boolean;
  createdAt: IsoDate;
}

export const CONVERSATION_STAGES = [
  "new_enquiry",
  "awaiting_information",
  "qualified_lead",
  "quotation_prepared",
  "quotation_sent",
  "quotation_accepted",
  "booking_proposed",
  "booking_confirmed",
  "job_completed",
  "payment_received",
  "review_requested",
  "closed",
  "unsuccessful",
] as const;
export type ConversationStage = (typeof CONVERSATION_STAGES)[number];

/** Who is driving the conversation right now. */
export type ControlMode = "ai" | "draft_only" | "manual";

export interface WaConversation {
  id: Id;
  businessId: Id;
  numberId: Id;
  contactId: Id;
  stage: ConversationStage;
  tags: string[];
  priority: Priority;
  control: ControlMode;
  /** Person who took over (manual / draft_only), if any. */
  takenOverBy?: Id | "business_app";
  takenOverAt?: IsoDate;
  assignedTo?: Id | null;
  summary?: string;
  /** Facts collected so far (postcode, registration, boiler make…). Values only ever come from the customer or the owner. */
  facts: Record<string, string>;
  /** Photographs received (count) — used to avoid asking again. */
  photoCount: number;
  openComplaint: boolean;
  /** Last inbound message from the customer — opens the 24-hour customer service window. */
  lastInboundAt?: IsoDate;
  lastOutboundAt?: IsoDate;
  /** Automated assistant has introduced itself in this conversation. */
  disclosed: boolean;
  /** Job completed — confirmed by the owner (or a verified integration). Required for review requests. */
  jobCompletedAt?: IsoDate;
  jobCompletedSource?: "owner" | "integration";
  reviewRequestedAt?: IsoDate;
  /** Owner-confirmed appointment (only source of booking facts the AI may repeat). */
  confirmedBooking?: { reference: string; window: string; confirmedBy: Id; confirmedAt: IsoDate; cancelled?: boolean };
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export type WaMessageType =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "sticker"
  | "location"
  | "contacts"
  | "interactive"
  | "button"
  | "reaction"
  | "unsupported"
  | "template"
  | "system";

export interface WaMedia {
  /** Meta media id (download via Graph API). */
  mediaId: string;
  mimeType: string;
  sha256?: string;
  filename?: string;
  caption?: string;
  size?: number;
  voice?: boolean;
  scanStatus: "pending" | "clean" | "blocked";
  scanReason?: string;
  /** Voice note transcription (never stored as a permanent recording unless the owner keeps it). */
  transcript?: { text: string; confidence: number | null; uncertain: string[]; provider: string; at: IsoDate } | null;
  /** AI description of a photograph (internal only). */
  observation?: string;
}

export type OutboundStatus = "simulated" | "accepted" | "sent" | "delivered" | "read" | "failed" | "unknown";

export interface WaMessage {
  id: Id;
  businessId: Id;
  conversationId: Id;
  numberId: Id;
  direction: "inbound" | "outbound";
  /** "customer", "ai" (automatic), a user id (approved/owner), or "business_app" (sent by hand from the WhatsApp Business app). */
  author: "customer" | "ai" | "business_app" | Id;
  /** Meta message id (wamid…). Unique per number. Null for sandbox. */
  wamid: string | null;
  type: WaMessageType;
  text: string;
  media?: WaMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: { name: string; phones: string[] }[];
  /** Interactive / button reply payload. */
  reply?: { id: string; title: string };
  /** The wamid this message quotes (customer swiped to reply). */
  contextWamid?: string;
  /** Provider timestamp (customer's send time). */
  at: IsoDate;
  receivedAt: IsoDate;
  status?: OutboundStatus;
  statusAt?: IsoDate;
  error?: string;
  turnId?: Id | null;
  /** Outbound: what kind of message (free-form text, approved template…). */
  templateName?: string;
}

/**
 * A "turn" is one batch of consecutive customer messages and the reply to it — the unit that moves
 * through the processing state machine (brief, phase 49).
 */
export const TURN_STATES = [
  "received",
  "awaiting_more_messages",
  "queued",
  "analysing",
  "classified",
  "response_generated",
  "compliance_checked",
  "awaiting_approval",
  "approved",
  "automatically_authorised",
  "queued_for_sending",
  "sending",
  "sent",
  "sent_sandbox",
  "failed",
  "human_takeover",
  "automation_paused",
  "no_reply_required",
  "superseded",
  "closed",
] as const;
export type TurnState = (typeof TURN_STATES)[number];

export interface WaTurn {
  id: Id;
  businessId: Id;
  conversationId: Id;
  /** "reply": answers a batch of customer messages. "system": business-initiated (follow-up, reminder, safety text, owner message). */
  kind: "reply" | "system";
  state: TurnState;
  /** Inbound message ids in this batch, oldest first. */
  messageIds: Id[];
  firstMessageAt: IsoDate;
  lastMessageAt: IsoDate;
  /** Do not process before this time unless urgent. */
  readyAt: IsoDate;
  urgent: boolean;
  /** Processing lease — stops two workers handling the same batch. */
  leaseUntil?: IsoDate;
  leaseOwner?: string;
  categories: Category[];
  riskFlags: string[];
  priority: Priority;
  summary?: string;
  stateChangedAt: IsoDate;
  stateChangedBy: Id | "system";
  note?: string;
}

/** What will actually be sent. Every field is covered by the approval hash. */
export interface WaFinalMessage {
  numberId: Id;
  /** Sending number (E.164 digits) — must match numberId's number. */
  from: string;
  /** Customer WhatsApp id. */
  to: string;
  kind: "text" | "template";
  body: string;
  template?: { name: string; language: string; category: TemplateCategory; variables: string[] };
  /** Documents/media to attach (sha256 of stored bytes). */
  attachments: { filename: string; sha256: string; size: number; mimeType: string; documentRef?: string }[];
  /** Quotes the customer's message (wamid) when replying to a specific message. */
  replyToWamid?: string;
  quotationTotalPence: Pence | null;
  bookingCommitments: string[];
  /** Actions this message performs (code-derived ∪ AI-declared). */
  actions: WaAction[];
}

export interface WaDraftVersion {
  id: Id;
  draftId: Id;
  version: number;
  author: "ai" | "system" | Id;
  final: WaFinalMessage;
  contentHash: string;
  createdAt: IsoDate;
  blocks: string[];
  warnings: string[];
}

export interface WaDraft {
  id: Id;
  turnId: Id;
  conversationId: Id;
  businessId: Id;
  currentVersionId: Id;
  reviewCategory: ReviewCategory;
  reviewChecklist: ReviewCheck[];
  uncertainties: string[];
  missingInformation: string[];
  suggestedNextSteps: string[];
  quotationId: Id | null;
  /** Photograph assessment and pricing reasoning shown to the owner, never sent. */
  internalNotes: string[];
  /** Why a person must approve (empty when automatic sending was authorised). */
  approvalReasons: string[];
  createdAt: IsoDate;
}

/**
 * Permission to send one exact draft version. Either a person approved it, or the permission engine
 * authorised it automatically (approvedBy = "automation", with the rule that allowed it).
 */
export interface WaApproval {
  id: Id;
  draftVersionId: Id;
  contentHash: string;
  approvedBy: Id | "automation";
  automationBasis?: { mode: AutomationMode; actions: WaAction[]; settingsAt: IsoDate };
  approvedAt: IsoDate;
  expiresAt: IsoDate;
  revokedAt?: IsoDate;
  /** Hash of the customer's inbound message ids in the conversation at approval time. */
  conversationFingerprint: string;
}

export interface WaSendRecord {
  id: Id;
  approvalId: Id;
  draftVersionId: Id;
  idempotencyKey: string;
  status: "claimed" | "submitted" | "accepted" | "simulated" | "failed" | "unknown";
  wamid?: string;
  providerResponse?: string;
  attempts: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export type TemplateCategory = "MARKETING" | "UTILITY" | "AUTHENTICATION";
export type TemplateStatus = "DRAFT" | "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";

export const TEMPLATE_PURPOSES = [
  "quote_follow_up",
  "appointment_confirmation",
  "appointment_reminder",
  "collection_reminder",
  "engineer_visit_reminder",
  "job_completion",
  "payment_reminder",
  "documentation_notification",
  "review_request",
  "commercial_follow_up",
  "info_request_follow_up",
  "seasonal_promotion",
] as const;
export type TemplatePurpose = (typeof TEMPLATE_PURPOSES)[number];

export interface WaTemplate {
  id: Id;
  businessId: Id;
  /** Meta template name (lower_snake_case). */
  name: string;
  purpose: TemplatePurpose;
  /** Category as assigned by Meta after review (may differ from what was requested). */
  category: TemplateCategory;
  language: string; // en_GB
  body: string; // with {{1}}, {{2}} placeholders
  variables: string[]; // human labels for {{1}}…
  /** Status as reported by Meta. Only APPROVED templates can be sent. */
  metaStatus: TemplateStatus;
  metaTemplateId?: string;
  /** Owner has approved using this template for automation (in addition to Meta approval). */
  ownerApproved: boolean;
  active: boolean;
  usageConditions?: string;
  updatedAt: IsoDate;
}

/** Scope of an owner pause. */
export type PauseScope = "conversation" | "customer" | "business" | "all";

export interface WaFollowUp {
  id: Id;
  conversationId: Id;
  businessId: Id;
  trigger: "quote_sent" | "info_requested" | "booking_proposed" | "commercial_proposal_sent" | "appointment_reminder" | "review_request" | "payment_reminder";
  dueAt: IsoDate;
  sequence: number;
  status: "scheduled" | "drafted" | "cancelled" | "done";
  cancelReason?: string;
  createdAt: IsoDate;
}

export interface WaSettings {
  /** WhatsApp sending: "sandbox" never calls Meta's send endpoint. */
  sendingMode: "sandbox" | "live";
  liveAuthorisedBy?: Id;
  liveAuthorisedAt?: IsoDate;
  /** Emergency kill switch for all WhatsApp automation (AI drafting and automatic sending). */
  killSwitch: boolean;
  killSwitchBy?: Id;
  killSwitchAt?: IsoDate;
  /** Allow the AI to look at customer photographs. */
  analysePhotos: boolean;
  /** Allow voice notes to be sent to the transcription service. */
  transcribeVoiceNotes: boolean;
  approvalTtlMinutes: number;
}
