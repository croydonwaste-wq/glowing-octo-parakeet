import type { Id, Pence } from "../core/types.ts";
import type { AutomationMode, ControlMode, ConversationStage, PermissionEntry, WaAction, WaApproval, WaAutomationSettings, WaConversation, WaDraftVersion, WaFinalMessage, WaSettings, WaTemplate } from "../core/wa/types.ts";
import { hashWaFinal, conversationFingerprint } from "../core/wa/approval.ts";
import { deriveActions, NEVER_AUTOMATIC } from "../core/wa/permissions.ts";
import { looksPromotional, renderTemplate, windowOpen } from "../core/wa/compliance.ts";
import { nextStage } from "../core/wa/memory.ts";
import { verifyDocumentSend } from "../core/wa/documents.ts";
import { checkDraft, moneyMentions, profileAmounts } from "../core/validators.ts";
import { allowedAmounts } from "../core/quotation.ts";
import { analyseEdit } from "../core/feedback.ts";
import type { ToneInstruction } from "../ai/llm.ts";
import type { WaProvider } from "../providers/whatsapp-cloud.ts";
import { canAct, type Repository } from "./repository.ts";
import type { WaRepository } from "./wa-repository.ts";
import type { WaPipeline } from "./wa-pipeline.ts";
import type { WaSendEngine, WaSendOutcome } from "./wa-send-engine.ts";
import { newId } from "./memory-repository.ts";

export class WaActionError extends Error {}

export const MODE_PHRASE = "I authorise automatic WhatsApp replies";
export const LIVE_PHRASE = "I authorise live WhatsApp sending";
const INCENTIVE = /\b(discount|voucher|free|prize|reward|entry into|money off|in exchange)\b/i;

/** Owner / approver actions. Every one re-checks permissions server-side; the dashboard is never trusted. */
export class WaActions {
  constructor(private repo: Repository, private wa: WaRepository, private pipeline: WaPipeline, private sender: WaSendEngine, private now: () => Date = () => new Date(), private provider?: WaProvider) {}

  private async need(userId: Id, businessId: Id, role: "viewer" | "approver" | "owner") {
    if (!(await canAct(this.repo, userId, businessId, role))) throw new WaActionError(role === "owner" ? "Only the business owner can do this" : "Not authorised for this business");
  }
  private async groupOwner(userId: Id) {
    if (!(await this.repo.memberships(userId)).some((m) => m.businessId === "*" && m.role === "owner")) throw new WaActionError("Only the group owner can do this");
  }
  private async audit(userId: Id, businessId: Id | null, entity: string, entityId: Id, action: string, detail?: Record<string, unknown>) {
    await this.repo.audit({ at: this.now().toISOString(), actor: userId, businessId, entity, entityId, action, detail });
  }
  private async loadDraft(draftId: Id, userId: Id) {
    const draft = await this.wa.getDraft(draftId);
    if (!draft) throw new WaActionError("Draft not found");
    await this.need(userId, draft.businessId, "approver");
    const turn = (await this.wa.getTurn(draft.turnId))!;
    const current = (await this.wa.getVersion(draft.currentVersionId))!;
    const conv = (await this.wa.getConversation(draft.conversationId))!;
    return { draft, turn, current, conv };
  }
  private async conv(conversationId: Id, userId: Id, role: "viewer" | "approver" | "owner" = "approver") {
    const c = await this.wa.getConversation(conversationId);
    if (!c) throw new WaActionError("Conversation not found");
    await this.need(userId, c.businessId, role);
    return c;
  }

  // ------------------------------------------------------------------ approval centre
  /** Approve exactly the version the person is looking at. */
  async approve(draftId: Id, userId: Id, seenVersionId: Id, seenHash: string): Promise<WaApproval> {
    const { draft, turn, current, conv } = await this.loadDraft(draftId, userId);
    if (current.id !== seenVersionId) throw new WaActionError("A newer version exists — please review it");
    if ((await hashWaFinal(current.final)) !== seenHash || current.contentHash !== seenHash) throw new WaActionError("Message changed since you opened it — please review again");
    if (current.blocks.length) throw new WaActionError(`Resolve before approving: ${current.blocks.join("; ")}`);
    if (!["awaiting_approval", "failed"].includes(turn.state)) throw new WaActionError(`This message is ${turn.state.replace(/_/g, " ")} and can't be approved`);
    const settings = await this.wa.getWaSettings();
    const inbound = (await this.wa.listMessages(conv.id)).filter((m) => m.direction === "inbound").map((m) => m.id);
    const existing = await this.wa.getApprovalForVersion(current.id);
    if (existing && !existing.revokedAt) await this.wa.revokeApprovals([current.id], this.now().toISOString());
    const a: WaApproval = { id: newId(), draftVersionId: current.id, contentHash: current.contentHash, approvedBy: userId, approvedAt: this.now().toISOString(), expiresAt: new Date(this.now().getTime() + settings.approvalTtlMinutes * 60_000).toISOString(), conversationFingerprint: await conversationFingerprint(inbound) };
    await this.wa.createApproval(a);
    if (turn.state === "failed") await this.wa.transitionTurn(turn.id, "awaiting_approval", userId);
    await this.wa.transitionTurn(turn.id, "approved", userId);
    await this.audit(userId, draft.businessId, "wa_approval", a.id, "approved", { version: current.version, hash: current.contentHash });
    return a;
  }

  async approveAndSend(draftId: Id, userId: Id, seenVersionId: Id, seenHash: string, idempotencyKey: string): Promise<WaSendOutcome> {
    await this.approve(draftId, userId, seenVersionId, seenHash);
    return this.send(draftId, userId, idempotencyKey);
  }

  async send(draftId: Id, userId: Id, idempotencyKey: string): Promise<WaSendOutcome> {
    const { current, conv } = await this.loadDraft(draftId, userId);
    const outcome = await this.sender.send({ versionId: current.id, actor: userId, idempotencyKey });
    await this.pipeline.afterSend(conv.id, current.final, outcome);
    return outcome;
  }

  /** Owner edit → new immutable version; any earlier approval is revoked. */
  async edit(draftId: Id, userId: Id, changes: { body?: string; quotationTotalPence?: Pence | null; bookingCommitments?: string[]; attachDocumentRef?: string | null; jobReference?: string; recipientVerifiedByOwner?: boolean }): Promise<WaDraftVersion> {
    const { draft, turn, current, conv } = await this.loadDraft(draftId, userId);
    if (["sending", "sent", "sent_sandbox", "superseded", "closed"].includes(turn.state)) throw new WaActionError("This message can no longer be edited");
    const business = (await this.repo.getBusiness(draft.businessId))!;
    const final: WaFinalMessage = { ...current.final, ...(changes.body !== undefined ? { body: changes.body } : {}), ...(changes.bookingCommitments ? { bookingCommitments: changes.bookingCommitments } : {}) };
    if (changes.quotationTotalPence !== undefined) final.quotationTotalPence = changes.quotationTotalPence;
    else if (changes.body) {
      const amounts = moneyMentions(changes.body);
      if (amounts.length && !amounts.includes(final.quotationTotalPence ?? -1)) final.quotationTotalPence = Math.max(...amounts);
    }
    const blocks: string[] = [];
    if (changes.attachDocumentRef !== undefined) {
      if (changes.attachDocumentRef === null) final.attachments = [];
      else {
        const doc = await this.wa.getDocument(changes.attachDocumentRef);
        const contact = (await this.wa.getContact(conv.contactId))!;
        if (!doc) throw new WaActionError("Document not found");
        const problems = verifyDocumentSend({ doc, businessId: business.id, customerWaId: contact.waId, jobReference: changes.jobReference ?? "", recipientVerifiedBy: changes.recipientVerifiedByOwner ? "owner" : undefined });
        if (problems.length) throw new WaActionError(problems.join(" "));
        final.attachments = [{ filename: doc.filename, sha256: doc.sha256, size: doc.size, mimeType: doc.mimeType, documentRef: doc.ref }];
      }
    }
    final.actions = [...new Set<WaAction>([...current.final.actions.filter((a) => a !== "fixed_price_quote" && a !== "document_delivery"), ...deriveActions(final)])];
    const quote = draft.quotationId ? await this.wa.getQuote(draft.quotationId) : null;
    const check = checkDraft({ body: final.body, business, allBusinesses: await this.repo.listBusinesses(), allowedAmounts: allowedAmounts(quote, [...(final.quotationTotalPence != null ? [final.quotationTotalPence] : []), ...profileAmounts(business)]), availabilityVerified: true, signature: "", authoredByAi: false });
    const versions = await this.wa.listVersions(draft.id);
    const v: WaDraftVersion = { id: newId(), draftId, version: versions.length + 1, author: userId, final, contentHash: await hashWaFinal(final), createdAt: this.now().toISOString(), blocks: [...check.blocks, ...blocks], warnings: check.warnings };
    await this.wa.revokeApprovals(versions.map((x) => x.id), this.now().toISOString());
    await this.wa.addVersion(v);
    await this.wa.updateDraft(draft.id, { currentVersionId: v.id });
    if (turn.state === "approved" || turn.state === "failed") await this.wa.transitionTurn(turn.id, "awaiting_approval", userId, "Edited");
    await this.audit(userId, draft.businessId, "wa_draft", draft.id, "edited", { version: v.version });
    const ai = versions.find((x) => x.author === "ai");
    if (ai && changes.body) {
      const items = analyseEdit(ai.final.body, final.body);
      if (items.length) await this.wa.addFeedback({ id: newId(), draftId, businessId: draft.businessId, items, status: "suggested", at: v.createdAt });
    }
    return v;
  }

  async reject(draftId: Id, userId: Id, reason: string) {
    const { draft, turn, current } = await this.loadDraft(draftId, userId);
    await this.wa.revokeApprovals([current.id], this.now().toISOString());
    if (turn.state === "approved") await this.wa.transitionTurn(turn.id, "awaiting_approval", userId);
    await this.wa.transitionTurn(turn.id, "closed", userId, `Rejected: ${reason}`);
    await this.audit(userId, draft.businessId, "wa_draft", draft.id, "rejected", { reason });
  }

  async regenerate(draftId: Id, userId: Id, o: { tone?: ToneInstruction | null; instructions?: string | null; availability?: string | null; quotePence?: Pence | null }) {
    const { turn } = await this.loadDraft(draftId, userId);
    if (turn.kind !== "reply") throw new WaActionError("Only replies to customer messages can be regenerated");
    if (turn.state === "approved") await this.wa.transitionTurn(turn.id, "awaiting_approval", userId, "Regenerating");
    if (!["awaiting_approval", "human_takeover", "automation_paused", "no_reply_required"].includes((await this.wa.getTurn(turn.id))!.state)) throw new WaActionError("This message can't be regenerated now");
    return this.pipeline.process(turn.id, { tone: o.tone, ownerInstructions: o.instructions, ownerAvailability: o.availability, ownerQuotePence: o.quotePence, actor: userId });
  }

  /** A person writes and sends a message themselves (manual response mode). Still checked for leaks, window and opt-out. */
  async reply(conversationId: Id, userId: Id, body: string, idempotencyKey: string) {
    const conv = await this.conv(conversationId, userId);
    if (!body.trim()) throw new WaActionError("Message is empty");
    const business = (await this.repo.getBusiness(conv.businessId))!;
    const check = checkDraft({ body, business, allBusinesses: await this.repo.listBusinesses(), allowedAmounts: new Set(moneyMentions(body)), availabilityVerified: true, signature: "", authoredByAi: false });
    if (check.blocks.length) throw new WaActionError(check.blocks.join("; "));
    const number = (await this.wa.getNumber(conv.numberId))!;
    const contact = (await this.wa.getContact(conv.contactId))!;
    // Answering the open batch: it is now handled by a person.
    const open = await this.wa.openTurn(conv.id);
    if (open) {
      const d = await this.wa.getDraftForTurn(open.id);
      if (d) await this.wa.revokeApprovals((await this.wa.listVersions(d.id)).map((v) => v.id), this.now().toISOString());
      if (["awaiting_approval", "human_takeover", "automation_paused", "received", "failed"].includes(open.state)) await this.wa.transitionTurn(open.id, "closed", userId, "Answered by hand");
      else if (["awaiting_more_messages", "queued", "approved", "analysing", "classified", "response_generated", "compliance_checked", "automatically_authorised", "queued_for_sending"].includes(open.state)) await this.wa.transitionTurn(open.id, "superseded", userId, "Answered by hand");
    }
    const final: WaFinalMessage = { numberId: number.id, from: number.displayPhone, to: contact.waId, kind: "text", body, attachments: [], quotationTotalPence: moneyMentions(body).length ? Math.max(...moneyMentions(body)) : null, bookingCommitments: [], actions: ["other"] };
    const r = await this.pipeline.systemMessage(conv, final, { how: "approved_by", actor: userId, notes: ["Written by hand in the dashboard"] });
    void idempotencyKey;
    if (r.outcome) await this.pipeline.afterSend(conv.id, final, r.outcome);
    return r;
  }

  /** Send an approved template (e.g. after the 24-hour window has closed). */
  async sendTemplate(conversationId: Id, userId: Id, templateId: Id, variables: string[]) {
    const conv = await this.conv(conversationId, userId);
    const t = (await this.wa.listTemplates(conv.businessId)).find((x) => x.id === templateId);
    if (!t) throw new WaActionError("Template not found for this business");
    const number = (await this.wa.getNumber(conv.numberId))!;
    const contact = (await this.wa.getContact(conv.contactId))!;
    const final: WaFinalMessage = { numberId: number.id, from: number.displayPhone, to: contact.waId, kind: "template", body: renderTemplate(t.body, variables), template: { name: t.name, language: t.language, category: t.category, variables }, attachments: [], quotationTotalPence: null, bookingCommitments: [], actions: [purposeAction(t.purpose)] };
    return this.pipeline.systemMessage(conv, final, { how: "approved_by", actor: userId, notes: [`Template ${t.name} sent by hand`] });
  }

  // ------------------------------------------------------------------ takeover and pauses
  async setControl(conversationId: Id, userId: Id, control: ControlMode) {
    const conv = await this.conv(conversationId, userId);
    const open = await this.wa.openTurn(conv.id);
    if (control !== "ai" && open && ["received", "awaiting_more_messages", "queued", "analysing", "classified", "response_generated", "compliance_checked", "automatically_authorised", "queued_for_sending"].includes(open.state)) {
      // Stop anything pending immediately.
      const d = await this.wa.getDraftForTurn(open.id);
      if (d) await this.wa.revokeApprovals((await this.wa.listVersions(d.id)).map((v) => v.id), this.now().toISOString());
      if (control === "manual") await this.wa.transitionTurn(open.id, "human_takeover", userId, "Taken over");
    }
    if (control === "manual" && open?.state === "approved") await this.wa.transitionTurn(open.id, "human_takeover", userId, "Taken over");
    if (control === "ai" && open && ["human_takeover", "automation_paused"].includes(open.state)) {
      await this.wa.transitionTurn(open.id, "queued", userId, "Returned to AI");
      await this.wa.updateTurn(open.id, { readyAt: this.now().toISOString() });
    }
    await this.wa.updateConversation(conv.id, { control, ...(control === "ai" ? { takenOverBy: undefined, takenOverAt: undefined } : { takenOverBy: userId, takenOverAt: this.now().toISOString() }) });
    await this.audit(userId, conv.businessId, "wa_conversation", conv.id, `control:${control}`);
  }

  async pauseCustomer(contactId: Id, userId: Id, paused: boolean) {
    const c = await this.wa.getContact(contactId);
    if (!c) throw new WaActionError("Customer not found");
    await this.need(userId, c.businessId, "approver");
    await this.wa.updateContact(contactId, { aiPaused: paused });
    await this.audit(userId, c.businessId, "wa_contact", contactId, paused ? "ai_paused" : "ai_resumed");
  }

  async pauseBusiness(businessId: Id, userId: Id, paused: boolean) {
    await this.need(userId, businessId, "approver");
    const s = await this.wa.getAutomation(businessId);
    await this.wa.saveAutomation({ ...s, paused, updatedAt: this.now().toISOString() });
    await this.audit(userId, businessId, "wa_automation", businessId, paused ? "ai_paused" : "ai_resumed");
  }

  /** Emergency stop for ALL WhatsApp automation. Any approver can switch it on; only the group owner can switch it off. */
  async killSwitch(userId: Id, on: boolean): Promise<WaSettings> {
    if (on) {
      const ms = await this.repo.memberships(userId);
      if (!ms.some((m) => m.role === "owner" || m.role === "approver")) throw new WaActionError("Not authorised");
    } else await this.groupOwner(userId);
    const s = await this.wa.updateWaSettings({ killSwitch: on, killSwitchBy: userId, killSwitchAt: this.now().toISOString() });
    if (on) for (const t of await this.wa.listTurns({ states: ["automatically_authorised"] })) {
      const d = await this.wa.getDraftForTurn(t.id);
      if (d) await this.wa.revokeApprovals([d.currentVersionId], this.now().toISOString());
      await this.wa.transitionTurn(t.id, "automation_paused", userId, "Emergency stop");
    }
    await this.audit(userId, null, "wa_settings", "system", on ? "kill_switch_on" : "kill_switch_off");
    return s;
  }

  async assign(conversationId: Id, userId: Id, assignee: Id | null) {
    const conv = await this.conv(conversationId, userId, "owner");
    if (assignee && !(await canAct(this.repo, assignee, conv.businessId, "approver"))) throw new WaActionError("Assignee has no access to this business");
    await this.wa.updateConversation(conv.id, { assignedTo: assignee });
    await this.audit(userId, conv.businessId, "wa_conversation", conv.id, "assigned", { assignee });
  }

  // ------------------------------------------------------------------ automation settings (owner)
  async setMode(businessId: Id, userId: Id, mode: AutomationMode, phrase?: string) {
    await this.need(userId, businessId, "owner");
    const s = await this.wa.getAutomation(businessId);
    if (mode > 1 && phrase !== MODE_PHRASE) throw new WaActionError(`Type "${MODE_PHRASE}" to switch on automatic replies`);
    const next: WaAutomationSettings = { ...s, mode, ...(mode > 1 ? { modeAuthorisedBy: userId, modeAuthorisedAt: this.now().toISOString() } : { modeAuthorisedBy: undefined, modeAuthorisedAt: undefined }), updatedAt: this.now().toISOString() };
    await this.wa.saveAutomation(next);
    await this.audit(userId, businessId, "wa_automation", businessId, `mode:${mode}`);
    return next;
  }

  async setPermission(businessId: Id, userId: Id, action: WaAction, enabled: boolean) {
    await this.need(userId, businessId, "owner");
    if (enabled && NEVER_AUTOMATIC.has(action)) throw new WaActionError(`"${action.replace(/_/g, " ")}" always needs a person to approve it`);
    const s = await this.wa.getAutomation(businessId);
    const permissions: PermissionEntry[] = s.permissions.map((p) => (p.action === action ? { ...p, enabled } : p));
    await this.wa.saveAutomation({ ...s, permissions, updatedAt: this.now().toISOString() });
    await this.audit(userId, businessId, "wa_automation", businessId, `permission:${action}:${enabled ? "on" : "off"}`);
  }

  async updateAutomation(businessId: Id, userId: Id, patch: Partial<Pick<WaAutomationSettings, "batchQuietSeconds" | "batchMaxWaitSeconds" | "sendSafetyGuidanceImmediately" | "safetyTextsApproved" | "disclosureText" | "maxAutoPerConversationPerHour">>) {
    await this.need(userId, businessId, "owner");
    const s = await this.wa.getAutomation(businessId);
    const clean = { ...patch };
    if (clean.batchQuietSeconds != null) clean.batchQuietSeconds = Math.min(60, Math.max(0, Math.round(clean.batchQuietSeconds)));
    if (clean.batchMaxWaitSeconds != null) clean.batchMaxWaitSeconds = Math.min(300, Math.max(10, Math.round(clean.batchMaxWaitSeconds)));
    if (clean.maxAutoPerConversationPerHour != null) clean.maxAutoPerConversationPerHour = Math.min(10, Math.max(0, Math.round(clean.maxAutoPerConversationPerHour)));
    if (clean.disclosureText != null && clean.disclosureText.trim().length < 20) throw new WaActionError("The disclosure must clearly say this is an automated assistant");
    await this.wa.saveAutomation({ ...s, ...clean, updatedAt: this.now().toISOString() });
    await this.audit(userId, businessId, "wa_automation", businessId, "updated", clean as Record<string, unknown>);
  }

  async authoriseLive(userId: Id, phrase: string) {
    await this.groupOwner(userId);
    if (phrase !== LIVE_PHRASE) throw new WaActionError(`Type "${LIVE_PHRASE}"`);
    await this.wa.updateWaSettings({ sendingMode: "live", liveAuthorisedBy: userId, liveAuthorisedAt: this.now().toISOString() });
    await this.audit(userId, null, "wa_settings", "system", "live_authorised");
  }

  async updateSettings(userId: Id, patch: Partial<Pick<WaSettings, "analysePhotos" | "transcribeVoiceNotes" | "approvalTtlMinutes">>) {
    await this.groupOwner(userId);
    const clean = { ...patch };
    if (clean.approvalTtlMinutes != null) clean.approvalTtlMinutes = Math.min(1440, Math.max(5, Math.round(clean.approvalTtlMinutes)));
    await this.wa.updateWaSettings(clean);
    await this.audit(userId, null, "wa_settings", "system", "updated", clean as Record<string, unknown>);
  }

  // ------------------------------------------------------------------ numbers
  /** Owner authorises reading (and separately sending) for a connected number. */
  async authoriseNumber(numberId: Id, userId: Id, what: "read" | "send", on: boolean) {
    const n = await this.wa.getNumber(numberId);
    if (!n) throw new WaActionError("Number not found");
    await this.need(userId, n.businessId, "owner");
    if (what === "send" && on && !n.authorised) throw new WaActionError("Authorise reading first");
    await this.wa.updateNumber(numberId, what === "read" ? { authorised: on, ...(on && !n.connectedAt ? { connectedAt: this.now().toISOString() } : {}), ...(!on ? { sendEnabled: false } : {}) } : { sendEnabled: on });
    await this.audit(userId, n.businessId, "wa_number", numberId, `${what}:${on ? "on" : "off"}`);
  }

  async refreshNumberHealth(numberId: Id, userId: Id) {
    const n = await this.wa.getNumber(numberId);
    if (!n || !this.provider) throw new WaActionError("Not available");
    await this.need(userId, n.businessId, "owner");
    const h = await this.provider.numberHealth(n);
    await this.wa.updateNumber(n.id, { qualityRating: (h.qualityRating as WaConversation["priority"] & string) as never, messagingLimitTier: h.messagingLimitTier, verifiedName: h.verifiedName, status: n.status === "pending" ? "connected" : n.status });
    return h;
  }

  // ------------------------------------------------------------------ templates
  async saveTemplate(userId: Id, t: Omit<WaTemplate, "updatedAt" | "metaStatus"> & { metaStatus?: WaTemplate["metaStatus"] }) {
    await this.need(userId, t.businessId, "owner");
    if (!/^[a-z0-9_]{1,512}$/.test(t.name)) throw new WaActionError("Template names are lower-case letters, numbers and underscores");
    if (t.purpose === "review_request" && INCENTIVE.test(t.body)) throw new WaActionError("Review requests must not offer anything in return for a review");
    if (t.category === "UTILITY" && looksPromotional(t.body)) throw new WaActionError("This wording is promotional — Meta would class it as marketing");
    const existing = (await this.wa.listTemplates(t.businessId)).find((x) => x.id === t.id);
    // Only Meta's own answer (webhook or sync) can mark a template approved; changed text needs approval again.
    const metaStatus = existing && existing.body === t.body && existing.category === t.category && existing.name === t.name && existing.language === t.language ? existing.metaStatus : "DRAFT";
    if (existing && existing.businessId !== t.businessId) throw new WaActionError("Template belongs to another business");
    await this.wa.saveTemplate({ ...t, metaStatus, updatedAt: this.now().toISOString() });
    await this.audit(userId, t.businessId, "wa_template", t.id, existing ? "updated" : "created", { name: t.name, metaStatus });
  }

  /** Pull status/category from Meta. Only Meta's answer marks a template APPROVED. */
  async syncTemplates(businessId: Id, userId: Id) {
    await this.need(userId, businessId, "owner");
    if (!this.provider) throw new WaActionError("WhatsApp is not connected");
    const number = (await this.wa.listNumbers()).find((n) => n.businessId === businessId && n.authorised);
    if (!number) throw new WaActionError("No connected number for this business");
    const remote = await this.provider.listTemplates(number);
    const local = await this.wa.listTemplates(businessId);
    let updated = 0;
    for (const r of remote) {
      const l = local.find((x) => x.name === r.name && x.language === r.language);
      if (l) { await this.wa.saveTemplate({ ...l, metaStatus: r.metaStatus, category: r.category, metaTemplateId: r.metaTemplateId, body: r.body || l.body, updatedAt: this.now().toISOString() }); updated++; }
    }
    return { remote: remote.length, updated };
  }

  // ------------------------------------------------------------------ bookings, jobs, CRM
  async confirmBooking(conversationId: Id, userId: Id, b: { reference: string; window: string; reminderAt?: string }) {
    const conv = await this.conv(conversationId, userId);
    if (!b.reference.trim() || !b.window.trim()) throw new WaActionError("Booking reference and time window are required");
    await this.wa.updateConversation(conv.id, { confirmedBooking: { reference: b.reference.trim(), window: b.window.trim(), confirmedBy: userId, confirmedAt: this.now().toISOString() }, stage: nextStage(conv.stage, "booking_confirmed", "owner") });
    for (const f of await this.wa.listFollowUps({ conversationId, status: "scheduled" })) if (f.trigger !== "appointment_reminder") await this.wa.saveFollowUp({ ...f, status: "cancelled", cancelReason: "Booking confirmed" });
    if (b.reminderAt) await this.wa.saveFollowUp({ id: newId(), conversationId, businessId: conv.businessId, trigger: "appointment_reminder", dueAt: b.reminderAt, sequence: 1, status: "scheduled", createdAt: this.now().toISOString() });
    await this.audit(userId, conv.businessId, "wa_conversation", conv.id, "booking_confirmed", { reference: b.reference });
  }

  async cancelBooking(conversationId: Id, userId: Id) {
    const conv = await this.conv(conversationId, userId);
    if (!conv.confirmedBooking) throw new WaActionError("No booking to cancel");
    await this.wa.updateConversation(conv.id, { confirmedBooking: { ...conv.confirmedBooking, cancelled: true } });
    for (const f of await this.wa.listFollowUps({ conversationId, status: "scheduled" })) if (f.trigger === "appointment_reminder") await this.wa.saveFollowUp({ ...f, status: "cancelled", cancelReason: "Booking cancelled" });
    await this.audit(userId, conv.businessId, "wa_conversation", conv.id, "booking_cancelled");
  }

  /** Owner confirms the job is done. Every completed job gets the same review request (no cherry-picking). */
  async markJobCompleted(conversationId: Id, userId: Id) {
    const conv = await this.conv(conversationId, userId);
    const business = (await this.repo.getBusiness(conv.businessId))!;
    await this.wa.updateConversation(conv.id, { jobCompletedAt: this.now().toISOString(), jobCompletedSource: "owner", stage: nextStage(conv.stage, "job_completed", "owner") });
    if (business.profile.reviewLink && !conv.reviewRequestedAt)
      await this.wa.saveFollowUp({ id: newId(), conversationId, businessId: conv.businessId, trigger: "review_request", dueAt: new Date(this.now().getTime() + 2 * 3600_000).toISOString(), sequence: 1, status: "scheduled", createdAt: this.now().toISOString() });
    await this.audit(userId, conv.businessId, "wa_conversation", conv.id, "job_completed");
  }

  async setStage(conversationId: Id, userId: Id, stage: ConversationStage) {
    const conv = await this.conv(conversationId, userId);
    await this.wa.updateConversation(conv.id, { stage });
    if (stage === "closed" || stage === "unsuccessful") for (const f of await this.wa.listFollowUps({ conversationId, status: "scheduled" })) await this.wa.saveFollowUp({ ...f, status: "cancelled", cancelReason: `Conversation ${stage}` });
    await this.audit(userId, conv.businessId, "wa_conversation", conv.id, `stage:${stage}`);
  }

  async resolveComplaint(conversationId: Id, userId: Id) {
    const conv = await this.conv(conversationId, userId, "owner");
    await this.wa.updateConversation(conv.id, { openComplaint: false, tags: conv.tags.filter((t) => t !== "complaint") });
    await this.audit(userId, conv.businessId, "wa_conversation", conv.id, "complaint_resolved");
  }

  async recordOptOut(contactId: Id, userId: Id, optedOut: boolean) {
    const c = await this.wa.getContact(contactId);
    if (!c) throw new WaActionError("Customer not found");
    await this.need(userId, c.businessId, "approver");
    await this.wa.updateContact(contactId, optedOut ? { optedOut: true, optedOutAt: this.now().toISOString() } : { optedOut: false });
    await this.audit(userId, c.businessId, "wa_contact", contactId, optedOut ? "opted_out_by_owner" : "opt_out_withdrawn");
  }

  async decideFeedback(feedbackId: Id, userId: Id, accept: boolean) {
    const f = (await this.wa.listFeedback()).find((x) => x.id === feedbackId);
    if (!f) throw new WaActionError("Not found");
    await this.need(userId, f.businessId, "owner");
    await this.wa.addFeedback({ ...f, id: newId(), status: accept ? "accepted" : "dismissed", at: this.now().toISOString() });
    await this.audit(userId, f.businessId, "wa_feedback", f.id, accept ? "accepted" : "dismissed");
  }
}

export function purposeAction(p: WaTemplate["purpose"]): WaAction {
  switch (p) {
    case "quote_follow_up": case "commercial_follow_up": case "info_request_follow_up": return "quote_follow_up";
    case "appointment_confirmation": return "booking_confirmation";
    case "appointment_reminder": case "collection_reminder": case "engineer_visit_reminder": return "appointment_reminder";
    case "documentation_notification": return "document_delivery";
    case "review_request": return "review_request";
    case "job_completion": return "service_information";
    case "payment_reminder": return "payment_procedure";
    default: return "other";
  }
}

const TRIGGER_PURPOSE: Record<string, WaTemplate["purpose"][]> = {
  quote_sent: ["quote_follow_up"],
  commercial_proposal_sent: ["commercial_follow_up", "quote_follow_up"],
  info_requested: ["info_request_follow_up"],
  booking_proposed: ["quote_follow_up"],
  appointment_reminder: ["appointment_reminder", "collection_reminder", "engineer_visit_reminder"],
  review_request: ["review_request"],
  payment_reminder: ["payment_reminder"],
};

/**
 * Scheduler step for WhatsApp follow-ups, reminders and review requests. Each due item becomes a
 * system message: automatic only when the business is in mode 3 with that action switched on and an
 * approved template fits; otherwise it waits for the owner. Stops on reply, opt-out, booking or close.
 */
export async function runWaHousekeeping(repo: Repository, wa: WaRepository, pipeline: WaPipeline, now: Date) {
  const report = { drafted: 0, sent: 0, cancelled: 0 };
  const settings = await wa.getWaSettings();
  for (const f of await wa.listFollowUps({ status: "scheduled" })) {
    if (f.dueAt > now.toISOString()) continue;
    const conv = await wa.getConversation(f.conversationId);
    const contact = conv ? await wa.getContact(conv.contactId) : null;
    const business = conv ? await repo.getBusiness(conv.businessId) : null;
    const cancel = async (reason: string) => { await wa.saveFollowUp({ ...f, status: "cancelled", cancelReason: reason }); report.cancelled++; };
    if (!conv || !contact || !business?.active) { await cancel("Conversation unavailable"); continue; }
    if (contact.optedOut) { await cancel("Customer opted out"); continue; }
    if (["closed", "unsuccessful"].includes(conv.stage)) { await cancel("Conversation closed"); continue; }
    if (["quote_sent", "info_requested", "commercial_proposal_sent", "booking_proposed"].includes(f.trigger) && ["booking_confirmed", "job_completed", "payment_received"].includes(conv.stage)) { await cancel("Customer booked"); continue; }
    if (f.trigger === "appointment_reminder" && (!conv.confirmedBooking || conv.confirmedBooking.cancelled)) { await cancel("No confirmed booking"); continue; }
    if (f.trigger === "review_request" && (!conv.jobCompletedAt || !business.profile.reviewLink || conv.reviewRequestedAt || conv.openComplaint)) { await cancel(conv.openComplaint ? "Open complaint — owner to decide" : "Not eligible"); continue; }
    if (settings.killSwitch) continue; // stays scheduled until the stop is lifted

    const number = (await wa.getNumber(conv.numberId))!;
    const auto = await wa.getAutomation(conv.businessId);
    const purposes = TRIGGER_PURPOSE[f.trigger] ?? [];
    const template = (await wa.listTemplates(conv.businessId)).find((t) => purposes.includes(t.purpose) && t.metaStatus === "APPROVED" && t.active && t.ownerApproved);
    const first = contact.name?.split(" ")[0] ?? contact.profileName?.split(" ")[0] ?? "there";
    const vars = template ? templateVariables(template, { first, window: conv.confirmedBooking?.window ?? "", link: business.profile.reviewLink ?? "", business: business.profile.tradingName }) : null;
    const action: WaAction = f.trigger === "appointment_reminder" ? "appointment_reminder" : f.trigger === "review_request" ? "review_request" : "quote_follow_up";
    const open = windowOpen(conv, now);
    let final: WaFinalMessage;
    const holdReasons: string[] = [];
    if (template && vars) {
      final = { numberId: number.id, from: number.displayPhone, to: contact.waId, kind: "template", body: renderTemplate(template.body, vars), template: { name: template.name, language: template.language, category: template.category, variables: vars }, attachments: [], quotationTotalPence: null, bookingCommitments: action === "appointment_reminder" && conv.confirmedBooking ? [conv.confirmedBooking.window] : [], actions: [action] };
      if (template.category === "MARKETING") holdReasons.push("Template is categorised as marketing by Meta — not sent automatically.");
    } else {
      const text = fallbackText(f.trigger, first, conv, business.profile.reviewLink);
      final = { numberId: number.id, from: number.displayPhone, to: contact.waId, kind: "text", body: text, attachments: [], quotationTotalPence: null, bookingCommitments: action === "appointment_reminder" && conv.confirmedBooking ? [conv.confirmedBooking.window] : [], actions: [action] };
      if (!open) holdReasons.push(`No approved "${purposes[0]?.replace(/_/g, " ")}" template and the 24-hour window is closed — add and get a template approved, or message by hand.`);
    }
    const p = auto.permissions.find((x) => x.action === action);
    if (auto.paused) holdReasons.push("AI is paused for this business.");
    if (auto.mode < 3 || !auto.modeAuthorisedAt) holdReasons.push("Automatic follow-ups need mode 3.");
    if (!p?.enabled) holdReasons.push(`"${action.replace(/_/g, " ")}" is not switched on for automatic sending.`);
    if (conv.control !== "ai") holdReasons.push("A person is handling this conversation.");
    if (contact.aiPaused) holdReasons.push("AI is paused for this customer.");
    if (f.trigger === "review_request" && INCENTIVE.test(final.body)) holdReasons.push("Review request mentions an incentive.");
    const r = await pipeline.systemMessage(conv, final, { how: holdReasons.length ? "hold" : "automatic", holdReasons, notes: [`Scheduled ${f.trigger.replace(/_/g, " ")} (follow-up ${f.sequence})`] });
    await wa.saveFollowUp({ ...f, status: r.outcome ? "done" : "drafted" });
    if (r.outcome && (r.outcome.status === "sent" || r.outcome.status === "sent_sandbox")) report.sent++; else report.drafted++;
    // One more quote follow-up after 5 days, never more than two.
    if (f.trigger === "quote_sent" && f.sequence === 1)
      await wa.saveFollowUp({ id: newId(), conversationId: f.conversationId, businessId: f.businessId, trigger: f.trigger, dueAt: new Date(now.getTime() + 5 * 24 * 3600_000).toISOString(), sequence: 2, status: "scheduled", createdAt: now.toISOString() });
  }
  return report;
}

function templateVariables(t: WaTemplate, v: { first: string; window: string; link: string; business: string }): string[] | null {
  const out = t.variables.map((label) => {
    const l = label.toLowerCase();
    if (/name/.test(l)) return v.first;
    if (/window|time|date|slot/.test(l)) return v.window;
    if (/link|url|review/.test(l)) return v.link;
    if (/business|company/.test(l)) return v.business;
    return "";
  });
  return out.every((x) => x.trim()) ? out : null;
}

function fallbackText(trigger: string, first: string, conv: WaConversation, link?: string): string {
  switch (trigger) {
    case "quote_sent": case "commercial_proposal_sent": case "booking_proposed":
      return `Hi ${first}, just following up on the quotation we sent. Let us know if you'd like to go ahead or if you have any questions — happy to help.`;
    case "info_requested":
      return `Hi ${first}, just checking in — if you can send over the details we asked for, we'll get a price back to you.`;
    case "appointment_reminder":
      return `Hi ${first}, a quick reminder that your appointment is booked for ${conv.confirmedBooking?.window ?? ""}. Reply here if anything has changed.`;
    case "review_request":
      return `Thank you for choosing us. If you have a moment, we'd really appreciate a Google review: ${link ?? ""}`;
    default:
      return `Hi ${first}, just following up on your enquiry.`;
  }
}
