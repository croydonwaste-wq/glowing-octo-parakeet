import type { Approval, DraftVersion, FinalEmail, Id, Pence } from "../core/types.ts";
import { hashFinalEmail, materialChanges, threadFingerprint } from "../core/approval.ts";
import { checkDraft, moneyMentions, profileAmounts } from "../core/validators.ts";
import { allowedAmounts } from "../core/quotation.ts";
import { analyseEdit } from "../core/feedback.ts";
import { dueFollowUp, DEFAULT_FOLLOW_UP_RULES, type FollowUpRule } from "../core/followups.ts";
import { canAct, type Repository } from "./repository.ts";
import { newId } from "./memory-repository.ts";
import type { Pipeline } from "./pipeline.ts";
import type { SendEngine, SendOutcome } from "./send-engine.ts";
import type { ToneInstruction } from "../ai/llm.ts";

export class ActionError extends Error {}

/**
 * Owner/approver actions. Every action re-checks permissions server-side; the UI is never trusted.
 */
export class OwnerActions {
  constructor(private repo: Repository, private pipeline: Pipeline, private sender: SendEngine, private now: () => Date = () => new Date()) {}

  private async load(draftId: Id, userId: Id, need: "approver" | "viewer" = "approver") {
    const draft = await this.repo.getDraft(draftId);
    if (!draft) throw new ActionError("Draft not found");
    if (!(await canAct(this.repo, userId, draft.businessId, need))) throw new ActionError("Not authorised for this business");
    const email = await this.repo.getEmail(draft.emailId);
    const current = await this.repo.getDraftVersion(draft.currentVersionId);
    if (!email || !current) throw new ActionError("Draft data incomplete");
    return { draft, email, current };
  }

  /** Save an owner edit as a new immutable version. Any approval on earlier versions is revoked. */
  async edit(draftId: Id, userId: Id, changes: Partial<Pick<FinalEmail, "to" | "cc" | "bcc" | "subject" | "bodyText" | "attachments" | "bookingCommitments">> & { quotationTotalPence?: Pence | null }): Promise<DraftVersion> {
    const { draft, email, current } = await this.load(draftId, userId);
    const final: FinalEmail = { ...current.final, ...changes };
    if (changes.quotationTotalPence !== undefined) final.quotationTotalPence = changes.quotationTotalPence;
    // The owner typing a price in the body is the owner's decision — record it as the quotation.
    if (changes.bodyText && changes.quotationTotalPence === undefined) {
      const amounts = moneyMentions(changes.bodyText);
      if (amounts.length && !amounts.includes(final.quotationTotalPence ?? -1)) final.quotationTotalPence = Math.max(...amounts);
    }
    const business = (await this.repo.getBusiness(draft.businessId))!;
    const quote = draft.quotationId ? await this.repo.getQuote(draft.quotationId) : null;
    const check = checkDraft({
      body: final.bodyText,
      business,
      allBusinesses: await this.repo.listBusinesses(),
      allowedAmounts: allowedAmounts(quote, [...(final.quotationTotalPence != null ? [final.quotationTotalPence] : []), ...profileAmounts(business)]),
      availabilityVerified: true, // owner-written availability is owner-verified
      signature: business.profile.signature,
      authoredByAi: false,
    });
    const versions = await this.repo.listDraftVersions(draft.id);
    const v: DraftVersion = {
      id: newId("dv"),
      draftId,
      version: versions.length + 1,
      author: userId,
      final,
      contentHash: await hashFinalEmail(final),
      createdAt: this.now().toISOString(),
      blocks: check.blocks,
      warnings: check.warnings,
    };
    await this.repo.revokeApprovals(versions.map((x) => x.id), this.now().toISOString());
    await this.repo.addDraftVersion(v);
    await this.repo.updateDraft(draft.id, { currentVersionId: v.id });
    const changed = materialChanges(current.final, final);
    await this.repo.audit({ at: v.createdAt, actor: userId, businessId: draft.businessId, entity: "draft", entityId: draft.id, action: "edited", detail: { version: v.version, changed } });
    if (email.state === "approved") await this.repo.transition(email.id, "editing", userId, `Changed after approval: ${changed.join(", ")}`);
    else if (["awaiting_approval", "owner_input_required", "rejected"].includes(email.state)) await this.repo.transition(email.id, "editing", userId);
    await this.repo.transition(email.id, v.blocks.length ? "owner_input_required" : "awaiting_approval", userId);

    // Learn from the edit — as suggestions only.
    const aiVersion = versions.find((x) => x.author === "ai");
    if (aiVersion && changes.bodyText) {
      const items = analyseEdit(aiVersion.final.bodyText, final.bodyText);
      if (items.length) await this.repo.addFeedback({ id: newId("fb"), draftId, businessId: draft.businessId, items, at: v.createdAt });
    }
    return v;
  }

  /**
   * Approve the exact version the owner is looking at. `seenHash` is the hash the UI displayed;
   * if anything changed in between, approval is refused.
   */
  async approve(draftId: Id, userId: Id, seenVersionId: Id, seenHash: string): Promise<Approval> {
    const { draft, email, current } = await this.load(draftId, userId);
    if (current.id !== seenVersionId) throw new ActionError("A newer version exists — please review it");
    if ((await hashFinalEmail(current.final)) !== seenHash || current.contentHash !== seenHash) throw new ActionError("Email changed since you opened it — please review again");
    if (current.blocks.length) throw new ActionError(`Resolve before approving: ${current.blocks.join("; ")}`);
    if (email.riskFlags.includes("other_business_lead")) throw new ActionError("This enquiry came from another business's website. It can't be answered from this mailbox as this business.");
    if (!current.final.to.length) throw new ActionError("No recipient");
    const settings = await this.repo.getSettings();
    const inbound = await this.repo.inboundInThread(email.accountId, email.providerThreadId);
    const a: Approval = {
      id: newId("apr"),
      draftVersionId: current.id,
      contentHash: current.contentHash,
      approvedBy: userId,
      approvedAt: this.now().toISOString(),
      expiresAt: new Date(this.now().getTime() + settings.approvalTtlMinutes * 60_000).toISOString(),
      threadFingerprint: await threadFingerprint(inbound),
    };
    await this.repo.createApproval(a);
    if (email.state === "owner_input_required") await this.repo.transition(email.id, "editing", userId);
    await this.repo.transition(email.id, "approved", userId);
    await this.repo.audit({ at: a.approvedAt, actor: userId, businessId: draft.businessId, entity: "approval", entityId: a.id, action: "approved", detail: { version: current.version, hash: current.contentHash } });
    return a;
  }

  /** Approve and immediately send — still two separate, independently verified steps. */
  async approveAndSend(draftId: Id, userId: Id, seenVersionId: Id, seenHash: string, idempotencyKey: string): Promise<SendOutcome> {
    await this.approve(draftId, userId, seenVersionId, seenHash);
    const outcome = await this.sender.sendApproved({ draftVersionId: seenVersionId, userId, idempotencyKey });
    await this.afterSend(draftId, outcome);
    return outcome;
  }

  async send(draftId: Id, userId: Id, idempotencyKey: string, resendUnconfirmed = false): Promise<SendOutcome> {
    const { current } = await this.load(draftId, userId);
    const outcome = await this.sender.sendApproved({ draftVersionId: current.id, userId, idempotencyKey, resendUnconfirmed });
    await this.afterSend(draftId, outcome);
    return outcome;
  }

  /** Start follow-up tracking after a confirmed (or sandbox) send. */
  private async afterSend(draftId: Id, outcome: SendOutcome) {
    if (outcome.status !== "sent" && outcome.status !== "sent_sandbox") return;
    const draft = (await this.repo.getDraft(draftId))!;
    const email = (await this.repo.getEmail(draft.emailId))!;
    const v = (await this.repo.getDraftVersion(draft.currentVersionId))!;
    const trigger = v.final.quotationTotalPence != null ? (email.categories.includes("commercial") ? "commercial_proposal_sent" : "quote_sent") : v.final.bookingCommitments.length ? "booking_proposed" : draft.missingInformation.length ? "info_requested" : null;
    if (!trigger) return;
    const key = `${email.accountId}:${email.providerThreadId}`;
    const existing = (await this.repo.listOpenLoops()).find((l) => l.threadKey === key && l.trigger === trigger && !l.closed);
    if (existing) return; // this was a follow-up in an existing sequence; counters already advanced
    await this.repo.saveOpenLoop({ threadKey: `${email.accountId}:${email.providerThreadId}`, businessId: draft.businessId, trigger, sentAt: this.now().toISOString(), followUpsSent: 0, customerRepliedAfter: false, knownInboundIds: (await this.repo.inboundInThread(email.accountId, email.providerThreadId)).map((m) => m.id), closed: false, bookingConfirmed: false, invoicePaid: false, customerDeclined: false, doNotContact: email.riskFlags.includes("do_not_contact") });
  }

  async reject(draftId: Id, userId: Id, reason: string) {
    const { draft, email, current } = await this.load(draftId, userId);
    await this.repo.revokeApprovals([current.id], this.now().toISOString());
    if (email.state === "approved") await this.repo.transition(email.id, "awaiting_approval", userId);
    await this.repo.transition(email.id, "rejected", userId, reason);
    await this.repo.audit({ at: this.now().toISOString(), actor: userId, businessId: draft.businessId, entity: "draft", entityId: draft.id, action: "rejected", detail: { reason } });
  }

  async regenerate(draftId: Id, userId: Id, opts: { tone?: ToneInstruction | null; instructions?: string | null; availability?: string | null; quotePence?: Pence | null }) {
    const { email } = await this.load(draftId, userId);
    if (["sent", "sending", "queued_for_sending"].includes(email.state)) throw new ActionError("Already sent");
    if (email.state === "approved") await this.repo.transition(email.id, "awaiting_approval", userId, "Regenerating");
    return this.pipeline.process(email.id, { tone: opts.tone, ownerInstructions: opts.instructions, ownerAvailability: opts.availability, ownerQuotePence: opts.quotePence, actor: userId });
  }

  async markNoReply(emailId: Id, userId: Id) {
    const email = await this.repo.getEmail(emailId);
    if (!email || !(await canAct(this.repo, userId, email.businessId, "approver"))) throw new ActionError("Not authorised");
    if (email.state === "approved") await this.repo.transition(email.id, "awaiting_approval", userId);
    await this.repo.transition(emailId, "no_reply_required", userId);
  }

  async snooze(emailId: Id, userId: Id, until: string) {
    const email = await this.repo.getEmail(emailId);
    if (!email || !(await canAct(this.repo, userId, email.businessId, "approver"))) throw new ActionError("Not authorised");
    await this.repo.updateEmail(emailId, { snoozedUntil: until });
    await this.repo.transition(emailId, "snoozed", userId, `Until ${until}`);
  }

  async assign(emailId: Id, userId: Id, assignee: Id) {
    const email = await this.repo.getEmail(emailId);
    if (!email || !(await canAct(this.repo, userId, email.businessId, "owner"))) throw new ActionError("Only the owner can assign");
    if (!(await canAct(this.repo, assignee, email.businessId, "approver"))) throw new ActionError("Assignee has no access to this business");
    await this.repo.updateEmail(emailId, { assignedTo: assignee });
    await this.repo.audit({ at: this.now().toISOString(), actor: userId, businessId: email.businessId, entity: "email", entityId: emailId, action: "assigned", detail: { assignee } });
  }

  async close(emailId: Id, userId: Id) {
    const email = await this.repo.getEmail(emailId);
    if (!email || !(await canAct(this.repo, userId, email.businessId, "approver"))) throw new ActionError("Not authorised");
    await this.repo.transition(emailId, "closed", userId);
    const key = `${email.accountId}:${email.providerThreadId}`;
    const loop = (await this.repo.listOpenLoops()).find((l) => l.threadKey === key);
    if (loop) await this.repo.saveOpenLoop({ ...loop, closed: true });
  }

  /** Owner stops a follow-up sequence (e.g. customer asked not to be contacted, or booked by phone). */
  async stopFollowUps(threadKey: string, userId: Id, reason: "owner_closed" | "do_not_contact" | "customer_declined" | "booking_confirmed" | "invoice_paid") {
    const loop = (await this.repo.listOpenLoops()).find((l) => l.threadKey === threadKey);
    if (!loop || !(await canAct(this.repo, userId, loop.businessId, "approver"))) throw new ActionError("Not authorised");
    const flag = { owner_closed: { closed: true }, do_not_contact: { doNotContact: true, closed: true }, customer_declined: { customerDeclined: true, closed: true }, booking_confirmed: { bookingConfirmed: true, closed: true }, invoice_paid: { invoicePaid: true, closed: true } }[reason];
    await this.repo.saveOpenLoop({ ...loop, ...flag });
    await this.repo.audit({ at: this.now().toISOString(), actor: userId, businessId: loop.businessId, entity: "follow_up", entityId: threadKey, action: "stopped", detail: { reason } });
  }
}

const FOLLOW_UP_INSTRUCTION: Record<string, string> = {
  quote_sent: "We sent this customer a quotation and they have not replied. Write a brief, friendly follow-up asking whether they would like to go ahead or have any questions. No pressure, no discounts, restate nothing new.",
  info_requested: "We asked this customer for some details and they have not replied. Write a brief, friendly reminder of what we still need so we can help.",
  booking_proposed: "We proposed an appointment and the customer has not confirmed. Write a brief note asking them to confirm or suggest another time. Do not confirm any time yourself.",
  commercial_proposal_sent: "We sent a commercial proposal and have not heard back. Write a short, professional follow-up offering to answer questions or adjust the proposal.",
  invoice_overdue: "Write a polite payment reminder using only the invoice facts provided by the owner. Do not threaten action.",
};

/**
 * Scheduler step: wake snoozed emails and prepare due follow-up drafts. Follow-ups are ordinary
 * drafts — they wait for approval like everything else. Service follow-ups only (not marketing).
 */
export async function runHousekeeping(repo: Repository, now: Date, rules: FollowUpRule[] = DEFAULT_FOLLOW_UP_RULES, pipeline?: Pipeline) {
  const woken: Id[] = [];
  for (const e of await repo.listEmails({ states: ["snoozed"] })) {
    if (e.snoozedUntil && e.snoozedUntil <= now.toISOString()) {
      await repo.transition(e.id, "awaiting_approval", "system", "Snooze ended");
      woken.push(e.id);
    }
  }
  const due: { threadKey: string; rule: FollowUpRule }[] = [];
  for (const loop of await repo.listOpenLoops()) {
    // A customer reply after our message stops the sequence.
    const [accountId, threadId] = loop.threadKey.split(":");
    const known = new Set(loop.knownInboundIds ?? []);
    const replied = (await repo.inboundInThread(accountId, threadId)).some((m) => (loop.knownInboundIds ? !known.has(m.id) : m.receivedAt > (loop.lastFollowUpAt ?? loop.sentAt)));
    const current = replied ? { ...loop, customerRepliedAfter: true } : loop;
    if (replied && !loop.customerRepliedAfter) await repo.saveOpenLoop(current);
    const rule = dueFollowUp(current, rules, now);
    if (!rule) continue;
    due.push({ threadKey: loop.threadKey, rule });
    if (!pipeline) continue;
    const latest = (await repo.inboundInThread(accountId, threadId)).at(-1);
    if (!latest || !["sent", "sent_sandbox", "closed"].includes(latest.state)) continue;
    // Counted when drafted, so a rejected follow-up is not re-drafted on the next tick.
    await repo.saveOpenLoop({ ...current, followUpsSent: current.followUpsSent + 1, lastFollowUpAt: now.toISOString() });
    await pipeline.process(latest.id, { ownerInstructions: `${FOLLOW_UP_INSTRUCTION[rule.trigger]} (Follow-up ${rule.sequence}.)` });
  }
  return { woken, due };
}
