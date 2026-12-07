import type { EmailAccount } from "../core/types.ts";
import type { MailReader } from "../providers/types.ts";
import { ProviderError } from "../providers/types.ts";
import type { Repository } from "./repository.ts";
import type { Pipeline } from "./pipeline.ts";

/**
 * Pull new mail for one account (triggered by push notification or the scheduled poll), record it,
 * then analyse and draft what was queued. Cursor only advances after messages are stored, so a crash
 * re-reads rather than skips; duplicates are absorbed by the (account, message id) unique key.
 */
export async function syncAccount(account: EmailAccount, reader: MailReader, repo: Repository, pipeline: Pipeline, now = new Date()) {
  const result = { fetched: 0, queued: 0, filtered: 0, duplicates: 0, processed: 0, errors: [] as string[] };
  if (!account.authorised || account.status === "disconnected") return result;
  try {
    const { messageIds, cursor } = await reader.listNew(account);
    for (const id of messageIds) {
      const msg = await reader.getMessage(account, id);
      result.fetched++;
      const r = await pipeline.ingest(account.id, msg);
      if (r.status === "queued") result.queued++;
      else if (r.status === "filtered") result.filtered++;
      else if (r.status === "duplicate") result.duplicates++;
    }
    await repo.updateAccount(account.id, { cursor, lastSyncAt: now.toISOString(), status: "connected" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    result.errors.push(msg);
    if (e instanceof ProviderError && e.kind === "auth") await repo.updateAccount(account.id, { status: "token_expired" });
    await repo.audit({ at: now.toISOString(), actor: "system", businessId: account.businessId, entity: "account", entityId: account.id, action: "sync_failed", detail: { error: msg } });
  }
  result.processed += await processQueue(repo, pipeline, { accountId: account.id });
  return result;
}

/** Analyse/draft queued emails, most urgent first. Stops early if AI is paused or over budget. */
export async function processQueue(repo: Repository, pipeline: Pipeline, opts: { accountId?: string; limit?: number } = {}) {
  const queued = await repo.listEmails({ states: ["queued_for_analysis"], accountId: opts.accountId, limit: opts.limit ?? 25 });
  const rank = { critical: 0, high: 1, normal: 2, low: 3 } as const;
  queued.sort((a, b) => rank[a.priority] - rank[b.priority] || a.receivedAt.localeCompare(b.receivedAt));
  let n = 0;
  for (const e of queued) {
    const r = await pipeline.process(e.id).catch((err) => ({ status: "error", reason: String(err) }));
    if (r.status === "held") break;
    n++;
  }
  return n;
}
