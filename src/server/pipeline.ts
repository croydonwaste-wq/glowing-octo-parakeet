import type { AttachmentMeta, Business, Draft, DraftVersion, FinalEmail, Id, InboundEmail, Pence, Vertical } from "../core/types.ts";
import type { ParsedMessage, MailReader } from "../providers/types.ts";
import type { Llm, CustomerFacingQuote, HistoryItem, ToneInstruction, PricingVocabulary } from "../ai/llm.ts";
import type { Analysis } from "../ai/schemas.ts";
import type { Repository } from "./repository.ts";
import { leadBelongsTo } from "../core/lead-source.ts";
import { loopGuard } from "../core/loop-guard.ts";
import { assessSafety, maxPriority } from "../core/safety.ts";
import { detectInjection, redactSensitive, stripQuotedReply } from "../core/untrusted.ts";
import { VERTICAL_FIELDS, missingFields } from "../core/verticals.ts";
import { calculateQuote, allowedAmounts, formatGBP, type Quote, type PricingRule } from "../core/quotation.ts";
import { checkDraft, profileAmounts } from "../core/validators.ts";
import { assessReview } from "../core/review.ts";
import { hashFinalEmail } from "../core/approval.ts";
import { buildNotification, notify, type NotificationChannel } from "./notifier.ts";
import { newId } from "./memory-repository.ts";

const BLOCKED_EXTENSIONS = /\.(exe|scr|bat|cmd|com|pif|vbs|vbe|js|jse|wsf|wsh|ps1|msi|jar|lnk|iso|img|hta|cpl|reg|docm|xlsm|pptm|dotm|xltm)$/i;
const AI_READABLE_IMAGE = /^image\/(jpeg|png|gif|webp)$/;
const QUOTE_CATEGORIES = new Set(["quotation_request", "new_enquiry", "booking_request", "commercial"]);

export interface PipelineDeps {
  repo: Repository;
  llm: Llm;
  reader?: MailReader;
  channels?: NotificationChannel[];
  dashboardUrl?: string;
  now?: () => Date;
  /** Owner setting: allow the AI to look at customer photos (costs more, better extraction). */
  analyseImages?: boolean;
  usdToGbp?: number;
}

export function scanAttachment(a: { filename: string; mimeType: string; size: number }): Pick<AttachmentMeta, "scanStatus" | "scanReason"> {
  if (BLOCKED_EXTENSIONS.test(a.filename)) return { scanStatus: "blocked", scanReason: "Executable or macro-enabled file type" };
  if (/\.(pdf|jpe?g|png|gif|webp|heic|docx|xlsx|txt|csv)$/i.test(a.filename) && a.size <= 25 * 1024 * 1024) return { scanStatus: "clean" };
  if (a.size > 25 * 1024 * 1024) return { scanStatus: "blocked", scanReason: "Over 25 MB" };
  return { scanStatus: "blocked", scanReason: "Unrecognised file type — open manually with care" };
}

function pricingVocabulary(rules: PricingRule[]): PricingVocabulary {
  const live = rules.filter((r) => r.active && r.approved);
  return {
    serviceKeys: [...new Set(live.map((r) => r.serviceKey).filter((k) => k !== "*"))],
    loadBands: live.flatMap((r) => r.bands ?? []).map((b) => ({ code: b.code, label: b.label })),
    itemKeys: [...new Set(live.filter((r) => r.kind === "item_surcharge" && r.key).map((r) => r.key!))],
    surchargeKeys: [...new Set(live.filter((r) => r.kind === "surcharge" && r.key).map((r) => r.key!))],
  };
}

function effectiveVertical(business: Business, analysis: Analysis): Vertical {
  if (business.vertical === "waste_collection" && analysis.categories.includes("commercial")) return "commercial_waste";
  return business.vertical;
}

export function customerFacingQuote(q: Quote | null): CustomerFacingQuote | null {
  if (!q || q.totalPence == null) return q ? { status: q.status, totalText: null, lines: [], vatNote: q.vatNote, isStartingPrice: false, assumptions: [] } : null;
  return {
    status: q.status,
    totalText: formatGBP(q.totalPence),
    lines: q.lines.map((l) => `${l.label}: ${formatGBP(l.grossPence)}`),
    vatNote: q.vatNote,
    isStartingPrice: q.status === "starting_price",
    // Internal pricing notes are never included; only customer-safe assumptions.
    assumptions: q.status === "estimate" ? ["This is a guide price based on the description; the team will confirm on arrival or from photos."] : [],
  };
}

export class Pipeline {
  private repo: Repository;
  private now: () => Date;
  constructor(private deps: PipelineDeps) {
    this.repo = deps.repo;
    this.now = deps.now ?? (() => new Date());
  }

  /** Step 1: record an inbound message. Idempotent per (account, provider message id). */
  async ingest(accountId: Id, msg: ParsedMessage): Promise<{ status: "ignored" | "duplicate" | "filtered" | "queued"; emailId?: Id; reason?: string }> {
    const account = await this.repo.getAccount(accountId);
    if (!account || !account.authorised || account.status === "disconnected") return { status: "ignored", reason: "Account not authorised" };
    const business = await this.repo.getBusiness(account.businessId);
    if (!business?.active) return { status: "ignored", reason: "Business not activated by owner" };
    if (msg.labels?.some((l) => ["SENT", "DRAFT", "SPAM", "TRASH"].includes(l))) return { status: "ignored", reason: `Label ${msg.labels.join(",")}` };

    const settings = await this.repo.getSettings();
    // Mail older than the moment monitoring started is never bulk-processed without owner approval.
    if (account.connectedAt && msg.receivedAt < account.connectedAt && !settings.historicalImportApproved)
      return { status: "ignored", reason: "Historical message (import not approved)" };

    const nowIso = this.now().toISOString();
    const attachments: AttachmentMeta[] = msg.attachments.map((a) => ({ id: newId("att"), ...a, ...scanAttachment(a) }));
    const email: InboundEmail = {
      id: newId("em"),
      accountId,
      businessId: account.businessId,
      providerMessageId: msg.providerMessageId,
      providerThreadId: msg.providerThreadId,
      rfcMessageId: msg.rfcMessageId,
      references: msg.references,
      from: msg.from,
      to: msg.to,
      cc: msg.cc,
      replyTo: msg.replyTo,
      subject: msg.subject,
      bodyText: msg.bodyText,
      receivedAt: msg.receivedAt,
      headers: msg.headers,
      attachments,
      state: "received",
      priority: "normal",
      categories: [],
      riskFlags: attachments.some((a) => a.scanStatus === "blocked" && /macro|Executable/.test(a.scanReason ?? "")) ? ["suspicious_attachment"] : [],
      stateChangedAt: nowIso,
      stateChangedBy: "system",
    };
    const { inserted, email: stored } = await this.repo.insertInboundIfNew(email);
    if (!inserted) return { status: "duplicate", emailId: stored.id };

    // A new customer message in a thread makes any outstanding approval in that thread stale.
    await this.invalidateThreadApprovals(accountId, msg.providerThreadId, stored.id);

    const ownAddresses = (await this.repo.listAccounts()).map((a) => a.address);
    const recent = await this.repo.countFromSenderSince(msg.from.address, new Date(this.now().getTime() - 3600_000).toISOString());
    const guard = loopGuard(msg, { ownAddresses, recentFromSender: recent - 1 });
    if (!guard.analyse) {
      await this.repo.updateEmail(stored.id, { categories: [guard.categoryHint ?? "no_response_required"], priority: "low", summary: guard.reason });
      await this.repo.transition(stored.id, "no_reply_required", "system", guard.reason);
      return { status: "filtered", emailId: stored.id, reason: guard.reason };
    }
    await this.repo.transition(stored.id, "queued_for_analysis", "system");
    return { status: "queued", emailId: stored.id };
  }

  private async invalidateThreadApprovals(accountId: Id, threadId: string, exceptEmailId: Id) {
    const inThread = await this.repo.inboundInThread(accountId, threadId);
    for (const e of inThread) {
      if (e.id === exceptEmailId) continue;
      const d = await this.repo.getDraftForEmail(e.id);
      if (!d) continue;
      const versions = await this.repo.listDraftVersions(d.id);
      const n = await this.repo.revokeApprovals(versions.map((v) => v.id), this.now().toISOString());
      if (n && e.state === "approved") await this.repo.transition(e.id, "awaiting_approval", "system", "New customer message arrived — approval revoked");
    }
  }

  /** Budget/pause gate checked before any paid AI call. */
  async aiAllowed(): Promise<{ ok: boolean; reason?: string }> {
    const s = await this.repo.getSettings();
    if (s.aiPaused) return { ok: false, reason: "AI processing paused by owner" };
    const n = this.now();
    const monthStart = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1)).toISOString();
    const spent = await this.repo.usageSince(monthStart);
    const spentPence = (spent.costUsdMicros / 1e6) * (this.deps.usdToGbp ?? 0.8) * 100;
    if (s.monthlyAiBudgetPence > 0 && spentPence >= s.monthlyAiBudgetPence) return { ok: false, reason: "Monthly AI budget reached" };
    return { ok: true };
  }

  private async history(email: InboundEmail): Promise<HistoryItem[]> {
    const inbound = (await this.repo.inboundInThread(email.accountId, email.providerThreadId)).filter((e) => e.id !== email.id && e.receivedAt <= email.receivedAt);
    const outbound = await this.repo.outboundInThread(email.accountId, email.providerThreadId);
    const items: HistoryItem[] = [
      ...inbound.map((e) => ({ direction: "inbound" as const, at: e.receivedAt, text: e.bodyText })),
      ...outbound.map((o) => ({ direction: "outbound" as const, at: o.sentAt, text: o.bodyText })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    // Data minimisation: only the most recent exchanges, quoted text removed, sensitive data redacted.
    return items.slice(-6).map((h) => ({ ...h, text: redactSensitive(stripQuotedReply(h.text)).text.slice(0, 2500) }));
  }

  /** Step 2: analyse, classify, quote and draft. Safe to call again after a failure. */
  async process(emailId: Id, opts: { tone?: ToneInstruction | null; ownerInstructions?: string | null; ownerAvailability?: string | null; ownerQuotePence?: Pence | null; actor?: Id | "system" } = {}): Promise<{ status: string; draftId?: Id; reason?: string }> {
    const actor = opts.actor ?? "system";
    let email = await this.repo.getEmail(emailId);
    if (!email) throw new Error("Email not found");
    const business = await this.repo.getBusiness(email.businessId);
    if (!business?.active) return { status: "skipped", reason: "Business inactive" };

    const gate = await this.aiAllowed();
    if (!gate.ok) return { status: "held", reason: gate.reason };

    if (email.state !== "queued_for_analysis") await this.repo.transition(email.id, "queued_for_analysis", actor, "Reprocess requested");
    email = await this.repo.transition(email.id, "analysing", "system");

    const [knowledge, rules, allBusinesses] = await Promise.all([
      this.repo.listKnowledge(business.id, true),
      this.repo.listPricingRules(business.id),
      this.repo.listBusinesses(),
    ]);
    // A website lead for another of our businesses is never answered in this business's name.
    const lead = leadBelongsTo(email.bodyText, business, allBusinesses);
    if (lead) {
      const note = `Website lead for ${lead.business.name} (${lead.domain}), received in ${business.name}'s mailbox. Not answered as ${business.name}.`;
      await this.repo.updateEmail(email.id, { riskFlags: [...new Set([...email.riskFlags, "other_business_lead"])] });
      await this.repo.transition(email.id, "owner_input_required", "system", note);
      await this.repo.addNotification({ id: newId("ntf"), at: this.now().toISOString(), businessId: business.id, emailId: email.id, level: "digest", title: `Lead for ${lead.business.name}`, safeText: `A website enquiry for ${lead.business.name} arrived in another business's mailbox. Open the dashboard to deal with it.`, channel: "dashboard" });
      return { status: "owner_input_required", reason: note };
    }
    const vocabulary = pricingVocabulary(rules);
    const clean = redactSensitive(stripQuotedReply(email.bodyText));
    const injection = detectInjection(`${email.subject}\n${email.bodyText}`);
    const history = await this.history(email);
    const nonce = newId().replace(/-/g, "").slice(-12);

    const images = [];
    if (this.deps.analyseImages && this.deps.reader) {
      const account = await this.repo.getAccount(email.accountId);
      for (const a of email.attachments.filter((x) => x.scanStatus === "clean" && AI_READABLE_IMAGE.test(x.mimeType) && x.size < 5 * 1024 * 1024).slice(0, 4)) {
        if (!account || !a.providerAttachmentId) continue;
        const bytes = await this.deps.reader.getAttachment(account, email.providerMessageId, a.providerAttachmentId);
        images.push({ mediaType: a.mimeType, base64: toBase64(bytes), filename: a.filename });
      }
    }

    const baseInput = {
      business,
      knowledge,
      vocabulary,
      fields: VERTICAL_FIELDS[business.vertical] ?? VERTICAL_FIELDS.other,
      email: { fromName: email.from.name, fromAddress: email.from.address, subject: email.subject, body: clean.text, receivedAt: email.receivedAt, attachments: email.attachments },
      history,
      images,
      nonce,
    };

    const analysed = await this.deps.llm.analyse(baseInput);
    await this.recordUsage(analysed.usage, email, "classify");
    if (!analysed.output) {
      await this.repo.updateEmail(email.id, { summary: `Automatic analysis failed: ${analysed.failure}`, riskFlags: [...email.riskFlags, "ai_failure"] });
      await this.repo.transition(email.id, "owner_input_required", "system", analysed.failure);
      return { status: "owner_input_required", reason: analysed.failure };
    }
    const analysis = analysed.output;

    // Deterministic rules can only raise priority / add risk.
    const safety = assessSafety(email.subject, email.bodyText);
    const riskFlags = [...new Set([...email.riskFlags, ...safety.riskFlags, ...(analysis.manipulation_attempt || injection.length ? ["possible_prompt_injection"] : []), ...(clean.redactions.length ? clean.redactions.map((r) => `redacted_${r}`) : [])])];
    const categories = [...new Set([...analysis.categories, ...safety.categories])];
    const priority = maxPriority(analysis.priority, safety.minPriority);
    await this.repo.updateEmail(email.id, { categories, priority, summary: analysis.summary, customerType: analysis.customer_type, riskFlags });

    const noReply = !analysis.requires_response && !safety.riskFlags.length && priority !== "critical";
    if (noReply) {
      await this.repo.transition(email.id, "classified", "system");
      await this.repo.transition(email.id, "no_reply_required", "system", "AI: no response required");
      return { status: "no_reply_required" };
    }
    email = await this.repo.transition(email.id, "classified", "system");

    // Missing information and quotation — code, not the model, decides.
    const extracted = Object.fromEntries(analysis.extracted_fields.map((f) => [f.key, f.value]));
    const photos = email.attachments.some((a) => a.mimeType.startsWith("image/"));
    const vertical = effectiveVertical(business, analysis);
    const missing = missingFields(vertical, extracted, photos);
    const quoteNeeded = categories.some((c) => QUOTE_CATEGORIES.has(c)) && !riskFlags.includes("complaint");
    let quote: Quote | null = null;
    let quoteId: Id | null = null;
    if (opts.ownerQuotePence != null) {
      quote = {
        businessId: business.id, serviceKey: analysis.service_key, status: "calculated", lines: [{ label: "Owner-entered price", ruleId: null, ruleVersion: null, qty: 1, unitPence: opts.ownerQuotePence, netPence: opts.ownerQuotePence, vatPence: 0, grossPence: opts.ownerQuotePence }],
        netPence: opts.ownerQuotePence, vatPence: 0, totalPence: opts.ownerQuotePence, vatNote: business.profile.vatStatus === "registered" ? "Including VAT" : business.profile.vatStatus === "not_registered" ? "No VAT charged" : "VAT status not confirmed",
        assumptions: ["Price entered by the owner for this job only"], missing: [], unpricedItems: [], rulesUsed: [], confidence: "verified",
      };
    } else if (quoteNeeded && rules.length) {
      quote = calculateQuote(business, rules, {
        serviceKey: analysis.service_key,
        loadBand: analysis.quote_inputs.load_band,
        units: analysis.quote_inputs.units,
        hours: analysis.quote_inputs.hours,
        items: analysis.quote_inputs.items,
        surcharges: analysis.quote_inputs.surcharges,
        photosProvided: photos,
        previouslyAgreed: analysis.previously_agreed_price_pence != null ? await this.verifyAgreedPrice(email, analysis.previously_agreed_price_pence) : null,
      });
    } else if (quoteNeeded) {
      quote = { businessId: business.id, serviceKey: analysis.service_key, status: "no_rule", lines: [], netPence: 0, vatPence: 0, totalPence: null, vatNote: "", assumptions: [], missing: ["No pricing rules configured for this business"], unpricedItems: [], rulesUsed: [], confidence: "unverified" };
    }
    if (quote) {
      quoteId = newId("quote");
      await this.repo.saveQuote({ ...quote, id: quoteId, emailId: email.id, createdBy: actor });
    }
    const cfQuote = customerFacingQuote(quote);

    const draftRes = await this.deps.llm.draft({
      ...baseInput,
      analysis: { ...analysis, categories, priority },
      quote: cfQuote,
      missingToAsk: missing.toAsk.map((m) => m.label),
      safetyGuidance: safety.guidance,
      styleExamples: knowledge.filter((k) => k.kind === "template").map((k) => k.body).slice(0, 3),
      stylePreferences: business.profile.writingStyle ? [business.profile.writingStyle] : [],
      ownerAvailability: opts.ownerAvailability ?? null,
      ownerInstructions: opts.ownerInstructions ?? null,
      tone: opts.tone ?? null,
    });
    await this.recordUsage(draftRes.usage, email, "draft");

    const account = await this.repo.getAccount(email.accountId);
    if (!account) throw new Error("Account missing");
    const signature = business.profile.signature.trim();
    const body = draftRes.output ? `${draftRes.output.body.trim()}\n\n${signature}` : `\n\n${signature}`;
    const final: FinalEmail = {
      accountId: account.id,
      from: account.address,
      to: [email.replyTo ?? email.from.address],
      cc: [],
      bcc: [],
      subject: draftRes.output?.subject ?? (email.subject.toLowerCase().startsWith("re:") ? email.subject : `Re: ${email.subject}`),
      bodyText: body,
      attachments: [],
      inReplyToProviderMessageId: email.providerMessageId,
      providerThreadId: email.providerThreadId,
      quotationTotalPence: cfQuote?.totalText && quote?.totalPence != null ? quote.totalPence : null,
      bookingCommitments: draftRes.output?.booking_commitments ?? [],
    };

    const agreed = analysis.previously_agreed_price_pence != null && quote?.status === "previously_agreed" ? [analysis.previously_agreed_price_pence] : [];
    const check = checkDraft({
      body,
      business,
      allBusinesses,
      allowedAmounts: allowedAmounts(cfQuote?.totalText ? quote : null, [...agreed, ...profileAmounts(business)]),
      availabilityVerified: !!opts.ownerAvailability,
      signature,
      authoredByAi: true,
    });
    if (!draftRes.output) check.blocks.push(`AI draft unavailable: ${draftRes.failure} — please write the reply`);

    const review = assessReview({
      businessConfirmed: account.businessId === business.id,
      requirementsUnderstood: analysis.summary.length > 0 && !!draftRes.output,
      missingForQuote: missing.forQuote.map((m) => m.label),
      quote,
      quoteNeeded,
      availabilityVerified: !!opts.ownerAvailability,
      datesMentioned: analysis.dates_mentioned.length > 0 || final.bookingCommitments.length > 0,
      historyReviewed: true,
      createsFinancialCommitment: final.quotationTotalPence != null,
      createsContractualCommitment: draftRes.output?.creates_contractual_commitment ?? false,
      technicalOrLegalUncertainty: analysis.technical_or_legal_uncertainty,
      riskFlags,
      draftBlocks: check.blocks,
      aiUncertainties: draftRes.output?.uncertainties ?? [],
    });

    const existing = await this.repo.getDraftForEmail(email.id);
    const draftId = existing?.id ?? newId("draft");
    const versionNo = existing ? (await this.repo.listDraftVersions(existing.id)).length + 1 : 1;
    const version: DraftVersion = {
      id: newId("dv"),
      draftId,
      version: versionNo,
      author: "ai",
      final,
      contentHash: await hashFinalEmail(final),
      createdAt: this.now().toISOString(),
      blocks: check.blocks,
      warnings: [...check.warnings, ...(images.length ? [] : email.attachments.length ? ["Attachments were not analysed by AI — open them before approving"] : [])],
    };
    const draft: Draft = {
      id: draftId,
      emailId: email.id,
      businessId: business.id,
      currentVersionId: version.id,
      reviewCategory: review.category,
      reviewChecklist: review.checks,
      uncertainties: [...(draftRes.output?.uncertainties ?? []), ...(quote?.assumptions ?? []), ...analysis.attachment_observations],
      missingInformation: [...new Set([...missing.forQuote.map((m) => m.label), ...(quote?.missing ?? [])])],
      suggestedNextSteps: draftRes.output?.suggested_next_steps ?? [],
      quotationId: quoteId,
      createdAt: existing?.createdAt ?? this.now().toISOString(),
    };
    if (existing) {
      // Older versions can never be sent once a new one exists.
      await this.repo.revokeApprovals((await this.repo.listDraftVersions(existing.id)).map((v) => v.id), this.now().toISOString());
      await this.repo.addDraftVersion(version);
      await this.repo.updateDraft(draftId, { ...draft });
    } else {
      await this.repo.saveDraft(draft, version);
    }

    await this.repo.transition(email.id, "draft_generated", "system");
    const target = review.category === "ready_for_approval" || review.category === "minor_clarification" ? "awaiting_approval" : "owner_input_required";
    email = await this.repo.transition(email.id, target, "system", review.category);

    await notify(this.repo, buildNotification(email, business, quote, review.category), this.deps.channels ?? [], this.deps.dashboardUrl ?? "");
    return { status: target, draftId };
  }

  /** The model may only claim an agreed price if it literally appears in an earlier outbound message. */
  private async verifyAgreedPrice(email: InboundEmail, pence: Pence): Promise<{ totalPence: Pence; reference: string } | null> {
    const outbound = await this.repo.outboundInThread(email.accountId, email.providerThreadId);
    const hit = outbound.find((o) => !o.simulated && o.bodyText.includes(formatGBP(pence)));
    return hit ? { totalPence: pence, reference: `our email of ${hit.sentAt.slice(0, 10)}` } : null;
  }

  private async recordUsage(usage: import("../ai/llm.ts").LlmUsage[], email: InboundEmail, purpose: string) {
    for (const u of usage) await this.repo.recordUsage({ ...u, at: this.now().toISOString(), emailId: email.id, businessId: email.businessId, purpose });
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
