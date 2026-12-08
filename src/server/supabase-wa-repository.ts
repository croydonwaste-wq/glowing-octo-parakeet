import type { SupabaseClient } from "@supabase/supabase-js";
import type { Id } from "../core/types.ts";
import type {
  TurnState, WaApproval, WaAutomationSettings, WaContact, WaConversation, WaDraft, WaDraftVersion, WaFollowUp, WaMessage,
  WaNumber, WaSendRecord, WaSettings, WaTemplate, WaTurn,
} from "../core/wa/types.ts";
import type { StoredDocument } from "../core/wa/documents.ts";
import type { Quote } from "../core/quotation.ts";
import { assertWaTransition } from "../core/wa/state-machine.ts";
import { defaultAutomationSettings } from "../core/wa/permissions.ts";
import type { ConversationFilter, WaFeedback, WaRepository } from "./wa-repository.ts";

/**
 * WhatsApp storage on Supabase Postgres (service role). Each row keeps the whole record in `data`
 * plus the columns the database uses to enforce business isolation, the turn state machine,
 * immutable versions, approvals and send guards. Column values always win over `data` on read.
 */
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type StoredQuote = Quote & { id: Id; turnId: Id; createdBy: Id | "system" };

function must<T>(r: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}
const nn = <T>(v: T | null | undefined) => (v === null ? undefined : v);
const TERMINAL: TurnState[] = ["sent", "sent_sandbox", "closed", "superseded", "no_reply_required"];

const numberCols = (n: WaNumber) => ({ id: n.id, business_id: n.businessId, phone_number_id: n.phoneNumberId, waba_id: n.wabaId, display_phone: n.displayPhone, coexistence: n.coexistence, authorised: n.authorised, send_enabled: n.sendEnabled, status: n.status, data: n });
const fromNumber = (r: Row): WaNumber => ({ ...r.data, id: r.id, businessId: r.business_id, phoneNumberId: r.phone_number_id, authorised: r.authorised, sendEnabled: r.send_enabled, status: r.status });
const contactCols = (c: WaContact) => ({ id: c.id, business_id: c.businessId, wa_id: c.waId, opted_out: c.optedOut, ai_paused: c.aiPaused, data: c });
const fromContact = (r: Row): WaContact => ({ ...r.data, id: r.id, businessId: r.business_id, waId: r.wa_id, optedOut: r.opted_out, aiPaused: r.ai_paused });
const convCols = (c: WaConversation) => ({ id: c.id, business_id: c.businessId, number_id: c.numberId, contact_id: c.contactId, stage: c.stage, priority: c.priority, control: c.control, assigned_to: c.assignedTo ?? null, last_inbound_at: c.lastInboundAt ?? null, data: c, updated_at: c.updatedAt });
const fromConv = (r: Row): WaConversation => ({ ...r.data, id: r.id, businessId: r.business_id, numberId: r.number_id, contactId: r.contact_id, stage: r.stage, priority: r.priority, control: r.control, assignedTo: nn(r.assigned_to) });
const msgCols = (m: WaMessage) => ({ id: m.id, business_id: m.businessId, conversation_id: m.conversationId, number_id: m.numberId, direction: m.direction, author: m.author, wamid: m.wamid, at: m.at, data: m });
const fromMsg = (r: Row): WaMessage => ({ ...r.data, id: r.id, businessId: r.business_id, conversationId: r.conversation_id, numberId: r.number_id, wamid: r.wamid });
const turnCols = (t: WaTurn) => ({ id: t.id, business_id: t.businessId, conversation_id: t.conversationId, kind: t.kind, state: t.state, ready_at: t.readyAt, last_message_at: t.lastMessageAt, lease_owner: t.leaseOwner ?? null, lease_until: t.leaseUntil ?? null, data: t, state_changed_by: t.stateChangedBy });
const fromTurn = (r: Row): WaTurn => ({ ...r.data, id: r.id, businessId: r.business_id, conversationId: r.conversation_id, kind: r.kind, state: r.state, readyAt: new Date(r.ready_at).toISOString(), leaseOwner: nn(r.lease_owner), leaseUntil: r.lease_until ? new Date(r.lease_until).toISOString() : undefined, stateChangedAt: new Date(r.state_changed_at).toISOString(), stateChangedBy: r.state_changed_by });
const fromDraft = (r: Row): WaDraft => ({ ...r.data, id: r.id, turnId: r.turn_id, conversationId: r.conversation_id, businessId: r.business_id, currentVersionId: r.current_version_id });
const fromVersion = (r: Row): WaDraftVersion => ({ id: r.id, draftId: r.draft_id, version: r.version, author: r.author, final: r.final, contentHash: r.content_hash, createdAt: new Date(r.created_at).toISOString(), blocks: r.blocks ?? [], warnings: r.warnings ?? [] });
const fromApproval = (r: Row): WaApproval => ({ ...r.data, id: r.id, draftVersionId: r.draft_version_id, contentHash: r.content_hash, approvedBy: r.approved_by, approvedAt: new Date(r.approved_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString(), revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : undefined, conversationFingerprint: r.conversation_fingerprint });
const fromSend = (r: Row): WaSendRecord => ({ ...r.data, id: r.id, approvalId: r.approval_id, draftVersionId: r.draft_version_id, idempotencyKey: r.idempotency_key, status: r.status, wamid: nn(r.wamid), updatedAt: new Date(r.updated_at).toISOString() });
const tplCols = (t: WaTemplate) => ({ id: t.id, business_id: t.businessId, name: t.name, language: t.language, category: t.category, meta_status: t.metaStatus, data: t, updated_at: t.updatedAt });
const fromTpl = (r: Row): WaTemplate => ({ ...r.data, id: r.id, businessId: r.business_id, name: r.name, language: r.language, category: r.category, metaStatus: r.meta_status });
const fuCols = (f: WaFollowUp) => ({ id: f.id, business_id: f.businessId, conversation_id: f.conversationId, status: f.status, due_at: f.dueAt, data: f });
const fromFu = (r: Row): WaFollowUp => ({ ...r.data, id: r.id, businessId: r.business_id, conversationId: r.conversation_id, status: r.status, dueAt: new Date(r.due_at).toISOString() });

export class SupabaseWaRepository implements WaRepository {
  constructor(private db: SupabaseClient) {}

  async getWaSettings(): Promise<WaSettings> {
    const r = must(await this.db.from("wa_settings").select("*").eq("id", 1).single()) as Row;
    return { ...r.data, sendingMode: r.sending_mode, liveAuthorisedBy: nn(r.live_authorised_by), liveAuthorisedAt: nn(r.live_authorised_at), killSwitch: r.kill_switch };
  }
  async updateWaSettings(patch: Partial<WaSettings>) {
    const next = { ...(await this.getWaSettings()), ...patch };
    must(await this.db.from("wa_settings").update({ sending_mode: next.sendingMode, live_authorised_by: next.liveAuthorisedBy ?? null, live_authorised_at: next.liveAuthorisedAt ?? null, kill_switch: next.killSwitch, data: next, updated_at: new Date().toISOString() }).eq("id", 1));
    return this.getWaSettings();
  }
  async getAutomation(businessId: Id): Promise<WaAutomationSettings> {
    const r = must(await this.db.from("wa_automation_settings").select("*").eq("business_id", businessId).maybeSingle()) as Row | null;
    return r ? { ...defaultAutomationSettings(businessId), ...r.data, mode: r.mode, paused: r.paused, modeAuthorisedBy: nn(r.mode_authorised_by), modeAuthorisedAt: nn(r.mode_authorised_at) } : defaultAutomationSettings(businessId);
  }
  async saveAutomation(s: WaAutomationSettings) {
    must(await this.db.from("wa_automation_settings").upsert({ business_id: s.businessId, mode: s.mode, paused: s.paused, mode_authorised_by: s.modeAuthorisedBy ?? null, mode_authorised_at: s.modeAuthorisedAt ?? null, data: s, updated_at: s.updatedAt }));
  }

  async listNumbers() { return (must(await this.db.from("wa_numbers").select("*")) as Row[]).map(fromNumber); }
  async getNumber(id: Id) { const r = must(await this.db.from("wa_numbers").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? fromNumber(r) : null; }
  async getNumberByPhoneNumberId(p: string) { const r = must(await this.db.from("wa_numbers").select("*").eq("phone_number_id", p).maybeSingle()) as Row | null; return r ? fromNumber(r) : null; }
  async updateNumber(id: Id, patch: Partial<WaNumber>) {
    const cur = await this.getNumber(id);
    if (!cur) return;
    must(await this.db.from("wa_numbers").update(numberCols({ ...cur, ...patch, id, businessId: cur.businessId })).eq("id", id));
  }

  async getOrCreateContact(businessId: Id, waId: string, profileName: string | undefined, now: string) {
    const existing = must(await this.db.from("wa_contacts").select("*").eq("business_id", businessId).eq("wa_id", waId).maybeSingle()) as Row | null;
    if (existing) {
      const c = fromContact(existing);
      if (profileName && c.profileName !== profileName) { await this.updateContact(c.id, { profileName }); c.profileName = profileName; }
      return c;
    }
    const c: WaContact = { id: crypto.randomUUID(), businessId, waId, profileName, optedOut: false, marketingOptIn: false, language: "en-GB", aiPaused: false, createdAt: now };
    const ins = await this.db.from("wa_contacts").upsert(contactCols(c), { onConflict: "business_id,wa_id", ignoreDuplicates: true }).select();
    if (ins.error) throw new Error(ins.error.message);
    if (ins.data?.length) return fromContact(ins.data[0] as Row);
    return fromContact(must(await this.db.from("wa_contacts").select("*").eq("business_id", businessId).eq("wa_id", waId).single()) as Row);
  }
  async getContact(id: Id) { const r = must(await this.db.from("wa_contacts").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? fromContact(r) : null; }
  async updateContact(id: Id, patch: Partial<WaContact>) {
    const cur = await this.getContact(id);
    if (!cur) return;
    must(await this.db.from("wa_contacts").update(contactCols({ ...cur, ...patch, id, businessId: cur.businessId, waId: cur.waId })).eq("id", id));
  }
  async listContacts(businessId?: Id) {
    let q = this.db.from("wa_contacts").select("*");
    if (businessId) q = q.eq("business_id", businessId);
    return (must(await q) as Row[]).map(fromContact);
  }

  async getOrCreateConversation(businessId: Id, numberId: Id, contactId: Id, now: string) {
    const find = async () => must(await this.db.from("wa_conversations").select("*").eq("number_id", numberId).eq("contact_id", contactId).maybeSingle()) as Row | null;
    let r = await find();
    if (!r) {
      const c: WaConversation = { id: crypto.randomUUID(), businessId, numberId, contactId, stage: "new_enquiry", tags: [], priority: "normal", control: "ai", facts: {}, photoCount: 0, openComplaint: false, disclosed: false, createdAt: now, updatedAt: now };
      const ins = await this.db.from("wa_conversations").upsert(convCols(c), { onConflict: "number_id,contact_id", ignoreDuplicates: true }).select();
      if (ins.error) throw new Error(ins.error.message);
      r = (ins.data?.[0] as Row | undefined) ?? (await find());
    }
    const conv = fromConv(r!);
    if (conv.businessId !== businessId) throw new Error("Conversation business mismatch");
    return conv;
  }
  async getConversation(id: Id) { const r = must(await this.db.from("wa_conversations").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? fromConv(r) : null; }
  async updateConversation(id: Id, patch: Partial<WaConversation>) {
    const cur = await this.getConversation(id);
    if (!cur) throw new Error("Conversation not found");
    if (patch.businessId && patch.businessId !== cur.businessId) throw new Error("Conversation business cannot change");
    const next = { ...cur, ...patch, id, businessId: cur.businessId, numberId: cur.numberId, contactId: cur.contactId, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    must(await this.db.from("wa_conversations").update(convCols(next)).eq("id", id));
  }
  async listConversations(f: ConversationFilter = {}) {
    let q = this.db.from("wa_conversations").select("*").order("last_inbound_at", { ascending: false, nullsFirst: false }).limit(f.limit ?? 500);
    if (f.businessId) q = q.eq("business_id", f.businessId);
    if (f.numberId) q = q.eq("number_id", f.numberId);
    if (f.stage) q = q.eq("stage", f.stage);
    if (f.priority) q = q.eq("priority", f.priority);
    if (f.assignedTo) q = q.eq("assigned_to", f.assignedTo);
    let list = (must(await q) as Row[]).map(fromConv);
    if (f.needsAttention) {
      const open = new Set((must(await this.db.from("wa_turns").select("conversation_id").in("state", ["awaiting_approval", "failed", "human_takeover", "automation_paused", "approved"])) as Row[]).map((r) => r.conversation_id));
      list = list.filter((c) => open.has(c.id));
    }
    if (f.search) {
      const s = f.search.toLowerCase();
      const contacts = new Map((await this.listContacts(f.businessId)).map((c) => [c.id, c]));
      list = list.filter((c) => `${contacts.get(c.contactId)?.profileName ?? ""} ${contacts.get(c.contactId)?.name ?? ""} ${contacts.get(c.contactId)?.waId ?? ""} ${c.summary ?? ""} ${Object.values(c.facts).join(" ")}`.toLowerCase().includes(s));
    }
    return list;
  }

  async insertMessageIfNew(m: WaMessage) {
    if (m.wamid) {
      const ins = await this.db.from("wa_messages").upsert(msgCols(m), { onConflict: "number_id,wamid", ignoreDuplicates: true }).select();
      if (ins.error) throw new Error(ins.error.message);
      if (ins.data?.length) return { inserted: true, message: fromMsg(ins.data[0] as Row) };
      const existing = must(await this.db.from("wa_messages").select("*").eq("number_id", m.numberId).eq("wamid", m.wamid).single()) as Row;
      return { inserted: false, message: fromMsg(existing) };
    }
    must(await this.db.from("wa_messages").insert(msgCols(m)));
    return { inserted: true, message: m };
  }
  async getMessage(id: Id) { const r = must(await this.db.from("wa_messages").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? fromMsg(r) : null; }
  async getMessageByWamid(wamid: string) { const r = must(await this.db.from("wa_messages").select("*").eq("wamid", wamid).limit(1).maybeSingle()) as Row | null; return r ? fromMsg(r) : null; }
  async updateMessage(id: Id, patch: Partial<WaMessage>) {
    const cur = await this.getMessage(id);
    if (!cur) return;
    must(await this.db.from("wa_messages").update(msgCols({ ...cur, ...patch, id, businessId: cur.businessId, conversationId: cur.conversationId, numberId: cur.numberId })).eq("id", id));
  }
  async listMessages(conversationId: Id, limit = 500) {
    const rows = must(await this.db.from("wa_messages").select("*").eq("conversation_id", conversationId).order("at", { ascending: false }).limit(limit)) as Row[];
    return rows.map(fromMsg).sort((a, b) => a.at.localeCompare(b.at) || a.receivedAt.localeCompare(b.receivedAt));
  }

  async createTurn(t: WaTurn) { must(await this.db.from("wa_turns").insert(turnCols(t))); }
  async getTurn(id: Id) { const r = must(await this.db.from("wa_turns").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? fromTurn(r) : null; }
  async updateTurn(id: Id, patch: Partial<WaTurn>) {
    if ("state" in patch) throw new Error("Use transitionTurn() to change state");
    const cur = await this.getTurn(id);
    if (!cur) throw new Error("Turn not found");
    const next = { ...cur, ...patch };
    // State is left alone so a concurrent transition is never overwritten; the lease changes only when asked.
    const lease = "leaseOwner" in patch || "leaseUntil" in patch ? { lease_owner: next.leaseOwner ?? null, lease_until: next.leaseUntil ?? null } : {};
    must(await this.db.from("wa_turns").update({ ready_at: next.readyAt, last_message_at: next.lastMessageAt, data: next, ...lease }).eq("id", id));
  }
  async transitionTurn(id: Id, to: TurnState, actor: Id | "system", note?: string) {
    const cur = await this.getTurn(id);
    if (!cur) throw new Error("Turn not found");
    assertWaTransition(cur.state, to);
    const next: WaTurn = { ...cur, state: to, stateChangedAt: new Date().toISOString(), stateChangedBy: actor, note };
    // Compare-and-set on the old state: a concurrent change makes this fail rather than skip a step.
    const r = must(await this.db.from("wa_turns").update({ state: to, state_changed_by: actor, data: next }).eq("id", id).eq("state", cur.state).select()) as Row[];
    if (!r.length) throw new Error("Turn changed concurrently; try again");
    return fromTurn(r[0]);
  }
  async openTurn(conversationId: Id) {
    const rows = must(await this.db.from("wa_turns").select("*").eq("conversation_id", conversationId).eq("kind", "reply").not("state", "in", `(${TERMINAL.join(",")})`).order("last_message_at", { ascending: false }).limit(5)) as Row[];
    const ts = rows.map(fromTurn).sort((a, b) => b.firstMessageAt.localeCompare(a.firstMessageAt));
    return ts[0] ?? null;
  }
  async listTurns(f: { states?: TurnState[]; businessId?: Id; conversationId?: Id; limit?: number } = {}) {
    let q = this.db.from("wa_turns").select("*").order("last_message_at", { ascending: false }).limit(f.limit ?? 500);
    if (f.states) q = q.in("state", f.states);
    if (f.businessId) q = q.eq("business_id", f.businessId);
    if (f.conversationId) q = q.eq("conversation_id", f.conversationId);
    return (must(await q) as Row[]).map(fromTurn);
  }
  async claimTurn(id: Id, owner: string, until: string, now: string) {
    const r = must(await this.db.from("wa_turns").update({ lease_owner: owner, lease_until: until }).eq("id", id).or(`lease_until.is.null,lease_until.lte.${now},lease_owner.eq.${owner}`).select("id")) as Row[];
    return r.length === 1;
  }

  async saveDraft(d: WaDraft, v: WaDraftVersion) { must(await this.db.rpc("wa_save_draft", { d, v })); }
  async getDraft(id: Id) { const r = must(await this.db.from("wa_drafts").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? fromDraft(r) : null; }
  async getDraftForTurn(turnId: Id) { const r = must(await this.db.from("wa_drafts").select("*").eq("turn_id", turnId).maybeSingle()) as Row | null; return r ? fromDraft(r) : null; }
  async updateDraft(id: Id, patch: Partial<WaDraft>) {
    const cur = await this.getDraft(id);
    if (!cur) throw new Error("Draft not found");
    const next = { ...cur, ...patch, id, turnId: cur.turnId, conversationId: cur.conversationId, businessId: cur.businessId };
    must(await this.db.from("wa_drafts").update({ current_version_id: next.currentVersionId, data: next }).eq("id", id));
  }
  async addVersion(v: WaDraftVersion) {
    must(await this.db.from("wa_draft_versions").insert({ id: v.id, draft_id: v.draftId, version: v.version, author: v.author, final: v.final, content_hash: v.contentHash, blocks: v.blocks, warnings: v.warnings, created_at: v.createdAt }));
  }
  async getVersion(id: Id) { const r = must(await this.db.from("wa_draft_versions").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? fromVersion(r) : null; }
  async listVersions(draftId: Id) { return (must(await this.db.from("wa_draft_versions").select("*").eq("draft_id", draftId).order("version")) as Row[]).map(fromVersion); }

  async saveQuote(q: StoredQuote) { must(await this.db.from("wa_quotes").insert({ id: q.id, business_id: q.businessId, turn_id: q.turnId, data: q })); }
  async getQuote(id: Id) { const r = must(await this.db.from("wa_quotes").select("*").eq("id", id).maybeSingle()) as Row | null; return r ? (r.data as StoredQuote) : null; }

  async createApproval(a: WaApproval) {
    must(await this.db.from("wa_approvals").insert({ id: a.id, draft_version_id: a.draftVersionId, content_hash: a.contentHash, approved_by: a.approvedBy, approved_at: a.approvedAt, expires_at: a.expiresAt, conversation_fingerprint: a.conversationFingerprint, data: a }));
  }
  async getApprovalForVersion(vid: Id) {
    const rows = (must(await this.db.from("wa_approvals").select("*").eq("draft_version_id", vid).order("approved_at", { ascending: false })) as Row[]).map(fromApproval);
    return rows.find((a) => !a.revokedAt) ?? rows[0] ?? null;
  }
  async revokeApprovals(ids: Id[], at: string) {
    if (!ids.length) return 0;
    return (must(await this.db.from("wa_approvals").update({ revoked_at: at }).in("draft_version_id", ids).is("revoked_at", null).select("id")) as Row[]).length;
  }

  async claimSend(r: WaSendRecord) {
    const ins = await this.db.from("wa_send_records").insert({ id: r.id, approval_id: r.approvalId, draft_version_id: r.draftVersionId, idempotency_key: r.idempotencyKey, status: r.status, wamid: r.wamid ?? null, data: r }).select();
    if (!ins.error) return { claimed: true, record: fromSend(ins.data![0] as Row) };
    if (ins.error.code !== "23505") throw new Error(ins.error.message); // anything but a duplicate is a real refusal
    const existing = (must(await this.db.from("wa_send_records").select("*").or(`draft_version_id.eq.${r.draftVersionId},idempotency_key.eq.${r.idempotencyKey}`).limit(1)) as Row[])[0];
    return { claimed: false, record: fromSend(existing) };
  }
  async updateSend(id: Id, patch: Partial<WaSendRecord>) {
    const cur = fromSend(must(await this.db.from("wa_send_records").select("*").eq("id", id).single()) as Row);
    const next = { ...cur, ...patch, id, approvalId: cur.approvalId, draftVersionId: cur.draftVersionId, idempotencyKey: cur.idempotencyKey };
    const r = must(await this.db.from("wa_send_records").update({ status: next.status, wamid: next.wamid ?? null, data: next }).eq("id", id).select().single()) as Row;
    return fromSend(r);
  }
  async getSendForVersion(vid: Id) { const r = must(await this.db.from("wa_send_records").select("*").eq("draft_version_id", vid).maybeSingle()) as Row | null; return r ? fromSend(r) : null; }

  async listTemplates(businessId?: Id) {
    let q = this.db.from("wa_templates").select("*");
    if (businessId) q = q.eq("business_id", businessId);
    return (must(await q) as Row[]).map(fromTpl);
  }
  async saveTemplate(t: WaTemplate) { must(await this.db.from("wa_templates").upsert(tplCols(t))); }

  async listFollowUps(f: { status?: WaFollowUp["status"]; conversationId?: Id } = {}) {
    let q = this.db.from("wa_follow_ups").select("*").order("due_at");
    if (f.status) q = q.eq("status", f.status);
    if (f.conversationId) q = q.eq("conversation_id", f.conversationId);
    return (must(await q) as Row[]).map(fromFu);
  }
  async saveFollowUp(f: WaFollowUp) { must(await this.db.from("wa_follow_ups").upsert(fuCols(f))); }

  async getDocument(ref: string) { const r = must(await this.db.from("wa_documents").select("*").eq("ref", ref).maybeSingle()) as Row | null; return r ? ({ ...r.data, ref: r.ref, businessId: r.business_id } as StoredDocument) : null; }
  async addFeedback(f: WaFeedback) { must(await this.db.from("wa_feedback").insert({ id: f.id, business_id: f.businessId, draft_id: f.draftId, status: f.status, data: f, at: f.at })); }
  async listFeedback(businessId?: Id) {
    let q = this.db.from("wa_feedback").select("*").order("at");
    if (businessId) q = q.eq("business_id", businessId);
    return (must(await q) as Row[]).map((r) => r.data as WaFeedback);
  }
  async countAutoSentSince(conversationId: Id, since: string) {
    const r = await this.db.from("wa_messages").select("id", { count: "exact", head: true }).eq("conversation_id", conversationId).eq("direction", "outbound").eq("author", "ai").gte("at", since);
    if (r.error) throw new Error(r.error.message);
    return r.count ?? 0;
  }
}
