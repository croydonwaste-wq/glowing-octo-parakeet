import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { DataSource } from "./data.ts";
import type { EmailState, Priority, ReviewCategory } from "../core/types.ts";

export const SourceContext = createContext<DataSource | null>(null);
export const RefreshContext = createContext<{ tick: number; bump: () => void }>({ tick: 0, bump: () => {} });

export function useSource(): DataSource {
  const s = useContext(SourceContext);
  if (!s) throw new Error("No data source");
  return s;
}

/** Loads async data and reloads whenever any action bumps the refresh tick. */
export function useLoad<T>(fn: (s: DataSource) => Promise<T>, deps: unknown[] = []): { data: T | null; error: string | null; loading: boolean } {
  const source = useSource();
  const { tick } = useContext(RefreshContext);
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fn(source).then(
      (data) => live && setState({ data, error: null, loading: false }),
      (e) => live && setState({ data: null, error: e instanceof Error ? e.message : String(e), loading: false }),
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, tick, ...deps]);
  return state;
}

/** Wraps a workflow action: shows a busy state, surfaces refusals verbatim, refreshes on success. */
export function useAction() {
  const { bump } = useContext(RefreshContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>, success?: string | ((r: T) => string)): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await fn();
      if (success) setNotice(typeof success === "function" ? success(r) : success);
      bump();
      return r;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      bump();
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [bump]);
  return { run, busy, error, notice, setError, setNotice };
}

export function Card({ title, children, actions, className = "" }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold text-slate-800">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

const PRIORITY_STYLE: Record<Priority, string> = {
  critical: "bg-red-600 text-white",
  high: "bg-orange-100 text-orange-800",
  normal: "bg-slate-100 text-slate-700",
  low: "bg-slate-50 text-slate-500",
};
export const PriorityBadge = ({ p }: { p: Priority }) => <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${PRIORITY_STYLE[p]}`}>{p}</span>;

const STATE_STYLE: Partial<Record<EmailState, string>> = {
  awaiting_approval: "bg-blue-100 text-blue-800",
  owner_input_required: "bg-amber-100 text-amber-800",
  approved: "bg-emerald-100 text-emerald-800",
  sent: "bg-emerald-600 text-white",
  sent_sandbox: "bg-violet-100 text-violet-800",
  sending_failed: "bg-red-100 text-red-800",
  rejected: "bg-slate-200 text-slate-700",
};
export const StateBadge = ({ s }: { s: EmailState }) => <span className={`rounded px-1.5 py-0.5 text-xs ${STATE_STYLE[s] ?? "bg-slate-100 text-slate-600"}`}>{s.replace(/_/g, " ")}</span>;

const REVIEW_STYLE: Record<ReviewCategory, string> = {
  ready_for_approval: "bg-emerald-100 text-emerald-800",
  minor_clarification: "bg-sky-100 text-sky-800",
  owner_input_required: "bg-amber-100 text-amber-800",
  high_risk: "bg-red-100 text-red-800",
  insufficient_information: "bg-slate-200 text-slate-700",
};
export const ReviewBadge = ({ r }: { r: ReviewCategory }) => <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${REVIEW_STYLE[r]}`}>{r.replace(/_/g, " ")}</span>;

export const Tag = ({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "red" | "amber" | "violet" }) => {
  const t = { slate: "bg-slate-100 text-slate-700", red: "bg-red-50 text-red-700 ring-1 ring-red-200", amber: "bg-amber-50 text-amber-800 ring-1 ring-amber-200", violet: "bg-violet-50 text-violet-700" }[tone];
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs ${t}`}>{children}</span>;
};

export function Button({ children, onClick, kind = "secondary", disabled, type = "button", title }: { children: ReactNode; onClick?: () => void; kind?: "primary" | "secondary" | "danger" | "ghost"; disabled?: boolean; type?: "button" | "submit"; title?: string }) {
  const k = {
    primary: "bg-slate-900 text-white hover:bg-slate-800",
    secondary: "bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50",
    danger: "bg-white text-red-700 ring-1 ring-red-300 hover:bg-red-50",
    ghost: "text-slate-600 hover:bg-slate-100",
  }[kind];
  return (
    <button type={type} title={title} onClick={onClick} disabled={disabled} className={`min-h-10 rounded-lg px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${k}`}>
      {children}
    </button>
  );
}

export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
  <label className="block text-sm">
    <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
    {children}
    {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
  </label>
);

export const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none";

export function Alert({ kind, children }: { kind: "error" | "ok" | "warn" | "info"; children: ReactNode }) {
  const k = { error: "border-red-300 bg-red-50 text-red-800", ok: "border-emerald-300 bg-emerald-50 text-emerald-800", warn: "border-amber-300 bg-amber-50 text-amber-900", info: "border-sky-200 bg-sky-50 text-sky-900" }[kind];
  return <div role={kind === "error" ? "alert" : "status"} className={`rounded-lg border px-3 py-2 text-sm ${k}`}>{children}</div>;
}

export const Loading = () => <p className="p-4 text-sm text-slate-500">Loading…</p>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="p-4 text-center text-sm text-slate-500">{children}</p>;

export const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
export const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};

export function navigate(hash: string) {
  location.hash = hash;
}
