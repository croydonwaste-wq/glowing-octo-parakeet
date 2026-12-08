import { describe, expect, it } from "vitest";
import { FakeMailServer } from "./fake-mail-server.ts";
import { setup, ingestAndProcess, T0 } from "./helpers.ts";
import { ImapSmtpProvider, imapThreadId } from "../src/providers/imap.ts";
import { parseRawMessage } from "../src/providers/mime-parse.ts";
import { ProviderError } from "../src/providers/types.ts";
import { SendEngine } from "../src/server/send-engine.ts";
import { OwnerActions } from "../src/server/actions.ts";
import { handleApi, validateServer, type HttpDeps } from "../src/server/http.ts";
import type { SecretStore } from "../src/server/oauth.ts";
import type { EmailAccount, FinalEmail } from "../src/core/types.ts";

const SERVER = { imapHost: "mail.croydonwaste.co.uk", imapPort: 993, smtpHost: "mail.croydonwaste.co.uk", smtpPort: 465, username: "info@croydonwaste.co.uk" };
const ACCOUNT: EmailAccount = { id: "acc-cw", businessId: "croydon-waste", provider: "imap", address: "info@croydonwaste.co.uk", displayName: "Croydon Waste", authorised: true, status: "connected", server: SERVER, sendEnabled: true };
const PASSWORDS = { password: async () => "correct horse" };
const idem = () => Math.random().toString(36).slice(2);

const CUSTOMER_MAIL = [
  "From: \"Sam Customer\" <sam@customer.example>",
  "To: info@croydonwaste.co.uk",
  "Subject: =?UTF-8?B?UXVvdGUgZm9yIGEgaGFsZiB2YW4g4oCTIFNXMTY=?=",
  "Message-ID: <q1@customer.example>",
  "Date: Tue, 08 Dec 2026 10:00:00 +0000",
  "MIME-Version: 1.0",
  "Content-Type: multipart/mixed; boundary=\"XYZ\"",
  "",
  "--XYZ",
  "Content-Type: text/plain; charset=UTF-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Hi, could you quote for a half van of rubbish from SW16? Caf=C3=A9 owner.",
  "",
  "--XYZ",
  "Content-Type: image/jpeg; name=\"pile.jpg\"",
  "Content-Disposition: attachment; filename=\"pile.jpg\"",
  "Content-Transfer-Encoding: base64",
  "",
  "/9j/4AAQSkZJRg==",
  "--XYZ--",
  "",
].join("\r\n");

const FINAL: FinalEmail = { accountId: "acc-cw", from: "info@croydonwaste.co.uk", to: ["sam@customer.example"], cc: [], bcc: ["office@croydonwaste.co.uk"], subject: "Re: Quote", bodyText: "Hello Sam,\n.\nA line starting with a dot.", attachments: [], quotationTotalPence: null, bookingCommitments: [] };

describe("MIME parsing of raw messages", () => {
  it("decodes encoded-word subjects, quoted-printable UTF-8 text and lists attachments without opening them", () => {
    const p = parseRawMessage(new TextEncoder().encode(CUSTOMER_MAIL));
    expect(p.headers.subject).toBe("Quote for a half van – SW16");
    expect(p.text).toContain("half van of rubbish from SW16? Café owner.");
    expect(p.attachments).toEqual([{ filename: "pile.jpg", mimeType: "image/jpeg", size: 10, path: "2" }]);
  });
  it("handles single-part Latin-1 mail and HTML-only mail", () => {
    const latin = parseRawMessage(Uint8Array.from([...new TextEncoder().encode("Subject: Hi\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\n"), 0x43, 0x61, 0x66, 0xe9]));
    expect(latin.text).toBe("Café");
    const html = parseRawMessage(new TextEncoder().encode("Subject: Hi\r\nContent-Type: text/html\r\n\r\n<p>Hello</p>"));
    expect(html.html).toBe("<p>Hello</p>");
  });
  it("threads replies by the conversation's first Message-ID", () => {
    expect(imapThreadId({ references: "<Root@x> <b@x>", "message-id": "<c@x>" }, "1:1")).toBe("<root@x>");
    expect(imapThreadId({ "in-reply-to": "<b@x>", "message-id": "<c@x>" }, "1:1")).toBe("<b@x>");
    expect(imapThreadId({ "message-id": "<c@x>" }, "1:1")).toBe("<c@x>");
  });
});

describe("IMAP reading (A2 Hosting / cPanel style server)", () => {
  it("starts from 'now' on the first poll, then picks up only new mail", async () => {
    const srv = new FakeMailServer();
    srv.deliver(CUSTOMER_MAIL.replace("q1@", "old@")); // already in the inbox before connection
    const p = new ImapSmtpProvider(PASSWORDS, srv.connector);
    const first = await p.listNew({ ...ACCOUNT });
    expect(first).toEqual({ messageIds: [], cursor: "1700:1" });
    srv.deliver(CUSTOMER_MAIL);
    const next = await p.listNew({ ...ACCOUNT, cursor: first.cursor });
    expect(next).toEqual({ messageIds: ["1700:2"], cursor: "1700:2" });
    // Nothing new: "UID 3:*" returns the last message, which must be ignored.
    expect((await p.listNew({ ...ACCOUNT, cursor: next.cursor })).messageIds).toEqual([]);
    expect(srv.connections.every((c) => c.port === 993)).toBe(true);
  });

  it("never imports old mail if the server renumbers the mailbox", async () => {
    const srv = new FakeMailServer();
    srv.deliver(CUSTOMER_MAIL);
    srv.boxes.INBOX.uidValidity = 9999;
    const r = await new ImapSmtpProvider(PASSWORDS, srv.connector).listNew({ ...ACCOUNT, cursor: "1700:0" });
    expect(r).toEqual({ messageIds: [], cursor: "9999:1" });
  });

  it("fetches read-only: EXAMINE and BODY.PEEK only, so nothing is marked read, moved or deleted", async () => {
    const srv = new FakeMailServer();
    srv.deliver(CUSTOMER_MAIL);
    const m = await new ImapSmtpProvider(PASSWORDS, srv.connector).getMessage(ACCOUNT, "1700:1");
    expect(m).toMatchObject({ providerThreadId: "<q1@customer.example>", rfcMessageId: "<q1@customer.example>", from: { name: "Sam Customer", address: "sam@customer.example" }, to: ["info@croydonwaste.co.uk"], subject: "Quote for a half van – SW16", receivedAt: "2026-12-08T10:00:00.000Z" });
    expect(m.attachments[0]).toMatchObject({ filename: "pile.jpg", providerAttachmentId: "2" });
    expect(srv.imapLog.some((l) => /SELECT|STORE|EXPUNGE|MOVE|COPY|DELETE|\bBODY\[/i.test(l))).toBe(false);
    expect(srv.boxes.INBOX.messages[0].flags).toEqual([]);
  });

  it("does not download oversize messages and flags them for the attachment screen", async () => {
    const srv = new FakeMailServer();
    srv.deliver(CUSTOMER_MAIL);
    const m = await new ImapSmtpProvider(PASSWORDS, srv.connector, { maxMessageBytes: 100 }).getMessage(ACCOUNT, "1700:1");
    expect(m.bodyText).toMatch(/too large to process automatically/);
    expect(m.attachments.at(-1)!.filename).toBe("(message too large to download)");
    expect(srv.imapLog.some((l) => /BODY\.PEEK\[\]/.test(l))).toBe(false);
  });

  it("reports a wrong password as an authentication failure", async () => {
    const srv = new FakeMailServer();
    const p = new ImapSmtpProvider({ password: async () => "wrong" }, srv.connector);
    await expect(p.listNew(ACCOUNT)).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("watching extra folders (e.g. a mail rule that files enquiries into do7)", () => {
  const WITH_DO7: EmailAccount = { ...ACCOUNT, server: { ...SERVER, watchFolders: ["INBOX.do7"] } };

  it("starts each new folder from 'now', then picks up new mail in it, keeping the old Inbox cursor", async () => {
    const srv = new FakeMailServer();
    srv.deliver(CUSTOMER_MAIL.replace("q1@", "old@"), undefined, "INBOX.do7"); // already filed before watching
    const p = new ImapSmtpProvider(PASSWORDS, srv.connector);
    const first = await p.listNew({ ...WITH_DO7, cursor: "1700:0" }); // cursor in the original Inbox-only format
    expect(first.messageIds).toEqual([]);
    expect(JSON.parse(first.cursor)).toEqual({ INBOX: "1700:0", "INBOX.do7": "1900:1" });
    srv.deliver(CUSTOMER_MAIL, undefined, "INBOX.do7");
    srv.deliver(CUSTOMER_MAIL.replace("q1@", "q2@"));
    const next = await p.listNew({ ...WITH_DO7, cursor: first.cursor });
    expect(next.messageIds).toEqual(["1700:1", "INBOX.do7/1900:2"]);
    const m = await p.getMessage(WITH_DO7, "INBOX.do7/1900:2");
    expect(m).toMatchObject({ rfcMessageId: "<q1@customer.example>", labels: ["INBOX.do7"] });
    expect(srv.imapLog.some((l) => /SELECT|STORE|EXPUNGE|MOVE/i.test(l))).toBe(false);
  });

  it("keeps reading the Inbox if a watched folder is deleted", async () => {
    const srv = new FakeMailServer();
    srv.deliver(CUSTOMER_MAIL);
    const r = await new ImapSmtpProvider(PASSWORDS, srv.connector).listNew({ ...ACCOUNT, server: { ...SERVER, watchFolders: ["INBOX.gone"] }, cursor: "1700:0" });
    expect(r.messageIds).toEqual(["1700:1"]);
  });

  it("lets the owner choose folders but never Sent, Trash or Junk", async () => {
    const ctx = setup();
    const srv = new FakeMailServer();
    ctx.state.accounts.push({ ...ACCOUNT, businessId: "guildford" });
    const provider = new ImapSmtpProvider(PASSWORDS, srv.connector);
    const d: HttpDeps = { repo: ctx.repo, pipeline: ctx.pipeline, sendEngine: ctx.engine, providerFor: () => provider, authenticate: async (req) => (req.headers.get("authorization") === "Bearer owner-jwt" ? "owner" : "viewer"), secrets: {}, now: () => T0 };
    const call = (body: object, who = "owner-jwt") => handleApi(new Request("https://x/api", { method: "POST", headers: { authorization: `Bearer ${who}` }, body: JSON.stringify(body) }), d);
    const list = await (await call({ action: "imap_folders", accountId: "acc-cw" })).json();
    expect(list.folders).toEqual(["INBOX.do7"]);
    expect((await call({ action: "set_imap_folders", accountId: "acc-cw", folders: ["INBOX.Sent"] })).status).toBe(400);
    expect((await call({ action: "set_imap_folders", accountId: "acc-cw", folders: ["INBOX.do7"] }, "viewer-jwt")).status).toBe(403);
    expect((await call({ action: "set_imap_folders", accountId: "acc-cw", folders: ["INBOX.do7"] })).status).toBe(200);
    expect((await ctx.repo.getAccount("acc-cw"))!.server!.watchFolders).toEqual(["INBOX.do7"]);
  });
});

describe("SMTP sending (port 465) with Sent-folder copy", () => {
  it("sends once, keeps Bcc out of the headers, dot-stuffs, and saves a copy in Sent", async () => {
    const srv = new FakeMailServer();
    const p = new ImapSmtpProvider(PASSWORDS, srv.connector);
    const r = await p.send(ACCOUNT, FINAL, { rfcMessageId: "<abc@mailroom.local>", approvalRef: "ap1", inReplyToRfcId: "<q1@customer.example>", references: ["<q1@customer.example>"], attachments: [] });
    expect(srv.delivered).toHaveLength(1);
    expect(srv.delivered[0].from).toBe("info@croydonwaste.co.uk");
    expect(srv.delivered[0].to).toEqual(["sam@customer.example", "office@croydonwaste.co.uk"]);
    expect(srv.delivered[0].data).not.toMatch(/^Bcc:/m);
    expect(srv.delivered[0].data).toMatch(/^In-Reply-To: <q1@customer.example>$/m);
    expect(srv.connections.filter((c) => c.port === 465)).toHaveLength(1);
    expect(r.providerMessageId).toBe("sent:1800:1");
    expect(srv.boxes["INBOX.Sent"].messages[0].raw).toContain("Message-ID: <abc@mailroom.local>");
    expect(await p.findSent(ACCOUNT, { rfcMessageId: "<abc@mailroom.local>", approvalRef: "ap1" })).toEqual({ providerMessageId: "sent:1800:1" });
    expect(await p.findSent(ACCOUNT, { rfcMessageId: "<nope@mailroom.local>", approvalRef: "ap1" })).toBeNull();
  });

  it("refuses to send without separately granted send permission", async () => {
    const srv = new FakeMailServer();
    await expect(new ImapSmtpProvider(PASSWORDS, srv.connector).send({ ...ACCOUNT, sendEnabled: false }, FINAL, { rfcMessageId: "<a@b>", approvalRef: "x", attachments: [] })).rejects.toMatchObject({ kind: "auth" });
    expect(srv.connections).toHaveLength(0);
  });

  it("classifies failures: before the end of DATA is safe to retry; after it, the outcome is unknown", async () => {
    const send = async (mode: FakeMailServer["smtpMode"]) => {
      const srv = new FakeMailServer();
      srv.smtpMode = mode;
      return new ImapSmtpProvider(PASSWORDS, srv.connector, { timeoutMs: 500 }).send(ACCOUNT, FINAL, { rfcMessageId: "<a@b>", approvalRef: "x", attachments: [] }).catch((e: ProviderError) => e);
    };
    const before = (await send("drop_at_data_command")) as ProviderError;
    expect(before.kind).toBe("unavailable");
    expect(before.ambiguous).toBe(false);
    const after = (await send("drop_after_data_end")) as ProviderError;
    expect(after.ambiguous).toBe(true);
    expect(((await send("reject_rcpt")) as ProviderError).kind).toBe("rejected");
    expect(((await send("tempfail_mail")) as ProviderError).kind).toBe("unavailable");
  });
});

describe("send engine with an SMTP mailbox (Sent folder is not proof of delivery)", () => {
  async function liveCtx(mode: FakeMailServer["smtpMode"]) {
    const ctx = setup();
    const srv = new FakeMailServer();
    srv.users["hello@guildford.example"] = "pw";
    ctx.state.accounts[0] = { ...ctx.state.accounts[0], provider: "imap", server: { ...SERVER, username: "hello@guildford.example" }, sendEnabled: true };
    srv.smtpMode = mode;
    const provider = new ImapSmtpProvider({ password: async () => "pw" }, srv.connector, { timeoutMs: 500 });
    const engine = new SendEngine({ repo: ctx.repo, senderFor: () => provider, now: () => T0 });
    const actions = new OwnerActions(ctx.repo, ctx.pipeline, engine, () => T0);
    await ctx.repo.updateSettings({ sendingMode: "live", liveSendingAuthorisedAt: T0.toISOString() }, "owner");
    const r = await ingestAndProcess(ctx);
    await actions.approve(r.draft!.id, "owner", r.version!.id, r.version!.contentHash);
    return { ctx, srv, engine, actions, r };
  }

  it("confirms a normal send and records the Sent copy", async () => {
    const { srv, engine, r, ctx } = await liveCtx("ok");
    const out = await engine.sendApproved({ draftVersionId: r.version!.id, userId: "owner", idempotencyKey: idem() });
    expect(out.status).toBe("sent");
    expect(srv.delivered).toHaveLength(1);
    expect((await ctx.repo.getEmail(r.email!.id))!.state).toBe("sent");
  });

  it("after a lost reply to DATA, never resends automatically; only the owner can choose to resend", async () => {
    const { srv, engine, actions, r, ctx } = await liveCtx("drop_after_data_end");
    const out = await engine.sendApproved({ draftVersionId: r.version!.id, userId: "owner", idempotencyKey: idem() });
    expect(out).toMatchObject({ status: "failed", retryable: false });
    expect((out as { error: string }).error).toMatch(/may already have delivered/);
    expect((await ctx.repo.listSends())[0].status).toBe("unknown");
    expect(srv.delivered).toHaveLength(1);

    // An ordinary retry checks Sent, finds nothing, and still refuses to send again.
    srv.smtpMode = "ok";
    const retry = await engine.sendApproved({ draftVersionId: r.version!.id, userId: "owner", idempotencyKey: idem() });
    expect(retry).toMatchObject({ status: "failed", retryable: false });
    expect(srv.delivered).toHaveLength(1);
    expect((await ctx.repo.getEmail(r.email!.id))!.state).toBe("sending_failed");

    // An approver who is not the owner cannot override.
    await expect(engine.sendApproved({ draftVersionId: r.version!.id, userId: "brighton-approver", idempotencyKey: idem(), resendUnconfirmed: true })).rejects.toThrow();
    // The owner, having checked with the customer, can.
    const resent = await actions.send(r.draft!.id, "owner", idem(), true);
    expect(resent.status).toBe("sent");
    expect(srv.delivered).toHaveLength(2);
    expect(new Set(srv.delivered.map((d) => d.data.match(/^Message-ID: (.*)$/m)![1])).size).toBe(1); // same Message-ID
    expect((await ctx.repo.listAudit()).some((a) => a.action === "resend_unconfirmed_authorised")).toBe(true);
  });

  it("a failure before the end of DATA is retryable and the retry sends exactly once", async () => {
    const { srv, engine, r } = await liveCtx("drop_at_data_command");
    const out = await engine.sendApproved({ draftVersionId: r.version!.id, userId: "owner", idempotencyKey: idem() });
    expect(out).toMatchObject({ status: "failed", retryable: true });
    srv.smtpMode = "ok";
    srv.delivered = [];
    expect((await engine.sendApproved({ draftVersionId: r.version!.id, userId: "owner", idempotencyKey: idem() })).status).toBe("sent");
    expect(srv.delivered).toHaveLength(1);
  });
});

describe("connecting an IMAP/SMTP inbox through the owner API", () => {
  function deps() {
    const ctx = setup();
    const srv = new FakeMailServer();
    ctx.state.accounts.push({ id: "acc-cw", businessId: "guildford", provider: "imap", address: "info@croydonwaste.co.uk", displayName: "Croydon Waste", authorised: false, status: "disconnected", server: SERVER });
    const stored: { account: string; purpose: string; secret: string }[] = [];
    const secretStore: SecretStore = { get: async () => null, put: async (account, purpose, secret) => void stored.push({ account, purpose, secret }) };
    const d: HttpDeps = {
      repo: ctx.repo,
      pipeline: ctx.pipeline,
      sendEngine: ctx.engine,
      providerFor: () => { throw new Error("unused"); },
      authenticate: async (req) => (req.headers.get("authorization") === "Bearer owner-jwt" ? "owner" : req.headers.get("authorization") === "Bearer viewer-jwt" ? "viewer" : null),
      secrets: {},
      secretStore,
      mailConnector: srv.connector,
      now: () => T0,
    };
    const call = (body: object, who = "owner-jwt") => handleApi(new Request("https://x/api", { method: "POST", headers: { authorization: `Bearer ${who}` }, body: JSON.stringify(body) }), d);
    return { ctx, srv, stored, call };
  }

  it("checks the login before storing the password, and never returns it", async () => {
    const { ctx, srv, stored, call } = deps();
    srv.deliver(CUSTOMER_MAIL); // existing mail: must not be imported
    const bad = await call({ action: "connect_imap", accountId: "acc-cw", password: "wrong" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/did not accept the username and password/);
    expect(stored).toHaveLength(0);

    const ok = await call({ action: "connect_imap", accountId: "acc-cw", password: "correct horse" });
    const text = await ok.text();
    expect(ok.status).toBe(200);
    expect(text).not.toContain("correct horse");
    expect(stored).toEqual([{ account: "acc-cw", purpose: "read", secret: "correct horse" }]);
    const acc = (await ctx.repo.getAccount("acc-cw"))!;
    expect(acc).toMatchObject({ authorised: true, status: "connected", cursor: "1700:1" });
    expect(acc.sendEnabled).toBeFalsy();
    expect(srv.smtpLog).toHaveLength(0); // connecting for reading never touches SMTP
  });

  it("grants send permission separately after checking the SMTP login, without sending anything", async () => {
    const { ctx, srv, stored, call } = deps();
    expect((await call({ action: "enable_imap_send", accountId: "acc-cw", password: "correct horse" })).status).toBe(409); // read first
    await call({ action: "connect_imap", accountId: "acc-cw", password: "correct horse" });
    const r = await call({ action: "enable_imap_send", accountId: "acc-cw", password: "correct horse" });
    expect(r.status).toBe(200);
    expect(stored.map((s) => s.purpose)).toEqual(["read", "send"]);
    expect((await ctx.repo.getAccount("acc-cw"))!.sendEnabled).toBe(true);
    expect(srv.delivered).toHaveLength(0);
    expect(srv.smtpLog.some((l) => /^(MAIL|RCPT|DATA)/.test(l))).toBe(false);
  });

  it("refuses non-owners, bad server names and blocked ports", async () => {
    const { call } = deps();
    expect((await call({ action: "connect_imap", accountId: "acc-cw", password: "x" }, "viewer-jwt")).status).toBe(403);
    expect((await call({ action: "connect_imap", accountId: "acc-cw", password: "x", server: { imapHost: "127.0.0.1" } })).status).toBe(400);
    expect(validateServer({ smtpPort: 587 }, SERVER)).toMatch(/blocked/);
    expect(validateServer({ imapHost: "localhost" }, SERVER)).toMatch(/not a valid/);
    expect(validateServer({}, SERVER)).toEqual(SERVER);
  });

  it("does not offer an OAuth link for a password mailbox", async () => {
    const { call } = deps();
    expect((await call({ action: "connect_account", accountId: "acc-cw", purpose: "read" })).status).toBeGreaterThanOrEqual(400);
  });
});
