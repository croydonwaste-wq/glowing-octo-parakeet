import type { WaAutomationSettings, WaTurn } from "./types.ts";
import { WA_SUPERSEDABLE } from "./state-machine.ts";

/**
 * Smart message batching (brief, phase 8). Customers send "Hi" / "how much for a sofa" / "Kingston"
 * and three photos: we wait for a short quiet period and answer once.
 *
 *  - Each new message pushes readyAt to now + quiet period, but never beyond first + max wait.
 *  - Urgent safety messages are ready immediately (no wait).
 *  - A message that arrives after drafting has started supersedes that draft: the batch is rebuilt
 *    with all messages and processed again, so the reply always reflects everything the customer said.
 *  - A message that arrives while a reply is actually being sent starts a new batch.
 */
export interface BatchDecision {
  kind: "append" | "supersede_and_merge" | "new";
  readyAt: string;
  messageIds: string[];
  supersedes?: string;
}

export function computeReadyAt(settings: Pick<WaAutomationSettings, "batchQuietSeconds" | "batchMaxWaitSeconds">, firstAt: Date, now: Date, urgent: boolean): Date {
  if (urgent) return now;
  const quiet = clamp(settings.batchQuietSeconds, 0, 120);
  const maxWait = clamp(settings.batchMaxWaitSeconds, quiet, 600);
  const byQuiet = now.getTime() + quiet * 1000;
  const byMax = firstAt.getTime() + maxWait * 1000;
  return new Date(Math.max(now.getTime(), Math.min(byQuiet, byMax)));
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));

export function placeInBatch(open: WaTurn | null, messageId: string, settings: Pick<WaAutomationSettings, "batchQuietSeconds" | "batchMaxWaitSeconds">, now: Date, urgent: boolean): BatchDecision {
  if (open && (open.state === "received" || open.state === "awaiting_more_messages" || open.state === "queued") && !open.leaseOwner) {
    const ids = [...open.messageIds, messageId];
    return { kind: "append", messageIds: ids, readyAt: computeReadyAt(settings, new Date(open.firstMessageAt), now, urgent || open.urgent).toISOString() };
  }
  if (open && WA_SUPERSEDABLE.includes(open.state)) {
    const ids = [...open.messageIds, messageId];
    return { kind: "supersede_and_merge", supersedes: open.id, messageIds: ids, readyAt: computeReadyAt(settings, now, now, urgent || open.urgent).toISOString() };
  }
  return { kind: "new", messageIds: [messageId], readyAt: computeReadyAt(settings, now, now, urgent).toISOString() };
}

export function batchReady(turn: Pick<WaTurn, "readyAt" | "state" | "leaseUntil">, now: Date): boolean {
  if (!["received", "awaiting_more_messages", "queued"].includes(turn.state)) return false;
  if (turn.leaseUntil && new Date(turn.leaseUntil) > now) return false;
  return new Date(turn.readyAt) <= now;
}
