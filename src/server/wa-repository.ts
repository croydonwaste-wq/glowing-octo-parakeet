import type { Id } from "../core/types.ts";
import type {
  TurnState, WaApproval, WaAutomationSettings, WaContact, WaConversation, WaDraft, WaDraftVersion, WaFollowUp, WaMessage,
  WaNumber, WaSendRecord, WaSettings, WaTemplate, WaTurn,
} from "../core/wa/types.ts";
import type { StoredDocument } from "../core/wa/documents.ts";
import type { Quote } from "../core/quotation.ts";
import type { FeedbackItem } from "../core/feedback.ts";
import { assertWaTransition } from "../core/wa/state-machine.ts";
import { defaultAutomationSettings } from "../core/wa/permissions.ts";
import { newId } from "./memory-repository.ts";

export interface ConversationFilter {
  businessId?: Id;
  numberId?: Id;
  stage?: string;
  priority?: string;
  assignedTo?: Id;
  needsAttention?: boolean;
  search?: string;
  limit?: number;
}

/**
 * Storage port for the WhatsApp channel. Shared concerns (businesses, pricing, audit, notifications,
 * AI usage, memberships) stay on the main Repository so both channels use one source of truth.
 */
export interface WaRepository {
  getWaSettings(): Promise<WaSettings>;
  updateWaSettings(patch: Partial<WaSettings>): Promise<WaSettings>;
  getAutomation(businessId: Id): Promise<WaAutomationSettings>;
  saveAutomation(s: WaAutomationSettings): Promise<void>;

  listNumbers(): Promise<WaNumber[]>;
  getNumber(id: Id): Promise<WaNumber | null>;
  getNumberByPhoneNumberId(phoneNumberId: string): Promise<WaNumber | null>;
  updateNumber(id: Id, patch: Partial<WaNumber>): Promise<void>;

  getOrCreateContact(businessId: Id, waId: string, profileName: string | undefined, now: string): Promise<WaContact>;
  getContact(id: Id): Promise<WaContact | null>;
  updateContact(id: Id, patch: Partial<WaContact>): Promise<void>;
  listContacts(businessId?: Id): Promise<WaContact[]>;

  getOrCreateConversation(businessId: Id, numberId: Id, contactId: Id, now: string): Promise<WaConversation>;
  getConversation(id: Id): Promise<WaConversation | null>;
  updateConversation(id: Id, patch: Partial<WaConversation>): Promise<void>;
  listConversations(f?: ConversationFilter): Promise<WaConversation[]>;

  /** Insert unless (numberId, wamid) exists. */
  insertMessageIfNew(m: WaMessage): Promise<{ inserted: boolean; message: WaMessage }>;
  getMessage(id: Id): Promise<WaMessage | null>;
  getMessageByWamid(wamid: string): Promise<WaMessage | null>;
  updateMessage(id: Id, patch: Partial<WaMessage>): Promise<void>;
  listMessages(conversationId: Id, limit?: number): Promise<WaMessage[]>;

  createTurn(t: WaTurn): Promise<void>;
  getTurn(id: Id): Promise<WaTurn | null>;
  updateTurn(id: Id, patch: Partial<WaTurn>): Promise<void>;
  transitionTurn(id: Id, to: TurnState, actor: Id | "system", note?: string): Promise<WaTurn>;
  /** Latest turn of the conversation that is not finished. */
  openTurn(conversationId: Id): Promise<WaTurn | null>;
  listTurns(f?: { states?: TurnState[]; businessId?: Id; conversationId?: Id; limit?: number }): Promise<WaTurn[]>;
  /** Atomic lease: only one worker may process a batch. */
  claimTurn(id: Id, owner: string, until: string, now: string): Promise<boolean>;

  saveDraft(d: WaDraft, v: WaDraftVersion): Promise<void>;
  getDraft(id: Id): Promise<WaDraft | null>;
  getDraftForTurn(turnId: Id): Promise<WaDraft | null>;
  updateDraft(id: Id, patch: Partial<WaDraft>): Promise<void>;
  addVersion(v: WaDraftVersion): Promise<void>;
  getVersion(id: Id): Promise<WaDraftVersion | null>;
  listVersions(draftId: Id): Promise<WaDraftVersion[]>;

  saveQuote(q: Quote & { id: Id; turnId: Id; createdBy: Id | "system" }): Promise<void>;
  getQuote(id: Id): Promise<(Quote & { id: Id; turnId: Id; createdBy: Id | "system" }) | null>;

  createApproval(a: WaApproval): Promise<void>;
  getApprovalForVersion(versionId: Id): Promise<WaApproval | null>;
  revokeApprovals(versionIds: Id[], at: string): Promise<number>;

  claimSend(r: WaSendRecord): Promise<{ claimed: boolean; record: WaSendRecord }>;
  updateSend(id: Id, patch: Partial<WaSendRecord>): Promise<WaSendRecord>;
  getSendForVersion(versionId: Id): Promise<WaSendRecord | null>;

  listTemplates(businessId?: Id): Promise<WaTemplate[]>;
  saveTemplate(t: WaTemplate): Promise<void>;

  listFollowUps(f?: { status?: WaFollowUp["status"]; conversationId?: Id }): Promise<WaFollowUp[]>;
  saveFollowUp(f: WaFollowUp): Promise<void>;

  getDocument(ref: string): Promise<StoredDocument | null>;
  addFeedback(f: WaFeedback): Promise<void>;
  listFeedback(businessId?: Id): Promise<WaFeedback[]>;
  countAutoSentSince(conversationId: Id, since: string): Promise<number>;
}

export interface WaFeedback {
  id: Id;
  draftId: Id;
  businessId: Id;
  items: FeedbackItem[];
  status: "suggested" | "accepted" | "dismissed";
  at: string;
}

export interface WaMemoryState {
  settings: WaSettings;
  automation: WaAutomationSettings[];
  numbers: WaNumber[];
  contacts: WaContact[];
  conversations: WaConversation[];
  messages: WaMessage[];
  turns: WaTurn[];
  drafts: WaDraft[];
  versions: WaDraftVersion[];
  quotes: (Quote & { id: Id; turnId: Id; createdBy: Id | "system" })[];
  approvals: WaApproval[];
  sends: WaSendRecord[];
  templates: WaTemplate[];
  followUps: WaFollowUp[];
  documents: StoredDocument[];
  feedback: WaFeedback[];
}

export function emptyWaState(): WaMemoryState {
  return {
    settings: { sendingMode: "sandbox", killSwitch: false, analysePhotos: false, transcribeVoiceNotes: false, approvalTtlMinutes: 120 },
    automation: [], numbers: [], contacts: [], conversations: [], messages: [], turns: [], drafts: [], versions: [], quotes: [],
    approvals: [], sends: [], templates: [], followUps: [], documents: [], feedback: [],
  };
}

const clone = <T>(x: T): T => structuredClone(x);
const TERMINAL: TurnState[] = ["sent", "sent_sandbox", "closed", "superseded", "no_reply_required"];

export class MemoryWaRepository implements WaRepository {
  constructor(public state: WaMemoryState = emptyWaState(), private onChange?: (s: WaMemoryState) => void) {}
  private changed() { this.onChange?.(this.state); }

  async getWaSettings() { return clone(this.state.settings); }
  async updateWaSettings(patch: Partial<WaSettings>) { this.state.settings = { ...this.state.settings, ...clone(patch) }; this.changed(); return clone(this.state.settings); }
  async getAutomation(businessId: Id) { return clone(this.state.automation.find((a) => a.businessId === businessId) ?? defaultAutomationSettings(businessId)); }
  async saveAutomation(s: WaAutomationSettings) { this.state.automation = this.state.automation.filter((a) => a.businessId !== s.businessId).concat(clone(s)); this.changed(); }

  async listNumbers() { return clone(this.state.numbers); }
  async getNumber(id: Id) { return clone(this.state.numbers.find((n) => n.id === id) ?? null); }
  async getNumberByPhoneNumberId(p: string) { return clone(this.state.numbers.find((n) => n.phoneNumberId === p) ?? null); }
  async updateNumber(id: Id, patch: Partial<WaNumber>) { const n = this.state.numbers.find((x) => x.id === id); if (n) Object.assign(n, clone(patch)); this.changed(); }

  async getOrCreateContact(businessId: Id, waId: string, profileName: string | undefined, now: string) {
    let c = this.state.contacts.find((x) => x.businessId === businessId && x.waId === waId);
    if (!c) {
      c = { id: newId(), businessId, waId, profileName, optedOut: false, marketingOptIn: false, language: "en-GB", aiPaused: false, createdAt: now };
      this.state.contacts.push(c);
    } else if (profileName && c.profileName !== profileName) c.profileName = profileName;
    this.changed();
    return clone(c);
  }
  async getContact(id: Id) { return clone(this.state.contacts.find((c) => c.id === id) ?? null); }
  async updateContact(id: Id, patch: Partial<WaContact>) { const c = this.state.contacts.find((x) => x.id === id); if (c) Object.assign(c, clone(patch)); this.changed(); }
  async listContacts(businessId?: Id) { return clone(this.state.contacts.filter((c) => !businessId || c.businessId === businessId)); }

  async getOrCreateConversation(businessId: Id, numberId: Id, contactId: Id, now: string) {
    let c = this.state.conversations.find((x) => x.numberId === numberId && x.contactId === contactId);
    if (c && c.businessId !== businessId) throw new Error("Conversation business mismatch");
    if (!c) {
      c = { id: newId(), businessId, numberId, contactId, stage: "new_enquiry", tags: [], priority: "normal", control: "ai", facts: {}, photoCount: 0, openComplaint: false, disclosed: false, createdAt: now, updatedAt: now };
      this.state.conversations.push(c);
      this.changed();
    }
    return clone(c);
  }
  async getConversation(id: Id) { return clone(this.state.conversations.find((c) => c.id === id) ?? null); }
  async updateConversation(id: Id, patch: Partial<WaConversation>) {
    const c = this.state.conversations.find((x) => x.id === id);
    if (!c) throw new Error("Conversation not found");
    if (patch.businessId && patch.businessId !== c.businessId) throw new Error("Conversation business cannot change");
    Object.assign(c, clone(patch), { updatedAt: patch.updatedAt ?? new Date().toISOString() });
    this.changed();
  }
  async listConversations(f: ConversationFilter = {}) {
    const s = f.search?.toLowerCase();
    const contacts = new Map(this.state.contacts.map((c) => [c.id, c]));
    const open = new Set(this.state.turns.filter((t) => ["awaiting_approval", "failed", "human_takeover", "automation_paused", "approved"].includes(t.state)).map((t) => t.conversationId));
    return clone(this.state.conversations
      .filter((c) => (!f.businessId || c.businessId === f.businessId) && (!f.numberId || c.numberId === f.numberId) && (!f.stage || c.stage === f.stage) && (!f.priority || c.priority === f.priority) && (!f.assignedTo || c.assignedTo === f.assignedTo) && (!f.needsAttention || open.has(c.id)) && (!s || `${contacts.get(c.contactId)?.profileName ?? ""} ${contacts.get(c.contactId)?.name ?? ""} ${contacts.get(c.contactId)?.waId ?? ""} ${c.summary ?? ""} ${Object.values(c.facts).join(" ")}`.toLowerCase().includes(s)))
      .sort((a, b) => (b.lastInboundAt ?? b.updatedAt).localeCompare(a.lastInboundAt ?? a.updatedAt))
      .slice(0, f.limit ?? 500));
  }

  async insertMessageIfNew(m: WaMessage) {
    const existing = m.wamid ? this.state.messages.find((x) => x.numberId === m.numberId && x.wamid === m.wamid) : null;
    if (existing) return { inserted: false, message: clone(existing) };
    this.state.messages.push(clone(m));
    this.changed();
    return { inserted: true, message: clone(m) };
  }
  async getMessage(id: Id) { return clone(this.state.messages.find((m) => m.id === id) ?? null); }
  async getMessageByWamid(wamid: string) { return clone(this.state.messages.find((m) => m.wamid === wamid) ?? null); }
  async updateMessage(id: Id, patch: Partial<WaMessage>) { const m = this.state.messages.find((x) => x.id === id); if (m) Object.assign(m, clone(patch)); this.changed(); }
  async listMessages(conversationId: Id, limit = 500) {
    return clone(this.state.messages.filter((m) => m.conversationId === conversationId).sort((a, b) => a.at.localeCompare(b.at) || a.receivedAt.localeCompare(b.receivedAt)).slice(-limit));
  }

  async createTurn(t: WaTurn) { this.state.turns.push(clone(t)); this.changed(); }
  async getTurn(id: Id) { return clone(this.state.turns.find((t) => t.id === id) ?? null); }
  async updateTurn(id: Id, patch: Partial<WaTurn>) {
    if ("state" in patch) throw new Error("Use transitionTurn() to change state");
    const t = this.state.turns.find((x) => x.id === id);
    if (!t) throw new Error("Turn not found");
    Object.assign(t, clone(patch));
    this.changed();
  }
  async transitionTurn(id: Id, to: TurnState, actor: Id | "system", note?: string) {
    const t = this.state.turns.find((x) => x.id === id);
    if (!t) throw new Error("Turn not found");
    assertWaTransition(t.state, to);
    Object.assign(t, { state: to, stateChangedAt: new Date().toISOString(), stateChangedBy: actor, note });
    this.changed();
    return clone(t);
  }
  async openTurn(conversationId: Id) {
    const ts = this.state.turns.filter((t) => t.conversationId === conversationId && t.kind === "reply" && !TERMINAL.includes(t.state)).sort((a, b) => b.firstMessageAt.localeCompare(a.firstMessageAt));
    return clone(ts[0] ?? null);
  }
  async listTurns(f: { states?: TurnState[]; businessId?: Id; conversationId?: Id; limit?: number } = {}) {
    return clone(this.state.turns.filter((t) => (!f.states || f.states.includes(t.state)) && (!f.businessId || t.businessId === f.businessId) && (!f.conversationId || t.conversationId === f.conversationId)).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt)).slice(0, f.limit ?? 500));
  }
  async claimTurn(id: Id, owner: string, until: string, now: string) {
    const t = this.state.turns.find((x) => x.id === id);
    if (!t || (t.leaseUntil && t.leaseUntil > now && t.leaseOwner !== owner)) return false;
    t.leaseOwner = owner;
    t.leaseUntil = until;
    this.changed();
    return true;
  }

  async saveDraft(d: WaDraft, v: WaDraftVersion) { this.state.drafts = this.state.drafts.filter((x) => x.id !== d.id).concat(clone(d)); this.state.versions.push(clone(v)); this.changed(); }
  async getDraft(id: Id) { return clone(this.state.drafts.find((d) => d.id === id) ?? null); }
  async getDraftForTurn(turnId: Id) { return clone(this.state.drafts.find((d) => d.turnId === turnId) ?? null); }
  async updateDraft(id: Id, patch: Partial<WaDraft>) { const d = this.state.drafts.find((x) => x.id === id); if (!d) throw new Error("Draft not found"); Object.assign(d, clone(patch)); this.changed(); }
  async addVersion(v: WaDraftVersion) { if (this.state.versions.some((x) => x.id === v.id)) throw new Error("Versions are immutable"); this.state.versions.push(clone(v)); this.changed(); }
  async getVersion(id: Id) { return clone(this.state.versions.find((v) => v.id === id) ?? null); }
  async listVersions(draftId: Id) { return clone(this.state.versions.filter((v) => v.draftId === draftId).sort((a, b) => a.version - b.version)); }

  async saveQuote(q: Quote & { id: Id; turnId: Id; createdBy: Id | "system" }) { this.state.quotes.push(clone(q)); this.changed(); }
  async getQuote(id: Id) { return clone(this.state.quotes.find((q) => q.id === id) ?? null); }

  async createApproval(a: WaApproval) {
    if (this.state.approvals.some((x) => x.draftVersionId === a.draftVersionId && !x.revokedAt)) throw new Error("This version already has an active approval");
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

  async claimSend(r: WaSendRecord) {
    const existing = this.state.sends.find((s) => s.draftVersionId === r.draftVersionId || s.idempotencyKey === r.idempotencyKey);
    if (existing) return { claimed: false, record: clone(existing) };
    this.state.sends.push(clone(r));
    this.changed();
    return { claimed: true, record: clone(r) };
  }
  async updateSend(id: Id, patch: Partial<WaSendRecord>) {
    const s = this.state.sends.find((x) => x.id === id);
    if (!s) throw new Error("Send record not found");
    if (s.status === "accepted" && patch.status && patch.status !== "accepted") throw new Error("An accepted send cannot be changed");
    Object.assign(s, clone(patch), { updatedAt: new Date().toISOString() });
    this.changed();
    return clone(s);
  }
  async getSendForVersion(vid: Id) { return clone(this.state.sends.find((s) => s.draftVersionId === vid) ?? null); }

  async listTemplates(businessId?: Id) { return clone(this.state.templates.filter((t) => !businessId || t.businessId === businessId)); }
  async saveTemplate(t: WaTemplate) { this.state.templates = this.state.templates.filter((x) => x.id !== t.id).concat(clone(t)); this.changed(); }

  async listFollowUps(f: { status?: WaFollowUp["status"]; conversationId?: Id } = {}) { return clone(this.state.followUps.filter((x) => (!f.status || x.status === f.status) && (!f.conversationId || x.conversationId === f.conversationId))); }
  async saveFollowUp(f: WaFollowUp) { this.state.followUps = this.state.followUps.filter((x) => x.id !== f.id).concat(clone(f)); this.changed(); }

  async addFeedback(f: WaFeedback) { this.state.feedback.push(clone(f)); this.changed(); }
  async listFeedback(businessId?: Id) { return clone(this.state.feedback.filter((f) => !businessId || f.businessId === businessId)); }
  async getDocument(ref: string) { return clone(this.state.documents.find((d) => d.ref === ref) ?? null); }
  async countAutoSentSince(conversationId: Id, since: string) {
    return this.state.messages.filter((m) => m.conversationId === conversationId && m.direction === "outbound" && m.author === "ai" && m.at >= since).length;
  }
}
