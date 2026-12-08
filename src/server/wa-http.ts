import type { Id } from "../core/types.ts";
import { parseWebhook, verifyHandshake, verifySignature, type WaProvider } from "../providers/whatsapp-cloud.ts";
import type { Repository } from "./repository.ts";
import { canAct } from "./repository.ts";
import type { WaRepository } from "./wa-repository.ts";
import type { WaPipeline } from "./wa-pipeline.ts";
import { WaSendRefused, type WaSendEngine } from "./wa-send-engine.ts";
import { WaActions, WaActionError, runWaHousekeeping } from "./wa-actions.ts";

/** Dependencies for the WhatsApp channel's HTTP handlers (wrapped by Supabase Edge Functions; called directly by tests). */
export interface WaHttpDeps {
  repo: Repository;
  wa: WaRepository;
  pipeline: WaPipeline;
  sender: WaSendEngine;
  provider?: WaProvider;
  authenticate: (req: Request) => Promise<Id | null>;
  secrets: { appSecret?: string; verifyToken?: string; cronSecret?: string };
  /**
   * Keeps work running after the response has been returned (EdgeRuntime.waitUntil in production).
   * Meta expects a 200 quickly, so batching waits happen here, not before responding.
   */
  waitUntil?: (p: Promise<unknown>) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const MAX_BODY = 3 * 1024 * 1024;

/**
 * Meta webhook endpoint. GET = subscription handshake. POST = signed event delivery.
 * Unsigned or wrongly signed deliveries are refused before anything is parsed.
 */
export async function handleWhatsAppWebhook(req: Request, d: WaHttpDeps): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET") {
    if (!d.secrets.verifyToken) return new Response("not configured", { status: 503 });
    const challenge = verifyHandshake(url, d.secrets.verifyToken);
    return challenge ? new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } }) : new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  if (!d.secrets.appSecret) return new Response("not configured", { status: 503 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
  if (!(await verifySignature(raw, req.headers.get("x-hub-signature-256"), d.secrets.appSecret))) return new Response("forbidden", { status: 403 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 200 }); // signed but unparseable: acknowledge, nothing to do
  }
  const batch = parseWebhook(body);
  const r = await d.pipeline.handleWebhook(batch);
  // Messages are stored before we answer, so a crash after this point loses nothing: the scheduler
  // picks up any turn that is ready. The quiet-period wait runs in the background.
  if (r.results.length && d.waitUntil) {
    const sleep = d.sleep ?? ((ms: number) => new Promise((res) => setTimeout(res, ms)));
    const waitMs = await longestQuietPeriod(d, r.ready.length ? 0 : 1);
    d.waitUntil((async () => {
      if (r.ready.length) await d.pipeline.processReady();
      await sleep(waitMs);
      await d.pipeline.processReady();
    })().catch((e) => console.error("whatsapp background processing failed", e instanceof Error ? e.message : e)));
  }
  return json({ ok: true, messages: r.results.length, statuses: r.statuses });
}

async function longestQuietPeriod(d: WaHttpDeps, min: number) {
  let s = min;
  for (const b of await d.repo.listBusinesses()) s = Math.max(s, (await d.wa.getAutomation(b.id)).batchQuietSeconds);
  return (s + 1) * 1000;
}

/** Authenticated WhatsApp owner API used by the dashboard. Every action re-checks permissions. */
export async function handleWaApi(req: Request, d: WaHttpDeps): Promise<Response> {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const userId = await d.authenticate(req);
  if (!userId) return json({ error: "Sign in required" }, 401);
  const b = (await req.json().catch(() => null)) as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!b?.action) return json({ error: "Missing action" }, 400);
  const a = new WaActions(d.repo, d.wa, d.pipeline, d.sender, d.now, d.provider);
  const ok = { ok: true };
  try {
    switch (b.action) {
      case "approve": return json(await a.approve(b.draftId, userId, b.versionId, b.contentHash));
      case "approve_and_send": return json(await a.approveAndSend(b.draftId, userId, b.versionId, b.contentHash, String(b.idempotencyKey)));
      case "send": return json(await a.send(b.draftId, userId, String(b.idempotencyKey)));
      case "edit": return json(await a.edit(b.draftId, userId, b.changes ?? {}));
      case "reject": await a.reject(b.draftId, userId, String(b.reason ?? "")); return json(ok);
      case "regenerate": return json(await a.regenerate(b.draftId, userId, { tone: b.tone ?? null, instructions: b.instructions ?? null, availability: b.availability ?? null, quotePence: b.quotePence ?? null }));
      case "reply": return json(await a.reply(b.conversationId, userId, String(b.body ?? ""), String(b.idempotencyKey)));
      case "send_template": return json(await a.sendTemplate(b.conversationId, userId, b.templateId, Array.isArray(b.variables) ? b.variables.map(String) : []));
      case "set_control": await a.setControl(b.conversationId, userId, b.control); return json(ok);
      case "pause_customer": await a.pauseCustomer(b.contactId, userId, !!b.paused); return json(ok);
      case "pause_business": await a.pauseBusiness(b.businessId, userId, !!b.paused); return json(ok);
      case "kill_switch": return json(await a.killSwitch(userId, !!b.on));
      case "assign": await a.assign(b.conversationId, userId, b.assignee ?? null); return json(ok);
      case "set_mode": return json(await a.setMode(b.businessId, userId, Number(b.mode) as 1 | 2 | 3, b.phrase));
      case "set_permission": await a.setPermission(b.businessId, userId, b.permission, !!b.enabled); return json(ok);
      case "update_automation": await a.updateAutomation(b.businessId, userId, b.patch ?? {}); return json(ok);
      case "authorise_live": await a.authoriseLive(userId, String(b.phrase ?? "")); return json(ok);
      case "update_settings": await a.updateSettings(userId, b.patch ?? {}); return json(ok);
      case "authorise_number": await a.authoriseNumber(b.numberId, userId, b.what === "send" ? "send" : "read", !!b.on); return json(ok);
      case "number_health": return json(await a.refreshNumberHealth(b.numberId, userId));
      case "save_template": await a.saveTemplate(userId, b.template); return json(ok);
      case "sync_templates": return json(await a.syncTemplates(b.businessId, userId));
      case "confirm_booking": await a.confirmBooking(b.conversationId, userId, b.booking ?? {}); return json(ok);
      case "cancel_booking": await a.cancelBooking(b.conversationId, userId); return json(ok);
      case "job_completed": await a.markJobCompleted(b.conversationId, userId); return json(ok);
      case "set_stage": await a.setStage(b.conversationId, userId, b.stage); return json(ok);
      case "resolve_complaint": await a.resolveComplaint(b.conversationId, userId); return json(ok);
      case "opt_out": await a.recordOptOut(b.contactId, userId, b.optedOut !== false); return json(ok);
      case "feedback": await a.decideFeedback(b.feedbackId, userId, !!b.accept); return json(ok);
      case "process": {
        const t = await d.wa.getTurn(b.turnId);
        if (!t || !(await canAct(d.repo, userId, t.businessId, "approver"))) return json({ error: "Not authorised" }, 403);
        return json(await d.pipeline.process(t.id, { actor: userId }));
      }
      default: return json({ error: `Unknown action ${b.action}` }, 400);
    }
  } catch (e) {
    if (e instanceof WaSendRefused) return json({ error: e.message, reasons: e.reasons }, 409);
    if (e instanceof WaActionError) return json({ error: e.message }, 409);
    return json({ error: e instanceof Error ? e.message : "Unexpected error" }, 500);
  }
}

/** Cron tick: process any ready turns (safety net for the background wait), then follow-ups and reminders. */
export async function handleWaScheduler(req: Request, d: WaHttpDeps): Promise<Response> {
  const secret = req.headers.get("x-cron-secret") ?? "";
  if (!d.secrets.cronSecret || secret.length !== d.secrets.cronSecret.length || !timingSafe(secret, d.secrets.cronSecret)) return new Response("forbidden", { status: 403 });
  return json(await waTick(d));
}

export async function waTick(d: WaHttpDeps) {
  const now = d.now?.() ?? new Date();
  const ready = await d.pipeline.processReady();
  const housekeeping = await runWaHousekeeping(d.repo, d.wa, d.pipeline, now);
  return { processed: ready.processed.length, ...housekeeping };
}

function timingSafe(a: string, b: string) {
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
