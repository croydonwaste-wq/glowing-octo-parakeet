import type {
  Approval, AuditEvent, Business, Draft, DraftVersion, EmailAccount, EmailState, Id, InboundEmail, KnowledgeEntry,
  SendRecord, SystemSettings, Priority, Category,
} from "../core/types.ts";
import type { PricingRule, Quote } from "../core/quotation.ts";
import type { OpenLoop } from "../core/followups.ts";
import type { FeedbackItem } from "../core/feedback.ts";
import type { LlmUsage } from "../ai/llm.ts";

export type Role = "owner" | "approver" | "viewer";

export interface Membership {
  userId: Id;
  businessId: Id | "*";
  role: Role;
}

export interface NotificationRecord {
  id: Id;
  at: string;
  businessId: Id | null;
  emailId: Id | null;
  level: "immediate" | "digest";
  title: string;
  /** Contains no customer personal data: safe for push/Telegram. */
  safeText: string;
  channel: string;
  deliveredAt?: string;
  error?: string;
}

export interface EmailFilter {
  businessId?: Id;
  accountId?: Id;
  states?: EmailState[];
  priority?: Priority;
  category?: Category;
  search?: string;
  since?: string;
  until?: string;
  limit?: number;
}

export interface OutboundMessage {
  id: Id;
  accountId: Id;
  providerThreadId: string;
  providerMessageId: string | null;
  sentAt: string;
  bodyText: string;
  draftVersionId: Id | null;
  simulated: boolean;
}

/**
 * Storage port. MemoryRepository is the reference implementation (tests + browser sandbox);
 * SupabaseRepository maps it onto the Postgres schema, where RLS and triggers re-enforce
 * the critical invariants independently of this code.
 */
export interface Repository {
  getSettings(): Promise<SystemSettings>;
  updateSettings(patch: Partial<SystemSettings>, actor: Id): Promise<SystemSettings>;

  listBusinesses(): Promise<Business[]>;
  getBusiness(id: Id): Promise<Business | null>;
  saveBusiness(b: Business, actor: Id): Promise<void>;

  listKnowledge(businessId: Id, approvedOnly?: boolean): Promise<KnowledgeEntry[]>;
  saveKnowledge(entry: KnowledgeEntry, actor: Id): Promise<KnowledgeEntry>;

  listPricingRules(businessId: Id): Promise<PricingRule[]>;
  savePricingRule(rule: PricingRule, actor: Id): Promise<PricingRule>;
  pricingRuleHistory(ruleId: Id): Promise<PricingRule[]>;

  listAccounts(): Promise<EmailAccount[]>;
  getAccount(id: Id): Promise<EmailAccount | null>;
  updateAccount(id: Id, patch: Partial<EmailAccount>): Promise<void>;

  /** Insert unless (accountId, providerMessageId) already exists. */
  insertInboundIfNew(email: InboundEmail): Promise<{ inserted: boolean; email: InboundEmail }>;
  getEmail(id: Id): Promise<InboundEmail | null>;
  updateEmail(id: Id, patch: Partial<InboundEmail>): Promise<void>;
  /** Enforces the state machine and records who/when. */
  transition(id: Id, to: EmailState, actor: Id | "system", note?: string): Promise<InboundEmail>;
  listEmails(filter?: EmailFilter): Promise<InboundEmail[]>;
  inboundInThread(accountId: Id, providerThreadId: string): Promise<InboundEmail[]>;
  outboundInThread(accountId: Id, providerThreadId: string): Promise<OutboundMessage[]>;
  recordOutbound(m: OutboundMessage): Promise<void>;
  countFromSenderSince(address: string, sinceIso: string): Promise<number>;

  saveDraft(draft: Draft, version: DraftVersion): Promise<void>;
  getDraft(id: Id): Promise<Draft | null>;
  getDraftForEmail(emailId: Id): Promise<Draft | null>;
  updateDraft(id: Id, patch: Partial<Draft>): Promise<void>;
  addDraftVersion(v: DraftVersion): Promise<void>;
  getDraftVersion(id: Id): Promise<DraftVersion | null>;
  listDraftVersions(draftId: Id): Promise<DraftVersion[]>;

  saveQuote(q: Quote & { id: Id; emailId: Id; createdBy: Id | "system" }): Promise<void>;
  getQuote(id: Id): Promise<(Quote & { id: Id; emailId: Id; createdBy: Id | "system" }) | null>;

  createApproval(a: Approval): Promise<void>;
  getApprovalForVersion(draftVersionId: Id): Promise<Approval | null>;
  revokeApprovals(draftVersionIds: Id[], at: string): Promise<number>;

  /** Atomic claim: returns existing record if this version already has one. */
  claimSend(rec: SendRecord): Promise<{ claimed: boolean; record: SendRecord }>;
  updateSend(id: Id, patch: Partial<SendRecord>): Promise<SendRecord>;
  getSendForVersion(draftVersionId: Id): Promise<SendRecord | null>;
  listSends(): Promise<SendRecord[]>;

  memberships(userId: Id): Promise<Membership[]>;

  audit(e: Omit<AuditEvent, "id">): Promise<void>;
  listAudit(limit?: number, businessId?: Id): Promise<AuditEvent[]>;

  recordUsage(u: LlmUsage & { at: string; emailId: Id | null; businessId: Id | null; purpose: string }): Promise<void>;
  usageSince(sinceIso: string): Promise<{ costUsdMicros: number; calls: number }>;

  addNotification(n: NotificationRecord): Promise<void>;
  listNotifications(limit?: number): Promise<NotificationRecord[]>;
  markNotificationsDelivered(ids: Id[], at: string): Promise<void>;

  addFeedback(f: { id: Id; draftId: Id; businessId: Id; items: FeedbackItem[]; at: string }): Promise<void>;
  listFeedback(businessId?: Id): Promise<{ id: Id; draftId: Id; businessId: Id; items: FeedbackItem[]; at: string }[]>;

  listOpenLoops(): Promise<OpenLoop[]>;
  saveOpenLoop(l: OpenLoop): Promise<void>;
}

export async function canAct(repo: Repository, userId: Id, businessId: Id, need: Role): Promise<boolean> {
  const rank: Record<Role, number> = { viewer: 0, approver: 1, owner: 2 };
  const ms = await repo.memberships(userId);
  return ms.some((m) => (m.businessId === "*" || m.businessId === businessId) && rank[m.role] >= rank[need]);
}
