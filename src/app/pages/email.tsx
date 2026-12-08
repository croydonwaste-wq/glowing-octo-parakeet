import { useState } from "react";
import type { Business, Draft, DraftVersion, FinalEmail, InboundEmail } from "../../core/types.ts";
import type { Quote } from "../../core/quotation.ts";
import { formatGBP } from "../../core/quotation.ts";
import type { ToneInstruction } from "../../ai/llm.ts";
import { Alert, Button, Card, Field, Loading, PriorityBadge, ReviewBadge, StateBadge, Tag, fmtDate, inputCls, navigate, useAction, useLoad, useSource } from "../ui.tsx";

const list = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);

export function EmailPage({ id }: { id: string }) {
  const { data, error, loading } = useLoad(async (s) => {
    const email = await s.repo.getEmail(id);
    if (!email) return null;
    const [business, draft, settings, inThread, outThread] = await Promise.all([
      s.repo.getBusiness(email.businessId),
      s.repo.getDraftForEmail(email.id),
      s.repo.getSettings(),
      s.repo.inboundInThread(email.accountId, email.providerThreadId),
      s.repo.outboundInThread(email.accountId, email.providerThreadId),
    ]);
    const version = draft ? await s.repo.getDraftVersion(draft.currentVersionId) : null;
    const versions = draft ? await s.repo.listDraftVersions(draft.id) : [];
    const quote = draft?.quotationId ? await s.repo.getQuote(draft.quotationId) : null;
    const approval = version ? await s.repo.getApprovalForVersion(version.id) : null;
    const send = version ? await s.repo.getSendForVersion(version.id) : null;
    return { email, business, draft, version, versions, quote, approval, send, settings, inThread: inThread.filter((m) => m.id !== email.id), outThread };
  }, [id]);

  if (loading && !data) return <Loading />;
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Alert kind="error">Email not found or you do not have access.</Alert>;
  const { email, business, draft, version } = data;

  return (
    <div className="space-y-4">
      <button className="text-sm text-slate-600 hover:underline" onClick={() => navigate("#/inbox")}>← Inbox</button>
      <div className="flex flex-wrap items-center gap-2">
        <PriorityBadge p={email.priority} />
        <StateBadge s={email.state} />
        {draft && <ReviewBadge r={draft.reviewCategory} />}
        <Tag>{business?.name ?? email.businessId}</Tag>
        {data.settings.sendingMode === "sandbox" && <Tag tone="violet">sandbox — nothing is delivered</Tag>}
      </div>
      <h1 className="text-lg font-semibold text-slate-900">{email.subject}</h1>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Original email={email} />
          <Analysis email={email} draft={draft} />
          {data.quote && <QuoteCard quote={data.quote} />}
          {(data.inThread.length > 0 || data.outThread.length > 0) && (
            <Card title="Conversation history">
              <ul className="space-y-2 text-sm">
                {[...data.inThread.map((m) => ({ at: m.receivedAt, who: m.from.address, text: m.bodyText, dir: "in" })), ...data.outThread.map((m) => ({ at: m.sentAt, who: m.simulated ? "us (sandbox)" : "us", text: m.bodyText, dir: "out" }))]
                  .sort((a, b) => a.at.localeCompare(b.at))
                  .map((h, i) => (
                    <li key={i} className={`rounded-lg p-2 ${h.dir === "out" ? "bg-slate-50" : "bg-white ring-1 ring-slate-200"}`}>
                      <div className="text-xs text-slate-500">{h.who} · {fmtDate(h.at)}</div>
                      <div className="whitespace-pre-wrap text-slate-800">{h.text.slice(0, 600)}</div>
                    </li>
                  ))}
              </ul>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          {draft && version ? (
            <Workspace key={version.id} email={email} business={business} draft={draft} version={version} versions={data.versions} approved={!!data.approval && !data.approval.revokedAt} sendStatus={data.send?.status ?? null} live={data.settings.sendingMode === "live"} />
          ) : (
            <NoDraft email={email} />
          )}
        </div>
      </div>
    </div>
  );
}

function Original({ email }: { email: InboundEmail }) {
  return (
    <Card title="Customer email">
      <div className="mb-2 text-xs text-slate-600">
        <div><b>From:</b> {email.from.name ? `${email.from.name} <${email.from.address}>` : email.from.address}</div>
        <div><b>To:</b> {email.to.join(", ")}{email.cc.length ? ` · Cc: ${email.cc.join(", ")}` : ""}</div>
        <div><b>Received:</b> {fmtDate(email.receivedAt)}</div>
      </div>
      <p className="whitespace-pre-wrap text-sm text-slate-900">{email.bodyText}</p>
      {email.attachments.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {email.attachments.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <span>📎 {a.filename}</span>
              <span className="text-xs text-slate-500">{Math.round(a.size / 1024)} KB</span>
              {a.scanStatus === "blocked" ? <Tag tone="red">blocked: {a.scanReason}</Tag> : <Tag>{a.scanStatus}</Tag>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Analysis({ email, draft }: { email: InboundEmail; draft: Draft | null }) {
  return (
    <Card title="AI summary & checks">
      {email.summary && <p className="mb-2 text-sm text-slate-800">{email.summary}</p>}
      <div className="mb-2 flex flex-wrap gap-1">
        {email.categories.map((c) => <Tag key={c}>{c.replace(/_/g, " ")}</Tag>)}
        {email.customerType && <Tag>customer: {email.customerType.replace(/_/g, " ")}</Tag>}
        {email.riskFlags.map((f) => <Tag key={f} tone="red">{f.replace(/_/g, " ")}</Tag>)}
      </div>
      {draft && (
        <>
          <ul className="space-y-1 text-sm">
            {draft.reviewChecklist.map((c) => (
              <li key={c.key} className="flex gap-2"><span aria-hidden>{c.ok ? "✅" : "⚠️"}</span><span>{c.label}{c.detail ? <span className="text-slate-500"> — {c.detail}</span> : null}</span></li>
            ))}
          </ul>
          {draft.missingInformation.length > 0 && <Section title="Missing information" items={draft.missingInformation} />}
          {draft.uncertainties.length > 0 && <Section title="Uncertainties" items={draft.uncertainties} />}
          {draft.suggestedNextSteps.length > 0 && <Section title="Suggested next steps" items={draft.suggestedNextSteps} />}
        </>
      )}
    </Card>
  );
}

const Section = ({ title, items }: { title: string; items: string[] }) => (
  <div className="mt-3">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
    <ul className="ml-4 list-disc text-sm text-slate-800">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
  </div>
);

function QuoteCard({ quote }: { quote: Quote }) {
  return (
    <Card title="Quotation (rules engine — not AI)">
      <div className="mb-2 flex flex-wrap gap-1"><Tag>{quote.status.replace(/_/g, " ")}</Tag><Tag>confidence: {quote.confidence}</Tag></div>
      {quote.lines.length > 0 && (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-slate-500"><th>Item</th><th className="text-right">Qty</th><th className="text-right">Total</th></tr></thead>
          <tbody>
            {quote.lines.map((l, i) => <tr key={i} className="border-t border-slate-100"><td>{l.label}</td><td className="px-2 text-right">{l.qty}</td><td className="pl-2 text-right tabular-nums">{formatGBP(l.grossPence)}</td></tr>)}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-300 font-semibold"><td colSpan={2}>Total</td><td className="text-right tabular-nums">{quote.totalPence === null ? "—" : formatGBP(quote.totalPence)}</td></tr>
          </tfoot>
        </table>
      )}
      <p className="mt-2 text-xs text-slate-600">{quote.vatNote}</p>
      {quote.assumptions.length > 0 && <Section title="Assumptions" items={quote.assumptions} />}
      {quote.missing.length > 0 && <Section title="Needed before pricing" items={quote.missing} />}
      {quote.unpricedItems.length > 0 && <Section title="No approved price for" items={quote.unpricedItems} />}
    </Card>
  );
}

function NoDraft({ email }: { email: InboundEmail }) {
  const act = useAction();
  const { actions } = useSource();
  const reprocessable = ["received", "queued_for_analysis", "owner_input_required", "classified"].includes(email.state);
  return (
    <Card title="No draft">
      <p className="text-sm text-slate-700">
        {email.state === "no_reply_required" ? "Marked as not needing a reply." : email.state === "owner_input_required" ? "The system could not prepare a safe draft — your input is needed." : "No draft has been prepared yet."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {reprocessable && <Button kind="primary" disabled={act.busy} onClick={() => act.run(() => actions.process(email.id), "Processed.")}>Draft a reply now</Button>}
        {!["closed", "no_reply_required", "sent", "sent_sandbox"].includes(email.state) && <Button disabled={act.busy} onClick={() => act.run(() => actions.noReply(email.id), "Marked as no reply needed.")}>No reply needed</Button>}
      </div>
      {act.error && <div className="mt-2"><Alert kind="error">{act.error}</Alert></div>}
      {act.notice && <div className="mt-2"><Alert kind="ok">{act.notice}</Alert></div>}
    </Card>
  );
}

function Workspace({ email, business, draft, version, versions, approved, sendStatus, live }: { email: InboundEmail; business: Business | null; draft: Draft; version: DraftVersion; versions: DraftVersion[]; approved: boolean; sendStatus: string | null; live: boolean }) {
  const { actions } = useSource();
  const act = useAction();
  const f = version.final;
  const [to, setTo] = useState(f.to.join(", "));
  const [cc, setCc] = useState(f.cc.join(", "));
  const [bcc, setBcc] = useState(f.bcc.join(", "));
  const [subject, setSubject] = useState(f.subject);
  const [body, setBody] = useState(f.bodyText);
  const [confirming, setConfirming] = useState(false);
  const [panel, setPanel] = useState<"" | "regenerate" | "reject" | "snooze">("");
  const [tone, setTone] = useState<ToneInstruction | "">("");
  const [instructions, setInstructions] = useState("");
  const [availability, setAvailability] = useState("");
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const tomorrow9 = new Date(Date.now() + 86400_000);
  tomorrow9.setHours(9, 0, 0, 0);
  const [until, setUntil] = useState(tomorrow9.toISOString().slice(0, 16));

  const changes: Partial<FinalEmail> = {};
  if (list(to).join() !== f.to.join()) changes.to = list(to);
  if (list(cc).join() !== f.cc.join()) changes.cc = list(cc);
  if (list(bcc).join() !== f.bcc.join()) changes.bcc = list(bcc);
  if (subject !== f.subject) changes.subject = subject;
  if (body !== f.bodyText) changes.bodyText = body;
  const dirty = Object.keys(changes).length > 0;
  const done = ["sent", "sent_sandbox", "closed", "rejected", "no_reply_required"].includes(email.state);
  const canApprove = !dirty && version.blocks.length === 0 && !done && f.to.length > 0;
  const pricePence = price.trim() ? Math.round(Number(price.replace(/[£,\s]/g, "")) * 100) : null;

  return (
    <>
      <Card title={`Reply — version ${version.version}${version.author === "ai" ? " (AI draft)" : " (edited)"}`}>
        {version.blocks.length > 0 && <div className="mb-3"><Alert kind="error"><b>Cannot be approved yet:</b><ul className="ml-4 list-disc">{version.blocks.map((b, i) => <li key={i}>{b}</li>)}</ul></Alert></div>}
        {version.warnings.length > 0 && <div className="mb-3"><Alert kind="warn"><ul className="ml-4 list-disc">{version.warnings.map((b, i) => <li key={i}>{b}</li>)}</ul></Alert></div>}
        <div className="space-y-2">
          <div className="text-xs text-slate-600"><b>From:</b> {f.from}</div>
          <Field label="To"><input className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} disabled={done} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Cc"><input className={inputCls} value={cc} onChange={(e) => setCc(e.target.value)} disabled={done} /></Field>
            <Field label="Bcc"><input className={inputCls} value={bcc} onChange={(e) => setBcc(e.target.value)} disabled={done} /></Field>
          </div>
          <Field label="Subject"><input className={inputCls} value={subject} onChange={(e) => setSubject(e.target.value)} disabled={done} /></Field>
          <Field label="Message"><textarea className={`${inputCls} min-h-64 font-[inherit]`} value={body} onChange={(e) => setBody(e.target.value)} disabled={done} /></Field>
          {f.attachments.length > 0 && <p className="text-xs text-slate-600">Attachments: {f.attachments.map((a) => a.filename).join(", ")}</p>}
          {f.quotationTotalPence !== null && <p className="text-xs text-slate-600">Quoted total in this reply: <b>{formatGBP(f.quotationTotalPence)}</b></p>}
          {f.bookingCommitments.length > 0 && <p className="text-xs text-slate-600">Booking commitments: {f.bookingCommitments.join("; ")}</p>}
          <p className="text-[11px] text-slate-400">Content fingerprint {version.contentHash.slice(0, 12)} — approval covers exactly this text.</p>
        </div>

        {!done && (
          <div className="mt-4 space-y-2">
            {dirty ? (
              <div className="flex flex-wrap gap-2">
                <Button kind="primary" disabled={act.busy} onClick={() => act.run(() => actions.edit(draft.id, changes), "Saved as a new version. Review it, then approve.")}>Save changes</Button>
                <Button kind="ghost" onClick={() => { setTo(f.to.join(", ")); setCc(f.cc.join(", ")); setBcc(f.bcc.join(", ")); setSubject(f.subject); setBody(f.bodyText); }}>Discard</Button>
                <p className="w-full text-xs text-slate-500">Edits create a new version. Any earlier approval no longer applies.</p>
              </div>
            ) : confirming ? (
              <div className="rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm">
                <p className="font-medium">{live ? "Send this email to the customer now?" : "Approve and record (sandbox — it will NOT be delivered)?"}</p>
                <p className="mt-1 text-slate-700">To: {f.to.join(", ")}{f.cc.length ? ` · Cc: ${f.cc.join(", ")}` : ""}{f.bcc.length ? ` · Bcc: ${f.bcc.join(", ")}` : ""}</p>
                <p className="text-slate-700">Subject: {f.subject}</p>
                <p className="text-slate-700">From: {f.from} ({business?.name})</p>
                <div className="mt-2 flex gap-2">
                  <Button kind="primary" disabled={act.busy} onClick={() => act.run(() => actions.approveAndSend(draft.id, version.id, version.contentHash), (r) => (r.status === "sent" ? "Sent — the provider confirmed delivery to the outbox." : r.status === "sent_sandbox" ? "Approved and recorded in sandbox. Nothing was sent." : r.status === "already_sent" ? "This version was already sent." : `Send failed: ${"error" in r ? r.error : "unknown"}`)).then(() => setConfirming(false))}>
                    {live ? "Confirm & send" : "Confirm (sandbox)"}
                  </Button>
                  <Button kind="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button kind="primary" disabled={!canApprove || act.busy} onClick={() => setConfirming(true)} title={canApprove ? "" : "Resolve the issues above first"}>
                  {approved && email.state === "sending_failed" ? "Retry send" : "Approve & send"}
                </Button>
                <Button onClick={() => setPanel(panel === "regenerate" ? "" : "regenerate")}>Regenerate / add details</Button>
                <Button onClick={() => setPanel(panel === "snooze" ? "" : "snooze")}>Snooze</Button>
                <Button disabled={act.busy} onClick={() => act.run(() => actions.noReply(email.id), "Marked as no reply needed.")}>No reply needed</Button>
                <Button kind="danger" onClick={() => setPanel(panel === "reject" ? "" : "reject")}>Reject draft</Button>
              </div>
            )}
          </div>
        )}
        {sendStatus && <p className="mt-3 text-xs text-slate-600">Send record: <b>{sendStatus}</b></p>}
        {sendStatus === "unknown" && email.state === "sending_failed" && actions.resendUnconfirmed && (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
            <p>The mail server may already have delivered this reply but could not confirm it. Check your mailbox's Sent folder, or ask the customer, before resending. Only the business owner can resend.</p>
            <Button kind="danger" disabled={act.busy} onClick={() => { if (confirm("Send this reply again? The customer may receive it twice.")) void act.run(() => actions.resendUnconfirmed!(draft.id), (r) => (r.status === "sent" ? "Resent and accepted by the mail server." : `Send failed: ${"error" in r ? r.error : r.status}`)); }}>Resend anyway</Button>
          </div>
        )}
        {act.error && <div className="mt-3"><Alert kind="error">{act.error}</Alert></div>}
        {act.notice && <div className="mt-3"><Alert kind="ok">{act.notice}</Alert></div>}
      </Card>

      {panel === "regenerate" && (
        <Card title="Regenerate with your input">
          <div className="space-y-2">
            <Field label="Tone"><select className={inputCls} value={tone} onChange={(e) => setTone(e.target.value as ToneInstruction | "")}><option value="">Keep</option><option value="shorter">Shorter</option><option value="more_professional">More professional</option><option value="friendlier">Friendlier</option><option value="more_direct">More direct</option></select></Field>
            <Field label="Confirmed availability (optional)" hint="Only enter slots you have actually checked — the reply will offer exactly this."><input className={inputCls} value={availability} onChange={(e) => setAvailability(e.target.value)} placeholder="e.g. Thursday 12 Dec between 8am and 10am" /></Field>
            <Field label="Your price for this job, £ (optional)" hint="A one-off price for this customer. It is not saved as a pricing rule."><input className={inputCls} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="e.g. 185" /></Field>
            <Field label="Other instructions (optional)"><textarea className={inputCls} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. Mention we can take the fridge too" /></Field>
            <Button kind="primary" disabled={act.busy || (price.trim() !== "" && (pricePence === null || !Number.isFinite(pricePence) || pricePence <= 0))} onClick={() => act.run(() => actions.regenerate(draft.id, { tone: tone || null, instructions: instructions || null, availability: availability || null, quotePence: pricePence }), "New draft generated.").then(() => setPanel(""))}>Regenerate</Button>
          </div>
        </Card>
      )}
      {panel === "reject" && (
        <Card title="Reject this draft">
          <Field label="Reason (helps improve future drafts)"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="mt-2"><Button kind="danger" disabled={act.busy} onClick={() => act.run(() => actions.reject(draft.id, reason), "Draft rejected.").then(() => setPanel(""))}>Reject</Button></div>
        </Card>
      )}
      {panel === "snooze" && (
        <Card title="Snooze until">
          <input type="datetime-local" className={inputCls} value={until} onChange={(e) => setUntil(e.target.value)} />
          <div className="mt-2"><Button disabled={act.busy} onClick={() => act.run(() => actions.snooze(email.id, new Date(until).toISOString()), "Snoozed.").then(() => setPanel(""))}>Snooze</Button></div>
        </Card>
      )}

      {versions.length > 1 && (
        <Card title="Version history">
          <ul className="space-y-1 text-sm">
            {versions.sort((a, b) => b.version - a.version).map((v) => (
              <li key={v.id} className="flex flex-wrap gap-2">
                <span className="font-medium">v{v.version}</span>
                <span className="text-slate-600">{v.author === "ai" ? "AI" : "edited"}</span>
                <span className="text-slate-500">{fmtDate(v.createdAt)}</span>
                {v.id === version.id && <Tag>current</Tag>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
