import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  Approval, AuditEvent, Business, Draft, DraftVersion, EmailAccount, EmailState, Id, InboundEmail, KnowledgeEntry, SendRecord, SystemSettings,
} from "../core/types.ts";
import type { PricingRule, Quote } from "../core/quotation.ts";
import type { OpenLoop } from "../core/followups.ts";
import type { FeedbackItem } from "../core/feedback.ts";
import type { LlmUsage } from "../ai/llm.ts";
import { assertTransition } from "../core/state-machine.ts";
import type { EmailFilter, Membership, NotificationRecord, OutboundMessage, Repository } from "./repository.ts";

/**
 * Repository backed by Supabase Postgres, used by Edge Functions with the service-role key.
 * The database independently enforces the state machine, approval/send invariants and immutability.
 */
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function must<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

const toEmail = (r: Row): InboundEmail => ({
  id: r.id, accountId: r.account_id, businessId: r.business_id, providerMessageId: r.provider_message_id, providerThreadId: r.provider_thread_id,
  rfcMessageId: r.rfc_message_id ?? undefined, references: r.references ?? [], from: { name: r.from_name ?? undefined, address: r.from_address },
  to: r.to_addresses ?? [], cc: r.cc_addresses ?? [], replyTo: r.reply_to ?? undefined, subject: r.subject, bodyText: r.body_text, receivedAt: r.received_at,
  headers: r.headers ?? {}, attachments: (r.attachments ?? []).map((a: Row) => ({ id: a.id, filename: a.filename, mimeType: a.mime_type, size: a.size, sha256: a.sha256 ?? undefined, providerAttachmentId: a.provider_attachment_id ?? undefined, scanStatus: a.scan_status, scanReason: a.scan_reason ?? undefined })),
  state: r.state, priority: r.priority, categories: r.categories ?? [], summary: r.summary ?? undefined, customerType: r.customer_type ?? undefined, riskFlags: r.risk_flags ?? [],
  snoozedUntil: r.snoozed_until ?? undefined, assignedTo: r.assigned_to, stateChangedAt: r.state_changed_at, stateChangedBy: r.state_changed_by,
});

const toBusiness = (r: Row): Business => ({ id: r.id, slug: r.slug, name: r.name, vertical: r.vertical, active: r.active, profile: r.profile, identityMarkers: r.identity_markers ?? [], updatedAt: r.updated_at });
const toAccount = (r: Row): EmailAccount => ({ id: r.id, businessId: r.business_id, provider: r.provider, address: r.address, displayName: r.display_name, authorised: r.authorised, status: r.status, connectedAt: r.connected_at ?? undefined, lastSyncAt: r.last_sync_at ?? undefined, watchExpiresAt: r.watch_expires_at ?? undefined, watchId: r.watch_id ?? undefined, cursor: r.cursor ?? undefined, server: r.server ?? undefined, sendEnabled: r.send_enabled ?? false });
const toVersion = (r: Row): DraftVersion => ({ id: r.id, draftId: r.draft_id, version: r.version, author: r.author, final: r.final, contentHash: r.content_hash, createdAt: r.created_at, blocks: r.blocks ?? [], warnings: r.warnings ?? [] });
const toDraft = (r: Row): Draft => ({ id: r.id, emailId: r.email_id, businessId: r.business_id, currentVersionId: r.current_version_id, reviewCategory: r.review_category, reviewChecklist: r.review_checklist ?? [], uncertainties: r.uncertainties ?? [], missingInformation: r.missing_information ?? [], suggestedNextSteps: r.suggested_next_steps ?? [], quotationId: r.quotation_id, createdAt: r.created_at });
const toApproval = (r: Row): Approval => ({ id: r.id, draftVersionId: r.draft_version_id, contentHash: r.content_hash, approvedBy: r.approved_by, approvedAt: r.approved_at, expiresAt: r.expires_at, revokedAt: r.revoked_at ?? undefined, threadFingerprint: r.thread_fingerprint });
const toSend = (r: Row): SendRecord => ({ id: r.id, approvalId: r.approval_id, draftVersionId: r.draft_version_id, idempotencyKey: r.idempotency_key, rfcMessageId: r.rfc_message_id, status: r.status, providerMessageId: r.provider_message_id ?? undefined, providerResponse: r.provider_response ?? undefined, attempts: r.attempts, createdAt: r.created_at, updatedAt: r.updated_at });
const toRule = (r: Row): PricingRule => ({ id: r.id, businessId: r.business_id, serviceKey: r.service_key, label: r.label, kind: r.kind, version: r.version, active: r.active, approved: r.approved, vatTreatment: r.vat_treatment, amountPence: r.amount_pence ?? undefined, bands: r.bands ?? undefined, unitName: r.unit_name ?? undefined, minUnits: r.min_units ?? undefined, hourlyRatePence: r.hourly_rate_pence ?? undefined, minHours: r.min_hours ?? undefined, key: r.key ?? undefined, minimumChargePence: r.minimum_charge_pence ?? undefined, internalNote: r.internal_note ?? undefined });
const toLoop = (r: Row): OpenLoop => ({ threadKey: r.thread_key, businessId: r.business_id, trigger: r.trigger, sentAt: r.sent_at, followUpsSent: r.follow_ups_sent, lastFollowUpAt: r.last_follow_up_at ?? undefined, knownInboundIds: r.known_inbound_ids ?? [], customerRepliedAfter: r.customer_replied_after, closed: r.closed, bookingConfirmed: r.booking_confirmed, invoicePaid: r.invoice_paid, customerDeclined: r.customer_declined, doNotContact: r.do_not_contact });

const EMAIL_SELECT = "*, attachments(*)";

export class SupabaseRepository implements Repository {
  constructor(private db: SupabaseClient) {}

  async getSettings(): Promise<SystemSettings> {
    const r = must(await this.db.from("app_settings").select("*").eq("id", 1).single()) as Row;
    return { sendingMode: r.sending_mode, liveSendingAuthorisedBy: r.live_sending_authorised_by ?? undefined, liveSendingAuthorisedAt: r.live_sending_authorised_at ?? undefined, aiPaused: r.ai_paused, monthlyAiBudgetPence: r.monthly_ai_budget_pence, approvalTtlMinutes: r.approval_ttl_minutes, historicalImportApproved: r.historical_import_approved };
  }
  async updateSettings(patch: Partial<SystemSettings>, _actor: Id) {
    const row: Row = {};
    if (patch.aiPaused !== undefined) row.ai_paused = patch.aiPaused;
    if (patch.monthlyAiBudgetPence !== undefined) row.monthly_ai_budget_pence = patch.monthlyAiBudgetPence;
    if (patch.approvalTtlMinutes !== undefined) row.approval_ttl_minutes = patch.approvalTtlMinutes;
    if (patch.historicalImportApproved !== undefined) row.historical_import_approved = patch.historicalImportApproved;
    if (patch.sendingMode === "sandbox") row.sending_mode = "sandbox"; // going live only via authorise_live_sending()
    must(await this.db.from("app_settings").update(row).eq("id", 1));
    return this.getSettings();
  }

  async listBusinesses() { return (must(await this.db.from("businesses").select("*").order("name")) as Row[]).map(toBusiness); }
  async getBusiness(id: Id) { const r = must(await this.db.from("businesses").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? toBusiness(r) : null; }
  async saveBusiness(b: Business, actor: Id) {
    must(await this.db.from("businesses").upsert({ id: b.id, slug: b.slug, name: b.name, vertical: b.vertical, active: b.active, profile: b.profile, identity_markers: b.identityMarkers, updated_by: actor }));
  }

  async listKnowledge(businessId: Id, approvedOnly = false) {
    let q = this.db.from("knowledge_entries").select("*").eq("business_id", businessId);
    if (approvedOnly) q = q.eq("approved", true);
    return (must(await q) as Row[]).map((r) => ({ id: r.id, businessId: r.business_id, kind: r.kind, title: r.title, body: r.body, version: r.version, approved: r.approved, updatedAt: r.updated_at, updatedBy: r.updated_by }) as KnowledgeEntry);
  }
  async saveKnowledge(e: KnowledgeEntry, actor: Id) {
    const r = must(await this.db.from("knowledge_entries").upsert({ id: e.id, business_id: e.businessId, kind: e.kind, title: e.title, body: e.body, approved: e.approved, updated_by: actor }).select().single()) as Row;
    return { ...e, version: r.version, updatedAt: r.updated_at };
  }

  async listPricingRules(businessId: Id) { return (must(await this.db.from("pricing_rules").select("*").eq("business_id", businessId)) as Row[]).map(toRule); }
  async savePricingRule(rule: PricingRule, actor: Id) {
    const r = must(await this.db.from("pricing_rules").upsert({ id: rule.id, business_id: rule.businessId, service_key: rule.serviceKey, label: rule.label, kind: rule.kind, vat_treatment: rule.vatTreatment, amount_pence: rule.amountPence ?? null, bands: rule.bands ?? null, unit_name: rule.unitName ?? null, min_units: rule.minUnits ?? null, hourly_rate_pence: rule.hourlyRatePence ?? null, min_hours: rule.minHours ?? null, key: rule.key ?? null, minimum_charge_pence: rule.minimumChargePence ?? null, internal_note: rule.internalNote ?? null, active: rule.active, approved: rule.approved, approved_by: rule.approved ? actor : null, approved_at: rule.approved ? new Date().toISOString() : null, updated_by: actor }).select().single()) as Row;
    return toRule(r);
  }
  async pricingRuleHistory(ruleId: Id) { return (must(await this.db.from("pricing_rule_versions").select("snapshot").eq("rule_id", ruleId).order("version")) as Row[]).map((r) => toRule(r.snapshot)); }

  async listAccounts() { return (must(await this.db.from("email_accounts").select("*")) as Row[]).map(toAccount); }
  async getAccount(id: Id) { const r = must(await this.db.from("email_accounts").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? toAccount(r) : null; }
  async updateAccount(id: Id, p: Partial<EmailAccount>) {
    const row: Row = {};
    if (p.status) row.status = p.status;
    if (p.cursor !== undefined) row.cursor = p.cursor;
    if (p.lastSyncAt) row.last_sync_at = p.lastSyncAt;
    if (p.watchExpiresAt) row.watch_expires_at = p.watchExpiresAt;
    if (p.authorised !== undefined) row.authorised = p.authorised;
    if (p.connectedAt) row.connected_at = p.connectedAt;
    if (p.watchId) row.watch_id = p.watchId;
    if (p.server) row.server = p.server;
    if (p.sendEnabled !== undefined) row.send_enabled = p.sendEnabled;
    must(await this.db.from("email_accounts").update(row).eq("id", id));
  }

  async insertInboundIfNew(e: InboundEmail) {
    const { data, error } = await this.db.from("email_messages").insert({
      id: e.id, account_id: e.accountId, business_id: e.businessId, provider_message_id: e.providerMessageId, provider_thread_id: e.providerThreadId, rfc_message_id: e.rfcMessageId ?? null,
      references: e.references ?? [], from_address: e.from.address, from_name: e.from.name ?? null, to_addresses: e.to, cc_addresses: e.cc, reply_to: e.replyTo ?? null,
      subject: e.subject, body_text: e.bodyText, headers: e.headers, received_at: e.receivedAt, priority: e.priority, categories: e.categories, risk_flags: e.riskFlags,
    }).select("id").single();
    if (error) {
      if (error.code === "23505") {
        const existing = must(await this.db.from("email_messages").select(EMAIL_SELECT).eq("account_id", e.accountId).eq("provider_message_id", e.providerMessageId).single()) as Row;
        return { inserted: false, email: toEmail(existing) };
      }
      throw new Error(error.message);
    }
    const id = (data as Row).id as string;
    if (e.attachments.length) must(await this.db.from("attachments").insert(e.attachments.map((a) => ({ email_id: id, filename: a.filename, mime_type: a.mimeType, size: a.size, provider_attachment_id: a.providerAttachmentId ?? null, scan_status: a.scanStatus, scan_reason: a.scanReason ?? null }))));
    return { inserted: true, email: (await this.getEmail(id))! };
  }
  async getEmail(id: Id) { const r = must(await this.db.from("email_messages").select(EMAIL_SELECT).eq("id", id).maybeSingle()) as Row | null; return r ? toEmail(r) : null; }
  async updateEmail(id: Id, p: Partial<InboundEmail>) {
    if ("state" in p) throw new Error("Use transition() to change state");
    const row: Row = {};
    if (p.categories) row.categories = p.categories;
    if (p.priority) row.priority = p.priority;
    if (p.summary !== undefined) row.summary = p.summary;
    if (p.customerType) row.customer_type = p.customerType;
    if (p.riskFlags) row.risk_flags = p.riskFlags;
    if (p.snoozedUntil !== undefined) row.snoozed_until = p.snoozedUntil;
    if (p.assignedTo !== undefined) row.assigned_to = p.assignedTo;
    must(await this.db.from("email_messages").update(row).eq("id", id));
  }
  async transition(id: Id, to: EmailState, actor: Id | "system", note?: string) {
    const cur = await this.getEmail(id);
    if (!cur) throw new Error("Email not found");
    assertTransition(cur.state, to);
    // Optimistic concurrency: only move from the state we read.
    const r = must(await this.db.from("email_messages").update({ state: to, state_changed_by: actor }).eq("id", id).eq("state", cur.state).select("id")) as Row[];
    if (!r.length) throw new Error(`Email ${id} changed state concurrently`);
    if (note) await this.audit({ at: new Date().toISOString(), actor, businessId: cur.businessId, entity: "email", entityId: id, action: "note", detail: { note } });
    return (await this.getEmail(id))!;
  }
  async listEmails(f: EmailFilter = {}) {
    let q = this.db.from("email_messages").select(EMAIL_SELECT).order("received_at", { ascending: false }).limit(f.limit ?? 200);
    if (f.businessId) q = q.eq("business_id", f.businessId);
    if (f.accountId) q = q.eq("account_id", f.accountId);
    if (f.states) q = q.in("state", f.states);
    if (f.priority) q = q.eq("priority", f.priority);
    if (f.category) q = q.contains("categories", [f.category]);
    if (f.since) q = q.gte("received_at", f.since);
    if (f.until) q = q.lte("received_at", f.until);
    if (f.search) q = q.or(`subject.ilike.%${f.search.replace(/[%,()]/g, "")}%,from_address.ilike.%${f.search.replace(/[%,()]/g, "")}%`);
    return (must(await q) as Row[]).map(toEmail);
  }
  async inboundInThread(accountId: Id, threadId: string) {
    return (must(await this.db.from("email_messages").select(EMAIL_SELECT).eq("account_id", accountId).eq("provider_thread_id", threadId).order("received_at")) as Row[]).map(toEmail);
  }
  async outboundInThread(accountId: Id, threadId: string) {
    return (must(await this.db.from("outbound_messages").select("*").eq("account_id", accountId).eq("provider_thread_id", threadId).order("sent_at")) as Row[]).map((r) => ({ id: r.id, accountId: r.account_id, providerThreadId: r.provider_thread_id, providerMessageId: r.provider_message_id, sentAt: r.sent_at, bodyText: r.body_text, draftVersionId: r.draft_version_id, simulated: r.simulated }));
  }
  async recordOutbound(m: OutboundMessage) {
    must(await this.db.from("outbound_messages").insert({ account_id: m.accountId, provider_thread_id: m.providerThreadId, provider_message_id: m.providerMessageId, draft_version_id: m.draftVersionId, body_text: m.bodyText, simulated: m.simulated, sent_at: m.sentAt }));
  }
  async countFromSenderSince(address: string, since: string) {
    const { count, error } = await this.db.from("email_messages").select("id", { count: "exact", head: true }).ilike("from_address", address).gte("received_at", since);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  async saveDraft(d: Draft, v: DraftVersion) {
    // Draft and first version reference each other; the FK is deferred so both can be inserted in one RPC.
    must(await this.db.rpc("create_draft_with_version", { draft: this.draftRow(d), version: this.versionRow(v) }));
  }
  private draftRow(d: Draft): Row { return { id: d.id, email_id: d.emailId, business_id: d.businessId, current_version_id: d.currentVersionId, review_category: d.reviewCategory, review_checklist: d.reviewChecklist, uncertainties: d.uncertainties, missing_information: d.missingInformation, suggested_next_steps: d.suggestedNextSteps, quotation_id: d.quotationId }; }
  private versionRow(v: DraftVersion): Row { return { id: v.id, draft_id: v.draftId, version: v.version, author: v.author, final: v.final, content_hash: v.contentHash, blocks: v.blocks, warnings: v.warnings }; }
  async getDraft(id: Id) { const r = must(await this.db.from("drafts").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? toDraft(r) : null; }
  async getDraftForEmail(emailId: Id) { const r = must(await this.db.from("drafts").select("*").eq("email_id", emailId).maybeSingle()) as Row | null; return r ? toDraft(r) : null; }
  async updateDraft(id: Id, p: Partial<Draft>) {
    const full = { ...(await this.getDraft(id))!, ...p };
    const { id: _id, email_id: _e, business_id: _b, ...row } = this.draftRow(full);
    must(await this.db.from("drafts").update(row).eq("id", id));
  }
  async addDraftVersion(v: DraftVersion) { must(await this.db.from("draft_versions").insert(this.versionRow(v))); }
  async getDraftVersion(id: Id) { const r = must(await this.db.from("draft_versions").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? toVersion(r) : null; }
  async listDraftVersions(draftId: Id) { return (must(await this.db.from("draft_versions").select("*").eq("draft_id", draftId).order("version")) as Row[]).map(toVersion); }

  async saveQuote(q: Quote & { id: Id; emailId: Id; createdBy: Id | "system" }) {
    must(await this.db.from("quotations").insert({ id: q.id, email_id: q.emailId, business_id: q.businessId, service_key: q.serviceKey, status: q.status, lines: q.lines, net_pence: q.netPence, vat_pence: q.vatPence, total_pence: q.totalPence, vat_note: q.vatNote, assumptions: q.assumptions, missing: q.missing, unpriced_items: q.unpricedItems, rules_used: q.rulesUsed, confidence: q.confidence, created_by: q.createdBy }));
  }
  async getQuote(id: Id) {
    const r = must(await this.db.from("quotations").select("*").eq("id", id).maybeSingle()) as Row | null;
    return r ? { id: r.id, emailId: r.email_id, createdBy: r.created_by, businessId: r.business_id, serviceKey: r.service_key, status: r.status, lines: r.lines, netPence: r.net_pence, vatPence: r.vat_pence, totalPence: r.total_pence, vatNote: r.vat_note ?? "", assumptions: r.assumptions, missing: r.missing, unpricedItems: r.unpriced_items, rulesUsed: r.rules_used, confidence: r.confidence } : null;
  }

  async createApproval(a: Approval) {
    must(await this.db.from("approvals").insert({ id: a.id, draft_version_id: a.draftVersionId, content_hash: a.contentHash, approved_by: a.approvedBy, approved_at: a.approvedAt, expires_at: a.expiresAt, thread_fingerprint: a.threadFingerprint }));
  }
  async getApprovalForVersion(vid: Id) {
    const rows = must(await this.db.from("approvals").select("*").eq("draft_version_id", vid).order("approved_at", { ascending: false })) as Row[];
    const r = rows.find((x) => !x.revoked_at) ?? rows[0];
    return r ? toApproval(r) : null;
  }
  async revokeApprovals(ids: Id[], at: string) {
    if (!ids.length) return 0;
    const r = must(await this.db.from("approvals").update({ revoked_at: at }).in("draft_version_id", ids).is("revoked_at", null).select("id")) as Row[];
    return r.length;
  }

  async claimSend(rec: SendRecord) {
    const { data, error } = await this.db.from("send_records").insert({ id: rec.id, approval_id: rec.approvalId, draft_version_id: rec.draftVersionId, idempotency_key: rec.idempotencyKey, rfc_message_id: rec.rfcMessageId, status: rec.status, attempts: rec.attempts }).select().single();
    if (!error) return { claimed: true, record: toSend(data as Row) };
    if (error.code === "23505") {
      const existing = must(await this.db.from("send_records").select("*").or(`draft_version_id.eq.${rec.draftVersionId},idempotency_key.eq.${rec.idempotencyKey}`).limit(1).single()) as Row;
      return { claimed: false, record: toSend(existing) };
    }
    throw new Error(error.message);
  }
  async updateSend(id: Id, p: Partial<SendRecord>) {
    const row: Row = {};
    if (p.status) row.status = p.status;
    if (p.providerMessageId) row.provider_message_id = p.providerMessageId;
    if (p.providerResponse) row.provider_response = p.providerResponse;
    if (p.attempts !== undefined) row.attempts = p.attempts;
    return toSend(must(await this.db.from("send_records").update(row).eq("id", id).select().single()) as Row);
  }
  async getSendForVersion(vid: Id) { const r = must(await this.db.from("send_records").select("*").eq("draft_version_id", vid).maybeSingle()) as Row | null; return r ? toSend(r) : null; }
  async listSends() { return (must(await this.db.from("send_records").select("*").order("created_at", { ascending: false }).limit(500)) as Row[]).map(toSend); }

  async memberships(userId: Id): Promise<Membership[]> {
    return (must(await this.db.from("business_members").select("*").eq("user_id", userId)) as Row[]).map((r) => ({ userId: r.user_id, businessId: r.business_id ?? "*", role: r.role }));
  }

  async audit(e: Omit<AuditEvent, "id">) {
    must(await this.db.from("audit_log").insert({ at: e.at, actor: e.actor, business_id: e.businessId, entity: e.entity, entity_id: e.entityId, action: e.action, detail: e.detail ?? null }));
  }
  async listAudit(limit = 200, businessId?: Id) {
    let q = this.db.from("audit_log").select("*").order("at", { ascending: false }).limit(limit);
    if (businessId) q = q.eq("business_id", businessId);
    return (must(await q) as Row[]).map((r) => ({ id: String(r.id), at: r.at, actor: r.actor, businessId: r.business_id, entity: r.entity, entityId: r.entity_id, action: r.action, detail: r.detail ?? undefined }));
  }

  async recordUsage(u: LlmUsage & { at: string; emailId: Id | null; businessId: Id | null; purpose: string }) {
    must(await this.db.from("ai_usage").insert({ at: u.at, email_id: u.emailId, business_id: u.businessId, purpose: u.purpose, model: u.model, input_tokens: u.inputTokens, output_tokens: u.outputTokens, cache_read_tokens: u.cacheReadTokens, cache_write_tokens: u.cacheWriteTokens, cost_usd_micros: u.costUsdMicros }));
  }
  async usageSince(since: string) {
    const rows = must(await this.db.from("ai_usage").select("cost_usd_micros").gte("at", since)) as Row[];
    return { costUsdMicros: rows.reduce((s, r) => s + Number(r.cost_usd_micros), 0), calls: rows.length };
  }

  async addNotification(n: NotificationRecord) {
    must(await this.db.from("notifications").insert({ at: n.at, business_id: n.businessId, email_id: n.emailId, level: n.level, title: n.title, safe_text: n.safeText, channel: n.channel, delivered_at: n.deliveredAt ?? null, error: n.error ?? null }));
  }
  async listNotifications(limit = 100) {
    return (must(await this.db.from("notifications").select("*").order("at", { ascending: false }).limit(limit)) as Row[]).map((r) => ({ id: r.id, at: r.at, businessId: r.business_id, emailId: r.email_id, level: r.level, title: r.title, safeText: r.safe_text, channel: r.channel, deliveredAt: r.delivered_at ?? undefined, error: r.error ?? undefined }));
  }

  async markNotificationsDelivered(ids: Id[], at: string) {
    if (ids.length) must(await this.db.from("notifications").update({ delivered_at: at }).in("id", ids));
  }

  async addFeedback(f: { id: Id; draftId: Id; businessId: Id; items: FeedbackItem[]; at: string }) {
    must(await this.db.from("feedback_records").insert({ draft_id: f.draftId, business_id: f.businessId, items: f.items, at: f.at }));
  }
  async listFeedback(businessId?: Id) {
    let q = this.db.from("feedback_records").select("*").order("at", { ascending: false });
    if (businessId) q = q.eq("business_id", businessId);
    return (must(await q) as Row[]).map((r) => ({ id: r.id, draftId: r.draft_id, businessId: r.business_id, items: r.items, at: r.at }));
  }

  async listOpenLoops() { return (must(await this.db.from("follow_up_loops").select("*").eq("closed", false)) as Row[]).map(toLoop); }
  async saveOpenLoop(l: OpenLoop) {
    must(await this.db.from("follow_up_loops").upsert({ thread_key: l.threadKey, business_id: l.businessId, trigger: l.trigger, sent_at: l.sentAt, follow_ups_sent: l.followUpsSent, last_follow_up_at: l.lastFollowUpAt ?? null, known_inbound_ids: l.knownInboundIds ?? [], customer_replied_after: l.customerRepliedAfter, closed: l.closed, booking_confirmed: l.bookingConfirmed, invoice_paid: l.invoicePaid, customer_declined: l.customerDeclined, do_not_contact: l.doNotContact }));
  }
}
