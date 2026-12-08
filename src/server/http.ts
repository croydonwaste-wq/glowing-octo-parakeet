import type { EmailAccount, Id } from "../core/types.ts";
import type { MailProvider } from "../providers/types.ts";
import { decodeGmailPush } from "../providers/gmail.ts";
import type { Repository } from "./repository.ts";
import type { Pipeline } from "./pipeline.ts";
import { OwnerActions, ActionError, runHousekeeping } from "./actions.ts";
import { SendRefused, type SendEngine } from "./send-engine.ts";
import { syncAccount, processQueue } from "./sync.ts";
import { canAct } from "./repository.ts";
import { sendDigest, type NotificationChannel } from "./notifier.ts";
import { consentUrl, signState, verifyState, exchangeCode, type OAuthConfig, type SecretStore } from "./oauth.ts";
import type { MailServerSettings } from "../core/types.ts";
import type { Connector } from "../providers/socket.ts";
import { testImapLogin, testSmtpLogin } from "../providers/imap.ts";
import { ProviderError } from "../providers/types.ts";

/**
 * Framework-free HTTP handlers (Request → Response). Supabase Edge Functions wrap these; tests call
 * them directly. Every handler authenticates its caller before doing anything.
 */
export interface HttpDeps {
  repo: Repository;
  pipeline: Pipeline;
  sendEngine: SendEngine;
  providerFor: (a: EmailAccount) => MailProvider;
  /** Returns the authenticated user id from the request's bearer token, or null. */
  authenticate: (req: Request) => Promise<Id | null>;
  secrets: {
    pushToken?: string; // shared secret on the Gmail Pub/Sub push URL
    graphClientStateKey?: string;
    cronSecret?: string;
  };
  oauth?: OAuthConfig;
  secretStore?: SecretStore;
  dashboardUrl?: string;
  /** Opens TLS connections to IMAP/SMTP servers (Deno.connectTls in production). */
  mailConnector?: Connector;
  /** Alert channels for the grouped (non-urgent) digest. */
  channels?: NotificationChannel[];
  now?: () => Date;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function hmacHex(key: string, data: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Graph subscription clientState: "<accountId>.<hmac>" so notifications can be attributed and verified. */
export async function graphClientState(key: string, accountId: string) {
  return `${accountId}.${(await hmacHex(key, accountId)).slice(0, 32)}`;
}

export async function handleGmailPush(req: Request, d: HttpDeps): Promise<Response> {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!d.secrets.pushToken || !timingSafeEqual(token, d.secrets.pushToken)) return new Response("forbidden", { status: 403 });
  const push = decodeGmailPush(await req.json().catch(() => ({})));
  if (!push) return new Response(null, { status: 204 });
  const account = (await d.repo.listAccounts()).find((a) => a.provider === "gmail" && a.address === push.emailAddress.toLowerCase());
  if (!account) return new Response(null, { status: 204 }); // not ours / not connected: acknowledge so Pub/Sub stops retrying
  const r = await syncAccount(account, d.providerFor(account), d.repo, d.pipeline, d.now?.());
  return json({ ok: true, ...r, errors: r.errors.length });
}

export async function handleGraphNotify(req: Request, d: HttpDeps): Promise<Response> {
  const url = new URL(req.url);
  const validation = url.searchParams.get("validationToken");
  if (validation) return new Response(validation, { status: 200, headers: { "content-type": "text/plain" } });
  if (!d.secrets.graphClientStateKey) return new Response("not configured", { status: 503 });
  const body = (await req.json().catch(() => ({ value: [] }))) as { value?: { clientState?: string }[] };
  const accounts = new Set<string>();
  for (const n of body.value ?? []) {
    const [accountId] = (n.clientState ?? "").split(".");
    if (accountId && n.clientState === (await graphClientState(d.secrets.graphClientStateKey, accountId))) accounts.add(accountId);
  }
  if (!accounts.size) return new Response("forbidden", { status: 403 });
  for (const id of accounts) {
    const account = await d.repo.getAccount(id);
    if (account?.provider === "microsoft") await syncAccount(account, d.providerFor(account), d.repo, d.pipeline, d.now?.());
  }
  return new Response(null, { status: 202 });
}

/** Cron tick (every 5 minutes): renew watches, poll as a safety net, process queue, follow-ups, health. */
export async function handleScheduler(req: Request, d: HttpDeps): Promise<Response> {
  const secret = req.headers.get("x-cron-secret") ?? "";
  if (!d.secrets.cronSecret || !timingSafeEqual(secret, d.secrets.cronSecret)) return new Response("forbidden", { status: 403 });
  const now = d.now?.() ?? new Date();
  const report: Record<string, unknown> = {};
  for (const account of await d.repo.listAccounts()) {
    if (!account.authorised || account.status === "disconnected") continue;
    const provider = d.providerFor(account);
    const entry: Record<string, unknown> = {};
    if (!account.watchExpiresAt || new Date(account.watchExpiresAt).getTime() - now.getTime() < 24 * 3600_000) {
      try {
        const w = await provider.renewWatch(account);
        await d.repo.updateAccount(account.id, { watchExpiresAt: w.expiresAt, ...(w.watchId ? { watchId: w.watchId } : {}), ...(w.cursor && !account.cursor ? { cursor: w.cursor } : {}) });
        entry.watchRenewed = w.expiresAt;
      } catch (e) {
        entry.watchError = e instanceof Error ? e.message : String(e);
      }
    }
    entry.sync = await syncAccount((await d.repo.getAccount(account.id))!, provider, d.repo, d.pipeline, now);
    report[account.address] = entry;
  }
  report.queue = await processQueue(d.repo, d.pipeline);
  const hk = await runHousekeeping(d.repo, now, undefined, d.pipeline);
  report.followUps = hk.due.length;
  report.woken = hk.woken.length;
  report.digest = await sendDigest(d.repo, d.channels ?? [], d.dashboardUrl ?? "", now);
  return json(report);
}

/** Authenticated owner API used by the dashboard. */
export async function handleApi(req: Request, d: HttpDeps): Promise<Response> {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const userId = await d.authenticate(req);
  if (!userId) return json({ error: "Sign in required" }, 401);
  const body = (await req.json().catch(() => null)) as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!body?.action) return json({ error: "Missing action" }, 400);
  const actions = new OwnerActions(d.repo, d.pipeline, d.sendEngine, d.now);
  try {
    switch (body.action) {
      case "edit": return json(await actions.edit(body.draftId, userId, body.changes ?? {}));
      case "approve": return json(await actions.approve(body.draftId, userId, body.versionId, body.contentHash));
      case "approve_and_send": return json(await actions.approveAndSend(body.draftId, userId, body.versionId, body.contentHash, body.idempotencyKey));
      case "send": return json(await actions.send(body.draftId, userId, body.idempotencyKey));
      case "reject": await actions.reject(body.draftId, userId, String(body.reason ?? "")); return json({ ok: true });
      case "regenerate": return json(await actions.regenerate(body.draftId, userId, { tone: body.tone ?? null, instructions: body.instructions ?? null, availability: body.availability ?? null, quotePence: body.quotePence ?? null }));
      case "no_reply": await actions.markNoReply(body.emailId, userId); return json({ ok: true });
      case "snooze": await actions.snooze(body.emailId, userId, body.until); return json({ ok: true });
      case "assign": await actions.assign(body.emailId, userId, body.assignee); return json({ ok: true });
      case "close": await actions.close(body.emailId, userId); return json({ ok: true });
      case "stop_follow_up": await actions.stopFollowUps(String(body.threadKey), userId, body.reason); return json({ ok: true });
      case "process": {
        const e = await d.repo.getEmail(body.emailId);
        if (!e || !(await canAct(d.repo, userId, e.businessId, "approver"))) return json({ error: "Not authorised" }, 403);
        return json(await d.pipeline.process(e.id, { actor: userId }));
      }
      case "connect_account": {
        if (!d.oauth) return json({ error: "OAuth not configured" }, 503);
        const account = await d.repo.getAccount(body.accountId);
        if (!account || !(await canAct(d.repo, userId, account.businessId, "owner"))) return json({ error: "Only the business owner can connect an inbox" }, 403);
        if (account.provider === "imap") return json({ error: "This mailbox connects with its password, not a sign-in link" }, 400);
        const purpose = body.purpose === "send" ? "send" : "read";
        const state = await signState({ accountId: account.id, purpose, userId, exp: Date.now() + 10 * 60_000 }, d.oauth.stateSecret);
        return json({ url: consentUrl(d.oauth, account.provider, purpose, state, account.address) });
      }
      case "resend_unconfirmed": return json(await actions.send(body.draftId, userId, body.idempotencyKey, true));
      case "connect_imap": return await connectImap(d, userId, body);
      case "enable_imap_send": return await enableImapSend(d, userId, body);
      case "imap_folders": return await imapFolders(d, userId, body, false);
      case "set_imap_folders": return await imapFolders(d, userId, body, true);
      default: return json({ error: `Unknown action ${body.action}` }, 400);
    }
  } catch (e) {
    if (e instanceof SendRefused) return json({ error: e.message, reasons: e.reasons }, 409);
    if (e instanceof ActionError) return json({ error: e.message }, 409);
    return json({ error: e instanceof Error ? e.message : "Unexpected error" }, 500);
  }
}

/** OAuth redirect target. Stores the refresh token in Vault and marks the inbox connected. */
export async function handleOAuthCallback(req: Request, d: HttpDeps): Promise<Response> {
  if (!d.oauth || !d.secretStore) return new Response("OAuth not configured", { status: 503 });
  const url = new URL(req.url);
  const state = await verifyState(url.searchParams.get("state") ?? "", d.oauth.stateSecret);
  const code = url.searchParams.get("code");
  if (!state || !code) return new Response("Invalid or expired authorisation request", { status: 400 });
  const account = await d.repo.getAccount(state.accountId);
  if (!account || !(await canAct(d.repo, state.userId, account.businessId, "owner"))) return new Response("Not authorised", { status: 403 });
  const tok = await exchangeCode(d.oauth, account.provider, code);
  await d.secretStore.put(account.id, state.purpose, tok.refresh_token!, (tok.scope ?? "").split(" "), null);
  const now = (d.now?.() ?? new Date()).toISOString();
  await d.repo.updateAccount(account.id, { authorised: true, status: "connected", ...(account.connectedAt ? {} : { connectedAt: now }) });
  await d.repo.audit({ at: now, actor: state.userId, businessId: account.businessId, entity: "account", entityId: account.id, action: state.purpose === "send" ? "send_permission_granted" : "connected" });
  return Response.redirect(`${d.dashboardUrl ?? "/"}#/settings?connected=${encodeURIComponent(account.address)}`, 302);
}

const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Validate owner-entered server details. Hostnames only (no IPs, no localhost); TLS ports only. */
export function validateServer(input: Record<string, unknown> | undefined, base: MailServerSettings | undefined): MailServerSettings | string {
  const v = { ...(base ?? {}), ...(input ?? {}) } as Record<string, unknown>;
  const s: MailServerSettings = {
    imapHost: String(v.imapHost ?? "").trim().toLowerCase(),
    imapPort: Number(v.imapPort),
    smtpHost: String(v.smtpHost ?? "").trim().toLowerCase(),
    smtpPort: Number(v.smtpPort),
    username: String(v.username ?? "").trim(),
    ...(v.sentFolder ? { sentFolder: String(v.sentFolder).trim().slice(0, 200) } : {}),
    ...(Array.isArray(v.watchFolders) && v.watchFolders.length ? { watchFolders: (v.watchFolders as unknown[]).map(String).slice(0, 20) } : {}),
  };
  for (const h of [s.imapHost, s.smtpHost]) if (!HOST.test(h) || /^[\d.]+$/.test(h) || h.endsWith(".local") || h.endsWith(".internal")) return `"${h}" is not a valid mail server name`;
  if (s.imapPort !== 993) return "IMAP must use port 993 (SSL/TLS)";
  if (s.smtpPort !== 465) return "SMTP must use port 465 (SSL/TLS). Ports 25 and 587 are blocked by Supabase Edge Functions.";
  if (!s.username || s.username.length > 320 || /[\r\n\0]/.test(s.username)) return "Enter the mailbox username (usually the full email address)";
  return s;
}

const sameServer = (a?: MailServerSettings, b?: MailServerSettings) => !!a && !!b && a.imapHost === b.imapHost && a.smtpHost === b.smtpHost && a.username === b.username && a.imapPort === b.imapPort && a.smtpPort === b.smtpPort;

function connectionError(e: unknown) {
  if (e instanceof ProviderError && e.kind === "auth") return "The mail server did not accept the username and password.";
  return `Could not connect to the mail server: ${e instanceof Error ? e.message : String(e)}`;
}

// deno-lint-ignore no-explicit-any
async function connectImap(d: HttpDeps, userId: Id, body: Record<string, any>): Promise<Response> {
  if (!d.mailConnector || !d.secretStore) return json({ error: "IMAP is not configured on the server" }, 503);
  const account = await d.repo.getAccount(body.accountId);
  if (!account || !(await canAct(d.repo, userId, account.businessId, "owner"))) return json({ error: "Only the business owner can connect an inbox" }, 403);
  if (account.provider !== "imap") return json({ error: "This inbox is not an IMAP/SMTP mailbox" }, 400);
  const password = typeof body.password === "string" ? body.password : "";
  if (!password || password.length > 1024) return json({ error: "Enter the mailbox password" }, 400);
  const server = validateServer(body.server, account.server);
  if (typeof server === "string") return json({ error: server }, 400);
  let cursor: string;
  try {
    ({ cursor } = await testImapLogin(d.mailConnector, server, password));
  } catch (e) {
    await d.repo.audit({ at: new Date().toISOString(), actor: userId, businessId: account.businessId, entity: "account", entityId: account.id, action: "connect_failed", detail: { provider: "imap", host: server.imapHost } });
    return json({ error: connectionError(e) }, 400);
  }
  await d.secretStore.put(account.id, "read", password, ["imap:read"], null);
  const now = (d.now?.() ?? new Date()).toISOString();
  const keepCursor = account.cursor && account.cursor.split(":")[0] === cursor.split(":")[0] && sameServer(account.server, server);
  const changed = !sameServer(account.server, server);
  await d.repo.updateAccount(account.id, { server, authorised: true, status: "connected", cursor: keepCursor ? account.cursor : cursor, ...(account.connectedAt ? {} : { connectedAt: now }), ...(changed ? { sendEnabled: false } : {}) });
  await d.repo.audit({ at: now, actor: userId, businessId: account.businessId, entity: "account", entityId: account.id, action: "connected", detail: { provider: "imap", host: server.imapHost } });
  return json({ ok: true, message: changed && account.sendEnabled ? "Connected. The server details changed, so send permission must be granted again." : "Connected. The login was checked; mail arriving from now on will be picked up." });
}

// deno-lint-ignore no-explicit-any
async function enableImapSend(d: HttpDeps, userId: Id, body: Record<string, any>): Promise<Response> {
  if (!d.mailConnector || !d.secretStore) return json({ error: "IMAP is not configured on the server" }, 503);
  const account = await d.repo.getAccount(body.accountId);
  if (!account || !(await canAct(d.repo, userId, account.businessId, "owner"))) return json({ error: "Only the business owner can grant send permission" }, 403);
  if (account.provider !== "imap" || !account.server) return json({ error: "This inbox is not an IMAP/SMTP mailbox" }, 400);
  if (!account.authorised) return json({ error: "Connect the inbox for reading first" }, 409);
  const password = typeof body.password === "string" ? body.password : "";
  if (!password || password.length > 1024) return json({ error: "Enter the mailbox password" }, 400);
  try {
    await testSmtpLogin(d.mailConnector, account.server, account.address, password);
  } catch (e) {
    return json({ error: connectionError(e) }, 400);
  }
  await d.secretStore.put(account.id, "send", password, ["smtp:send"], null);
  await d.repo.updateAccount(account.id, { sendEnabled: true });
  const now = (d.now?.() ?? new Date()).toISOString();
  await d.repo.audit({ at: now, actor: userId, businessId: account.businessId, entity: "account", entityId: account.id, action: "send_permission_granted", detail: { provider: "imap", host: account.server.smtpHost } });
  return json({ ok: true, message: "Send permission granted. The SMTP login was checked; nothing was sent. Live sending still needs your separate authorisation." });
}

const NEVER_WATCH = /^(inbox[./])?(sent|sent items|sent messages|drafts?|trash|deleted items|junk|spam|junk e-?mail|archive)$/i;

/** List the mailbox's folders, or save which ones to watch besides INBOX (owner only). */
// deno-lint-ignore no-explicit-any
async function imapFolders(d: HttpDeps, userId: Id, body: Record<string, any>, save: boolean): Promise<Response> {
  const account = await d.repo.getAccount(body.accountId);
  if (!account || !(await canAct(d.repo, userId, account.businessId, "owner"))) return json({ error: "Only the business owner can change which folders are checked" }, 403);
  if (account.provider !== "imap" || !account.server) return json({ error: "This inbox is not an IMAP/SMTP mailbox" }, 400);
  if (!account.authorised) return json({ error: "Connect the inbox first" }, 409);
  const provider = d.providerFor(account) as unknown as { listFolders?: (a: typeof account) => Promise<string[]> };
  if (!provider.listFolders) return json({ error: "Folder listing is not available" }, 503);
  let all: string[];
  try {
    all = await provider.listFolders(account);
  } catch (e) {
    return json({ error: connectionError(e) }, 400);
  }
  const selectable = all.filter((f) => f.toUpperCase() !== "INBOX" && !NEVER_WATCH.test(f));
  if (!save) return json({ folders: selectable, watching: account.server.watchFolders ?? [] });
  const wanted = Array.isArray(body.folders) ? [...new Set((body.folders as unknown[]).map(String))] : [];
  const unknown = wanted.filter((f) => !selectable.includes(f));
  if (unknown.length) return json({ error: `Not a folder that can be watched: ${unknown.join(", ")}` }, 400);
  if (wanted.length > 20) return json({ error: "At most 20 extra folders" }, 400);
  await d.repo.updateAccount(account.id, { server: { ...account.server, watchFolders: wanted } });
  const now = (d.now?.() ?? new Date()).toISOString();
  await d.repo.audit({ at: now, actor: userId, businessId: account.businessId, entity: "account", entityId: account.id, action: "watch_folders_changed", detail: { folders: wanted } });
  return json({ ok: true, message: wanted.length ? `Now checking Inbox and ${wanted.join(", ")}. Only mail arriving in them from now on is processed.` : "Now checking the Inbox only." });
}
