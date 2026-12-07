import type {
  Approval, AuditEvent, Business, Draft, DraftVersion, EmailAccount, EmailState, Id, InboundEmail, KnowledgeEntry,
  SendRecord, SystemSettings,
} from "../core/types.ts";
import type { PricingRule, Quote } from "../core/quotation.ts";
import type { OpenLoop } from "../core/followups.ts";
import type { FeedbackItem } from "../core/feedback.ts";
import type { LlmUsage } from "../ai/llm.ts";
import { assertTransition } from "../core/state-machine.ts";
import type { EmailFilter, Membership, NotificationRecord, OutboundMessage, Repository } from "./repository.ts";

const clone = <T>(x: T): T => structuredClone(x);

export interface MemoryState {
  settings: SystemSettings;
  businesses: Business[];
  knowledge: KnowledgeEntry[];
  pricingRules: PricingRule[];
  pricingHistory: PricingRule[];
  accounts: EmailAccount[];
  emails: InboundEmail[];
  outbound: OutboundMessage[];
  drafts: Draft[];
  versions: DraftVersion[];
  quotes: (Quote & { id: Id; emailId: Id; createdBy: Id | "system" })[];
  approvals: Approval[];
  sends: SendRecord[];
  memberships: Membership[];
  auditLog: AuditEvent[];
  usage: (LlmUsage & { at: string; emailId: Id | null; businessId: Id | null; purpose: string })[];
  notifications: NotificationRecord[];
  feedback: { id: Id; draftId: Id; businessId: Id; items: FeedbackItem[]; at: string }[];
  loops: OpenLoop[];
}

export function emptyState(): MemoryState {
  return {
    settings: { sendingMode: "sandbox", aiPaused: false, monthlyAiBudgetPence: 5000, approvalTtlMinutes: 60 * 24, historicalImportApproved: false },
    businesses: [], knowledge: [], pricingRules: [], pricingHistory: [], accounts: [], emails: [], outbound: [], drafts: [], versions: [],
    quotes: [], approvals: [], sends: [], memberships: [], auditLog: [], usage: [], notifications: [], feedback: [], loops: [],
  };
}

/** UUID v4 — valid for the Postgres uuid columns. The label argument is documentation only. */
export const newId = (_label?: string): string => crypto.randomUUID();

/** In-memory repository. Returns clones so callers can't mutate stored state by accident. */
export class MemoryRepository implements Repository {
  constructor(public state: MemoryState = emptyState(), private onChange?: (s: MemoryState) => void) {}
  private changed() {
    this.onChange?.(this.state);
  }

  async getSettings() { return clone(this.state.settings); }
  async updateSettings(patch: Partial<SystemSettings>, actor: Id) {
    this.state.settings = { ...this.state.settings, ...patch };
    await this.audit({ at: new Date().toISOString(), actor, businessId: null, entity: "settings", entityId: "system", action: "update", detail: patch as Record<string, unknown> });
    this.changed();
    return clone(this.state.settings);
  }

  async listBusinesses() { return clone(this.state.businesses); }
  async getBusiness(id: Id) { return clone(this.state.businesses.find((b) => b.id === id) ?? null); }
  async saveBusiness(b: Business, actor: Id) {
    const i = this.state.businesses.findIndex((x) => x.id === b.id);
    const before = i >= 0 ? this.state.businesses[i] : null;
    const next = { ...clone(b), updatedAt: new Date().toISOString() };
    if (i >= 0) this.state.businesses[i] = next; else this.state.businesses.push(next);
    await this.audit({ at: next.updatedAt, actor, businessId: b.id, entity: "business", entityId: b.id, action: before ? "update" : "create", detail: { before, after: next } as unknown as Record<string, unknown> });
    this.changed();
  }

  async listKnowledge(businessId: Id, approvedOnly = false) {
    return clone(this.state.knowledge.filter((k) => k.businessId === businessId && (!approvedOnly || k.approved)));
  }
  async saveKnowledge(entry: KnowledgeEntry, actor: Id) {
    const existing = this.state.knowledge.find((k) => k.id === entry.id);
    const next: KnowledgeEntry = { ...clone(entry), version: existing ? existing.version + 1 : 1, updatedAt: new Date().toISOString(), updatedBy: actor };
    this.state.knowledge = this.state.knowledge.filter((k) => k.id !== entry.id).concat(next);
    await this.audit({ at: next.updatedAt, actor, businessId: entry.businessId, entity: "knowledge", entityId: entry.id, action: existing ? "update" : "create", detail: { before: existing ?? null, version: next.version } as Record<string, unknown> });
    this.changed();
    return clone(next);
  }

  async listPricingRules(businessId: Id) { return clone(this.state.pricingRules.filter((r) => r.businessId === businessId)); }
  async savePricingRule(rule: PricingRule, actor: Id) {
    const existing = this.state.pricingRules.find((r) => r.id === rule.id);
    if (existing) this.state.pricingHistory.push(clone(existing));
    const next = { ...clone(rule), version: existing ? existing.version + 1 : 1 };
    this.state.pricingRules = this.state.pricingRules.filter((r) => r.id !== rule.id).concat(next);
    await this.audit({ at: new Date().toISOString(), actor, businessId: rule.businessId, entity: "pricing_rule", entityId: rule.id, action: existing ? "update" : "create", detail: { before: existing ?? null, after: next } as unknown as Record<string, unknown> });
    this.changed();
    return clone(next);
  }
  async pricingRuleHistory(ruleId: Id) { return clone(this.state.pricingHistory.filter((r) => r.id === ruleId)); }

  async listAccounts() { return clone(this.state.accounts); }
  async getAccount(id: Id) { return clone(this.state.accounts.find((a) => a.id === id) ?? null); }
  async updateAccount(id: Id, patch: Partial<EmailAccount>) {
    const a = this.state.accounts.find((x) => x.id === id);
    if (a) Object.assign(a, clone(patch));
    this.changed();
  }

  async insertInboundIfNew(email: InboundEmail) {
    const existing = this.state.emails.find((e) => e.accountId === email.accountId && e.providerMessageId === email.providerMessageId);
    if (existing) return { inserted: false, email: clone(existing) };
    this.state.emails.push(clone(email));
    this.changed();
    return { inserted: true, email: clone(email) };
  }
  async getEmail(id: Id) { return clone(this.state.emails.find((e) => e.id === id) ?? null); }
  async updateEmail(id: Id, patch: Partial<InboundEmail>) {
    if ("state" in patch) throw new Error("Use transition() to change state");
    const e = this.state.emails.find((x) => x.id === id);
    if (!e) throw new Error(`Email ${id} not found`);
    Object.assign(e, clone(patch));
    this.changed();
  }
  async transition(id: Id, to: EmailState, actor: Id | "system", note?: string) {
    const e = this.state.emails.find((x) => x.id === id);
    if (!e) throw new Error(`Email ${id} not found`);
    assertTransition(e.state, to);
    const from = e.state;
    e.state = to;
    e.stateChangedAt = new Date().toISOString();
    e.stateChangedBy = actor;
    await this.audit({ at: e.stateChangedAt, actor, businessId: e.businessId, entity: "email", entityId: id, action: `state:${from}->${to}`, detail: note ? { note } : undefined });
    this.changed();
    return clone(e);
  }
  async listEmails(f: EmailFilter = {}) {
    const s = f.search?.toLowerCase();
    return clone(
      this.state.emails
        .filter((e) => (!f.businessId || e.businessId === f.businessId) && (!f.accountId || e.accountId === f.accountId) && (!f.states || f.states.includes(e.state)) && (!f.priority || e.priority === f.priority) && (!f.category || e.categories.includes(f.category)) && (!f.since || e.receivedAt >= f.since) && (!f.until || e.receivedAt <= f.until) && (!s || `${e.subject} ${e.from.address} ${e.from.name ?? ""} ${e.summary ?? ""}`.toLowerCase().includes(s)))
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .slice(0, f.limit ?? 500),
    );
  }
  async inboundInThread(accountId: Id, threadId: string) {
    return clone(this.state.emails.filter((e) => e.accountId === accountId && e.providerThreadId === threadId).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)));
  }
  async outboundInThread(accountId: Id, threadId: string) {
    return clone(this.state.outbound.filter((o) => o.accountId === accountId && o.providerThreadId === threadId));
  }
  async recordOutbound(m: OutboundMessage) { this.state.outbound.push(clone(m)); this.changed(); }
  async countFromSenderSince(address: string, since: string) {
    return this.state.emails.filter((e) => e.from.address.toLowerCase() === address.toLowerCase() && e.receivedAt >= since).length;
  }

  async saveDraft(d: Draft, v: DraftVersion) {
    this.state.drafts = this.state.drafts.filter((x) => x.id !== d.id).concat(clone(d));
    this.state.versions.push(clone(v));
    this.changed();
  }
  async getDraft(id: Id) { return clone(this.state.drafts.find((d) => d.id === id) ?? null); }
  async getDraftForEmail(emailId: Id) {
    const ds = this.state.drafts.filter((d) => d.emailId === emailId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return clone(ds[0] ?? null);
  }
  async updateDraft(id: Id, patch: Partial<Draft>) {
    const d = this.state.drafts.find((x) => x.id === id);
    if (!d) throw new Error("Draft not found");
    Object.assign(d, clone(patch));
    this.changed();
  }
  async addDraftVersion(v: DraftVersion) {
    if (this.state.versions.some((x) => x.id === v.id)) throw new Error("Draft versions are immutable");
    this.state.versions.push(clone(v));
    this.changed();
  }
  async getDraftVersion(id: Id) { return clone(this.state.versions.find((v) => v.id === id) ?? null); }
  async listDraftVersions(draftId: Id) { return clone(this.state.versions.filter((v) => v.draftId === draftId).sort((a, b) => a.version - b.version)); }

  async saveQuote(q: Quote & { id: Id; emailId: Id; createdBy: Id | "system" }) { this.state.quotes.push(clone(q)); this.changed(); }
  async getQuote(id: Id) { return clone(this.state.quotes.find((q) => q.id === id) ?? null); }

  async createApproval(a: Approval) {
    if (this.state.approvals.some((x) => x.draftVersionId === a.draftVersionId && !x.revokedAt))
      throw new Error("This draft version already has an active approval");
    this.state.approvals.push(clone(a));
    this.changed();
  }
  async getApprovalForVersion(vid: Id) {
    const list = this.state.approvals.filter((a) => a.draftVersionId === vid).sort((a, b) => b.approvedAt.localeCompare(a.approvedAt));
    return clone(list.find((a) => !a.revokedAt) ?? list[0] ?? null);
  }
  async revokeApprovals(ids: Id[], at: string) {
    let n = 0;
    for (const a of this.state.approvals) if (ids.includes(a.draftVersionId) && !a.revokedAt) { a.revokedAt = at; n++; }
    this.changed();
    return n;
  }

  async claimSend(rec: SendRecord) {
    const existing = this.state.sends.find((s) => s.draftVersionId === rec.draftVersionId || s.idempotencyKey === rec.idempotencyKey);
    if (existing) return { claimed: false, record: clone(existing) };
    this.state.sends.push(clone(rec));
    this.changed();
    return { claimed: true, record: clone(rec) };
  }
  async updateSend(id: Id, patch: Partial<SendRecord>) {
    const s = this.state.sends.find((x) => x.id === id);
    if (!s) throw new Error("Send record not found");
    if (s.status === "confirmed" && patch.status && patch.status !== "confirmed") throw new Error("A confirmed send cannot be changed");
    Object.assign(s, clone(patch), { updatedAt: new Date().toISOString() });
    this.changed();
    return clone(s);
  }
  async getSendForVersion(vid: Id) { return clone(this.state.sends.find((s) => s.draftVersionId === vid) ?? null); }
  async listSends() { return clone(this.state.sends); }

  async memberships(userId: Id) { return clone(this.state.memberships.filter((m) => m.userId === userId)); }

  async audit(e: Omit<AuditEvent, "id">) { this.state.auditLog.push({ id: newId("audit"), ...clone(e) }); }
  async listAudit(limit = 200, businessId?: Id) {
    return clone(this.state.auditLog.filter((a) => !businessId || a.businessId === businessId).slice(-limit).reverse());
  }

  async recordUsage(u: LlmUsage & { at: string; emailId: Id | null; businessId: Id | null; purpose: string }) { this.state.usage.push(clone(u)); this.changed(); }
  async usageSince(since: string) {
    const xs = this.state.usage.filter((u) => u.at >= since);
    return { costUsdMicros: xs.reduce((s, u) => s + u.costUsdMicros, 0), calls: xs.length };
  }

  async addNotification(n: NotificationRecord) { this.state.notifications.push(clone(n)); this.changed(); }
  async listNotifications(limit = 100) { return clone(this.state.notifications.slice(-limit).reverse()); }
  async markNotificationsDelivered(ids: Id[], at: string) {
    for (const n of this.state.notifications) if (ids.includes(n.id)) n.deliveredAt = at;
    this.changed();
  }

  async addFeedback(f: { id: Id; draftId: Id; businessId: Id; items: FeedbackItem[]; at: string }) { this.state.feedback.push(clone(f)); this.changed(); }
  async listFeedback(businessId?: Id) { return clone(this.state.feedback.filter((f) => !businessId || f.businessId === businessId)); }

  async listOpenLoops() { return clone(this.state.loops); }
  async saveOpenLoop(l: OpenLoop) {
    this.state.loops = this.state.loops.filter((x) => x.threadKey !== l.threadKey).concat(clone(l));
    this.changed();
  }
}
