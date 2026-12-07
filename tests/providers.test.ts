import { describe, expect, it } from "vitest";
import { GmailProvider, parseGmailMessage, decodeGmailPush } from "../src/providers/gmail.ts";
import { GraphProvider, parseGraphMessage } from "../src/providers/graph.ts";
import { buildMime, base64Url, fromBase64Url } from "../src/providers/mime.ts";
import { ProviderError } from "../src/providers/types.ts";
import type { EmailAccount, FinalEmail } from "../src/core/types.ts";

const acct: EmailAccount = { id: "a", businessId: "g", provider: "gmail", address: "hello@guildford.example", displayName: "Guildford Rubbish Removal", authorised: true, status: "connected", cursor: "100" };
const tokens = { accessToken: async (_a: EmailAccount, purpose: "read" | "send") => `tok-${purpose}` };
const b64 = (s: string) => base64Url(new TextEncoder().encode(s));
const final: FinalEmail = { accountId: "a", from: acct.address, to: ["sam@customer.example"], cc: [], bcc: [], subject: "Re: Quote — £200 ✓", bodyText: "Hi Sam,\nThe price is £200.\n\nKind regards", attachments: [], inReplyToProviderMessageId: "gm1", providerThreadId: "th1", quotationTotalPence: 20000, bookingCommitments: [] };

function mockFetch(routes: [RegExp, (url: string, init?: RequestInit) => Response | Promise<Response>][]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    const route = routes.find(([re]) => re.test(u));
    if (!route) return new Response("not mocked", { status: 500 });
    return route[1](u, init);
  }) as typeof fetch;
  return { f, calls };
}
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });

describe("MIME", () => {
  it("builds a threaded reply with our Message-ID and UTF-8 subject", () => {
    const mime = buildMime(final, { rfcMessageId: "<abc@mailroom.local>", inReplyTo: "<m1@customer>", references: ["<m0@customer>", "<m1@customer>"], attachments: [], date: new Date("2026-12-01T09:00:00Z") });
    expect(mime).toContain("Message-ID: <abc@mailroom.local>");
    expect(mime).toContain("In-Reply-To: <m1@customer>");
    expect(mime).toContain("References: <m0@customer> <m1@customer>");
    expect(mime).toMatch(/Subject: =\?UTF-8\?B\?/);
    const body = mime.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    expect(new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))).toBe(final.bodyText);
  });
  it("prevents header injection through subject or recipients", () => {
    const mime = buildMime({ ...final, subject: "Hi\r\nBcc: evil@x.com", to: ["a@x.com\r\nBcc: evil@x.com"] }, { rfcMessageId: "<x@y>", attachments: [] });
    expect(mime.split("\r\n").filter((l) => l.startsWith("Bcc:"))).toHaveLength(0);
  });
  it("adds attachments as multipart/mixed", () => {
    const mime = buildMime(final, { rfcMessageId: "<x@y>", attachments: [{ filename: "quote.pdf", mimeType: "application/pdf", content: new Uint8Array([1, 2, 3]) }] });
    expect(mime).toContain("multipart/mixed");
    expect(mime).toContain('filename="quote.pdf"');
  });
});

describe("Gmail", () => {
  it("parses a multipart message with attachment and reply-to", () => {
    const p = parseGmailMessage({
      id: "gm1", threadId: "th1", internalDate: String(Date.parse("2026-12-01T09:00:00Z")), labelIds: ["INBOX"],
      payload: {
        mimeType: "multipart/mixed",
        headers: [{ name: "From", value: '"Sam Customer" <Sam@Customer.example>' }, { name: "To", value: "hello@guildford.example" }, { name: "Subject", value: "Quote" }, { name: "Message-ID", value: "<m1@customer>" }, { name: "Reply-To", value: "sam.alt@customer.example" }],
        parts: [
          { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64("Hello there") } }, { mimeType: "text/html", body: { data: b64("<p>Hello there</p>") } }] },
          { mimeType: "image/jpeg", filename: "rubbish.jpg", body: { attachmentId: "att1", size: 2048 } },
        ],
      },
    });
    expect(p).toMatchObject({ providerMessageId: "gm1", providerThreadId: "th1", from: { name: "Sam Customer", address: "sam@customer.example" }, replyTo: "sam.alt@customer.example", bodyText: "Hello there", rfcMessageId: "<m1@customer>" });
    expect(p.attachments).toEqual([{ filename: "rubbish.jpg", mimeType: "image/jpeg", size: 2048, providerAttachmentId: "att1" }]);
  });

  it("sends the approved MIME in the original thread using the send-only token", async () => {
    const { f, calls } = mockFetch([[/\/messages\/send$/, () => json({ id: "sent1", threadId: "th1" })]]);
    const g = new GmailProvider(tokens, f);
    const r = await g.send(acct, final, { rfcMessageId: "<abc@mailroom.local>", approvalRef: "apr1", inReplyToRfcId: "<m1@customer>", attachments: [] });
    expect(r.providerMessageId).toBe("sent1");
    const body = JSON.parse(String(calls[0].init!.body));
    expect(body.threadId).toBe("th1");
    const raw = new TextDecoder().decode(fromBase64Url(body.raw));
    expect(raw).toContain("Message-ID: <abc@mailroom.local>");
    expect((calls[0].init!.headers as Record<string, string>).authorization).toBe("Bearer tok-send");
  });

  it("finds a sent message by our Message-ID with the read token", async () => {
    const { f, calls } = mockFetch([[/\/messages\?/, () => json({ messages: [{ id: "s9" }] })]]);
    expect(await new GmailProvider(tokens, f).findSent(acct, { rfcMessageId: "<abc@mailroom.local>" })).toEqual({ providerMessageId: "s9" });
    expect(decodeURIComponent(calls[0].url)).toContain("rfc822msgid:abc@mailroom.local");
    expect((calls[0].init!.headers as Record<string, string>).authorization).toBe("Bearer tok-read");
  });

  it("lists new inbox messages via history and falls back when history has expired", async () => {
    const { f } = mockFetch([
      [/\/history\?.*maxResults=1/, () => json({ historyId: "150" })],
      [/\/history\?/, () => json({ historyId: "160", history: [{ messagesAdded: [{ message: { id: "n1" } }, { message: { id: "n2" } }] }] })],
    ]);
    expect(await new GmailProvider(tokens, f).listNew(acct)).toEqual({ messageIds: ["n1", "n2"], cursor: "160" });
    const expired = mockFetch([
      [/\/history\?/, () => new Response("gone", { status: 404 })],
      [/\/messages\?/, () => json({ messages: [{ id: "r1" }] })],
      [/\/profile/, () => json({ historyId: "999" })],
    ]);
    expect(await new GmailProvider(tokens, expired.f).listNew({ ...acct, lastSyncAt: "2026-12-01T00:00:00Z" })).toEqual({ messageIds: ["r1"], cursor: "999" });
  });

  it("starts from 'now' on first connection rather than importing history", async () => {
    const { f } = mockFetch([[/\/profile/, () => json({ historyId: "500" })]]);
    expect(await new GmailProvider(tokens, f).listNew({ ...acct, cursor: undefined })).toEqual({ messageIds: [], cursor: "500" });
  });

  it("classifies errors so the send engine can tell ambiguous from definite failures", async () => {
    const timeout = mockFetch([[/./, () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; }]]);
    await expect(new GmailProvider(tokens, timeout.f).send(acct, final, { rfcMessageId: "<x>", approvalRef: "a", attachments: [] })).rejects.toMatchObject({ kind: "timeout" });
    const auth = mockFetch([[/./, () => new Response("", { status: 401 })]]);
    await expect(new GmailProvider(tokens, auth.f).send(acct, final, { rfcMessageId: "<x>", approvalRef: "a", attachments: [] })).rejects.toMatchObject({ kind: "auth" });
    const bad = mockFetch([[/./, () => new Response("Invalid To header", { status: 400 })]]);
    const err = await new GmailProvider(tokens, bad.f).send(acct, final, { rfcMessageId: "<x>", approvalRef: "a", attachments: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.ambiguous).toBe(false);
  });

  it("decodes Pub/Sub push payloads", () => {
    expect(decodeGmailPush({ message: { data: btoa(JSON.stringify({ emailAddress: "hello@guildford.example", historyId: 12 })) } })).toEqual({ emailAddress: "hello@guildford.example", historyId: 12 });
    expect(decodeGmailPush({})).toBeNull();
  });
});

describe("Microsoft Graph", () => {
  it("parses messages, converting HTML bodies to text", () => {
    const p = parseGraphMessage({ id: "g1", conversationId: "c1", receivedDateTime: "2026-12-01T09:00:00Z", subject: "Boiler", from: { emailAddress: { name: "Jo", address: "Jo@Example.com" } }, toRecipients: [{ emailAddress: { address: "info@kingstonheating.example" } }], body: { contentType: "html", content: "<p>No hot water</p><p>Fault code F28</p>" }, attachments: [{ id: "x", name: "plate.jpg", contentType: "image/jpeg", size: 10, "@odata.type": "#microsoft.graph.fileAttachment" }] });
    expect(p.bodyText).toBe("No hot water\nFault code F28");
    expect(p.from.address).toBe("jo@example.com");
    expect(p.attachments[0].filename).toBe("plate.jpg");
  });

  it("sends via createReply → PATCH exact content + approval tag → send", async () => {
    const { f, calls } = mockFetch([
      [/createReply$/, () => json({ id: "d1" })],
      [/\/messages\/d1$/, () => json({ id: "d1" })],
      [/\/messages\/d1\/send$/, () => new Response(null, { status: 202 })],
    ]);
    const r = await new GraphProvider(tokens, f).send({ ...acct, provider: "microsoft" }, final, { rfcMessageId: "<x>", approvalRef: "apr1", attachments: [] });
    expect(r.providerMessageId).toBe("d1");
    expect(calls.map((c) => `${c.init?.method} ${c.url.replace("https://graph.microsoft.com/v1.0/me", "")}`)).toEqual(["POST /messages/gm1/createReply", "PATCH /messages/d1", "POST /messages/d1/send"]);
    const patch = JSON.parse(String(calls[1].init!.body));
    expect(patch.body).toEqual({ contentType: "text", content: final.bodyText });
    expect(patch.toRecipients).toEqual([{ emailAddress: { address: "sam@customer.example" } }]);
    expect(patch.singleValueExtendedProperties[0].value).toBe("apr1");
  });

  it("finds sent items by approval tag", async () => {
    const { f, calls } = mockFetch([[/sentitems/, () => json({ value: [{ id: "s1" }] })]]);
    expect(await new GraphProvider(tokens, f).findSent(acct, { approvalRef: "apr1" })).toEqual({ providerMessageId: "s1" });
    expect(decodeURIComponent(calls[0].url)).toContain("ep/value eq 'apr1'");
  });
});
