import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createDemoSource, createSupabaseSource, supabaseClient, type DataSource } from "./data.ts";
import { Alert, Button, Field, RefreshContext, SourceContext, inputCls, useLoad } from "./ui.tsx";
import { Inbox, Overview } from "./pages/inbox.tsx";
import { EmailPage } from "./pages/email.tsx";
import { BusinessesPage } from "./pages/businesses.tsx";
import { AnalyticsPage, AuditPage, FollowUpsPage, SettingsPage } from "./pages/misc.tsx";
import { WaConversationPage, WaInbox, WaSettingsPage } from "./pages/whatsapp.tsx";

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => { setHash(location.hash || "#/"); window.scrollTo(0, 0); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

const NAV = [
  { href: "#/", label: "Overview", match: (h: string) => h === "#/" || h === "" },
  { href: "#/inbox", label: "Inbox", match: (h: string) => h.startsWith("#/inbox") || h.startsWith("#/email") },
  { href: "#/whatsapp", label: "WhatsApp", match: (h: string) => h.startsWith("#/whatsapp") },
  { href: "#/businesses", label: "Businesses", match: (h: string) => h.startsWith("#/businesses") },
  { href: "#/follow-ups", label: "Follow-ups", match: (h: string) => h.startsWith("#/follow-ups") },
  { href: "#/analytics", label: "Analytics", match: (h: string) => h.startsWith("#/analytics") },
  { href: "#/settings", label: "Settings", match: (h: string) => h.startsWith("#/settings") },
  { href: "#/audit", label: "Audit log", match: (h: string) => h.startsWith("#/audit") },
];

function Route({ hash }: { hash: string }) {
  const path = hash.replace(/^#/, "").split("?")[0];
  const [, a, b] = path.split("/");
  switch (a) {
    case "": case undefined: return <Overview />;
    case "inbox": return <Inbox />;
    case "email": return <EmailPage id={b} />;
    case "whatsapp": return b === "settings" ? <WaSettingsPage /> : b === "c" ? <WaConversationPage id={path.split("/")[3]} /> : <WaInbox />;
    case "businesses": return <BusinessesPage id={b} />;
    case "follow-ups": return <FollowUpsPage />;
    case "analytics": return <AnalyticsPage />;
    case "settings": return <SettingsPage />;
    case "audit": return <AuditPage />;
    default: return <Alert kind="error">Page not found.</Alert>;
  }
}

function Shell({ source }: { source: DataSource }) {
  const hash = useHash();
  const { data } = useLoad(async (s) => ({ settings: await s.repo.getSettings(), pending: (await s.repo.listEmails({ states: ["awaiting_approval", "owner_input_required", "sending_failed"] })).length, waPending: (await s.wa.repo.listTurns({ states: ["awaiting_approval", "failed", "human_takeover"] })).length }));
  const live = data?.settings.sendingMode === "live";
  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-3 py-2">
          <img src="/icon.svg" alt="" className="h-7 w-7" />
          <span className="font-semibold">Mailroom</span>
          <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-medium ${live ? "bg-emerald-600 text-white" : "bg-violet-100 text-violet-800"}`}>{live ? "LIVE sending" : "Sandbox"}</span>
          {source.mode === "demo" && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">Demo · offline AI</span>}
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-2 pb-2" aria-label="Main">
          {NAV.map((n) => (
            <a key={n.href} href={n.href} aria-current={n.match(hash) ? "page" : undefined} className={`shrink-0 rounded-lg px-3 py-1.5 text-sm ${n.match(hash) ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"}`}>
              {n.label}{n.label === "Inbox" && data?.pending ? <span className="ml-1 rounded-full bg-blue-600 px-1.5 text-xs text-white">{data.pending}</span> : null}
              {n.label === "WhatsApp" && data?.waPending ? <span className="ml-1 rounded-full bg-emerald-600 px-1.5 text-xs text-white">{data.waPending}</span> : null}
            </a>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-3 py-4 pb-16"><Route hash={hash} /></main>
    </div>
  );
}

let seeding: Promise<void> | null = null;
const seedOnce = (s: DataSource) => (seeding ??= s.seed!());

function Provider({ source, children }: { source: DataSource; children: ReactNode }) {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  const refresh = useMemo(() => ({ tick, bump }), [tick, bump]);
  // Demo: load the sample inbox once, then refresh every view.
  useEffect(() => {
    if (source.seed) seedOnce(source).then(bump, () => {});
  }, [source, bump]);
  return <SourceContext.Provider value={source}><RefreshContext.Provider value={refresh}>{children}</RefreshContext.Provider></SourceContext.Provider>;
}

function SignIn({ db }: { db: SupabaseClient }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sent" | "error">("idle");
  const [error, setError] = useState("");
  return (
    <div className="mx-auto mt-16 max-w-sm space-y-4 p-4">
      <div className="flex items-center gap-2"><img src="/icon.svg" alt="" className="h-8 w-8" /><h1 className="text-xl font-semibold">Mailroom</h1></div>
      <p className="text-sm text-slate-600">Sign in with the email address your administrator invited. We'll email you a one-time sign-in link.</p>
      <form className="space-y-3" onSubmit={async (e) => {
        e.preventDefault();
        const { error } = await db.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin } });
        if (error) { setError(error.message); setState("error"); } else setState("sent");
      }}>
        <Field label="Email"><input type="email" required className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></Field>
        <Button type="submit" kind="primary">Email me a sign-in link</Button>
      </form>
      {state === "sent" && <Alert kind="ok">Check your inbox for the sign-in link.</Alert>}
      {state === "error" && <Alert kind="error">{error}</Alert>}
    </div>
  );
}

export function App() {
  const db = useMemo(() => supabaseClient(), []);
  const [source, setSource] = useState<DataSource | null>(() => (db ? null : createDemoSource()));
  const [needsSignIn, setNeedsSignIn] = useState(false);

  useEffect(() => {
    if (!db) return;
    const apply = (userId: string | undefined) => {
      if (userId) { setSource(createSupabaseSource(db, userId)); setNeedsSignIn(false); } else { setSource(null); setNeedsSignIn(true); }
    };
    db.auth.getSession().then(({ data }) => apply(data.session?.user.id));
    const { data: sub } = db.auth.onAuthStateChange((_e, session) => apply(session?.user.id));
    return () => sub.subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  if (db && needsSignIn) return <SignIn db={db} />;
  if (!source) return <p className="p-6 text-sm text-slate-500">Loading…</p>;
  return <Provider source={source}><Shell source={source} /></Provider>;
}
