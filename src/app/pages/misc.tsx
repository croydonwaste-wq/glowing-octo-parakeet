import { useState } from "react";
import { DEFAULT_FOLLOW_UP_RULES, dueFollowUp, stopReason } from "../../core/followups.ts";
import { recurringPreferences } from "../../core/feedback.ts";
import { MODEL_PRICES_USD_PER_MTOK, PRICES_AS_OF, estimatePerEmail } from "../../ai/cost.ts";
import type { EmailAccount, SystemSettings } from "../../core/types.ts";
import { Alert, Button, Card, Empty, Field, Loading, Tag, ago, fmtDate, inputCls, useAction, useLoad, useSource } from "../ui.tsx";

export function FollowUpsPage() {
  const { actions } = useSource();
  const act = useAction();
  const { data } = useLoad(async (s) => ({ loops: await s.repo.listOpenLoops(), businesses: await s.repo.listBusinesses() }));
  if (!data) return <Loading />;
  const names = Object.fromEntries(data.businesses.map((b) => [b.id, b.name]));
  const now = new Date();
  return (
    <div className="space-y-4">
      <Alert kind="info">Follow-ups are service reminders about a quote or booking the customer asked for — never marketing. Each one is drafted for your approval like any other reply, and stops as soon as the customer replies.</Alert>
      {act.error && <Alert kind="error">{act.error}</Alert>}
      <Card title="Open conversations awaiting the customer" className="!p-0 overflow-hidden">
        {data.loops.length === 0 ? <Empty>No open follow-ups.</Empty> : data.loops.map((l) => {
          const stop = stopReason(l, DEFAULT_FOLLOW_UP_RULES);
          const due = dueFollowUp(l, DEFAULT_FOLLOW_UP_RULES, now);
          return (
            <div key={l.threadKey} className="border-b border-slate-100 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{names[l.businessId] ?? l.businessId}</span>
                <Tag>{l.trigger.replace(/_/g, " ")}</Tag>
                <span className="text-xs text-slate-500">sent {ago(l.sentAt)} · {l.followUpsSent} follow-up(s) drafted</span>
                {stop ? <Tag>stopped: {stop.replace(/_/g, " ")}</Tag> : due ? <Tag tone="amber">follow-up due</Tag> : <Tag tone="violet">waiting</Tag>}
              </div>
              {!stop && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button kind="ghost" disabled={act.busy} onClick={() => act.run(() => actions.stopFollowUps(l.threadKey, "booking_confirmed"))}>Booked</Button>
                  <Button kind="ghost" disabled={act.busy} onClick={() => act.run(() => actions.stopFollowUps(l.threadKey, "customer_declined"))}>Declined</Button>
                  <Button kind="ghost" disabled={act.busy} onClick={() => act.run(() => actions.stopFollowUps(l.threadKey, "do_not_contact"))}>Do not contact</Button>
                  <Button kind="ghost" disabled={act.busy} onClick={() => act.run(() => actions.stopFollowUps(l.threadKey, "owner_closed"))}>Stop</Button>
                </div>
              )}
            </div>
          );
        })}
      </Card>
      <Card title="Follow-up rules">
        <ul className="space-y-1 text-sm">
          {DEFAULT_FOLLOW_UP_RULES.map((r) => <li key={r.id}>{r.trigger.replace(/_/g, " ")} #{r.sequence}: after {r.afterWorkingDays ? `${r.afterWorkingDays} working days` : `${r.afterHours} hours`} {r.active ? "" : <Tag>off</Tag>}</li>)}
        </ul>
        <p className="mt-2 text-xs text-slate-500">Invoice reminders are off until your payment terms are entered and you switch them on.</p>
      </Card>
    </div>
  );
}

export function AnalyticsPage() {
  const { data } = useLoad(async (s) => {
    const since = new Date(Date.now() - 30 * 86400_000).toISOString();
    const [emails, usage, sends, businesses, feedback] = await Promise.all([s.repo.listEmails({ since, limit: 5000 }), s.repo.usageSince(since), s.repo.listSends(), s.repo.listBusinesses(), s.repo.listFeedback()]);
    const drafts = await Promise.all(emails.map(async (e) => {
      const d = await s.repo.getDraftForEmail(e.id);
      return d ? { email: e, versions: await s.repo.listDraftVersions(d.id) } : null;
    }));
    return { emails, usage, sends, businesses, feedback, drafts: drafts.filter(Boolean) as { email: (typeof emails)[number]; versions: Awaited<ReturnType<typeof s.repo.listDraftVersions>> }[] };
  });
  if (!data) return <Loading />;
  const emails = data.emails;
  const by = <K extends string>(f: (e: (typeof emails)[number]) => K[]) => {
    const m = new Map<K, number>();
    for (const e of emails) for (const k of f(e)) m.set(k, (m.get(k) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const names = Object.fromEntries(data.businesses.map((b) => [b.id, b.name]));
  const sent = data.drafts.filter((d) => ["sent", "sent_sandbox"].includes(d.email.state));
  const unedited = sent.filter((d) => d.versions.every((v) => v.author === "ai")).length;
  const turnaround = sent.map((d) => new Date(d.email.stateChangedAt).getTime() - new Date(d.email.receivedAt).getTime()).sort((a, b) => a - b);
  const median = turnaround.length ? turnaround[Math.floor(turnaround.length / 2)] : null;
  const est = estimatePerEmail({ classifyModel: "claude-haiku-5-5", draftModel: "claude-opus-5-5", classifyIn: 2500, classifyOut: 400, draftIn: 5000, draftOut: 600, cachedShare: 0.5 });
  const perEmail = est.classifyUsd + est.draftUsd;
  const prefs = recurringPreferences(data.feedback.map((f) => f.items));

  const Table = ({ rows, label }: { rows: [string, number][]; label: (k: string) => string }) => (
    <table className="w-full text-sm"><tbody>{rows.map(([k, n]) => <tr key={k} className="border-t border-slate-100"><td className="py-1">{label(k)}</td><td className="text-right tabular-nums">{n}</td></tr>)}</tbody></table>
  );
  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">Last 30 days. Figures marked <b>measured</b> come from recorded events; <b>estimated</b> figures are planning numbers.</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Emails received", data.emails.length, "measured"],
          ["Replies approved & sent", sent.length, "measured"],
          ["Sent without edits", sent.length ? `${unedited}/${sent.length}` : "—", "measured"],
          ["Median time to reply", median === null ? "—" : median < 3600_000 ? `${Math.round(median / 60000)} min` : `${(median / 3600_000).toFixed(1)} h`, "measured"],
        ].map(([l, v, k]) => <div key={l as string} className="rounded-xl border border-slate-200 bg-white p-3"><div className="text-xl font-semibold tabular-nums">{v}</div><div className="text-xs text-slate-600">{l} <span className="text-slate-400">· {k}</span></div></div>)}
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Card title="By business"><Table rows={by((e) => [e.businessId])} label={(k) => names[k] ?? k} /></Card>
        <Card title="By category"><Table rows={by((e) => e.categories)} label={(k) => k.replace(/_/g, " ")} /></Card>
        <Card title="By status"><Table rows={by((e) => [e.state])} label={(k) => k.replace(/_/g, " ")} /></Card>
      </div>
      <Card title="AI cost">
        <p className="text-sm"><b>Measured:</b> {data.usage.calls} calls, ${(data.usage.costUsdMicros / 1e6).toFixed(2)} in the last 30 days.</p>
        <p className="mt-1 text-sm"><b>Estimated:</b> about ${perEmail.toFixed(4)} per email (classification ${est.classifyUsd.toFixed(4)} + drafting ${est.draftUsd.toFixed(4)}), so roughly ${(perEmail * 1000).toFixed(2)} per 1,000 emails.</p>
        <p className="mt-1 text-xs text-slate-500">Estimate assumes ~2,500/400 tokens to classify and ~5,000/600 to draft, half the input served from cache, at list prices as of {PRICES_AS_OF} (Haiku ${MODEL_PRICES_USD_PER_MTOK["claude-haiku-5-5"].input}/${MODEL_PRICES_USD_PER_MTOK["claude-haiku-5-5"].output}, Opus ${MODEL_PRICES_USD_PER_MTOK["claude-opus-5-5"].input}/${MODEL_PRICES_USD_PER_MTOK["claude-opus-5-5"].output} per million tokens). Check current prices before budgeting.</p>
      </Card>
      <Card title="Learning suggestions (need your approval)">
        {prefs.length ? <ul className="ml-4 list-disc text-sm">{prefs.map((p) => <li key={p}>{p.replace(":", " — ")}</li>)}</ul> : <p className="text-sm text-slate-500">No recurring edit patterns yet. Suggestions appear after the same kind of edit is made at least three times; one-off prices and availability are never learnt.</p>}
      </Card>
    </div>
  );
}

export function SettingsPage() {
  const source = useSource();
  const act = useAction();
  const { data } = useLoad(async (s) => ({ settings: await s.repo.getSettings(), accounts: await s.repo.listAccounts(), businesses: await s.repo.listBusinesses(), notes: await s.repo.listNotifications(30) }));
  const [phrase, setPhrase] = useState("");
  const [budget, setBudget] = useState<string | null>(null);
  const [ttl, setTtl] = useState<string | null>(null);
  if (!data) return <Loading />;
  const s = data.settings;
  const names = Object.fromEntries(data.businesses.map((b) => [b.id, b.name]));
  const update = (patch: Partial<SystemSettings>, msg: string) => act.run(() => source.repo.updateSettings(patch, source.userId), msg);
  const connected = new URLSearchParams(location.hash.split("?")[1] ?? "").get("connected");

  return (
    <div className="space-y-4">
      {connected && <Alert kind="ok">{connected} connected.</Alert>}
      {act.error && <Alert kind="error">{act.error}</Alert>}
      {act.notice && <Alert kind="ok">{act.notice}</Alert>}

      <Card title="Sending mode">
        {s.sendingMode === "sandbox" ? (
          <>
            <p className="text-sm text-slate-700"><b>Sandbox.</b> Approvals are recorded and checked exactly as in live mode, but no email reaches a customer.</p>
            {source.actions.authoriseLive ? (
              <div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
                <p className="text-sm">To start delivering approved replies to customers, type <b>I authorise live email sending</b> below. Only the group owner can do this, and it is recorded in the audit log. Each reply still needs your approval.</p>
                <input className={inputCls} value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="I authorise live email sending" />
                <Button kind="danger" disabled={phrase !== "I authorise live email sending" || act.busy} onClick={() => act.run(() => source.actions.authoriseLive!(phrase), "Live sending authorised.")}>Authorise live sending</Button>
              </div>
            ) : (
              <p className="mt-2 text-xs text-slate-500">This demo can never send real email. Live sending is available only in the connected deployment.</p>
            )}
          </>
        ) : (
          <>
            <p className="text-sm text-slate-700"><b>Live.</b> Authorised {fmtDate(s.liveSendingAuthorisedAt)}.</p>
            <div className="mt-2"><Button disabled={act.busy} onClick={() => update({ sendingMode: "sandbox" }, "Switched back to sandbox.")}>Switch back to sandbox</Button></div>
          </>
        )}
      </Card>

      <Card title="AI controls">
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.aiPaused} onChange={(e) => update({ aiPaused: e.target.checked }, e.target.checked ? "AI paused." : "AI resumed.")} /> Pause all AI processing (emails are still recorded)</label>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Monthly AI budget £" hint="Processing pauses for the month when this is reached."><input className={inputCls} inputMode="decimal" value={budget ?? String(s.monthlyAiBudgetPence / 100)} onChange={(e) => setBudget(e.target.value)} /></Field>
            <Field label="Approval valid for (hours)" hint="An approval expires if the reply is not sent within this time."><input className={inputCls} inputMode="numeric" value={ttl ?? String(s.approvalTtlMinutes / 60)} onChange={(e) => setTtl(e.target.value)} /></Field>
          </div>
          <Button disabled={act.busy || (budget === null && ttl === null)} onClick={() => update({ ...(budget !== null ? { monthlyAiBudgetPence: Math.round(Number(budget) * 100) } : {}), ...(ttl !== null ? { approvalTtlMinutes: Math.round(Number(ttl) * 60) } : {}) }, "Saved.").then(() => { setBudget(null); setTtl(null); })}>Save</Button>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={s.historicalImportApproved} onChange={(e) => update({ historicalImportApproved: e.target.checked }, "Saved.")} /> Allow processing of emails received before an inbox was connected (off by default — older mail is recorded but not drafted)</label>
        </div>
      </Card>

      <Card title="Connected inboxes">
        {data.accounts.length === 0 ? <Empty>No inboxes yet. Inboxes are added by the administrator during setup (see the deployment guide).</Empty> : (
          <ul className="divide-y divide-slate-100">
            {data.accounts.map((a) => (
              <li key={a.id} className="py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{a.address}</span>
                  <Tag>{a.provider === "gmail" ? "Google" : a.provider === "imap" ? "IMAP/SMTP" : "Microsoft"}</Tag>
                  {a.provider === "imap" && <Tag tone={a.sendEnabled ? "violet" : undefined}>{a.sendEnabled ? "send permitted" : "read only"}</Tag>}
                  <Tag tone={a.status === "connected" ? "violet" : "red"}>{a.status.replace(/_/g, " ")}</Tag>
                  <span className="text-xs text-slate-500">{names[a.businessId] ?? a.businessId} · last checked {a.lastSyncAt ? ago(a.lastSyncAt) : "never"}{a.provider === "imap" ? " · checked by polling every few minutes" : a.watchExpiresAt ? ` · push until ${fmtDate(a.watchExpiresAt)}` : ""}</span>
                </div>
                {a.provider === "imap" ? <ImapConnect account={a} /> : source.actions.connectAccount && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button kind="ghost" disabled={act.busy} onClick={() => act.run(async () => { location.href = await source.actions.connectAccount!(a.id, "read"); })}>{a.authorised ? "Reconnect (read)" : "Connect (read only)"}</Button>
                    <Button kind="ghost" disabled={act.busy || !a.authorised} onClick={() => act.run(async () => { location.href = await source.actions.connectAccount!(a.id, "send"); })}>Grant send permission</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Notifications sent">
        <p className="mb-2 text-xs text-slate-500">Alerts never contain customer names, addresses or message text — only a link to sign in and review.</p>
        {data.notes.length ? <ul className="space-y-1 text-sm">{data.notes.map((n) => <li key={n.id}><Tag tone={n.level === "immediate" ? "red" : "slate"}>{n.level}</Tag> {n.safeText} <span className="text-xs text-slate-500">{fmtDate(n.at)} · {n.channel}{n.error ? ` · failed: ${n.error}` : ""}</span></li>)}</ul> : <Empty>None yet.</Empty>}
      </Card>

      {source.reset && <Card title="Demo"><Button kind="danger" onClick={source.reset}>Reset demo data</Button></Card>}
      {source.signOut && <Button onClick={source.signOut}>Sign out</Button>}
    </div>
  );
}

export function AuditPage() {
  const { data } = useLoad((s) => s.repo.listAudit(300));
  if (!data) return <Loading />;
  return (
    <Card title="Audit log (append-only)" className="!p-0 overflow-hidden">
      {data.length === 0 ? <Empty>No events.</Empty> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {data.map((a) => (
            <li key={a.id} className="px-3 py-2">
              <div className="flex flex-wrap gap-2"><span className="font-medium">{a.action}</span><Tag>{a.entity}</Tag><span className="text-xs text-slate-500">{fmtDate(a.at)} · {a.actor}</span></div>
              {a.entity === "email" ? <a className="text-xs text-slate-500 hover:underline" href={`#/email/${a.entityId}`}>{a.entityId}</a> : <span className="text-xs text-slate-500">{a.entityId}</span>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Password-based mailbox (e.g. A2 Hosting / cPanel). The password goes to the server API once, is checked, then stored in Vault. */
function ImapConnect({ account }: { account: EmailAccount }) {
  const source = useSource();
  const act = useAction();
  const srv = account.server;
  const [imapHost, setImapHost] = useState(srv?.imapHost ?? "");
  const [smtpHost, setSmtpHost] = useState(srv?.smtpHost ?? "");
  const [username, setUsername] = useState(srv?.username ?? account.address);
  const [password, setPassword] = useState("");
  const [sendPassword, setSendPassword] = useState("");
  if (!source.actions.connectImap) return <p className="mt-2 text-xs text-slate-500">Connecting a mailbox needs the deployed server (not available in the demo).</p>;
  return (
    <div className="mt-2 space-y-3 rounded-lg border border-slate-200 p-3">
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act.run(() => source.actions.connectImap!(account.id, password, { imapHost, smtpHost, username, imapPort: 993, smtpPort: 465 }), (m) => m).then(() => setPassword("")); }}>
        <p className="text-xs text-slate-600">Reading uses IMAP (SSL, port 993) and never marks mail as read, moves or deletes it. Only mail arriving after you connect is processed.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <Field label="Incoming (IMAP) server"><input className={inputCls} value={imapHost} onChange={(e) => setImapHost(e.target.value)} autoComplete="off" /></Field>
          <Field label="Outgoing (SMTP) server"><input className={inputCls} value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} autoComplete="off" /></Field>
          <Field label="Username"><input className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" /></Field>
        </div>
        <Field label="Mailbox password" hint="Checked with the mail server, then stored encrypted. It is never shown again."><input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
        <Button type="submit" kind="ghost" disabled={act.busy || !password}>{account.authorised ? "Check and reconnect (read)" : "Check and connect (read only)"}</Button>
      </form>
      {account.authorised && source.actions.enableImapSend && (
        <form className="space-y-2 border-t border-slate-100 pt-3" onSubmit={(e) => { e.preventDefault(); void act.run(() => source.actions.enableImapSend!(account.id, sendPassword), (m) => m).then(() => setSendPassword("")); }}>
          <p className="text-xs text-slate-600">Send permission is separate. It checks the SMTP login (SSL, port 465) without sending anything. Replies are still only sent after you approve each one, and only once live sending is authorised.</p>
          <Field label="Mailbox password (again)"><input className={inputCls} type="password" value={sendPassword} onChange={(e) => setSendPassword(e.target.value)} autoComplete="new-password" /></Field>
          <Button type="submit" kind="ghost" disabled={act.busy || !sendPassword}>{account.sendEnabled ? "Re-check send permission" : "Grant send permission"}</Button>
        </form>
      )}
      {account.authorised && source.actions.imapFolders && <FolderPicker account={account} />}
      {act.error && <Alert kind="error">{act.error}</Alert>}
      {act.notice && <Alert kind="ok">{act.notice}</Alert>}
    </div>
  );
}

/** Choose extra folders to check, e.g. one a mail rule files enquiries into. */
function FolderPicker({ account }: { account: EmailAccount }) {
  const source = useSource();
  const act = useAction();
  const [folders, setFolders] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState<string[]>(account.server?.watchFolders ?? []);
  const toggle = (f: string) => setChosen((c) => (c.includes(f) ? c.filter((x) => x !== f) : [...c, f]));
  return (
    <div className="space-y-2 border-t border-slate-100 pt-3">
      <p className="text-xs text-slate-600">Folders checked: <b>Inbox{(account.server?.watchFolders ?? []).length ? `, ${account.server!.watchFolders!.join(", ")}` : ""}</b>. Add any folder that a mail rule files enquiries into. Sent, Drafts, Trash and Junk are never checked.</p>
      {folders === null ? (
        <Button kind="ghost" disabled={act.busy} onClick={() => void act.run(async () => { const r = await source.actions.imapFolders!(account.id); setFolders(r.folders); setChosen(r.watching); })}>Choose folders to check</Button>
      ) : (
        <div className="space-y-1">
          {folders.length === 0 && <p className="text-xs text-slate-500">No other folders found.</p>}
          {folders.map((f) => (
            <label key={f} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={chosen.includes(f)} onChange={() => toggle(f)} /> {f.replace(/^INBOX[./]/i, "")}</label>
          ))}
          <Button kind="ghost" disabled={act.busy} onClick={() => void act.run(() => source.actions.setImapFolders!(account.id, chosen), (m) => m).then(() => setFolders(null))}>Save folders</Button>
        </div>
      )}
      {act.error && <Alert kind="error">{act.error}</Alert>}
      {act.notice && <Alert kind="ok">{act.notice}</Alert>}
    </div>
  );
}
