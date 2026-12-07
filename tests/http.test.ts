import { describe, expect, it } from "vitest";
import { setup, msg, T0 } from "./helpers.ts";
import { handleApi, handleGmailPush, handleGraphNotify, handleScheduler, graphClientState, type HttpDeps } from "../src/server/http.ts";
import { signState, verifyState, consentUrl } from "../src/server/oauth.ts";
import type { MailProvider, ParsedMessage } from "../src/providers/types.ts";
import type { EmailAccount } from "../src/core/types.ts";

/** In-memory mailbox standing in for Gmail/Graph. */
class FakeMailbox implements MailProvider {
  inbox: ParsedMessage[] = [];
  watches = 0;
  async listNew(a: EmailAccount) {
    const after = Number(a.cursor ?? 0);
    return { messageIds: this.inbox.slice(after).map((m) => m.providerMessageId), cursor: String(this.inbox.length) };
  }
  async getMessage(_a: EmailAccount, id: string) { return this.inbox.find((m) => m.providerMessageId === id)!; }
  async getAttachment() { return new Uint8Array(); }
  async renewWatch() { this.watches++; return { expiresAt: new Date(T0.getTime() + 7 * 86400_000).toISOString() }; }
  async send() { return { providerMessageId: "x" }; }
  async findSent() { return null; }
}

function deps() {
  const ctx = setup();
  const box = new FakeMailbox();
  ctx.state.accounts[0].cursor = "0";
  const d: HttpDeps = {
    repo: ctx.repo,
    pipeline: ctx.pipeline,
    sendEngine: ctx.engine,
    providerFor: () => box,
    authenticate: async (req) => (req.headers.get("authorization") === "Bearer owner-jwt" ? "owner" : req.headers.get("authorization") === "Bearer viewer-jwt" ? "viewer" : null),
    secrets: { pushToken: "push-secret", graphClientStateKey: "graph-key", cronSecret: "cron-secret" },
    now: () => T0,
  };
  return { ctx, box, d };
}

const pushBody = (address: string) => JSON.stringify({ message: { data: btoa(JSON.stringify({ emailAddress: address, historyId: 1 })) } });

describe("Gmail push webhook", () => {
  it("rejects requests without the shared push token", async () => {
    const { d } = deps();
    const r = await handleGmailPush(new Request("https://x/gmail-push?token=wrong", { method: "POST", body: pushBody("hello@guildford.example") }), d);
    expect(r.status).toBe(403);
  });
  it("syncs the matching account and drafts new mail", async () => {
    const { d, box, ctx } = deps();
    box.inbox.push(msg());
    const r = await handleGmailPush(new Request("https://x/gmail-push?token=push-secret", { method: "POST", body: pushBody("hello@guildford.example") }), d);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ fetched: 1, queued: 1, processed: 1 });
    expect((await ctx.repo.listEmails())[0].state).toBe("awaiting_approval");
    // Re-delivery of the same push does not duplicate.
    await handleGmailPush(new Request("https://x/gmail-push?token=push-secret", { method: "POST", body: pushBody("hello@guildford.example") }), d);
    expect((await ctx.repo.listEmails()).length).toBe(1);
  });
  it("acknowledges pushes for unknown mailboxes without doing anything", async () => {
    const { d } = deps();
    expect((await handleGmailPush(new Request("https://x/gmail-push?token=push-secret", { method: "POST", body: pushBody("stranger@x.com") }), d)).status).toBe(204);
  });
});

describe("Microsoft Graph notifications", () => {
  it("echoes the validation token", async () => {
    const { d } = deps();
    const r = await handleGraphNotify(new Request("https://x/graph-notify?validationToken=abc%20123", { method: "POST" }), d);
    expect(await r.text()).toBe("abc 123");
  });
  it("rejects notifications with a forged clientState", async () => {
    const { d } = deps();
    const r = await handleGraphNotify(new Request("https://x/graph-notify", { method: "POST", body: JSON.stringify({ value: [{ clientState: "acc-g.forged" }] }) }), d);
    expect(r.status).toBe(403);
    expect((await graphClientState("graph-key", "acc-g")).startsWith("acc-g.")).toBe(true);
  });
});

describe("scheduler", () => {
  it("requires the cron secret, renews watches, polls and processes", async () => {
    const { d, box, ctx } = deps();
    expect((await handleScheduler(new Request("https://x/scheduler", { method: "POST" }), d)).status).toBe(403);
    box.inbox.push(msg());
    const r = await handleScheduler(new Request("https://x/scheduler", { method: "POST", headers: { "x-cron-secret": "cron-secret" } }), d);
    expect(r.status).toBe(200);
    expect(box.watches).toBe(2); // both connected accounts
    expect((await ctx.repo.getAccount("acc-g"))!.watchExpiresAt).toBeTruthy();
    expect((await ctx.repo.listEmails())[0].state).toBe("awaiting_approval");
  });
});

describe("owner API", () => {
  async function drafted() {
    const x = deps();
    x.box.inbox.push(msg());
    await handleGmailPush(new Request("https://x/gmail-push?token=push-secret", { method: "POST", body: pushBody("hello@guildford.example") }), x.d);
    const email = (await x.ctx.repo.listEmails())[0];
    const draft = (await x.ctx.repo.getDraftForEmail(email.id))!;
    const version = (await x.ctx.repo.getDraftVersion(draft.currentVersionId))!;
    return { ...x, email, draft, version };
  }
  const call = (d: HttpDeps, body: unknown, token = "owner-jwt") => handleApi(new Request("https://x/api", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), d);

  it("requires sign-in", async () => {
    const { d } = deps();
    expect((await handleApi(new Request("https://x/api", { method: "POST", body: "{}" }), d)).status).toBe(401);
  });
  it("lets the owner approve and send (sandbox) and refuses viewers", async () => {
    const { d, draft, version } = await drafted();
    const denied = await call(d, { action: "approve_and_send", draftId: draft.id, versionId: version.id, contentHash: version.contentHash, idempotencyKey: "k" }, "viewer-jwt");
    expect(denied.status).toBe(409);
    const ok = await call(d, { action: "approve_and_send", draftId: draft.id, versionId: version.id, contentHash: version.contentHash, idempotencyKey: "k" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: "sent_sandbox" });
  });
  it("returns 409 with reasons when a send is refused", async () => {
    const { d, draft } = await drafted();
    const r = await call(d, { action: "send", draftId: draft.id, idempotencyKey: "k2" });
    expect(r.status).toBe(409);
    expect((await r.json()).reasons[0]).toMatch(/No approval/);
  });
});

describe("OAuth state", () => {
  it("signs, verifies and expires state; rejects tampering", async () => {
    const s = await signState({ accountId: "acc-g", purpose: "read", userId: "owner", exp: Date.now() + 60_000 }, "k");
    expect((await verifyState(s, "k"))?.accountId).toBe("acc-g");
    expect(await verifyState(s, "other")).toBeNull();
    expect(await verifyState(s.replace(/^./, "x"), "k")).toBeNull();
    const old = await signState({ accountId: "a", purpose: "read", userId: "u", exp: Date.now() - 1 }, "k");
    expect(await verifyState(old, "k")).toBeNull();
  });
  it("requests read-only and send-only scopes separately", () => {
    const cfg = { googleClientId: "id", redirectUri: "https://x/oauth", stateSecret: "k" };
    expect(consentUrl(cfg, "gmail", "read", "s", "a@b.c")).toContain(encodeURIComponent("gmail.readonly"));
    expect(consentUrl(cfg, "gmail", "read", "s", "a@b.c")).not.toContain("gmail.send");
    expect(consentUrl(cfg, "gmail", "send", "s", "a@b.c")).toContain(encodeURIComponent("gmail.send"));
  });
});
