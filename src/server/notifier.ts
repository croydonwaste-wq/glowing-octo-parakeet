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
      body: JSON.stringify({ chat_id: this.chatId, text: `${n.title}\n${n.safeText}\n\nReview (sign-in required): ${dashboardUrl}${n.emailId ? `/email/${n.emailId}` : ""}`, disable_web_page_preview: true }),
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
  if (n.level !== "immediate") return; // digests are sent by the scheduler
  for (const ch of channels) {
    try {
      await ch.deliver(n, dashboardUrl);
      await repo.addNotification({ ...n, id: newId("ntf"), channel: ch.name, deliveredAt: new Date().toISOString() });
    } catch (err) {
      await repo.addNotification({ ...n, id: newId("ntf"), channel: ch.name, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
