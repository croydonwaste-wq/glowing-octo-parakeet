import { useState } from "react";
import type { EmailState, InboundEmail, Priority } from "../../core/types.ts";
import { PRIORITIES } from "../../core/types.ts";
import { sampleEmails } from "../demo.ts";
import { Alert, Button, Card, Empty, Loading, PriorityBadge, StateBadge, Tag, ago, inputCls, navigate, useAction, useLoad, useSource } from "../ui.tsx";

const RANK: Record<Priority, number> = { critical: 0, high: 1, normal: 2, low: 3 };
export const sortInbox = (a: InboundEmail, b: InboundEmail) => RANK[a.priority] - RANK[b.priority] || b.receivedAt.localeCompare(a.receivedAt);

const VIEWS: Record<string, { label: string; states: EmailState[] | null }> = {
  action: { label: "Needs me", states: ["awaiting_approval", "owner_input_required", "approved", "sending_failed", "editing"] },
  processing: { label: "Processing", states: ["received", "queued_for_analysis", "analysing", "classified", "draft_generated", "queued_for_sending", "sending"] },
  sent: { label: "Sent", states: ["sent", "sent_sandbox"] },
  snoozed: { label: "Snoozed", states: ["snoozed"] },
  done: { label: "Done", states: ["closed", "rejected", "no_reply_required"] },
  all: { label: "All", states: null },
};

export function EmailRow({ e, businessName }: { e: InboundEmail; businessName: string }) {
  return (
    <button onClick={() => navigate(`#/email/${e.id}`)} className="block w-full border-b border-slate-100 px-3 py-3 text-left hover:bg-slate-50">
      <div className="flex items-center gap-2">
        <PriorityBadge p={e.priority} />
        <span className="truncate text-sm font-medium text-slate-900">{e.from.name ?? e.from.address}</span>
        <span className="ml-auto shrink-0 text-xs text-slate-500">{ago(e.receivedAt)}</span>
      </div>
      <div className="mt-1 truncate text-sm text-slate-800">{e.subject}</div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <StateBadge s={e.state} />
        <Tag>{businessName}</Tag>
        {e.categories.slice(0, 2).map((c) => <Tag key={c}>{c.replace(/_/g, " ")}</Tag>)}
        {e.riskFlags.slice(0, 3).map((f) => <Tag key={f} tone="red">{f.replace(/_/g, " ")}</Tag>)}
      </div>
    </button>
  );
}

export function Inbox() {
  const [view, setView] = useState("action");
  const [business, setBusiness] = useState("");
  const [priority, setPriority] = useState("");
  const [search, setSearch] = useState("");
  const { data, loading, error } = useLoad(async (s) => {
    const [emails, businesses] = await Promise.all([
      s.repo.listEmails({ states: VIEWS[view].states ?? undefined, businessId: business || undefined, priority: (priority || undefined) as Priority | undefined, search: search || undefined, limit: 300 }),
      s.repo.listBusinesses(),
    ]);
    return { emails: emails.sort(sortInbox), names: Object.fromEntries(businesses.map((b) => [b.id, b.name])), businesses };
  }, [view, business, priority, search]);

  return (
    <div className="space-y-3">
      <div className="flex gap-1 overflow-x-auto pb-1">
        {Object.entries(VIEWS).map(([k, v]) => (
          <button key={k} onClick={() => setView(k)} className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${view === k ? "bg-slate-900 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"}`}>{v.label}</button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <select aria-label="Business" className={inputCls} value={business} onChange={(e) => setBusiness(e.target.value)}>
          <option value="">All businesses</option>
          {data?.businesses.map((b) => <option key={b.id} value={b.id}>{b.name}{b.active ? "" : " (inactive)"}</option>)}
        </select>
        <select aria-label="Priority" className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">Any priority</option>
          {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
        </select>
        <input aria-label="Search" className={inputCls} placeholder="Search sender or subject" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <Card className="!p-0 overflow-hidden">
        {error && <Alert kind="error">{error}</Alert>}
        {loading && !data ? <Loading /> : data?.emails.length ? data.emails.map((e) => <EmailRow key={e.id} e={e} businessName={data.names[e.businessId] ?? e.businessId} />) : <Empty>Nothing here.</Empty>}
      </Card>
    </div>
  );
}

export function Overview() {
  const source = useSource();
  const act = useAction();
  const { data } = useLoad(async (s) => {
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const [emails, settings, usage, notes, businesses, accounts] = await Promise.all([
      s.repo.listEmails({ limit: 1000 }), s.repo.getSettings(), s.repo.usageSince(monthStart.toISOString()), s.repo.listNotifications(8), s.repo.listBusinesses(), s.repo.listAccounts(),
    ]);
    return { emails, settings, usage, notes, businesses, accounts };
  });
  if (!data) return <Loading />;
  const count = (states: EmailState[]) => data.emails.filter((e) => states.includes(e.state)).length;
  const critical = data.emails.filter((e) => e.priority === "critical" && !["sent", "sent_sandbox", "closed", "rejected", "no_reply_required"].includes(e.state));
  const today = new Date().toISOString().slice(0, 10);
  const names = Object.fromEntries(data.businesses.map((b) => [b.id, b.name]));
  const tiles = [
    { label: "Awaiting approval", value: count(["awaiting_approval"]), href: "#/inbox" },
    { label: "Need your input", value: count(["owner_input_required"]), href: "#/inbox" },
    { label: "Failed sends", value: count(["sending_failed"]), href: "#/inbox" },
    { label: "Sent today", value: data.emails.filter((e) => ["sent", "sent_sandbox"].includes(e.state) && e.stateChangedAt.startsWith(today)).length, href: "#/inbox" },
  ];
  const budgetUsedPct = data.settings.monthlyAiBudgetPence ? Math.round(((data.usage.costUsdMicros / 1e6) * 0.8 * 100 * 100) / data.settings.monthlyAiBudgetPence) : 0;

  return (
    <div className="space-y-4">
      {data.settings.sendingMode === "sandbox" ? (
        <Alert kind="info"><b>Sandbox mode.</b> Approved replies are recorded but never sent to customers. Live sending needs your explicit authorisation in Settings.</Alert>
      ) : (
        <Alert kind="warn"><b>Live sending is on.</b> Approved replies are delivered to customers.</Alert>
      )}
      {data.settings.aiPaused && <Alert kind="warn">AI processing is paused. New emails are still recorded.</Alert>}
      {data.accounts.some((a) => a.status !== "connected") && <Alert kind="error">One or more inboxes need reconnecting — see Settings.</Alert>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((t) => (
          <a key={t.label} href={t.href} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
            <div className="text-2xl font-semibold tabular-nums text-slate-900">{t.value}</div>
            <div className="text-xs text-slate-600">{t.label}</div>
          </a>
        ))}
      </div>

      {critical.length > 0 && (
        <Card title={<span className="text-red-700">Critical — handle first</span>} className="!p-0 overflow-hidden">
          {critical.map((e) => <EmailRow key={e.id} e={e} businessName={names[e.businessId] ?? e.businessId} />)}
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="This month's AI usage">
          <p className="text-sm text-slate-700">{data.usage.calls} model calls · <b>${(data.usage.costUsdMicros / 1e6).toFixed(2)}</b> measured from API usage</p>
          <p className="mt-1 text-xs text-slate-500">Budget £{(data.settings.monthlyAiBudgetPence / 100).toFixed(2)}{budgetUsedPct ? ` · about ${budgetUsedPct}% used (USD→GBP at an assumed 0.80)` : ""}. Demo mode uses the offline stand-in, which costs nothing.</p>
        </Card>
        <Card title="Recent alerts">
          {data.notes.length ? (
            <ul className="space-y-1 text-sm">
              {data.notes.map((n) => <li key={n.id}><a className="hover:underline" href={n.emailId ? `#/email/${n.emailId}` : "#/"}><span className={n.level === "immediate" ? "text-red-700" : "text-slate-700"}>{n.title}</span> <span className="text-xs text-slate-500">{ago(n.at)}</span></a></li>)}
            </ul>
          ) : <p className="text-sm text-slate-500">No alerts.</p>}
        </Card>
      </div>

      {source.simulateIncoming && (
        <Card title="Try it: simulate an incoming email (sandbox)">
          <p className="mb-2 text-xs text-slate-500">These synthetic messages go through the real pipeline (safety rules, quotation engine, validators) with the offline demo AI.</p>
          <div className="flex flex-wrap gap-2">
            {sampleEmails().map((s) => <Button key={s.kind} disabled={act.busy} onClick={() => act.run(() => source.simulateIncoming!(s.kind), "Email received and processed — check the inbox.")}>{s.label}</Button>)}
          </div>
          {act.notice && <div className="mt-2"><Alert kind="ok">{act.notice}</Alert></div>}
          {act.error && <div className="mt-2"><Alert kind="error">{act.error}</Alert></div>}
        </Card>
      )}
    </div>
  );
}
