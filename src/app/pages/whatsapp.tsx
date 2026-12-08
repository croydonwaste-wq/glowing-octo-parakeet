import { useState } from "react";
import type { Business } from "../../core/types.ts";
import { formatGBP } from "../../core/quotation.ts";
import { CONVERSATION_STAGES, type AutomationMode, type ConversationStage, type WaAction, type WaConversation, type WaMessage, type WaTemplate, type WaTurn } from "../../core/wa/types.ts";
import { NEVER_AUTOMATIC } from "../../core/wa/permissions.ts";
import { windowClosesAt, windowOpen } from "../../core/wa/compliance.ts";
import { MODE_PHRASE, LIVE_PHRASE } from "../../server/wa-actions.ts";
import { Alert, Button, Card, Empty, Field, Loading, PriorityBadge, ReviewBadge, Tag, ago, fmtDate, inputCls, navigate, useAction, useLoad, useSource } from "../ui.tsx";

const useWa = () => useSource().wa;

const NEEDS_YOU = ["awaiting_approval", "failed", "human_takeover", "automation_paused"];
const TURN_STYLE: Record<string, string> = {
  awaiting_approval: "bg-blue-100 text-blue-800", human_takeover: "bg-amber-100 text-amber-900", automation_paused: "bg-slate-200 text-slate-800",
  failed: "bg-red-100 text-red-800", sent: "bg-emerald-600 text-white", sent_sandbox: "bg-violet-100 text-violet-800", superseded: "bg-slate-100 text-slate-500",
};
const TurnBadge = ({ t }: { t: WaTurn }) => <span className={`rounded px-1.5 py-0.5 text-xs ${TURN_STYLE[t.state] ?? "bg-slate-100 text-slate-600"}`}>{t.state.replace(/_/g, " ")}</span>;
const CONTROL_LABEL = { ai: "AI assisting", draft_only: "Drafts only", manual: "Handled by a person" } as const;

function KillSwitchBanner() {
  const wa = useWa();
  const { data } = useLoad((s) => s.wa.repo.getWaSettings());
  const act = useAction();
  if (!data) return null;
  return (
    <div className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm ${data.killSwitch ? "border-red-300 bg-red-50 text-red-900" : "border-slate-200 bg-white"}`}>
      <span className="font-medium">{data.killSwitch ? "WhatsApp emergency stop is ON — no AI drafting or automatic sending." : `WhatsApp: ${data.sendingMode === "live" ? "LIVE sending" : "sandbox (nothing reaches customers)"}`}</span>
      <span className="ml-auto" />
      <Button kind={data.killSwitch ? "secondary" : "danger"} disabled={act.busy} onClick={() => act.run(() => wa.killSwitch(!data.killSwitch))}>{data.killSwitch ? "Lift emergency stop" : "Emergency stop"}</Button>
      {act.error && <Alert kind="error">{act.error}</Alert>}
    </div>
  );
}

export function WaInbox() {
  const wa = useWa();
  const [filter, setFilter] = useState<"attention" | "all">("attention");
  const [biz, setBiz] = useState("");
  const { data, error } = useLoad(async (s) => {
    const [convs, contacts, businesses, turns] = await Promise.all([s.wa.repo.listConversations({ businessId: biz || undefined, needsAttention: filter === "attention" }), s.wa.repo.listContacts(), s.repo.listBusinesses(), s.wa.repo.listTurns({ states: NEEDS_YOU as never })]);
    return { convs, contacts: new Map(contacts.map((c) => [c.id, c])), businesses, turns, samples: s.wa.samples ?? [], mode: s.mode };
  }, [filter, biz]);
  const act = useAction();
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Loading />;
  const bname = new Map(data.businesses.map((b) => [b.id, b.name]));
  const openTurn = (c: WaConversation) => data.turns.find((t) => t.conversationId === c.id);
  return (
    <div className="space-y-3">
      <KillSwitchBanner />
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">WhatsApp</h1>
        <select className={`${inputCls} w-auto`} value={filter} onChange={(e) => setFilter(e.target.value as never)} aria-label="Filter">
          <option value="attention">Needs you</option><option value="all">All conversations</option>
        </select>
        <select className={`${inputCls} w-auto`} value={biz} onChange={(e) => setBiz(e.target.value)} aria-label="Business">
          <option value="">All businesses</option>
          {data.businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <a className="ml-auto text-sm text-slate-700 underline" href="#/whatsapp/settings">Automation settings</a>
      </div>
      {data.mode === "demo" && data.samples.length > 0 && (
        <Card title="Try it: simulate a customer WhatsApp message">
          <div className="flex flex-wrap gap-2">{data.samples.map((s) => <Button key={s.kind} disabled={act.busy} onClick={() => act.run(() => wa.simulate!(s.kind), "Message received and processed (quiet period skipped in the demo).")}>{s.label}</Button>)}</div>
          {act.notice && <div className="mt-2"><Alert kind="ok">{act.notice}</Alert></div>}
          {act.error && <div className="mt-2"><Alert kind="error">{act.error}</Alert></div>}
        </Card>
      )}
      {data.convs.length === 0 ? <Empty>{filter === "attention" ? "Nothing waiting for you." : "No WhatsApp conversations yet."}</Empty> : (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {data.convs.map((c) => {
            const contact = data.contacts.get(c.contactId);
            const t = openTurn(c);
            return (
              <li key={c.id}>
                <a href={`#/whatsapp/c/${c.id}`} className="block p-3 hover:bg-slate-50">
                  <div className="flex flex-wrap items-center gap-2">
                    <PriorityBadge p={c.priority} />
                    {t && <TurnBadge t={t} />}
                    <span className="font-medium">{contact?.name ?? contact?.profileName ?? "Customer"}</span>
                    <Tag>{bname.get(c.businessId) ?? c.businessId}</Tag>
                    {c.control !== "ai" && <Tag tone="amber">{CONTROL_LABEL[c.control]}</Tag>}
                    {contact?.optedOut && <Tag tone="red">opted out</Tag>}
                    {c.openComplaint && <Tag tone="red">complaint</Tag>}
                    <span className="ml-auto text-xs text-slate-500">{c.lastInboundAt ? ago(c.lastInboundAt) : ""}</span>
                  </div>
                  <div className="mt-1 line-clamp-2 text-sm text-slate-600">{c.summary ?? "—"}</div>
                  <div className="mt-1 text-xs text-slate-500">{c.stage.replace(/_/g, " ")}{c.tags.length ? ` · ${c.tags.join(", ")}` : ""}</div>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Bubble({ m }: { m: WaMessage }) {
  const out = m.direction === "outbound";
  const who = out ? (m.author === "business_app" ? "You (WhatsApp app)" : m.author === "ai" ? "Automated assistant" : "Team") : "Customer";
  return (
    <div className={`flex ${out ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm ${out ? "bg-emerald-50 ring-1 ring-emerald-200" : "bg-white ring-1 ring-slate-200"}`}>
        <div className="text-[11px] text-slate-500">{who} · {fmtDate(m.at)}{out && m.status ? ` · ${m.status === "simulated" ? "sandbox (not delivered)" : m.status}` : ""}</div>
        {m.media && (
          <div className="my-1 rounded bg-slate-100 px-2 py-1 text-xs text-slate-700">
            {m.type === "audio" ? "🎤 Voice note" : m.type === "image" ? "📷 Photo" : `📎 ${m.media.filename ?? m.type}`}
            {m.media.scanStatus === "blocked" && <span className="ml-1 text-red-700">— blocked: {m.media.scanReason}</span>}
            {m.media.transcript && <div className="mt-1 italic">“{m.media.transcript.text}”{m.media.transcript.uncertain.length ? ` (unclear: ${m.media.transcript.uncertain.join(", ")})` : ""}</div>}
          </div>
        )}
        {m.location && <div className="text-xs">📍 {m.location.name ?? ""} {m.location.address ?? `${m.location.latitude}, ${m.location.longitude}`}</div>}
        {m.text && <div className="whitespace-pre-wrap text-slate-900">{m.text}</div>}
        {m.error && <div className="mt-1 text-xs text-red-700">{m.error}</div>}
      </div>
    </div>
  );
}

export function WaConversationPage({ id }: { id: string }) {
  const { data, error } = useLoad(async (s) => {
    const conv = await s.wa.repo.getConversation(id);
    if (!conv) return null;
    const [contact, number, business, messages, turns, templates, followUps, auto] = await Promise.all([
      s.wa.repo.getContact(conv.contactId), s.wa.repo.getNumber(conv.numberId), s.repo.getBusiness(conv.businessId), s.wa.repo.listMessages(conv.id),
      s.wa.repo.listTurns({ conversationId: conv.id }), s.wa.repo.listTemplates(conv.businessId), s.wa.repo.listFollowUps({ conversationId: conv.id }), s.wa.repo.getAutomation(conv.businessId),
    ]);
    const pending = turns.filter((t) => ["awaiting_approval", "failed", "approved"].includes(t.state));
    const drafts = await Promise.all(pending.map(async (t) => {
      const d = await s.wa.repo.getDraftForTurn(t.id);
      if (!d) return null;
      const v = (await s.wa.repo.getVersion(d.currentVersionId))!;
      const quote = d.quotationId ? await s.wa.repo.getQuote(d.quotationId) : null;
      return { turn: t, draft: d, version: v, quote };
    }));
    return { conv, contact, number, business, messages, turns, templates, followUps, auto, drafts: drafts.filter(Boolean) as NonNullable<(typeof drafts)[number]>[], mode: s.mode };
  }, [id]);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (data === null) return <Loading />;
  if (!data) return <Alert kind="error">Conversation not found or you do not have access.</Alert>;
  const { conv, contact } = data;
  const now = new Date();
  const open = windowOpen(conv, now);
  return (
    <div className="space-y-4">
      <button className="text-sm text-slate-600 hover:underline" onClick={() => navigate("#/whatsapp")}>← WhatsApp</button>
      <div className="flex flex-wrap items-center gap-2">
        <PriorityBadge p={conv.priority} />
        <span className="text-lg font-semibold">{contact?.name ?? contact?.profileName ?? "Customer"}</span>
        <Tag>{data.business?.name}</Tag>
        <Tag tone={conv.control === "ai" ? "slate" : "amber"}>{CONTROL_LABEL[conv.control]}</Tag>
        <Tag tone={open ? "slate" : "amber"}>{open ? `24h window open until ${fmtDate(windowClosesAt(conv))}` : "24h window closed — templates only"}</Tag>
        {contact?.optedOut && <Tag tone="red">opted out — no messages</Tag>}
        {conv.openComplaint && <Tag tone="red">open complaint</Tag>}
        <Tag tone="violet">mode {data.auto.mode}</Tag>
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
        <div className="space-y-4">
          <Card title="Conversation">
            <div className="space-y-2">{data.messages.map((m) => <Bubble key={m.id} m={m} />)}</div>
          </Card>
          {data.drafts.map((d) => <DraftCard key={d.draft.id} {...d} />)}
          <ManualReply convId={conv.id} templates={data.templates} windowIsOpen={open} optedOut={!!contact?.optedOut} />
        </div>
        <div className="space-y-4">
          <Card title="What we know">
            <p className="text-sm text-slate-700">{conv.summary ?? "—"}</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
              {Object.entries(conv.facts).map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{k.replace(/_/g, " ")}</dt><dd className="text-slate-800">{v}</dd></div>)}
            </dl>
            <p className="mt-2 text-xs text-slate-500">Stage: {conv.stage.replace(/_/g, " ")} · photos: {conv.photoCount} · customer number {contact?.waId}</p>
            {conv.confirmedBooking && <p className="mt-1 text-xs text-slate-700">Booking {conv.confirmedBooking.reference}: {conv.confirmedBooking.window}{conv.confirmedBooking.cancelled ? " (cancelled)" : ""}</p>}
          </Card>
          <ControlCard conv={conv} contactId={contact?.id ?? ""} aiPaused={!!contact?.aiPaused} optedOut={!!contact?.optedOut} />
          <Card title="Follow-ups">
            {data.followUps.length === 0 ? <p className="text-sm text-slate-500">None scheduled.</p> : (
              <ul className="space-y-1 text-xs">{data.followUps.map((f) => <li key={f.id}>{f.trigger.replace(/_/g, " ")} #{f.sequence} · {fmtDate(f.dueAt)} · <b>{f.status}</b>{f.cancelReason ? ` (${f.cancelReason})` : ""}</li>)}</ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

function DraftCard({ turn, draft, version, quote }: { turn: WaTurn; draft: import("../../core/wa/types.ts").WaDraft; version: import("../../core/wa/types.ts").WaDraftVersion; quote: import("../../core/quotation.ts").Quote | null }) {
  const [body, setBody] = useState(version.final.body);
  const [instructions, setInstructions] = useState("");
  const [availability, setAvailability] = useState("");
  const act = useAction();
  const wa = useWa();
  const edited = body !== version.final.body;
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">{turn.kind === "system" ? "Message ready to send" : "Suggested reply"} <TurnBadge t={turn} /> <ReviewBadge r={draft.reviewCategory} /> <span className="text-xs font-normal text-slate-500">v{version.version}</span></span>}>
      {draft.approvalReasons.length > 0 && <Alert kind="warn"><b>Why this needs you:</b><ul className="ml-4 list-disc">{draft.approvalReasons.map((r) => <li key={r}>{r}</li>)}</ul></Alert>}
      {version.blocks.length > 0 && <div className="mt-2"><Alert kind="error"><b>Must fix before sending:</b><ul className="ml-4 list-disc">{version.blocks.map((r) => <li key={r}>{r}</li>)}</ul></Alert></div>}
      {version.final.kind === "template" && <p className="mt-2 text-xs text-slate-600">Template: <b>{version.final.template?.name}</b> ({version.final.template?.category})</p>}
      <textarea className={`${inputCls} mt-3 min-h-40 font-[inherit]`} value={body} onChange={(e) => setBody(e.target.value)} disabled={version.final.kind === "template"} aria-label="Message" />
      {quote && <p className="mt-2 text-xs text-slate-600">Quotation: {quote.totalPence != null ? formatGBP(quote.totalPence) : "—"} · {quote.status} · {quote.confidence}{quote.missing.length ? ` · missing: ${quote.missing.join(", ")}` : ""}</p>}
      {draft.internalNotes.length > 0 && <details className="mt-2 text-xs text-slate-600"><summary className="cursor-pointer">Internal notes (never sent)</summary><ul className="ml-4 list-disc">{draft.internalNotes.map((n) => <li key={n}>{n}</li>)}</ul></details>}
      {version.warnings.length > 0 && <p className="mt-2 text-xs text-amber-800">{version.warnings.join(" · ")}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {edited ? <Button kind="primary" disabled={act.busy} onClick={() => act.run(() => wa.edit(draft.id, { body }), "Saved as a new version — review and approve it.")}>Save edit</Button>
          : <Button kind="primary" disabled={act.busy || version.blocks.length > 0} onClick={() => act.run(() => wa.approveAndSend(draft.id, version.id, version.contentHash), (r) => (r.status === "sent_sandbox" ? "Recorded in sandbox — not delivered to the customer." : r.status === "sent" ? "Accepted by WhatsApp. Delivery is shown when WhatsApp confirms it." : `Not sent: ${"error" in r ? r.error : r.status}`))}>Approve &amp; send</Button>}
        <Button kind="danger" disabled={act.busy} onClick={() => act.run(() => wa.reject(draft.id, "Rejected in dashboard"), "Rejected — nothing was sent.")}>Reject</Button>
      </div>
      {turn.kind === "reply" && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-slate-700">Rewrite with instructions</summary>
          <div className="mt-2 space-y-2">
            <Field label="Instructions for the AI"><input className={inputCls} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. ask for photos of the garden first" /></Field>
            <Field label="Availability you can offer (verified by you)"><input className={inputCls} value={availability} onChange={(e) => setAvailability(e.target.value)} placeholder="e.g. Thursday between 8am and 12pm" /></Field>
            <Button disabled={act.busy} onClick={() => act.run(() => wa.regenerate(draft.id, { instructions: instructions || null, availability: availability || null }), "Rewritten.")}>Rewrite</Button>
          </div>
        </details>
      )}
      {act.notice && <div className="mt-2"><Alert kind="ok">{act.notice}</Alert></div>}
      {act.error && <div className="mt-2"><Alert kind="error">{act.error}</Alert></div>}
    </Card>
  );
}

function ManualReply({ convId, templates, windowIsOpen, optedOut }: { convId: string; templates: WaTemplate[]; windowIsOpen: boolean; optedOut: boolean }) {
  const wa = useWa();
  const [body, setBody] = useState("");
  const [tpl, setTpl] = useState("");
  const [vars, setVars] = useState("");
  const act = useAction();
  const approved = templates.filter((t) => t.metaStatus === "APPROVED" && t.active);
  return (
    <Card title="Write your own message">
      {optedOut && <Alert kind="warn">This customer opted out. Messages will be refused.</Alert>}
      {windowIsOpen ? (
        <>
          <textarea className={`${inputCls} min-h-24`} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Type a reply…" aria-label="Your reply" />
          <div className="mt-2"><Button kind="primary" disabled={act.busy || !body.trim()} onClick={() => act.run(async () => { const r = await wa.reply(convId, body); setBody(""); return r; }, "Sent (or recorded in sandbox).")}>Send</Button></div>
        </>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-slate-600">More than 24 hours since the customer last wrote, so WhatsApp only allows an approved template.</p>
          {approved.length === 0 ? <p className="text-sm text-amber-800">No Meta-approved templates for this business yet.</p> : (
            <>
              <select className={inputCls} value={tpl} onChange={(e) => setTpl(e.target.value)} aria-label="Template"><option value="">Choose a template…</option>{approved.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.category})</option>)}</select>
              <Field label="Values for the placeholders, separated by |" hint={approved.find((t) => t.id === tpl)?.variables.join(" | ")}><input className={inputCls} value={vars} onChange={(e) => setVars(e.target.value)} /></Field>
              <Button kind="primary" disabled={act.busy || !tpl} onClick={() => act.run(() => wa.sendTemplate(convId, tpl, vars.split("|").map((v) => v.trim())), "Template sent (or recorded in sandbox).")}>Send template</Button>
            </>
          )}
        </div>
      )}
      {act.notice && <div className="mt-2"><Alert kind="ok">{act.notice}</Alert></div>}
      {act.error && <div className="mt-2"><Alert kind="error">{act.error}</Alert></div>}
    </Card>
  );
}

function ControlCard({ conv, contactId, aiPaused, optedOut }: { conv: WaConversation; contactId: string; aiPaused: boolean; optedOut: boolean }) {
  const act = useAction();
  const wa = useWa();
  const [ref, setRef] = useState("");
  const [win, setWin] = useState("");
  const [reminder, setReminder] = useState("");
  return (
    <Card title="Controls">
      <div className="flex flex-wrap gap-2">
        {conv.control === "ai" ? <Button kind="primary" disabled={act.busy} onClick={() => act.run(() => wa.setControl(conv.id, "manual"), "You're handling this conversation. The AI won't reply.")}>Take over</Button>
          : <Button disabled={act.busy} onClick={() => act.run(() => wa.setControl(conv.id, "ai"), "Returned to the AI assistant.")}>Return to AI</Button>}
        {conv.control === "ai" && <Button disabled={act.busy} onClick={() => act.run(() => wa.setControl(conv.id, "draft_only"), "AI will only draft — nothing automatic.")}>Drafts only</Button>}
        <Button disabled={act.busy} onClick={() => act.run(() => wa.pauseCustomer(contactId, !aiPaused))}>{aiPaused ? "Resume AI for this customer" : "Pause AI for this customer"}</Button>
        {conv.openComplaint && <Button disabled={act.busy} onClick={() => act.run(() => wa.resolveComplaint(conv.id), "Complaint marked resolved.")}>Mark complaint resolved</Button>}
        <Button kind="danger" disabled={act.busy} onClick={() => act.run(() => wa.optOut(contactId, !optedOut))}>{optedOut ? "Withdraw opt-out" : "Record opt-out"}</Button>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm text-slate-700">Booking and job</summary>
        <div className="mt-2 space-y-2">
          <Field label="Booking reference"><input className={inputCls} value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
          <Field label="Time window (as agreed with the customer)"><input className={inputCls} value={win} onChange={(e) => setWin(e.target.value)} placeholder="Friday 8am–12pm" /></Field>
          <Field label="Reminder at (optional)"><input type="datetime-local" className={inputCls} value={reminder} onChange={(e) => setReminder(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button disabled={act.busy || !ref || !win} onClick={() => act.run(() => wa.confirmBooking(conv.id, { reference: ref, window: win, reminderAt: reminder ? new Date(reminder).toISOString() : undefined }), "Booking confirmed and recorded.")}>Confirm booking</Button>
            {conv.confirmedBooking && !conv.confirmedBooking.cancelled && <Button kind="danger" disabled={act.busy} onClick={() => act.run(() => wa.cancelBooking(conv.id))}>Cancel booking</Button>}
            <Button disabled={act.busy} onClick={() => act.run(() => wa.jobCompleted(conv.id), "Job marked completed. A review request is scheduled if a review link is set.")}>Job completed</Button>
          </div>
          <Field label="Stage">
            <select className={inputCls} value={conv.stage} onChange={(e) => act.run(() => wa.setStage(conv.id, e.target.value as ConversationStage))}>{CONVERSATION_STAGES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</select>
          </Field>
        </div>
      </details>
      {act.notice && <div className="mt-2"><Alert kind="ok">{act.notice}</Alert></div>}
      {act.error && <div className="mt-2"><Alert kind="error">{act.error}</Alert></div>}
    </Card>
  );
}

const ACTION_HELP: Partial<Record<WaAction, string>> = {
  greeting: "Greeting and AI disclosure", request_photos: "Ask for photos", request_details: "Ask for missing details", faq_answer: "Answer from approved FAQs",
  service_information: "Approved service information", operating_hours: "Opening hours", payment_procedure: "How to pay (never bank details)",
  human_handover_ack: "“A person will reply” acknowledgement", opt_out_confirmation: "Opt-out confirmation", fixed_price_quote: "Fixed price from approved rules (with photos)",
  appointment_reminder: "Reminder of an owner-confirmed booking", quote_follow_up: "Quote follow-up (approved template)", document_delivery: "Send an issued document",
  review_request: "Review request after owner marks job done", booking_confirmation: "Confirm an owner-confirmed booking",
};

export function WaSettingsPage() {
  const wa = useWa();
  const { data, error } = useLoad(async (s) => {
    const businesses = await s.repo.listBusinesses();
    const autos = await Promise.all(businesses.map((b) => s.wa.repo.getAutomation(b.id)));
    return { businesses, autos, numbers: await s.wa.repo.listNumbers(), templates: await s.wa.repo.listTemplates(), settings: await s.wa.repo.getWaSettings(), mode: s.mode };
  });
  const act = useAction();
  const [livePhrase, setLivePhrase] = useState("");
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Loading />;
  return (
    <div className="space-y-4">
      <button className="text-sm text-slate-600 hover:underline" onClick={() => navigate("#/whatsapp")}>← WhatsApp</button>
      <h1 className="text-lg font-semibold">WhatsApp automation</h1>
      <KillSwitchBanner />
      {act.notice && <Alert kind="ok">{act.notice}</Alert>}
      {act.error && <Alert kind="error">{act.error}</Alert>}
      <Card title="Numbers">
        {data.numbers.length === 0 ? <p className="text-sm text-slate-500">No WhatsApp numbers connected. See the WhatsApp integration guide: numbers are connected through Meta's Embedded Signup, never by scanning a personal account.</p> : (
          <ul className="space-y-2 text-sm">{data.numbers.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center gap-2">
              <b>+{n.displayPhone}</b> <Tag>{data.businesses.find((b) => b.id === n.businessId)?.name}</Tag> <Tag>{n.status}</Tag> {n.coexistence && <Tag tone="violet">coexistence (app + API)</Tag>} {n.qualityRating && <Tag tone={n.qualityRating === "RED" ? "red" : "slate"}>quality {n.qualityRating}</Tag>}
              <span className="ml-auto" />
              <Button disabled={act.busy} onClick={() => act.run(() => wa.authoriseNumber(n.id, "read", !n.authorised))}>{n.authorised ? "Stop reading" : "Authorise reading"}</Button>
              <Button disabled={act.busy || !n.authorised} onClick={() => act.run(() => wa.authoriseNumber(n.id, "send", !n.sendEnabled))}>{n.sendEnabled ? "Stop sending" : "Allow sending"}</Button>
            </li>
          ))}</ul>
        )}
      </Card>
      {data.businesses.map((b, i) => (data.numbers.some((n) => n.businessId === b.id) ? <BusinessAutomation key={b.id} business={b} auto={data.autos[i]} /> : null))}
      {data.businesses.some((b) => !data.numbers.some((n) => n.businessId === b.id)) && <p className="text-xs text-slate-500">{data.businesses.filter((b) => !data.numbers.some((n) => n.businessId === b.id)).length} other businesses have no WhatsApp number connected. They stay in mode 1 until a number is connected and the owner changes it.</p>}
      <Card title="Templates (sent outside the 24-hour window)">
        <p className="mb-2 text-xs text-slate-500">Only Meta can approve a template. Saving changed wording sets it back to draft until Meta approves it again.</p>
        <ul className="space-y-2 text-sm">{data.templates.map((t) => (
          <li key={t.id} className="rounded-lg border border-slate-200 p-2">
            <div className="flex flex-wrap items-center gap-2"><b>{t.name}</b> <Tag>{data.businesses.find((b) => b.id === t.businessId)?.name}</Tag> <Tag>{t.category}</Tag> <Tag tone={t.metaStatus === "APPROVED" ? "slate" : "amber"}>Meta: {t.metaStatus}</Tag> {t.ownerApproved ? <Tag>owner approved</Tag> : <Tag tone="amber">not owner approved</Tag>}
              <span className="ml-auto" /><Button disabled={act.busy} onClick={() => act.run(() => wa.saveTemplate({ ...t, ownerApproved: !t.ownerApproved }))}>{t.ownerApproved ? "Withdraw owner approval" : "Approve wording"}</Button></div>
            <p className="mt-1 whitespace-pre-wrap text-slate-700">{t.body}</p>
          </li>
        ))}</ul>
        <div className="mt-2 flex flex-wrap gap-2">{data.businesses.filter((b) => data.numbers.some((n) => n.businessId === b.id)).map((b) => <Button key={b.id} disabled={act.busy} onClick={() => act.run(() => wa.syncTemplates(b.id), "Template statuses refreshed from Meta.")}>Refresh from Meta — {b.name}</Button>)}</div>
      </Card>
      <Card title="Global settings">
        <div className="space-y-2 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={data.settings.analysePhotos} onChange={(e) => act.run(() => wa.updateSettings({ analysePhotos: e.target.checked }))} /> Let the AI look at customer photos (sent to Anthropic for analysis)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={data.settings.transcribeVoiceNotes} onChange={(e) => act.run(() => wa.updateSettings({ transcribeVoiceNotes: e.target.checked }))} /> Transcribe voice notes (sent to Deepgram, EU endpoint)</label>
          {data.settings.sendingMode === "sandbox" && data.mode !== "demo" && (
            <div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
              <p>Live sending delivers real WhatsApp messages to customers. Only the group owner can switch it on. Type <b>{LIVE_PHRASE}</b>:</p>
              <input className={inputCls} value={livePhrase} onChange={(e) => setLivePhrase(e.target.value)} />
              <Button kind="danger" disabled={act.busy || livePhrase !== LIVE_PHRASE} onClick={() => act.run(() => wa.authoriseLive(livePhrase), "Live WhatsApp sending authorised.")}>Authorise live WhatsApp sending</Button>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

function BusinessAutomation({ business, auto }: { business: Business; auto: import("../../core/wa/types.ts").WaAutomationSettings }) {
  const wa = useWa();
  const act = useAction();
  const [phrase, setPhrase] = useState("");
  const [target, setTarget] = useState<AutomationMode>(auto.mode);
  return (
    <Card title={<span className="flex items-center gap-2">{business.name} <Tag tone="violet">mode {auto.mode}</Tag>{auto.paused && <Tag tone="amber">AI paused</Tag>}</span>} actions={<Button disabled={act.busy} onClick={() => act.run(() => wa.pauseBusiness(business.id, !auto.paused))}>{auto.paused ? "Resume AI" : "Pause AI"}</Button>}>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Automation mode">
            <select className={inputCls} value={target} onChange={(e) => setTarget(Number(e.target.value) as AutomationMode)}>
              <option value={1}>1 — AI drafts, a person approves everything</option>
              <option value={2}>2 — routine replies automatic</option>
              <option value={3}>3 — approved prices, reminders and follow-ups automatic</option>
            </select>
          </Field>
          {target > 1 && target !== auto.mode && <Field label={`Type "${MODE_PHRASE}"`}><input className={inputCls} value={phrase} onChange={(e) => setPhrase(e.target.value)} /></Field>}
          <Button kind="primary" disabled={act.busy || target === auto.mode} onClick={() => act.run(() => wa.setMode(business.id, target, phrase), `Mode ${target} saved.`)}>Save mode</Button>
        </div>
        <details>
          <summary className="cursor-pointer text-slate-700">What may be sent automatically</summary>
          <ul className="mt-2 space-y-1">
            {auto.permissions.map((p) => (
              <li key={p.action} className="flex items-center gap-2">
                <input type="checkbox" disabled={act.busy || NEVER_AUTOMATIC.has(p.action) || p.autoFromMode == null} checked={p.enabled} onChange={(e) => act.run(() => wa.setPermission(business.id, p.action, e.target.checked))} aria-label={p.action} />
                <span>{ACTION_HELP[p.action] ?? p.action.replace(/_/g, " ")}</span>
                <span className="ml-auto text-xs text-slate-500">{p.autoFromMode == null ? "always needs a person" : `from mode ${p.autoFromMode}`}</span>
              </li>
            ))}
          </ul>
        </details>
        <details>
          <summary className="cursor-pointer text-slate-700">Batching, limits and safety text</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <Field label="Wait for the customer to finish (seconds)"><input type="number" className={inputCls} defaultValue={auto.batchQuietSeconds} onBlur={(e) => act.run(() => wa.updateAutomation(business.id, { batchQuietSeconds: Number(e.target.value) }))} /></Field>
            <Field label="Longest wait (seconds)"><input type="number" className={inputCls} defaultValue={auto.batchMaxWaitSeconds} onBlur={(e) => act.run(() => wa.updateAutomation(business.id, { batchMaxWaitSeconds: Number(e.target.value) }))} /></Field>
            <Field label="Automatic messages per conversation per hour"><input type="number" className={inputCls} defaultValue={auto.maxAutoPerConversationPerHour} onBlur={(e) => act.run(() => wa.updateAutomation(business.id, { maxAutoPerConversationPerHour: Number(e.target.value) }))} /></Field>
          </div>
          <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={auto.safetyTextsApproved} onChange={(e) => act.run(() => wa.updateAutomation(business.id, { safetyTextsApproved: e.target.checked }))} /> I have read and approve the fixed emergency safety texts (gas, CO, electrics, flooding, roadside)</label>
          <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={auto.sendSafetyGuidanceImmediately} onChange={(e) => act.run(() => wa.updateAutomation(business.id, { sendSafetyGuidanceImmediately: e.target.checked }))} /> Send them immediately in an emergency (any mode)</label>
        </details>
        {act.notice && <Alert kind="ok">{act.notice}</Alert>}
        {act.error && <Alert kind="error">{act.error}</Alert>}
      </div>
    </Card>
  );
}
