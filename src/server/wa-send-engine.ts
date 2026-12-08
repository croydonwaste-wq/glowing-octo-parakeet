import type { Id } from "../core/types.ts";
import type { WaApproval, WaConversation, WaDraftVersion, WaSendRecord } from "../core/wa/types.ts";
import { conversationFingerprint, verifyWaApproval } from "../core/wa/approval.ts";
import { checkCompliance } from "../core/wa/compliance.ts";
import { NEVER_AUTOMATIC, deriveActions } from "../core/wa/permissions.ts";
import { nextStage } from "../core/wa/memory.ts";
import { sha256Hex } from "../core/approval.ts";
import type { WaProvider } from "../providers/whatsapp-cloud.ts";
import { ProviderError } from "../providers/types.ts";
import { canAct, type Repository } from "./repository.ts";
import type { WaRepository } from "./wa-repository.ts";
import type { AttachmentStore } from "./send-engine.ts";
import { newId } from "./memory-repository.ts";

export class WaSendRefused extends Error {
  constructor(public reasons: string[]) {
    super(`WhatsApp send refused: ${reasons.join(" ")}`);
  }
}

export type WaSendOutcome =
  | { status: "sent"; record: WaSendRecord }
  | { status: "sent_sandbox"; record: WaSendRecord }
  | { status: "already_sent"; record: WaSendRecord }
  | { status: "failed"; record: WaSendRecord; error: string; retryable: boolean };

export interface WaSendDeps {
  repo: Repository;
  wa: WaRepository;
  /** Not called at all in sandbox mode. */
  provider?: WaProvider;
  attachments?: AttachmentStore;
  now?: () => Date;
}

const UNCONFIRMED = "WhatsApp may already have accepted this message but did not confirm it. It will not be resent automatically; check the conversation on your phone first.";

/**
 * The only code path that sends a WhatsApp message. It trusts nobody: the AI, the dashboard, the
 * pipeline and the approval record are all re-checked here immediately before contacting Meta.
 */
export class WaSendEngine {
  private now: () => Date;
  constructor(private d: WaSendDeps) {
    this.now = d.now ?? (() => new Date());
  }

  async send(args: { versionId: Id; actor: Id | "automation"; idempotencyKey: string }): Promise<WaSendOutcome> {
    const { repo, wa } = this.d;
    const version = await wa.getVersion(args.versionId);
    if (!version) throw new WaSendRefused(["Message version not found."]);
    const draft = await wa.getDraft(version.draftId);
    const turn = draft ? await wa.getTurn(draft.turnId) : null;
    const conv = draft ? await wa.getConversation(draft.conversationId) : null;
    if (!draft || !turn || !conv) throw new WaSendRefused(["Conversation data incomplete."]);
    const contact = await wa.getContact(conv.contactId);
    const number = await wa.getNumber(version.final.numberId);
    const business = await repo.getBusiness(draft.businessId);
    if (!contact || !number || !business) throw new WaSendRefused(["Customer, number or business not found."]);

    const prior = await wa.getSendForVersion(version.id);
    if (prior && (prior.status === "accepted" || prior.status === "simulated")) return { status: "already_sent", record: prior };

    const reasons: string[] = [];
    const approval = await wa.getApprovalForVersion(version.id);
    const settings = await wa.getWaSettings();
    const shared = await repo.getSettings();

    // 1. Who is sending.
    if (args.actor === "automation") {
      reasons.push(...(await this.automationStillAllowed(approval, version, conv, contact.aiPaused)));
    } else {
      if (!(await canAct(repo, args.actor, draft.businessId, "approver"))) reasons.push("You are not authorised to send for this business.");
      if (approval?.approvedBy === "automation") reasons.push("This message was authorised for automatic sending, not by you — approve it yourself first.");
    }

    // 2. Exact version, approved, conversation unchanged.
    if (draft.currentVersionId !== version.id) reasons.push("This is not the latest version of the message.");
    if (version.blocks.length) reasons.push(`Message has unresolved blocks: ${version.blocks.join("; ")}`);
    if (business.id !== number.businessId || conv.businessId !== business.id || conv.numberId !== number.id) reasons.push("Business, number and conversation do not match.");
    if (!business.active) reasons.push("Business is not active.");
    const inbound = (await wa.listMessages(conv.id)).filter((m) => m.direction === "inbound").map((m) => m.id);
    reasons.push(...(await verifyWaApproval({ approval, final: version.final, currentFingerprint: await conversationFingerprint(inbound), now: this.now() })));

    // 3. WhatsApp messaging rules (window, templates, opt-out, number health).
    const template = version.final.template ? (await wa.listTemplates(business.id)).find((t) => t.name === version.final.template!.name && t.language === version.final.template!.language) : null;
    const compliance = checkCompliance({ final: version.final, number, contact, conversation: conv, template, now: this.now(), isReply: turn.kind === "reply" });
    reasons.push(...compliance.reasons);

    // 4. Attachments: re-hash the exact bytes.
    const files: { filename: string; mimeType: string; content: Uint8Array }[] = [];
    for (const a of version.final.attachments) {
      const stored = await this.d.attachments?.get(a.sha256);
      if (!stored) { reasons.push(`Attachment ${a.filename} is unavailable.`); continue; }
      if ((await sha256Hex(stored.content)) !== a.sha256) { reasons.push(`Attachment ${a.filename} changed after approval.`); continue; }
      files.push(stored);
    }
    if (settings.sendingMode === "live" && !settings.liveAuthorisedAt) reasons.push("Live WhatsApp sending has not been authorised by the owner.");
    if (args.actor === "automation" && shared.aiPaused) reasons.push("AI processing is paused.");

    if (reasons.length) {
      await repo.audit({ at: this.now().toISOString(), actor: args.actor === "automation" ? "system" : args.actor, businessId: draft.businessId, entity: "wa_send", entityId: version.id, action: "refused", detail: { reasons } });
      if (approval && !approval.revokedAt) await wa.revokeApprovals([version.id], this.now().toISOString());
      if (turn.state === "approved" || turn.state === "automatically_authorised") await wa.transitionTurn(turn.id, "awaiting_approval", "system", "Send refused: " + reasons.join(" "));
      throw new WaSendRefused([...new Set(reasons)]);
    }

    // 5. Claim (one send per version and per idempotency key).
    let record: WaSendRecord;
    if (prior) {
      if (prior.status === "unknown") throw new WaSendRefused([UNCONFIRMED]);
      if (prior.status === "claimed" && this.now().getTime() - new Date(prior.updatedAt).getTime() < 120_000) throw new WaSendRefused(["This message is already being sent."]);
      record = prior;
    } else {
      const claim = await wa.claimSend({ id: newId(), approvalId: approval!.id, draftVersionId: version.id, idempotencyKey: args.idempotencyKey, status: "claimed", attempts: 0, createdAt: this.now().toISOString(), updatedAt: this.now().toISOString() });
      record = claim.record;
      if (!claim.claimed) {
        if (record.status === "accepted" || record.status === "simulated") return { status: "already_sent", record };
        throw new WaSendRefused(["This message is already being sent."]);
      }
    }
    const actorId = args.actor === "automation" ? "system" : args.actor;
    if (turn.state === "approved" || turn.state === "automatically_authorised" || turn.state === "failed") await wa.transitionTurn(turn.id, "queued_for_sending", actorId);
    await wa.transitionTurn(turn.id, "sending", "system");
    const author = args.actor === "automation" ? "ai" : args.actor;

    if (settings.sendingMode === "sandbox") {
      record = await wa.updateSend(record.id, { status: "simulated", attempts: record.attempts + 1, providerResponse: "Sandbox — not sent to WhatsApp" });
      await this.recordOutbound(version, conv, author, null, "simulated", turn.id);
      await wa.transitionTurn(turn.id, "sent_sandbox", "system");
      await repo.audit({ at: this.now().toISOString(), actor: actorId, businessId: business.id, entity: "wa_send", entityId: record.id, action: "simulated", detail: { automatic: args.actor === "automation" } });
      return { status: "sent_sandbox", record };
    }

    record = await wa.updateSend(record.id, { status: "submitted", attempts: record.attempts + 1 });
    try {
      if (!this.d.provider) throw new ProviderError("unavailable", "WhatsApp provider not configured");
      const mediaIds: string[] = [];
      for (const f of files) mediaIds.push(await this.d.provider.uploadMedia(number, f));
      const res = await this.d.provider.send(number, version.final, { mediaIds });
      record = await wa.updateSend(record.id, { status: "accepted", wamid: res.wamid, providerResponse: res.raw });
      await this.recordOutbound(version, conv, author, res.wamid, "accepted", turn.id);
      await wa.transitionTurn(turn.id, "sent", "system");
      await repo.audit({ at: this.now().toISOString(), actor: actorId, businessId: business.id, entity: "wa_send", entityId: record.id, action: "accepted", detail: { wamid: res.wamid, automatic: args.actor === "automation", billing: compliance.billing } });
      return { status: "sent", record };
    } catch (err) {
      const pe = err instanceof ProviderError ? err : new ProviderError("network", err instanceof Error ? err.message : String(err));
      record = await wa.updateSend(record.id, { status: pe.ambiguous ? "unknown" : "failed", providerResponse: `${pe.kind}: ${pe.message}` });
      if (pe.kind === "auth") await wa.updateNumber(number.id, { status: "token_expired", lastError: pe.message });
      await wa.transitionTurn(turn.id, "failed", "system", pe.message);
      await repo.addNotification({ id: newId(), at: this.now().toISOString(), businessId: business.id, emailId: null, level: "immediate", title: `WhatsApp message not sent — ${business.name}`, safeText: `A WhatsApp reply could not be ${pe.ambiguous ? "confirmed as sent" : "sent"} (${pe.kind}). Open the dashboard.`, channel: "dashboard" });
      await repo.audit({ at: this.now().toISOString(), actor: "system", businessId: business.id, entity: "wa_send", entityId: record.id, action: "failed", detail: { kind: pe.kind, message: pe.message } });
      return { status: "failed", record, error: pe.ambiguous ? `${pe.message}. ${UNCONFIRMED}` : pe.message, retryable: !pe.ambiguous && pe.kind !== "rejected" && pe.kind !== "auth" };
    }
  }

  /** Automatic sends re-check the switches that could have changed since the permission engine said yes. */
  private async automationStillAllowed(approval: WaApproval | null, version: WaDraftVersion, conv: WaConversation, customerPaused: boolean): Promise<string[]> {
    const r: string[] = [];
    if (!approval || approval.approvedBy !== "automation" || !approval.automationBasis) return ["No automatic authorisation for this message."];
    const settings = await this.d.wa.getWaSettings();
    const auto = await this.d.wa.getAutomation(conv.businessId);
    if (settings.killSwitch) r.push("Emergency stop is on.");
    const actions = new Set([...version.final.actions, ...deriveActions(version.final)]);
    // The fixed "a person will reply" acknowledgement is the one automatic message allowed after a takeover.
    const handoverAck = actions.size === 1 && actions.has("human_handover_ack") && version.author === "system";
    if (conv.control !== "ai" && !handoverAck) r.push("A person has taken over this conversation.");
    if (customerPaused) r.push("AI is paused for this customer.");
    if (auto.paused) r.push("AI is paused for this business.");
    // Owner-approved safety wording is the one thing allowed in any mode, behind its own switch.
    if (actions.size === 1 && actions.has("safety_guidance")) {
      if (!auto.sendSafetyGuidanceImmediately || !auto.safetyTextsApproved) r.push("Immediate safety guidance is not switched on.");
      if (version.author !== "system") r.push("Only the fixed safety text can be sent this way.");
      return r;
    }
    if (auto.mode < approval.automationBasis.mode || auto.mode === 1) r.push("Automation mode was lowered.");
    if (!auto.modeAuthorisedAt) r.push("Automation mode was not authorised by the owner.");
    for (const a of actions) {
      const p = auto.permissions.find((x) => x.action === a);
      if (NEVER_AUTOMATIC.has(a) || !p?.enabled || p.autoFromMode == null || auto.mode < p.autoFromMode) r.push(`"${a.replace(/_/g, " ")}" is no longer allowed automatically.`);
    }
    return r;
  }

  private async recordOutbound(version: WaDraftVersion, conv: WaConversation, author: Id, wamid: string | null, status: "simulated" | "accepted", turnId: Id) {
    const now = this.now().toISOString();
    const f = version.final;
    await this.d.wa.insertMessageIfNew({
      id: newId(), businessId: conv.businessId, conversationId: conv.id, numberId: f.numberId, direction: "outbound", author, wamid,
      type: f.kind === "template" ? "template" : f.attachments.length ? "document" : "text", text: f.body, at: now, receivedAt: now, status, statusAt: now, turnId,
      templateName: f.template?.name,
    });
    const isAi = author === "ai" || version.author === "ai";
    const stage = f.quotationTotalPence != null ? nextStage(conv.stage, "quotation_sent", "system") : f.actions.includes("review_request") ? nextStage(conv.stage, "review_requested", "system") : conv.stage;
    await this.d.wa.updateConversation(conv.id, { lastOutboundAt: now, stage, ...(isAi ? { disclosed: true } : {}), ...(f.actions.includes("review_request") ? { reviewRequestedAt: now } : {}) });
  }
}
