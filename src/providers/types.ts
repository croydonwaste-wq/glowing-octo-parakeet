import type { EmailAccount, FinalEmail } from "../core/types.ts";

export interface ParsedMessage {
  providerMessageId: string;
  providerThreadId: string;
  rfcMessageId?: string;
  references?: string[];
  from: { name?: string; address: string };
  to: string[];
  cc: string[];
  replyTo?: string;
  subject: string;
  bodyText: string;
  receivedAt: string;
  headers: Record<string, string>;
  attachments: { filename: string; mimeType: string; size: number; providerAttachmentId?: string }[];
  /** Provider labels/folders — used to skip our own sent items and drafts. */
  labels?: string[];
}

/**
 * "unavailable": the server refused or could not be reached *before* accepting anything, so the
 * message was definitely not sent and a retry is safe.
 */
export type ProviderErrorKind = "timeout" | "network" | "auth" | "rejected" | "rate_limited" | "not_found" | "unavailable";

export class ProviderError extends Error {
  constructor(public kind: ProviderErrorKind, message: string, public status?: number) {
    super(message);
  }
  /** Outcome unknown: the provider may or may not have accepted the message. */
  get ambiguous() {
    return this.kind === "timeout" || this.kind === "network";
  }
}

export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  content: Uint8Array;
}

export interface SendOptions {
  rfcMessageId: string;
  approvalRef: string;
  inReplyToRfcId?: string;
  references?: string[];
  attachments: OutgoingAttachment[];
}

export interface MailSender {
  /**
   * False when the provider's Sent folder is NOT proof of delivery (plain SMTP: the copy is saved
   * separately, after submission). After an ambiguous failure such a sender is never retried
   * automatically, because "not in Sent" does not mean "not sent".
   */
  readonly sentFolderAuthoritative?: boolean;
  send(account: EmailAccount, final: FinalEmail, opts: SendOptions): Promise<{ providerMessageId: string; raw?: string }>;
  /** Look in the provider's Sent items for a message we may already have sent. */
  findSent(account: EmailAccount, opts: { rfcMessageId: string; approvalRef: string }): Promise<{ providerMessageId: string } | null>;
}

export interface MailReader {
  /** Messages newer than the account cursor; returns the new cursor. */
  listNew(account: EmailAccount): Promise<{ messageIds: string[]; cursor: string }>;
  getMessage(account: EmailAccount, providerMessageId: string): Promise<ParsedMessage>;
  getAttachment(account: EmailAccount, providerMessageId: string, attachmentId: string): Promise<Uint8Array>;
  /** Start or renew push notifications; returns expiry. */
  renewWatch(account: EmailAccount): Promise<{ expiresAt: string; cursor?: string; watchId?: string }>;
}

export type MailProvider = MailSender & MailReader;
