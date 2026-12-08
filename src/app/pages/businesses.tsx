import { useState } from "react";
import type { Business, BusinessProfile, KnowledgeEntry, VatStatus } from "../../core/types.ts";
import { VERTICALS } from "../../core/types.ts";
import type { PricingRule, PricingRuleKind, VatTreatment } from "../../core/quotation.ts";
import { formatGBP } from "../../core/quotation.ts";
import { Alert, Button, Card, Empty, Field, Loading, Tag, fmtDate, inputCls, navigate, useAction, useLoad, useSource } from "../ui.tsx";

export function BusinessesPage({ id }: { id?: string }) {
  const { data } = useLoad((s) => s.repo.listBusinesses());
  if (!data) return <Loading />;
  if (id) {
    const b = data.find((x) => x.id === id);
    return b ? <BusinessDetail key={b.id + b.updatedAt} business={b} /> : <Alert kind="error">Business not found.</Alert>;
  }
  return (
    <div className="space-y-3">
      <Alert kind="info">Only <b>active</b> businesses are processed. Each business starts inactive until you check its details, add verified prices and activate it.</Alert>
      <Card className="!p-0 overflow-hidden">
        {data.map((b) => (
          <button key={b.id} onClick={() => navigate(`#/businesses/${b.id}`)} className="flex w-full items-center gap-2 border-b border-slate-100 px-3 py-3 text-left hover:bg-slate-50">
            <span className="text-sm font-medium text-slate-900">{b.name}</span>
            <Tag>{b.vertical.replace(/_/g, " ")}</Tag>
            <span className="ml-auto">{b.active ? <Tag tone="violet">active</Tag> : <Tag>inactive</Tag>}</span>
          </button>
        ))}
      </Card>
    </div>
  );
}

function activationGaps(b: Business, rules: PricingRule[]): string[] {
  const p = b.profile;
  const gaps: string[] = [];
  if (p.vatStatus === "unknown") gaps.push("VAT status is not set (prices cannot state VAT correctly)");
  if (p.vatStatus === "registered" && !p.vatRateBp) gaps.push("VAT rate is not set");
  if (!p.phone) gaps.push("No phone number");
  if (!p.signature.trim()) gaps.push("No email signature");
  if (!rules.some((r) => r.approved && r.active)) gaps.push("No approved pricing rules — every price will go to you");
  if (["waste_collection", "commercial_waste", "scrap_vehicle"].includes(b.vertical) && p.licences.length === 0) gaps.push("No waste carrier / operator licence recorded (the AI will never state one)");
  return gaps;
}

function BusinessDetail({ business }: { business: Business }) {
  const source = useSource();
  const act = useAction();
  const { data } = useLoad(async (s) => ({ rules: await s.repo.listPricingRules(business.id), knowledge: await s.repo.listKnowledge(business.id), accounts: (await s.repo.listAccounts()).filter((a) => a.businessId === business.id) }), [business.id]);
  const [p, setP] = useState<BusinessProfile>(business.profile);
  const [name, setName] = useState(business.name);
  const [vertical, setVertical] = useState(business.vertical);
  const [markers, setMarkers] = useState(business.identityMarkers.join("\n"));
  const [confirmActivate, setConfirmActivate] = useState(false);
  const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
  const set = <K extends keyof BusinessProfile>(k: K, v: BusinessProfile[K]) => setP({ ...p, [k]: v });
  const text = (k: keyof BusinessProfile, label: string, hint?: string, area = false) => (
    <Field label={label} hint={hint}>
      {area
        ? <textarea className={inputCls} value={(p[k] as string | undefined) ?? ""} onChange={(e) => set(k, e.target.value as never)} />
        : <input className={inputCls} value={(p[k] as string | undefined) ?? ""} onChange={(e) => set(k, e.target.value as never)} />}
    </Field>
  );
  const listField = (k: "servicesOffered" | "servicesNotOffered" | "licences" | "accreditations", label: string, hint?: string) => (
    <Field label={label} hint={hint ?? "One per line"}><textarea className={inputCls} value={p[k].join("\n")} onChange={(e) => set(k, lines(e.target.value))} /></Field>
  );
  const save = (patch: Partial<Business> = {}) => act.run(() => source.repo.saveBusiness({ ...business, name, vertical, profile: p, identityMarkers: lines(markers), ...patch }, source.userId), "Saved. The change is recorded in the audit log.");
  const gaps = data ? activationGaps({ ...business, profile: p }, data.rules) : [];

  return (
    <div className="space-y-4">
      <button className="text-sm text-slate-600 hover:underline" onClick={() => navigate("#/businesses")}>← Businesses</button>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">{business.name}</h1>
        {business.active ? <Tag tone="violet">active</Tag> : <Tag>inactive</Tag>}
      </div>
      {act.error && <Alert kind="error">{act.error}</Alert>}
      {act.notice && <Alert kind="ok">{act.notice}</Alert>}

      <Card title="Activation">
        {gaps.length > 0 && <div className="mb-2"><Alert kind="warn"><b>Before activating:</b><ul className="ml-4 list-disc">{gaps.map((g) => <li key={g}>{g}</li>)}</ul></Alert></div>}
        {business.active ? (
          <Button kind="danger" onClick={() => save({ active: false })}>Deactivate (stop processing this business)</Button>
        ) : (
          <div className="space-y-2">
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirmActivate} onChange={(e) => setConfirmActivate(e.target.checked)} /> I confirm these details are correct and want new emails for this business to be drafted for my approval.</label>
            <Button kind="primary" disabled={!confirmActivate || act.busy} onClick={() => save({ active: true })}>Activate</Button>
          </div>
        )}
        {data && <p className="mt-2 text-xs text-slate-500">Inboxes: {data.accounts.length ? data.accounts.map((a) => `${a.address} (${a.status})`).join(", ") : "none connected"}</p>}
      </Card>

      <Card title="Business profile" actions={<Button kind="primary" disabled={act.busy} onClick={() => save()}>Save profile</Button>}>
        <p className="mb-3 text-xs text-slate-500">The AI only uses what is written here. Leave anything you have not verified blank — it will never be invented.</p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Display name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Type of business"><select className={inputCls} value={vertical} onChange={(e) => setVertical(e.target.value as Business["vertical"])}>{VERTICALS.map((v) => <option key={v} value={v}>{v.replace(/_/g, " ")}</option>)}</select></Field>
          {text("tradingName", "Trading name")}
          {text("registeredName", "Registered company name")}
          {text("companyNumber", "Company number", "Copy from Companies House")}
          {text("registeredOffice", "Registered office address")}
          <Field label="VAT status"><select className={inputCls} value={p.vatStatus} onChange={(e) => set("vatStatus", e.target.value as VatStatus)}><option value="unknown">Not set</option><option value="registered">VAT registered</option><option value="not_registered">Not VAT registered</option></select></Field>
          {p.vatStatus === "registered" && (
            <>
              <Field label="VAT rate %"><input className={inputCls} inputMode="decimal" value={p.vatRateBp ? p.vatRateBp / 100 : ""} onChange={(e) => set("vatRateBp", e.target.value ? Math.round(Number(e.target.value) * 100) : undefined)} /></Field>
              {text("vatNumber", "VAT number")}
            </>
          )}
          {text("email", "Customer email address")}
          {text("phone", "Phone")}
          {text("whatsapp", "WhatsApp")}
          {text("website", "Website")}
          {text("operatingHours", "Opening hours")}
          {text("serviceArea", "Service area")}
          {listField("servicesOffered", "Services offered")}
          {listField("servicesNotOffered", "Services NOT offered")}
          {listField("licences", "Licences & registrations", "e.g. waste carrier registration — one per line, exactly as issued")}
          {listField("accreditations", "Accreditations", "e.g. Gas Safe, NICEIC — one per line")}
          {text("insurance", "Insurance", undefined, true)}
          {text("paymentTerms", "Payment terms", undefined, true)}
          {text("bookingPolicy", "Booking policy", undefined, true)}
          {text("cancellationPolicy", "Cancellation policy", undefined, true)}
          {text("customerServicePolicy", "Customer service policy", undefined, true)}
          {text("escalationRules", "Escalation rules", undefined, true)}
          {text("writingStyle", "Writing style", "e.g. friendly, short, no exclamation marks", true)}
          {text("signature", "Email signature", undefined, true)}
          <Field label="Identity markers" hint="Domains, phone numbers or names that belong ONLY to this business. Replies for other businesses are blocked if they contain these."><textarea className={inputCls} value={markers} onChange={(e) => setMarkers(e.target.value)} /></Field>
        </div>
      </Card>

      {data && <PricingRules business={business} rules={data.rules} />}
      {data && <Knowledge business={business} entries={data.knowledge} />}
    </div>
  );
}

const KINDS: PricingRuleKind[] = ["fixed", "starting_from", "load_band", "per_unit", "hourly", "item_surcharge", "surcharge", "callout", "requires_photos", "requires_site_visit", "requires_assessment", "manual"];

function describeRule(r: PricingRule) {
  if (r.bands) return r.bands.map((b) => `${b.label} ${formatGBP(b.pricePence)}`).join(" · ");
  if (r.hourlyRatePence) return `${formatGBP(r.hourlyRatePence)}/hour${r.minHours ? `, min ${r.minHours}h` : ""}`;
  if (r.amountPence !== undefined) return `${r.kind === "starting_from" ? "from " : ""}${formatGBP(r.amountPence)}${r.unitName ? ` per ${r.unitName}` : ""}`;
  return r.kind.replace(/_/g, " ");
}

function PricingRules({ business, rules }: { business: Business; rules: PricingRule[] }) {
  const source = useSource();
  const act = useAction();
  const [adding, setAdding] = useState(false);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const history = useLoad((s) => (historyFor ? s.repo.pricingRuleHistory(historyFor) : Promise.resolve([])), [historyFor]);
  const [form, setForm] = useState({ label: "", serviceKey: "", kind: "fixed" as PricingRuleKind, amount: "", key: "", unitName: "", hourly: "", minHours: "", bands: "", minimum: "", vat: "inclusive" as VatTreatment, approved: true });
  const pence = (s: string) => (s.trim() ? Math.round(Number(s.replace(/[£,\s]/g, "")) * 100) : undefined);

  const add = () => {
    const bands = form.kind === "load_band" ? form.bands.split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((x) => x.length === 3).map(([code, label, price]) => ({ code, label, pricePence: pence(price)! })) : undefined;
    const rule: PricingRule = {
      id: crypto.randomUUID(), businessId: business.id, serviceKey: form.serviceKey.trim() || "*", label: form.label.trim(), kind: form.kind, version: 1, active: true, approved: form.approved, vatTreatment: form.vat,
      amountPence: pence(form.amount), key: form.key.trim() || undefined, unitName: form.unitName.trim() || undefined, hourlyRatePence: pence(form.hourly), minHours: form.minHours ? Number(form.minHours) : undefined, bands, minimumChargePence: pence(form.minimum),
    };
    return act.run(() => source.repo.savePricingRule(rule, source.userId), "Pricing rule saved.").then(() => setAdding(false));
  };

  return (
    <Card title="Pricing rules" actions={<Button onClick={() => setAdding(!adding)}>{adding ? "Cancel" : "Add rule"}</Button>}>
      <p className="mb-2 text-xs text-slate-500">Prices in replies come only from approved, active rules here. Anything without a rule is sent to you to price.</p>
      {act.error && <Alert kind="error">{act.error}</Alert>}
      {act.notice && <Alert kind="ok">{act.notice}</Alert>}
      {rules.length === 0 && !adding && <Empty>No pricing rules yet.</Empty>}
      <ul className="divide-y divide-slate-100">
        {rules.map((r) => (
          <li key={r.id} className="py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.label}</span>
              <Tag>{r.kind.replace(/_/g, " ")}</Tag>
              <Tag>v{r.version}</Tag>
              {!r.approved && <Tag tone="amber">not approved</Tag>}
              {!r.active && <Tag>inactive</Tag>}
            </div>
            <div className="text-slate-700">{describeRule(r)} <span className="text-xs text-slate-500">· VAT {r.vatTreatment.replace(/_/g, " ")} · service {r.serviceKey}{r.key ? ` · key ${r.key}` : ""}</span></div>
            <div className="mt-1 flex flex-wrap gap-2">
              <Button kind="ghost" onClick={() => act.run(() => source.repo.savePricingRule({ ...r, approved: !r.approved }, source.userId))}>{r.approved ? "Withdraw approval" : "Approve"}</Button>
              <Button kind="ghost" onClick={() => act.run(() => source.repo.savePricingRule({ ...r, active: !r.active }, source.userId))}>{r.active ? "Deactivate" : "Activate"}</Button>
              <Button kind="ghost" onClick={() => setHistoryFor(historyFor === r.id ? null : r.id)}>History</Button>
            </div>
            {historyFor === r.id && (
              <ul className="mt-1 rounded bg-slate-50 p-2 text-xs">
                {history.data?.length ? history.data.map((h) => <li key={h.version}>v{h.version}: {describeRule(h)} {h.approved ? "" : "(not approved)"} {h.active ? "" : "(inactive)"}</li>) : <li>No earlier versions.</li>}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {adding && (
        <div className="mt-3 grid gap-2 rounded-lg bg-slate-50 p-3 md:grid-cols-2">
          <Field label="Label"><input className={inputCls} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></Field>
          <Field label="Type"><select className={inputCls} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as PricingRuleKind })}>{KINDS.map((k) => <option key={k} value={k}>{k.replace(/_/g, " ")}</option>)}</select></Field>
          <Field label="Service key" hint="e.g. household_clearance; leave blank for any service"><input className={inputCls} value={form.serviceKey} onChange={(e) => setForm({ ...form, serviceKey: e.target.value })} /></Field>
          <Field label="VAT"><select className={inputCls} value={form.vat} onChange={(e) => setForm({ ...form, vat: e.target.value as VatTreatment })}><option value="inclusive">Price includes VAT</option><option value="exclusive">Price excludes VAT</option><option value="outside_scope">Outside the scope of VAT</option></select></Field>
          {["fixed", "starting_from", "per_unit", "item_surcharge", "surcharge", "callout"].includes(form.kind) && <Field label="Amount £"><input className={inputCls} inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>}
          {["item_surcharge", "surcharge"].includes(form.kind) && <Field label="Key" hint="e.g. mattress, stairs_per_floor"><input className={inputCls} value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} /></Field>}
          {form.kind === "per_unit" && <Field label="Unit name"><input className={inputCls} value={form.unitName} onChange={(e) => setForm({ ...form, unitName: e.target.value })} /></Field>}
          {form.kind === "hourly" && <><Field label="Hourly rate £"><input className={inputCls} value={form.hourly} onChange={(e) => setForm({ ...form, hourly: e.target.value })} /></Field><Field label="Minimum hours"><input className={inputCls} value={form.minHours} onChange={(e) => setForm({ ...form, minHours: e.target.value })} /></Field></>}
          {form.kind === "load_band" && <><Field label="Bands" hint="One per line: code | label | price, e.g. half | Half load | 180"><textarea className={inputCls} value={form.bands} onChange={(e) => setForm({ ...form, bands: e.target.value })} /></Field><Field label="Minimum charge £"><input className={inputCls} value={form.minimum} onChange={(e) => setForm({ ...form, minimum: e.target.value })} /></Field></>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.approved} onChange={(e) => setForm({ ...form, approved: e.target.checked })} /> I approve this price for use in replies</label>
          <div><Button kind="primary" disabled={!form.label.trim() || act.busy} onClick={add}>Save rule</Button></div>
        </div>
      )}
    </Card>
  );
}

function Knowledge({ business, entries }: { business: Business; entries: KnowledgeEntry[] }) {
  const source = useSource();
  const act = useAction();
  const [draft, setDraft] = useState<{ id?: string; kind: KnowledgeEntry["kind"]; title: string; body: string; approved: boolean } | null>(null);
  const save = () => draft && act.run(() => source.repo.saveKnowledge({ id: draft.id ?? crypto.randomUUID(), businessId: business.id, kind: draft.kind, title: draft.title, body: draft.body, approved: draft.approved, version: 0, updatedAt: "", updatedBy: source.userId }, source.userId), "Saved.").then(() => setDraft(null));
  return (
    <Card title="Knowledge base" actions={<Button onClick={() => setDraft({ kind: "faq", title: "", body: "", approved: true })}>Add entry</Button>}>
      <p className="mb-2 text-xs text-slate-500">FAQs, policies and notes the AI may use for this business only. Unapproved entries are ignored.</p>
      {entries.length === 0 && !draft && <Empty>No entries yet.</Empty>}
      <ul className="divide-y divide-slate-100">
        {entries.map((k) => (
          <li key={k.id} className="py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{k.title}</span><Tag>{k.kind}</Tag><Tag>v{k.version}</Tag>{!k.approved && <Tag tone="amber">not approved</Tag>}<span className="text-xs text-slate-500">{fmtDate(k.updatedAt)}</span></div>
            <p className="whitespace-pre-wrap text-slate-700">{k.body}</p>
            <Button kind="ghost" onClick={() => setDraft({ id: k.id, kind: k.kind, title: k.title, body: k.body, approved: k.approved })}>Edit</Button>
          </li>
        ))}
      </ul>
      {draft && (
        <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
          <Field label="Type"><select className={inputCls} value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as KnowledgeEntry["kind"] })}>{["faq", "policy", "service", "template", "note"].map((k) => <option key={k}>{k}</option>)}</select></Field>
          <Field label="Title"><input className={inputCls} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
          <Field label="Content"><textarea className={`${inputCls} min-h-28`} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.approved} onChange={(e) => setDraft({ ...draft, approved: e.target.checked })} /> Approved for use</label>
          <div className="flex gap-2"><Button kind="primary" disabled={!draft.title.trim() || act.busy} onClick={save}>Save</Button><Button kind="ghost" onClick={() => setDraft(null)}>Cancel</Button></div>
        </div>
      )}
    </Card>
  );
}
