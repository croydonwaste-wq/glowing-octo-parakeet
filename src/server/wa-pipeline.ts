import type { Business, Id, Pence, Vertical } from "../core/types.ts";
import type { WaAutomationSettings, WaContact, WaConversation, WaDraft, WaDraftVersion, WaFinalMessage, WaMessage, WaNumber, WaTurn, WaAction } from "../core/wa/types.ts";
import type { InboundWaMessage, WaProvider, WaStatusEvent, WaWebhookBatch } from "../providers/whatsapp-cloud.ts";
import type { Transcriber } from "../providers/transcription.ts";
import type { WaLlm, WaChatLine } from "../ai/wa-llm.ts";
import type { WaAnalysis } from "../ai/wa-schemas.ts";
import type { ToneInstruction } from "../ai/llm.ts";
import type { Repository } from "./repository.ts";
import type { WaRepository } from "./wa-repository.ts";
import type { WaSendEngine, WaSendOutcome } from "./wa-send-engine.ts";
import { WaSendRefused } from "./wa-send-engine.ts";
import { newId } from "./memory-repository.ts";
import { customerFacingQuote, scanAttachment } from "./pipeline.ts";
import { notify, type NotificationChannel } from "./notifier.ts";
import { assessSafety, maxPriority } from "../core/safety.ts";
import { detectInjection, redactSensitive } from "../core/untrusted.ts";
import { VERTICAL_FIELDS, missingFields } from "../core/verticals.ts";
import { calculateQuote, allowedAmounts, formatGBP, type Quote, type PricingRule } from "../core/quotation.ts";
import { checkDraft, profileAmounts } from "../core/validators.ts";
import { assessReview } from "../core/review.ts";
import { hashWaFinal, conversationFingerprint } from "../core/wa/approval.ts";
import { checkCompliance, detectAiQuestion, detectHumanRequest, detectMarketingOptIn, detectOptOut, windowOpen } from "../core/wa/compliance.ts";
import { decideAutomation, deriveActions } from "../core/wa/permissions.ts";
import { placeInBatch, batchReady } from "../core/wa/batching.ts";
import { batchText, deriveTags, groundedFacts, mergeFacts, nextStage } from "../core/wa/memory.ts";
import { bandFromAssessment } from "../core/wa/photo-estimate.ts";
import { leadBelongsTo } from "../core/lead-source.ts";

const QUOTE_CATEGORIES = new Set(["quotation_request", "new_enquiry", "booking_request", "commercial"]);
const AI_IMAGE = /^image\/(jpeg|png|gif|webp)$/;
/** Phrases that claim a person looked at something — never allowed in an AI-written message. */
const FALSE_HUMAN_CLAIM = /\b(i('ve| have) (just )?(checked|looked at|reviewed|spoken to)|our (team|engineer|owner) (has|have) (checked|reviewed|looked at)|i('m| am) (a|the) (real )?(person|human|member of (the )?team))\b/i;

export interface WaPipelineDeps {
  repo: Repository;
  wa: WaRepository;
  llm: WaLlm;
  sender: WaSendEngine;
  provider?: WaProvider;
  transcriber?: Transcriber;
  channels?: NotificationChannel[];
  dashboardUrl?: string;
  now?: () => Date;
  usdToGbp?: number;
  workerId?: string;
}

export type IngestResult = { status: "ignored" | "duplicate" | "recorded" | "batched" | "opted_out" | "takeover"; turnId?: Id; reason?: string };

function pricingVocabulary(rules: PricingRule[]) {
  const live = rules.filter((r) => r.active && r.approved);
  return {
    serviceKeys: [...new Set(live.map((r) => r.serviceKey).filter((k) => k !== "*"))],
    loadBands: live.flatMap((r) => r.bands ?? []).map((b) => ({ code: b.code, label: b.label })),
    itemKeys: [...new Set(live.filter((r) => r.kind === "item_surcharge" && r.key).map((r) => r.key!))],
    surchargeKeys: [...new Set(live.filter((r) => r.kind === "surcharge" && r.key).map((r) => r.key!))],
  };
}

const STATUS_RANK: Record<string, number> = { simulated: 0, accepted: 1, sent: 2, delivered: 3, read: 4 };

/**
 * WhatsApp message processing (brief, phases 6–19, 24–25, 30–31). Webhook → record → batch →
 * analyse → quote → draft → validate → compliance → permission engine → send or ask the owner.
 */
export class WaPipeline {
  private now: () => Date;
  constructor(private d: WaPipelineDeps) {
    this.now = d.now ?? (() => new Date());
  }

  // ------------------------------------------------------------------ webhook entry
  async handleWebhook(batch: WaWebhookBatch): Promise<{ results: IngestResult[]; statuses: number; ready: Id[] }> {
    const results: IngestResult[] = [];
    // Oldest first, so batching and "last message" are right even if Meta delivers out of order.
    for (const m of [...batch.messages].sort((a, b) => a.timestamp.localeCompare(b.timestamp))) results.push(await this.ingest(m));
    for (const s of batch.statuses) await this.applyStatus(s);
    for (const t of batch.templateUpdates) {
      for (const tpl of (await this.d.wa.listTemplates()).filter((x) => (x.metaTemplateId ? x.metaTemplateId === t.templateId : x.name === t.name && x.language === t.language))) {
        await this.d.wa.saveTemplate({ ...tpl, ...(t.status ? { metaStatus: t.status } : {}), ...(t.category ? { category: t.category } : {}), updatedAt: this.now().toISOString() });
        await this.d.repo.audit({ at: this.now().toISOString(), actor: "system", businessId: tpl.businessId, entity: "wa_template", entityId: tpl.id, action: `meta:${t.status ?? "category_changed"}`, detail: { reason: t.reason, category: t.category } });
      }
    }
    for (const q of batch.qualityUpdates) {
      const n = (await this.d.wa.listNumbers()).find((x) => x.displayPhone.replace(/\D/g, "") === q.displayPhone.replace(/\D/g, ""));
      if (n) {
        await this.d.wa.updateNumber(n.id, { ...(q.limit ? { messagingLimitTier: q.limit } : {}), ...(/FLAG|DOWNGRADE/i.test(q.event) ? { qualityRating: "RED" as const } : {}) });
        await this.alert(n.businessId, "WhatsApp number quality changed", `Meta reported "${q.event}" for one of your numbers. Automatic sending is paused for that number while the rating is red.`, "immediate");
      }
    }
    const ready = results.filter((r) => r.turnId && r.status === "batched").map((r) => r.turnId!);
    return { results, statuses: batch.statuses.length, ready };
  }

  // ------------------------------------------------------------------ ingest one message
  async ingest(m: InboundWaMessage): Promise<IngestResult> {
    const { wa, repo } = this.d;
    const nowIso = this.now().toISOString();
    const number = await wa.getNumberByPhoneNumberId(m.phoneNumberId);
    if (!number || !number.authorised || number.status === "disconnected") return { status: "ignored", reason: "Number not connected/authorised" };
    const business = await repo.getBusiness(number.businessId);
    if (!business?.active) return { status: "ignored", reason: "Business not activated by owner" };
    await wa.updateNumber(number.id, { lastWebhookAt: nowIso });
    if (!m.wamid) return { status: "ignored", reason: "No message id" };

    // Our own messages never trigger replies.
    const own = (await wa.listNumbers()).map((n) => n.displayPhone.replace(/\D/g, ""));
    if (m.echo) return this.ingestEcho(m, number, business);
    if (own.includes(m.from.replace(/\D/g, ""))) return { status: "ignored", reason: "Message from one of our own numbers" };

    const contact = await wa.getOrCreateContact(business.id, m.from, m.profileName, nowIso);
    let conv = await wa.getOrCreateConversation(business.id, number.id, contact.id, nowIso);
    const scan = m.media ? (m.type === "document" ? scanAttachment({ filename: m.media.filename ?? "file", mimeType: m.media.mimeType, size: 0 }) : { scanStatus: "clean" as const }) : null;
    const msg: WaMessage = {
      id: newId(), businessId: business.id, conversationId: conv.id, numberId: number.id, direction: "inbound", author: "customer", wamid: m.wamid,
      type: m.type, text: m.text, at: m.timestamp, receivedAt: nowIso,
      ...(m.media ? { media: { ...m.media, scanStatus: scan!.scanStatus, ...(("scanReason" in scan! && scan!.scanReason) ? { scanReason: scan!.scanReason } : {}) } } : {}),
      ...(m.location ? { location: m.location } : {}), ...(m.contacts ? { contacts: m.contacts } : {}), ...(m.reply ? { reply: m.reply } : {}), ...(m.contextWamid ? { contextWamid: m.contextWamid } : {}),
    };
    const ins = await wa.insertMessageIfNew(msg);
    if (!ins.inserted) return { status: "duplicate" };

    // Conversation bookkeeping (out-of-order safe: keep the latest timestamp).
    const last = !conv.lastInboundAt || m.timestamp > conv.lastInboundAt ? m.timestamp : conv.lastInboundAt;
    await wa.updateConversation(conv.id, { lastInboundAt: last, photoCount: conv.photoCount + (m.type === "image" ? 1 : 0) });
    conv = (await wa.getConversation(conv.id))!;

    // Opt-out / opt-in are honoured deterministically, before any AI.
    if (m.type === "text" && detectOptOut(m.text)) {
      await wa.updateContact(contact.id, { optedOut: true, optedOutAt: nowIso });
      for (const f of await wa.listFollowUps({ conversationId: conv.id, status: "scheduled" })) await wa.saveFollowUp({ ...f, status: "cancelled", cancelReason: "Customer opted out" });
      await this.supersedeOpen(conv.id, "Customer opted out");
      await repo.audit({ at: nowIso, actor: "system", businessId: business.id, entity: "wa_contact", entityId: contact.id, action: "opted_out" });
      await this.alert(business.id, `Customer opted out — ${business.name}`, "A customer asked not to be messaged on WhatsApp. No further automated or template messages will be sent to them.", "digest");
      return { status: "opted_out" };
    }
    if (m.type === "text" && detectMarketingOptIn(m.text)) await wa.updateContact(contact.id, { marketingOptIn: true, marketingOptInAt: nowIso });

    // Cancel any follow-up waiting for this customer: they've replied.
    for (const f of await wa.listFollowUps({ conversationId: conv.id, status: "scheduled" }))
      if (["quote_sent", "info_requested", "booking_proposed", "commercial_proposal_sent"].includes(f.trigger)) await wa.saveFollowUp({ ...f, status: "cancelled", cancelReason: "Customer replied" });

    const safety = assessSafety("", m.text);
    const urgent = safety.minPriority === "critical";
    const auto = await wa.getAutomation(business.id);
    const placed = await this.placeMessage(conv, ins.message, auto, urgent);

    if (urgent) await this.handleEmergency(placed, conv, business, auto, safety.guidance);

    if (m.type === "text" && detectHumanRequest(m.text)) {
      await this.handleHumanRequest(placed, conv, contact, business, auto);
      return { status: "takeover", turnId: placed.id, reason: "Customer asked for a person" };
    }

    // Manual / paused conversations: record only.
    const waSettings = await wa.getWaSettings();
    if (conv.control === "manual") return this.parkTurn(placed, "human_takeover", "A person is handling this conversation");
    if (waSettings.killSwitch) return this.parkTurn(placed, "automation_paused", "Emergency stop is on");
    if (contact.aiPaused) return this.parkTurn(placed, "automation_paused", "AI paused for this customer");
    if (auto.paused) return this.parkTurn(placed, "automation_paused", "AI paused for this business");
    return { status: "batched", turnId: placed.id };
  }

  private async parkTurn(turn: WaTurn, to: "human_takeover" | "automation_paused", note: string): Promise<IngestResult> {
    const t = (await this.d.wa.getTurn(turn.id))!;
    if (t.state !== to && ["received", "awaiting_more_messages", "queued"].includes(t.state)) await this.d.wa.transitionTurn(t.id, to, "system", note);
    await this.alert(t.businessId, to === "human_takeover" ? "New WhatsApp message in a conversation you're handling" : "WhatsApp message held — automation paused", "Open the dashboard to reply.", "digest", t.conversationId);
    return { status: to === "human_takeover" ? "takeover" : "recorded", turnId: t.id, reason: note };
  }

  /** Put the message into the right batch (append, merge after superseding a pending reply, or new). */
  private async placeMessage(conv: WaConversation, msg: WaMessage, auto: WaAutomationSettings, urgent: boolean): Promise<WaTurn> {
    const { wa } = this.d;
    const now = this.now();
    const open = await wa.openTurn(conv.id);
    const decision = placeInBatch(open, msg.id, auto, now, urgent);
    if (decision.kind === "append" && open) {
      await wa.updateTurn(open.id, { messageIds: decision.messageIds, lastMessageAt: msg.at > open.lastMessageAt ? msg.at : open.lastMessageAt, readyAt: decision.readyAt, urgent: open.urgent || urgent });
      if (open.state === "received") await wa.transitionTurn(open.id, "awaiting_more_messages", "system");
      await wa.updateMessage(msg.id, { turnId: open.id });
      return (await wa.getTurn(open.id))!;
    }
    if (decision.kind === "supersede_and_merge" && open) await this.supersede(open, "New customer message — reply will be rewritten with everything the customer said");
    const turn: WaTurn = {
      id: newId(), businessId: conv.businessId, conversationId: conv.id, kind: "reply", state: "received", messageIds: decision.messageIds,
      firstMessageAt: decision.kind === "supersede_and_merge" && open ? open.firstMessageAt : msg.at, lastMessageAt: msg.at, readyAt: decision.readyAt,
      urgent: urgent || (decision.kind === "supersede_and_merge" && !!open?.urgent), categories: [], riskFlags: [], priority: urgent ? "critical" : "normal",
      stateChangedAt: now.toISOString(), stateChangedBy: "system",
    };
    await wa.createTurn(turn);
    await wa.transitionTurn(turn.id, "awaiting_more_messages", "system");
    for (const id of decision.messageIds) await wa.updateMessage(id, { turnId: turn.id });
    return (await wa.getTurn(turn.id))!;
  }

  private async supersede(turn: WaTurn, note: string) {
    const draft = await this.d.wa.getDraftForTurn(turn.id);
    if (draft) await this.d.wa.revokeApprovals((await this.d.wa.listVersions(draft.id)).map((v) => v.id), this.now().toISOString());
    await this.d.wa.transitionTurn(turn.id, "superseded", "system", note);
  }

  private async supersedeOpen(conversationId: Id, note: string) {
    const open = await this.d.wa.openTurn(conversationId);
    if (open && open.state !== "sending" && open.state !== "superseded") {
      if (["received", "awaiting_more_messages", "queued", "analysing", "classified", "response_generated", "compliance_checked", "awaiting_approval", "approved", "automatically_authorised", "queued_for_sending"].includes(open.state)) await this.supersede(open, note);
    }
  }

  /** A message the owner typed in the WhatsApp Business app (coexistence echo): a person has taken over. */
  private async ingestEcho(m: InboundWaMessage, number: WaNumber, business: Business): Promise<IngestResult> {
    const { wa } = this.d;
    const nowIso = this.now().toISOString();
    if (await wa.getMessageByWamid(m.wamid)) return { status: "duplicate" };
    const contact = await wa.getOrCreateContact(business.id, m.echo!.to, undefined, nowIso);
    const conv = await wa.getOrCreateConversation(business.id, number.id, contact.id, nowIso);
    await wa.insertMessageIfNew({ id: newId(), businessId: business.id, conversationId: conv.id, numberId: number.id, direction: "outbound", author: "business_app", wamid: m.wamid, type: m.type, text: m.text, at: m.timestamp, receivedAt: nowIso, status: "sent" });
    await this.supersedeOpen(conv.id, "Owner replied from the WhatsApp Business app");
    await wa.updateConversation(conv.id, { control: "manual", takenOverBy: "business_app", takenOverAt: nowIso, lastOutboundAt: m.timestamp });
    await this.d.repo.audit({ at: nowIso, actor: "system", businessId: business.id, entity: "wa_conversation", entityId: conv.id, action: "takeover_detected", detail: { source: "business_app" } });
    return { status: "takeover", reason: "Reply sent from the WhatsApp Business app — AI paused for this conversation" };
  }

  // ------------------------------------------------------------------ status updates
  async applyStatus(s: WaStatusEvent) {
    const { wa } = this.d;
    const msg = await wa.getMessageByWamid(s.wamid);
    if (!msg || msg.direction !== "outbound") return;
    if (s.status === "failed") {
      if ((STATUS_RANK[msg.status ?? "accepted"] ?? 0) >= STATUS_RANK.delivered) return; // a late "failed" never overrides delivery
      await wa.updateMessage(msg.id, { status: "failed", statusAt: s.timestamp, error: s.errors.map((e) => `${e.code} ${e.title}`).join("; ") });
      await this.alert(msg.businessId, "WhatsApp message failed to deliver", `WhatsApp reported a delivery failure (${s.errors[0]?.code ?? "unknown"}). Open the conversation to follow up another way.`, "immediate", msg.conversationId);
      return;
    }
    // Never downgrade (read → delivered arriving late is ignored).
    if ((STATUS_RANK[s.status] ?? 0) > (STATUS_RANK[msg.status ?? "accepted"] ?? 0) || msg.status === "failed" && s.status !== "sent")
      await wa.updateMessage(msg.id, { status: s.status, statusAt: s.timestamp });
  }

  // ------------------------------------------------------------------ batches
  /** Process every batch whose quiet period has passed. Called by the webhook (after the wait) and the scheduler. */
  async processReady(): Promise<{ processed: Id[]; results: Record<string, string> }> {
    const now = this.now();
    const results: Record<string, string> = {};
    for (const t of await this.d.wa.listTurns({ states: ["received", "awaiting_more_messages", "queued"] })) {
      if (t.kind !== "reply" || !batchReady(t, now)) continue;
      const owner = this.d.workerId ?? newId();
      if (!(await this.d.wa.claimTurn(t.id, owner, new Date(now.getTime() + 120_000).toISOString(), now.toISOString()))) continue;
      try {
        results[t.id] = (await this.process(t.id)).status;
      } catch (e) {
        results[t.id] = `error: ${e instanceof Error ? e.message : String(e)}`;
      } finally {
        await this.d.wa.updateTurn(t.id, { leaseOwner: undefined, leaseUntil: undefined });
      }
    }
    return { processed: Object.keys(results), results };
  }

  private async aiAllowed(): Promise<string | null> {
    const s = await this.d.repo.getSettings();
    if (s.aiPaused) return "AI processing paused by owner";
    if ((await this.d.wa.getWaSettings()).killSwitch) return "Emergency stop is on";
    const n = this.now();
    const spent = await this.d.repo.usageSince(new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1)).toISOString());
    const pence = (spent.costUsdMicros / 1e6) * (this.d.usdToGbp ?? 0.8) * 100;
    if (s.monthlyAiBudgetPence > 0 && pence >= s.monthlyAiBudgetPence) return "Monthly AI budget reached";
    return null;
  }

  /** Analyse, quote, draft, check and then either send automatically or ask the owner. */
  async process(turnId: Id, opts: { tone?: ToneInstruction | null; ownerInstructions?: string | null; ownerAvailability?: string | null; ownerQuotePence?: Pence | null; actor?: Id | "system" } = {}): Promise<{ status: string; draftId?: Id; reason?: string; send?: WaSendOutcome }> {
    const { wa, repo } = this.d;
    const actor = opts.actor ?? "system";
    let turn = await wa.getTurn(turnId);
    if (!turn) throw new Error("Turn not found");
    let conv = (await wa.getConversation(turn.conversationId))!;
    const contact = (await wa.getContact(conv.contactId))!;
    const number = (await wa.getNumber(conv.numberId))!;
    const business = await repo.getBusiness(conv.businessId);
    if (!business?.active) return { status: "skipped", reason: "Business inactive" };

    if (conv.control === "manual" && actor === "system") {
      if (turn.state !== "human_takeover") await wa.transitionTurn(turn.id, "human_takeover", "system", "Conversation taken over");
      return { status: "human_takeover" };
    }
    const blocked = await this.aiAllowed();
    if (blocked) {
      if (turn.state !== "automation_paused") await wa.transitionTurn(turn.id, "automation_paused", "system", blocked);
      return { status: "automation_paused", reason: blocked };
    }
    if (turn.state !== "queued") await wa.transitionTurn(turn.id, "queued", actor, actor === "system" ? undefined : "Reprocess requested");
    turn = await wa.transitionTurn(turn.id, "analysing", "system");

    const [knowledge, rules, allBusinesses, auto, waSettings] = await Promise.all([repo.listKnowledge(business.id, true), repo.listPricingRules(business.id), repo.listBusinesses(), wa.getAutomation(business.id), wa.getWaSettings()]);
    if (auto.paused && actor === "system") {
      await wa.transitionTurn(turn.id, "automation_paused", "system", "AI paused for this business");
      return { status: "automation_paused", reason: "AI paused for this business" };
    }
    const all = await wa.listMessages(conv.id);
    const batchIds = new Set(turn.messageIds);
    const batch = all.filter((m) => batchIds.has(m.id));
    const earlier = all.filter((m) => !batchIds.has(m.id) && m.at <= turn!.lastMessageAt);

    // Voice notes → text (never assumed correct when unclear).
    const riskFlags = new Set<string>(turn.riskFlags);
    for (const m of batch.filter((x) => x.type === "audio" && x.media && !x.media.transcript)) {
      if (!waSettings.transcribeVoiceNotes || !this.d.transcriber || !this.d.provider) { riskFlags.add("voice_note_not_transcribed"); continue; }
      try {
        const file = await this.d.provider.downloadMedia(number, m.media!.mediaId, 16 * 1024 * 1024);
        const t = await this.d.transcriber.transcribe(file.bytes, file.mimeType);
        const transcript = { text: t.text, confidence: t.confidence, uncertain: t.uncertain, provider: t.provider, at: this.now().toISOString() };
        await wa.updateMessage(m.id, { media: { ...m.media!, transcript } });
        m.media = { ...m.media!, transcript };
        if (t.uncertain.length || (t.confidence ?? 1) < 0.8) riskFlags.add("transcription_uncertain");
      } catch {
        riskFlags.add("voice_note_not_transcribed");
      }
    }
    if (batch.some((m) => m.type === "audio" && !m.media?.transcript)) riskFlags.add("voice_note_not_transcribed");

    // Photos for the AI (owner setting).
    const images: { mediaType: string; base64: string }[] = [];
    if (waSettings.analysePhotos && this.d.provider)
      for (const m of batch.filter((x) => x.type === "image" && x.media && AI_IMAGE.test(x.media.mimeType)).slice(0, 4)) {
        try {
          const f = await this.d.provider.downloadMedia(number, m.media!.mediaId, 5 * 1024 * 1024);
          images.push({ mediaType: f.mimeType, base64: toBase64(f.bytes) });
        } catch { /* listed below as not analysed */ }
      }
    const photosInBatch = batch.filter((m) => m.type === "image").length;

    const rawText = batchText(batch);
    const clean = redactSensitive(rawText);
    for (const r of clean.redactions) riskFlags.add(`redacted_${r}`);
    if (detectInjection(rawText).length) riskFlags.add("possible_prompt_injection");
    if (batch.some((m) => m.media?.scanStatus === "blocked")) riskFlags.add("suspicious_attachment");
    const lead = leadBelongsTo(rawText, business, allBusinesses);
    if (lead) riskFlags.add("other_business_lead");
    const safety = assessSafety("", rawText);
    safety.riskFlags.forEach((f) => riskFlags.add(f));
    const humanRequested = batch.some((m) => m.type === "text" && detectHumanRequest(m.text));
    if (humanRequested) riskFlags.add("human_requested");
    const aiQuestion = batch.some((m) => m.type === "text" && detectAiQuestion(m.text));

    const vocabulary = pricingVocabulary(rules);
    const nonce = newId().replace(/-/g, "").slice(-12);
    const history: WaChatLine[] = earlier.slice(-12).map((m) => ({ from: m.direction === "inbound" ? "customer" : "business", at: m.at, text: redactSensitive(m.direction === "inbound" ? batchText([m]) : m.text).text.slice(0, 1200) }));
    const baseInput = {
      business, knowledge, vocabulary,
      fields: VERTICAL_FIELDS[business.vertical] ?? VERTICAL_FIELDS.other,
      customerName: contact.name ?? contact.profileName,
      stage: conv.stage, knownFacts: conv.facts, photosAlreadyReceived: conv.photoCount - photosInBatch,
      history, batch: clean.text, images,
      confirmedBooking: conv.confirmedBooking && !conv.confirmedBooking.cancelled ? `${conv.confirmedBooking.window} (ref ${conv.confirmedBooking.reference})` : null,
      nonce,
    };

    const analysed = await this.d.llm.analyse(baseInput);
    await this.usage(analysed.usage, business.id, "wa_classify");
    if (!analysed.output) {
      await wa.updateTurn(turn.id, { riskFlags: [...riskFlags, "ai_failure"], summary: `Automatic analysis failed: ${analysed.failure}` });
      await wa.transitionTurn(turn.id, "awaiting_approval", "system", analysed.failure);
      await this.alert(business.id, `WhatsApp message needs you — ${business.name}`, "The AI could not analyse a customer message. Please reply from the dashboard.", "immediate", conv.id);
      return { status: "awaiting_approval", reason: analysed.failure };
    }
    const a = analysed.output;
    if (a.manipulation_attempt) riskFlags.add("possible_prompt_injection");
    if (a.translation_uncertain) riskFlags.add("translation_uncertain");
    const categories = [...new Set([...a.categories, ...safety.categories])];
    const priority = maxPriority(maxPriority(a.priority, safety.minPriority), turn.urgent ? "critical" : "low");

    // Memory: keep only facts that really appear in what the customer sent.
    const grounded = groundedFacts(Object.fromEntries(a.extracted_fields.map((f) => [f.key, f.value])), rawText);
    const merged = mergeFacts(conv.facts, grounded.kept);
    const complaint = riskFlags.has("complaint") || categories.includes("complaint");
    let stage = nextStage(conv.stage, a.quote_accepted ? "quotation_accepted" : a.proposed_stage, "ai");
    if (a.customer_declined) stage = conv.stage;
    await wa.updateConversation(conv.id, {
      facts: merged.facts, summary: a.summary, priority, stage, openComplaint: conv.openComplaint || complaint,
      tags: deriveTags({ ...conv, stage, openComplaint: conv.openComplaint || complaint }, categories, [...(a.customer_declined ? ["customer declined"] : []), ...(a.quote_accepted ? ["quotation accepted"] : [])]),
    });
    if (a.customer_language && !/^en/i.test(a.customer_language) && a.customer_language !== "und") await wa.updateContact(contact.id, { language: a.customer_language });
    conv = (await wa.getConversation(conv.id))!;
    await wa.updateTurn(turn.id, { categories, priority, summary: a.summary, riskFlags: [...riskFlags] });

    const urgentSafety = safety.riskFlags.some((f) => ["suspected_gas_leak", "carbon_monoxide_concern", "dangerous_electrical_fault", "serious_water_leak", "stranded_motorist"].includes(f));
    if (!a.requires_response && !riskFlags.size && priority !== "critical") {
      await wa.transitionTurn(turn.id, "classified", "system");
      await wa.transitionTurn(turn.id, "no_reply_required", "system", "No reply needed");
      return { status: "no_reply_required" };
    }
    await wa.transitionTurn(turn.id, "classified", "system");

    // Quotation — code, not the model.
    const internalNotes: string[] = [];
    const photos = conv.photoCount > 0;
    const vertical: Vertical = business.vertical === "waste_collection" && categories.includes("commercial") ? "commercial_waste" : business.vertical;
    const missing = missingFields(vertical, conv.facts, photos);
    let loadBand = a.quote_inputs.load_band;
    if (a.photo_assessment) {
      const pa = a.photo_assessment;
      const mapped = bandFromAssessment({ volume: pa.volume, items: pa.items, wasteCategories: pa.waste_categories, heavyMaterials: pa.heavy_materials, possiblyRestricted: pa.possibly_restricted, uncertainties: pa.uncertainties, certainty: pa.certainty }, vocabulary.loadBands.map((b) => b.code));
      internalNotes.push(`Photo assessment: ${pa.volume.replace(/_/g, " ")} (${pa.certainty}). Items: ${pa.items.join(", ") || "—"}. Categories: ${pa.waste_categories.join(", ") || "—"}.`);
      internalNotes.push(...mapped.reasons.map((r) => `Photo estimate: ${r}`));
      if (!loadBand && mapped.band) loadBand = mapped.band;
      if (!mapped.firm) riskFlags.add("photo_estimate_uncertain");
      if (pa.possibly_restricted.length) riskFlags.add("possibly_restricted_waste");
    }
    internalNotes.push(...a.photo_observations.map((o) => `Photo: ${o}`));
    if (photosInBatch && !images.length) internalNotes.push(`${photosInBatch} photo(s) not analysed by AI — open them before approving.`);
    if (grounded.dropped.length) internalNotes.push(`Ignored AI-extracted values not found in the customer's words: ${grounded.dropped.join(", ")}.`);
    if (a.english_translation) internalNotes.push(`Customer's messages in English: ${a.english_translation}`);

    const quoteNeeded = categories.some((c) => QUOTE_CATEGORIES.has(c)) && !complaint;
    let quote: Quote | null = null;
    if (opts.ownerQuotePence != null) {
      quote = { businessId: business.id, serviceKey: a.service_key, status: "calculated", lines: [{ label: "Owner-entered price", ruleId: null, ruleVersion: null, qty: 1, unitPence: opts.ownerQuotePence, netPence: opts.ownerQuotePence, vatPence: 0, grossPence: opts.ownerQuotePence }], netPence: opts.ownerQuotePence, vatPence: 0, totalPence: opts.ownerQuotePence, vatNote: business.profile.vatStatus === "registered" ? "Including VAT" : business.profile.vatStatus === "not_registered" ? "No VAT charged" : "VAT status not confirmed", assumptions: ["Price entered by the owner for this job only"], missing: [], unpricedItems: [], rulesUsed: [], confidence: "verified" };
    } else if (quoteNeeded && rules.length) {
      quote = calculateQuote(business, rules, { serviceKey: a.service_key, loadBand, units: a.quote_inputs.units, hours: a.quote_inputs.hours, items: a.quote_inputs.items, surcharges: a.quote_inputs.surcharges, photosProvided: photos, previouslyAgreed: a.previously_agreed_price_pence != null ? this.verifyAgreed(earlier, a.previously_agreed_price_pence) : null });
      // A photo-based estimate that isn't firm is never a fixed price.
      if (quote.status === "calculated" && riskFlags.has("photo_estimate_uncertain") && !a.quote_inputs.load_band) { quote.status = "estimate"; quote.confidence = "estimate"; quote.assumptions.push("Load size estimated from photographs — to be confirmed."); }
    } else if (quoteNeeded) {
      quote = { businessId: business.id, serviceKey: a.service_key, status: "no_rule", lines: [], netPence: 0, vatPence: 0, totalPence: null, vatNote: "", assumptions: [], missing: ["No approved pricing rules for this business"], unpricedItems: [], rulesUsed: [], confidence: "unverified" };
    }
    let quoteId: Id | null = null;
    if (quote) { quoteId = newId(); await wa.saveQuote({ ...quote, id: quoteId, turnId: turn.id, createdBy: actor }); }
    const cfQuote = customerFacingQuote(quote);

    const needsDisclosure = !conv.disclosed;
    const draftRes = await this.d.llm.draft({
      ...baseInput,
      analysis: { ...a, categories, priority },
      quote: cfQuote,
      missingToAsk: missing.toAsk.map((m) => m.label),
      safetyGuidance: safety.guidance,
      needsDisclosure, disclosureText: auto.disclosureText, humanRequested, aiQuestion,
      styleExamples: knowledge.filter((k) => k.kind === "template").map((k) => k.body).slice(0, 3),
      ownerAvailability: opts.ownerAvailability ?? null,
      ownerInstructions: opts.ownerInstructions ?? null,
      tone: opts.tone ?? null,
      replyLanguage: contact.language && !/^en/i.test(contact.language) && contact.language !== "und" ? contact.language : "en-GB (British English)",
    });
    await this.usage(draftRes.usage, business.id, "wa_draft");
    await wa.transitionTurn(turn.id, "response_generated", "system");

    let body = draftRes.output?.body.trim() ?? "";
    // Disclosure is guaranteed by code, not left to the model.
    if (body && needsDisclosure && !body.includes(auto.disclosureText)) body = `${auto.disclosureText}\n\n${body}`;
    const final: WaFinalMessage = {
      numberId: number.id, from: number.displayPhone, to: contact.waId, kind: "text", body, attachments: [],
      quotationTotalPence: cfQuote?.totalText && quote?.totalPence != null ? quote.totalPence : null,
      bookingCommitments: draftRes.output?.booking_commitments ?? [],
      actions: [],
    };
    final.actions = [...new Set<WaAction>([...(draftRes.output?.actions ?? []), ...deriveActions(final)])];

    const agreed = quote?.status === "previously_agreed" && quote.totalPence != null ? [quote.totalPence] : [];
    const amounts = allowedAmounts(cfQuote?.totalText ? quote : null, [...agreed, ...profileAmounts(business)]);
    const bookingVerified = !!opts.ownerAvailability || !!(conv.confirmedBooking && !conv.confirmedBooking.cancelled);
    const check = checkDraft({ body, business, allBusinesses, allowedAmounts: amounts, availabilityVerified: bookingVerified, signature: "", authoredByAi: true });
    if (!draftRes.output) check.blocks.push(`AI draft unavailable: ${draftRes.failure} — please write the reply`);
    if (FALSE_HUMAN_CLAIM.test(body)) check.blocks.push("Claims a person has reviewed something — not allowed in an automated message");
    if (body.length > 1200) check.warnings.push(`Long for WhatsApp (${body.length} characters)`);
    if (lead) check.blocks.push(`This looks like an enquiry for ${lead.business.name}, not ${business.name}`);

    const compliance = checkCompliance({ final, number, contact, conversation: conv, now: this.now(), isReply: true });
    await wa.transitionTurn(turn.id, "compliance_checked", "system");

    const review = assessReview({
      businessConfirmed: number.businessId === business.id,
      requirementsUnderstood: !!a.summary && !!draftRes.output,
      missingForQuote: missing.forQuote.map((m) => m.label),
      quote, quoteNeeded,
      availabilityVerified: bookingVerified,
      datesMentioned: a.dates_mentioned.length > 0 || final.bookingCommitments.length > 0,
      historyReviewed: true,
      createsFinancialCommitment: final.quotationTotalPence != null,
      createsContractualCommitment: draftRes.output?.creates_contractual_commitment ?? false,
      technicalOrLegalUncertainty: a.technical_or_legal_uncertainty,
      riskFlags: [...riskFlags],
      draftBlocks: check.blocks,
      aiUncertainties: draftRes.output?.uncertainties ?? [],
    });

    const existing = await wa.getDraftForTurn(turn.id);
    const draftId = existing?.id ?? newId();
    const versionNo = existing ? (await wa.listVersions(existing.id)).length + 1 : 1;
    const version: WaDraftVersion = { id: newId(), draftId, version: versionNo, author: "ai", final, contentHash: await hashWaFinal(final), createdAt: this.now().toISOString(), blocks: check.blocks, warnings: [...check.warnings, ...(this.d.llm.name === "offline-demo" ? ["Written by the offline demo AI"] : []), ...(draftRes.output?.english_translation ? [`English version: ${draftRes.output.english_translation}`] : [])] };

    const decision = decideAutomation({
      settings: auto, final, blocks: version.blocks, warnings: version.warnings.filter((w) => !/^English version|offline demo/.test(w)), riskFlags: [...riskFlags], quote,
      liveAutomationAuthorised: auto.mode > 1 && !!auto.modeAuthorisedAt, killSwitch: waSettings.killSwitch, control: conv.control,
      customerAiPaused: contact.aiPaused, openComplaint: conv.openComplaint, autoSentLastHour: await wa.countAutoSentSince(conv.id, new Date(this.now().getTime() - 3600_000).toISOString()),
      allowedAmounts: amounts, bookingVerified, complianceAllowed: compliance.allowed, aiUncertainties: draftRes.output?.uncertainties ?? [],
    });
    if (opts.actor && opts.actor !== "system") decision.auto = false; // a person asked for this draft — they approve it

    const draft: WaDraft = {
      id: draftId, turnId: turn.id, conversationId: conv.id, businessId: business.id, currentVersionId: version.id,
      reviewCategory: review.category, reviewChecklist: review.checks,
      uncertainties: [...(draftRes.output?.uncertainties ?? []), ...(quote?.assumptions ?? [])],
      missingInformation: [...new Set([...missing.forQuote.map((m) => m.label), ...(quote?.missing ?? [])])],
      suggestedNextSteps: draftRes.output?.suggested_next_steps ?? [],
      quotationId: quoteId, internalNotes,
      approvalReasons: decision.auto ? [] : [...decision.reasons, ...compliance.reasons.filter((r) => !decision.reasons.includes(r))],
      createdAt: existing?.createdAt ?? this.now().toISOString(),
    };
    if (existing) {
      await wa.revokeApprovals((await wa.listVersions(existing.id)).map((v) => v.id), this.now().toISOString());
      await wa.addVersion(version);
      await wa.updateDraft(draftId, draft);
    } else await wa.saveDraft(draft, version);

    if (decision.auto && body) {
      const approval = { id: newId(), draftVersionId: version.id, contentHash: version.contentHash, approvedBy: "automation" as const, automationBasis: { mode: auto.mode, actions: final.actions, settingsAt: auto.updatedAt }, approvedAt: this.now().toISOString(), expiresAt: new Date(this.now().getTime() + 10 * 60_000).toISOString(), conversationFingerprint: await conversationFingerprint(all.filter((m) => m.direction === "inbound").map((m) => m.id)) };
      await wa.createApproval(approval);
      await wa.transitionTurn(turn.id, "automatically_authorised", "system", `Mode ${auto.mode}: ${final.actions.join(", ")}`);
      try {
        const send = await this.d.sender.send({ versionId: version.id, actor: "automation", idempotencyKey: `auto:${version.id}` });
        await this.afterSend(conv.id, final, send);
        return { status: send.status, draftId, send };
      } catch (e) {
        if (!(e instanceof WaSendRefused)) throw e;
        await wa.updateDraft(draftId, { approvalReasons: e.reasons });
        await this.alert(business.id, `WhatsApp reply awaiting approval — ${business.name}`, "An automatic reply was held back at the final check. Open the dashboard to review it.", priority === "critical" ? "immediate" : "digest", conv.id);
        return { status: "awaiting_approval", draftId, reason: e.message };
      }
    }
    await wa.transitionTurn(turn.id, "awaiting_approval", "system", review.category);
    await this.alert(business.id, `${priority === "critical" ? "URGENT — " : ""}WhatsApp reply awaiting approval — ${business.name}`, [`Priority: ${priority}.`, final.quotationTotalPence != null ? `Proposed quotation: ${formatGBP(final.quotationTotalPence)} (from approved pricing rules).` : "", `Status: ${review.category.replace(/_/g, " ")}.`].filter(Boolean).join("\n"), priority === "critical" || priority === "high" ? "immediate" : "digest", conv.id);
    return { status: "awaiting_approval", draftId };
  }

  /** Follow-up bookkeeping after any confirmed (or sandbox) send. */
  async afterSend(conversationId: Id, final: WaFinalMessage, outcome: WaSendOutcome) {
    if (outcome.status !== "sent" && outcome.status !== "sent_sandbox") return;
    const conv = (await this.d.wa.getConversation(conversationId))!;
    const now = this.now();
    const trigger = final.quotationTotalPence != null ? (conv.tags.includes("commercial") ? "commercial_proposal_sent" : "quote_sent") : final.actions.some((x) => x === "request_photos" || x === "request_details") ? "info_requested" : null;
    if (!trigger) return;
    const existing = (await this.d.wa.listFollowUps({ conversationId, status: "scheduled" })).find((f) => f.trigger === trigger);
    if (existing) return;
    const hours = trigger === "info_requested" ? 24 : trigger === "commercial_proposal_sent" ? 72 : 48;
    await this.d.wa.saveFollowUp({ id: newId(), conversationId, businessId: conv.businessId, trigger, dueAt: new Date(now.getTime() + hours * 3600_000).toISOString(), sequence: 1, status: "scheduled", createdAt: now.toISOString() });
  }

  private verifyAgreed(earlier: WaMessage[], pence: Pence) {
    const hit = earlier.find((m) => m.direction === "outbound" && m.status !== "simulated" && m.text.includes(formatGBP(pence)));
    return hit ? { totalPence: pence, reference: `our WhatsApp message of ${hit.at.slice(0, 10)}` } : null;
  }

  // ------------------------------------------------------------------ fixed-text messages (no AI)
  /**
   * Send an owner-approved fixed text as its own system turn (safety guidance, handover acknowledgement).
   * Goes through the same approval record, compliance check and send engine as everything else.
   */
  async sendFixedText(conv: WaConversation, text: string, action: WaAction, opts: { automatic: boolean; actor?: Id }): Promise<WaSendOutcome | { status: "held"; reasons: string[] }> {
    const number = (await this.d.wa.getNumber(conv.numberId))!;
    const contact = (await this.d.wa.getContact(conv.contactId))!;
    const final: WaFinalMessage = { numberId: number.id, from: number.displayPhone, to: contact.waId, kind: "text", body: text, attachments: [], quotationTotalPence: null, bookingCommitments: [], actions: [action] };
    const r = await this.systemMessage(conv, final, { how: opts.automatic ? "automatic" : "approved_by", actor: opts.actor, notes: [`Fixed owner-approved text (${action.replace(/_/g, " ")})`] });
    return r.outcome ?? { status: "held", reasons: r.reasons };
  }

  /**
   * Business-initiated message (fixed text, template follow-up, reminder, owner message) as its own
   * "system" turn. how = "automatic" (permission engine already said yes), "approved_by" (a person
   * wrote/approved it) or "hold" (prepare it and wait for approval).
   */
  async systemMessage(conv: WaConversation, final: WaFinalMessage, o: { how: "automatic" | "approved_by" | "hold"; actor?: Id; notes?: string[]; holdReasons?: string[]; blocks?: string[]; warnings?: string[] }): Promise<{ turnId: Id; draftId: Id; outcome?: WaSendOutcome; reasons: string[] }> {
    const { wa } = this.d;
    const number = (await wa.getNumber(conv.numberId))!;
    const contact = (await wa.getContact(conv.contactId))!;
    const now = this.now();
    const urgent = final.actions.includes("safety_guidance");
    const turn: WaTurn = { id: newId(), businessId: conv.businessId, conversationId: conv.id, kind: "system", state: "received", messageIds: [], firstMessageAt: now.toISOString(), lastMessageAt: now.toISOString(), readyAt: now.toISOString(), urgent, categories: [], riskFlags: [], priority: urgent ? "critical" : "normal", stateChangedAt: now.toISOString(), stateChangedBy: "system", note: final.actions.join(", ") };
    await wa.createTurn(turn);
    for (const st of ["queued", "analysing", "classified", "response_generated", "compliance_checked"] as const) await wa.transitionTurn(turn.id, st, "system");
    const version: WaDraftVersion = { id: newId(), draftId: newId(), version: 1, author: o.how === "approved_by" ? o.actor! : "system", final, contentHash: await hashWaFinal(final), createdAt: now.toISOString(), blocks: o.blocks ?? [], warnings: o.warnings ?? [] };
    const template = final.template ? (await wa.listTemplates(conv.businessId)).find((t) => t.name === final.template!.name && t.language === final.template!.language) : null;
    const compliance = checkCompliance({ final, number, contact, conversation: conv, template, now, isReply: false });
    const reasons = [...(o.holdReasons ?? []), ...compliance.reasons, ...version.blocks];
    const draft: WaDraft = { id: version.draftId, turnId: turn.id, conversationId: conv.id, businessId: conv.businessId, currentVersionId: version.id, reviewCategory: reasons.length ? "owner_input_required" : "ready_for_approval", reviewChecklist: [], uncertainties: [], missingInformation: [], suggestedNextSteps: [], quotationId: null, internalNotes: o.notes ?? [], approvalReasons: o.how === "hold" ? reasons : compliance.reasons, createdAt: now.toISOString() };
    await wa.saveDraft(draft, version);
    if (o.how === "hold" || !compliance.allowed || version.blocks.length) {
      await wa.transitionTurn(turn.id, "awaiting_approval", "system", reasons.join(" ") || "Waiting for approval");
      return { turnId: turn.id, draftId: draft.id, reasons };
    }
    const fp = await conversationFingerprint((await wa.listMessages(conv.id)).filter((m) => m.direction === "inbound").map((m) => m.id));
    const auto = await wa.getAutomation(conv.businessId);
    await wa.createApproval({ id: newId(), draftVersionId: version.id, contentHash: version.contentHash, approvedBy: o.how === "automatic" ? "automation" : o.actor!, ...(o.how === "automatic" ? { automationBasis: { mode: auto.mode, actions: final.actions, settingsAt: auto.updatedAt } } : {}), approvedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(), conversationFingerprint: fp });
    await wa.transitionTurn(turn.id, o.how === "automatic" ? "automatically_authorised" : "approved", o.how === "automatic" ? "system" : o.actor!);
    try {
      const outcome = await this.d.sender.send({ versionId: version.id, actor: o.how === "automatic" ? "automation" : o.actor!, idempotencyKey: `sys:${version.id}` });
      return { turnId: turn.id, draftId: draft.id, outcome, reasons: [] };
    } catch (e) {
      if (!(e instanceof WaSendRefused)) throw e;
      await wa.updateDraft(draft.id, { approvalReasons: e.reasons });
      return { turnId: turn.id, draftId: draft.id, reasons: e.reasons };
    }
  }

  private async handleEmergency(turn: WaTurn, conv: WaConversation, business: Business, auto: WaAutomationSettings, guidance: string[]) {
    await this.d.wa.updateConversation(conv.id, { priority: "critical" });
    await this.alert(business.id, `URGENT — possible emergency on WhatsApp — ${business.name}`, "A customer message matched an emergency safety rule (gas, carbon monoxide, electrics, flooding or roadside). Open the dashboard now.", "immediate", conv.id);
    const s = await this.d.wa.getWaSettings();
    // Safety text is sent at once only if the owner approved the wording AND switched this on — in any mode.
    if (guidance.length && auto.sendSafetyGuidanceImmediately && auto.safetyTextsApproved && !s.killSwitch && conv.control !== "manual") {
      const text = `${guidance.join("\n\n")}\n\nThis is our automated assistant. We've alerted the team, but we can't guarantee attendance — in danger, always call 999.`;
      const r = await this.sendFixedText((await this.d.wa.getConversation(conv.id))!, text, "safety_guidance", { automatic: true });
      await this.d.repo.audit({ at: this.now().toISOString(), actor: "system", businessId: business.id, entity: "wa_conversation", entityId: conv.id, action: "safety_guidance", detail: { status: r.status } });
    }
    void turn;
  }

  private async handleHumanRequest(turn: WaTurn, conv: WaConversation, contact: WaContact, business: Business, auto: WaAutomationSettings) {
    const { wa } = this.d;
    const t = (await wa.getTurn(turn.id))!;
    if (["received", "awaiting_more_messages", "queued"].includes(t.state)) await wa.transitionTurn(t.id, "human_takeover", "system", "Customer asked for a person");
    await wa.updateConversation(conv.id, { control: "manual", takenOverAt: this.now().toISOString() });
    await this.alert(business.id, `Customer asked for a person — ${business.name}`, "A WhatsApp customer asked to speak to someone. The AI has stopped replying in that conversation.", "immediate", conv.id);
    const p = auto.permissions.find((x) => x.action === "human_handover_ack");
    const s = await wa.getWaSettings();
    if (auto.mode >= 2 && auto.modeAuthorisedAt && p?.enabled && !s.killSwitch && !contact.aiPaused) {
      const first = contact.name?.split(" ")[0];
      await this.sendFixedText((await wa.getConversation(conv.id))!, `Thanks${first ? ` ${first}` : ""} — this is our automated assistant. I've let the team know and a member of staff will reply to you here as soon as they can.`, "human_handover_ack", { automatic: true });
    }
  }

  private async alert(businessId: Id, title: string, safeText: string, level: "immediate" | "digest", conversationId?: Id) {
    await notify(this.d.repo, { id: newId(), at: this.now().toISOString(), businessId, emailId: null, level, title, safeText: conversationId ? `${safeText}\n(WhatsApp conversation)` : safeText, channel: "dashboard" }, this.d.channels ?? [], this.d.dashboardUrl ?? "");
  }

  private async usage(u: import("../ai/llm.ts").LlmUsage[], businessId: Id, purpose: string) {
    for (const x of u) await this.d.repo.recordUsage({ ...x, at: this.now().toISOString(), emailId: null, businessId, purpose });
  }
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export type { WaAnalysis };
