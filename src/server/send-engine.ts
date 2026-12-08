import type { EmailAccount, Id, SendRecord } from "../core/types.ts";
import { verifyApproval, threadFingerprint, sha256Hex } from "../core/approval.ts";
import type { MailSender, OutgoingAttachment } from "../providers/types.ts";
import { ProviderError } from "../providers/types.ts";
import { canAct, type Repository } from "./repository.ts";
import { newId } from "./memory-repository.ts";

export interface AttachmentStore {
  get(sha256: string): Promise<{ filename: string; mimeType: string; content: Uint8Array } | null>;
}

const UNCONFIRMED = "The mail server may already have delivered this reply, and it cannot confirm either way. It will not be resent automatically. Check your Sent folder or with the customer; the business owner can then choose to resend.";

export interface SendDeps {
  repo: Repository;
  /** Resolve the provider for an account. Not called at all in sandbox mode. */
  senderFor: (account: EmailAccount) => MailSender;
  attachments?: AttachmentStore;
  now?: () => Date;
  /** Domain used in Message-IDs we generate, e.g. "mailroom.local". */
  messageIdDomain?: string;
}

export class SendRefused extends Error {
  constructor(public reasons: string[]) {
    super(`Send refused: ${reasons.join(" ")}`);
  }
}

export type SendOutcome =
  | { status: "sent"; record: SendRecord }
  | { status: "sent_sandbox"; record: SendRecord }
  | { status: "already_sent"; record: SendRecord }
  | { status: "failed"; record: SendRecord; error: string; retryable: boolean };

/**
 * The only code path that can send an email. It does not trust the caller, the UI or the AI:
 * every check is repeated here immediately before contacting the provider.
 */
export class SendEngine {
  private now: () => Date;
  constructor(private deps: SendDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * `resendUnconfirmed`: the owner has checked (e.g. with the customer) that an earlier attempt whose
   * delivery could not be confirmed did not arrive, and asks to send again. Owner role only.
   */
  async sendApproved(args: { draftVersionId: Id; userId: Id; idempotencyKey: string; resendUnconfirmed?: boolean }): Promise<SendOutcome> {
    const { repo } = this.deps;
    const version = await repo.getDraftVersion(args.draftVersionId);
    if (!version) throw new SendRefused(["Draft version not found."]);
    const draft = await repo.getDraft(version.draftId);
    if (!draft) throw new SendRefused(["Draft not found."]);
    const email = await repo.getEmail(draft.emailId);
    if (!email) throw new SendRefused(["Email not found."]);

    // 1. Authorisation of the person pressing send.
    if (!(await canAct(repo, args.userId, draft.businessId, "approver"))) throw new SendRefused(["You are not authorised to send for this business."]);
    if (args.resendUnconfirmed && !(await canAct(repo, args.userId, draft.businessId, "owner"))) throw new SendRefused(["Only the business owner can resend a reply whose delivery is unconfirmed."]);

    // Idempotency: a version that already went out is never sent again.
    const prior = await repo.getSendForVersion(version.id);
    if (prior && (prior.status === "confirmed" || prior.status === "simulated")) return { status: "already_sent", record: prior };

    // 2. Only the current version can be sent.
    const reasons: string[] = [];
    if (draft.currentVersionId !== version.id) reasons.push("This is not the latest version of the draft.");
    if (version.blocks.length) reasons.push(`Draft has unresolved blocks: ${version.blocks.join("; ")}`);

    // 3. Sending account.
    const account = await repo.getAccount(version.final.accountId);
    if (!account) reasons.push("Sending account not found.");
    else {
      if (!account.authorised) reasons.push("Sending account is not authorised.");
      if (account.status !== "connected") reasons.push(`Sending account is ${account.status}.`);
      if (account.id !== email.accountId) reasons.push("Reply must go from the account that received the email.");
    }

    // 4–7. Approval exists, matches this exact content, thread unchanged, not expired/revoked.
    const approval = await repo.getApprovalForVersion(version.id);
    const inbound = await repo.inboundInThread(email.accountId, email.providerThreadId);
    if (account) {
      reasons.push(
        ...(await verifyApproval({
          approval,
          currentFinal: version.final,
          currentThreadFingerprint: await threadFingerprint(inbound),
          now: this.now(),
          sendingAccountAddress: account.address,
          sendingAccountBusinessId: account.businessId,
          draftBusinessId: draft.businessId,
        })),
      );
    }

    // Attachments: re-hash the bytes that will actually be sent.
    const outgoing: OutgoingAttachment[] = [];
    for (const a of version.final.attachments) {
      const stored = await this.deps.attachments?.get(a.sha256);
      if (!stored) { reasons.push(`Attachment ${a.filename} is unavailable.`); continue; }
      if ((await sha256Hex(stored.content)) !== a.sha256) { reasons.push(`Attachment ${a.filename} changed after approval.`); continue; }
      outgoing.push({ filename: a.filename, mimeType: stored.mimeType, content: stored.content });
    }

    const settings = await repo.getSettings();
    if (settings.sendingMode === "live" && !settings.liveSendingAuthorisedAt) reasons.push("Live sending has not been authorised by the owner.");

    if (reasons.length) {
      await repo.audit({ at: this.now().toISOString(), actor: args.userId, businessId: draft.businessId, entity: "send", entityId: version.id, action: "refused", detail: { reasons } });
      if (approval && !approval.revokedAt) await repo.revokeApprovals([version.id], this.now().toISOString());
      if (email.state === "approved") await repo.transition(email.id, "awaiting_approval", "system", "Approval invalidated: " + reasons.join(" "));
      throw new SendRefused(reasons);
    }

    // 8. Claim the send (unique per draft version and per idempotency key).
    const rfcMessageId = prior?.rfcMessageId ?? `<${newId()}@${this.deps.messageIdDomain ?? "mailroom.local"}>`;
    let record: SendRecord;
    if (prior) {
      record = prior;
      if (prior.status === "claimed" && this.now().getTime() - new Date(prior.updatedAt).getTime() < 120_000)
        throw new SendRefused(["This email is already being sent."]);
    } else {
      const claim = await repo.claimSend({
        id: newId("send"),
        approvalId: approval!.id,
        draftVersionId: version.id,
        idempotencyKey: args.idempotencyKey,
        rfcMessageId,
        status: "claimed",
        attempts: 0,
        createdAt: this.now().toISOString(),
        updatedAt: this.now().toISOString(),
      });
      record = claim.record;
      if (!claim.claimed) {
        if (record.status === "confirmed" || record.status === "simulated") return { status: "already_sent", record };
        throw new SendRefused(["This email is already being sent."]);
      }
    }

    if (email.state === "approved") await repo.transition(email.id, "queued_for_sending", args.userId);
    else if (email.state === "sending_failed") await repo.transition(email.id, "queued_for_sending", args.userId, "Retry");
    await repo.transition(email.id, "sending", "system");

    // Sandbox: nothing leaves the system. Status is "sent_sandbox", never "sent".
    if (settings.sendingMode === "sandbox") {
      record = await repo.updateSend(record.id, { status: "simulated", attempts: record.attempts + 1, providerResponse: "Sandbox mode — not sent to any provider" });
      await repo.transition(email.id, "sent_sandbox", "system");
      await repo.recordOutbound({ id: newId("out"), accountId: account!.id, providerThreadId: email.providerThreadId, providerMessageId: null, sentAt: this.now().toISOString(), bodyText: version.final.bodyText, draftVersionId: version.id, simulated: true });
      await repo.audit({ at: this.now().toISOString(), actor: args.userId, businessId: draft.businessId, entity: "send", entityId: record.id, action: "simulated" });
      return { status: "sent_sandbox", record };
    }

    const sender = this.deps.senderFor(account!);
    const refs = [...(email.references ?? []), ...(email.rfcMessageId ? [email.rfcMessageId] : [])];

    // A previous attempt timed out: look in Sent before trying again.
    if (record.status === "unknown" || record.status === "submitted" || (record.status === "failed" && record.attempts > 0)) {
      const found = await sender.findSent(account!, { rfcMessageId: record.rfcMessageId, approvalRef: record.approvalId });
      if (found) return this.confirm(record, found.providerMessageId, "Found in Sent items after earlier uncertain attempt", email.id, args.userId, draft.businessId, version.final.bodyText, email.providerThreadId, account!.id, version.id);
      // Plain SMTP: "not in Sent" does not prove "not delivered". Only the owner may decide to resend.
      if (record.status === "unknown" && sender.sentFolderAuthoritative === false && !args.resendUnconfirmed) {
        await repo.transition(email.id, "sending_failed", "system", "Delivery unconfirmed; owner must decide whether to resend");
        return { status: "failed", record, error: UNCONFIRMED, retryable: false };
      }
      if (record.status === "unknown" && args.resendUnconfirmed) {
        await repo.audit({ at: this.now().toISOString(), actor: args.userId, businessId: draft.businessId, entity: "send", entityId: record.id, action: "resend_unconfirmed_authorised" });
      }
    }

    record = await repo.updateSend(record.id, { status: "submitted", attempts: record.attempts + 1 });
    try {
      const res = await sender.send(account!, version.final, { rfcMessageId: record.rfcMessageId, approvalRef: record.approvalId, inReplyToRfcId: email.rfcMessageId, references: refs, attachments: outgoing });
      return this.confirm(record, res.providerMessageId, res.raw ?? "accepted", email.id, args.userId, draft.businessId, version.final.bodyText, email.providerThreadId, account!.id, version.id);
    } catch (err) {
      const pe = err instanceof ProviderError ? err : new ProviderError("network", err instanceof Error ? err.message : String(err));
      if (pe.ambiguous) {
        // 9. Never resend blindly: check the provider first.
        const found = await sender.findSent(account!, { rfcMessageId: record.rfcMessageId, approvalRef: record.approvalId }).catch(() => null);
        if (found) return this.confirm(record, found.providerMessageId, "Confirmed via Sent items after timeout", email.id, args.userId, draft.businessId, version.final.bodyText, email.providerThreadId, account!.id, version.id);
        record = await repo.updateSend(record.id, { status: "unknown", providerResponse: pe.message });
      } else {
        record = await repo.updateSend(record.id, { status: "failed", providerResponse: `${pe.kind}: ${pe.message}` });
      }
      if (pe.kind === "auth") await repo.updateAccount(account!.id, { status: "token_expired" });
      await repo.transition(email.id, "sending_failed", "system", pe.message);
      await repo.addNotification({ id: newId("ntf"), at: this.now().toISOString(), businessId: draft.businessId, emailId: email.id, level: "immediate", title: "Email sending failed", safeText: `A reply could not be confirmed as sent (${pe.kind}). Open the dashboard to retry.`, channel: "dashboard" });
      await repo.audit({ at: this.now().toISOString(), actor: "system", businessId: draft.businessId, entity: "send", entityId: record.id, action: "failed", detail: { kind: pe.kind, message: pe.message } });
      const unconfirmed = pe.ambiguous && sender.sentFolderAuthoritative === false;
      return { status: "failed", record, error: unconfirmed ? `${pe.message}. ${UNCONFIRMED}` : pe.message, retryable: pe.kind !== "rejected" && !unconfirmed };
    }
  }

  private async confirm(record: SendRecord, providerMessageId: string, response: string, emailId: Id, userId: Id, businessId: Id, body: string, threadId: string, accountId: Id, versionId: Id): Promise<SendOutcome> {
    const { repo } = this.deps;
    const updated = await repo.updateSend(record.id, { status: "confirmed", providerMessageId, providerResponse: response });
    await repo.transition(emailId, "sent", "system");
    await repo.recordOutbound({ id: newId("out"), accountId, providerThreadId: threadId, providerMessageId, sentAt: this.now().toISOString(), bodyText: body, draftVersionId: versionId, simulated: false });
    await repo.audit({ at: this.now().toISOString(), actor: userId, businessId, entity: "send", entityId: record.id, action: "confirmed", detail: { providerMessageId } });
    return { status: "sent", record: updated };
  }
}
