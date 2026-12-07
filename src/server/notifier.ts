import type { Business, InboundEmail } from "../core/types.ts";
import type { Quote } from "../core/quotation.ts";
import { formatGBP } from "../core/quotation.ts";
import type { NotificationRecord, Repository } from "./repository.ts";
import { newId } from "./memory-repository.ts";

export interface NotificationChannel {
  name: string;
  /** Only receives text with no customer personal data. */
  deliver(n: NotificationRecord, dashboardUrl: string): Promise<void>;
}

/**
 * Telegram channel. Messages contain business, category and priority only — never the customer's
 * name, address, email or message text — and link to the authenticated dashboard.
 */
export class TelegramChannel implements NotificationChannel {
  name = "telegram";
  constructor(private botToken: string, private chatId: string, private fetchImpl: typeof fetch = fetch) {}
  async deliver(n: NotificationRecord, dashboardUrl: string) {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: this.chatId, text: `${n.title}\n${n.safeText}\n\nReview (sign-in required): ${dashboardUrl.replace(/\/$/, "")}/#/${n.emailId ? `email/${n.emailId}` : ""}`, disable_web_page_preview: true }),
    });
    if (!res.ok) throw new Error(`Telegram responded ${res.status}`);
  }
}

const CATEGORY_LABEL = (c: string) => c.replace(/_/g, " ");

/** Build an owner notification. Deliberately excludes personal data so it is safe on any channel. */
export function buildNotification(email: InboundEmail, business: Business, quote: Quote | null, reviewCategory: string): NotificationRecord {
  const critical = email.priority === "critical";
  const quoteText = quote?.totalPence != null ? `Proposed quotation: ${formatGBP(quote.totalPence)} (${quote.status.replace(/_/g, " ")}, from approved pricing rules).` : "";
  return {
    id: newId("ntf"),
    at: new Date().toISOString(),
    businessId: business.id,
    emailId: email.id,
    level: critical || email.priority === "high" ? "immediate" : "digest",
    title: `${critical ? "URGENT — " : ""}${((l) => (l.startsWith("new ") ? l.charAt(0).toUpperCase() + l.slice(1) : `New ${l}`))(CATEGORY_LABEL(email.categories[0] ?? "email"))} — ${business.name}`,
    safeText: [
      `Priority: ${email.priority}.`,
      quoteText,
      "AI draft prepared.",
      `Status: ${reviewCategory.replace(/_/g, " ")} — awaiting your approval.`,
    ].filter(Boolean).join("\n"),
    channel: "dashboard",
  };
}

export async function notify(repo: Repository, n: NotificationRecord, channels: NotificationChannel[], dashboardUrl: string) {
  await repo.addNotification(n);
  if (n.level !== "immediate") return; // grouped into the scheduler's digest (sendDigest)
  for (const ch of channels) {
    try {
      await ch.deliver(n, dashboardUrl);
      await repo.addNotification({ ...n, id: newId("ntf"), channel: ch.name, deliveredAt: new Date().toISOString() });
    } catch (err) {
      await repo.addNotification({ ...n, id: newId("ntf"), channel: ch.name, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

export const DIGEST_TITLE = "Mailroom digest";

/**
 * Scheduler step: group non-urgent alerts into one message, at most once per interval.
 * The digest contains counts per business only — no customer data.
 */
export async function sendDigest(repo: Repository, channels: NotificationChannel[], dashboardUrl: string, now: Date, minIntervalMinutes = 60): Promise<{ sent: boolean; count: number }> {
  if (!channels.length) return { sent: false, count: 0 };
  const recent = await repo.listNotifications(500);
  const pending = recent.filter((n) => n.level === "digest" && n.channel === "dashboard" && !n.deliveredAt);
  if (!pending.length) return { sent: false, count: 0 };
  const last = recent.find((n) => n.title === DIGEST_TITLE && n.channel !== "dashboard" && n.deliveredAt);
  if (last && now.getTime() - new Date(last.at).getTime() < minIntervalMinutes * 60_000) return { sent: false, count: pending.length };
  const businesses = new Map((await repo.listBusinesses()).map((b) => [b.id, b.name]));
  const counts = new Map<string, number>();
  for (const n of pending) {
    const name = (n.businessId && businesses.get(n.businessId)) || "Other";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const digest: NotificationRecord = {
    id: newId("ntf"),
    at: now.toISOString(),
    businessId: null,
    emailId: null,
    level: "digest",
    title: DIGEST_TITLE,
    safeText: [`${pending.length} new draft(s) awaiting your approval:`, ...[...counts].map(([b, c]) => `- ${b}: ${c}`)].join("\n"),
    channel: "dashboard",
  };
  let delivered = false;
  for (const ch of channels) {
    try {
      await ch.deliver(digest, dashboardUrl);
      delivered = true;
      await repo.addNotification({ ...digest, id: newId("ntf"), channel: ch.name, deliveredAt: now.toISOString() });
    } catch (err) {
      await repo.addNotification({ ...digest, id: newId("ntf"), channel: ch.name, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (delivered) await repo.markNotificationsDelivered(pending.map((n) => n.id), now.toISOString());
  return { sent: delivered, count: pending.length };
}
