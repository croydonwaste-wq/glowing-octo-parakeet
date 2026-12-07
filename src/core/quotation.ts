import type { Business, Id, Pence } from "./types.ts";

/**
 * Deterministic quotation rules engine.
 *
 * The AI model never produces a price. It only extracts *inputs* (load size, items, hours…),
 * and this engine turns owner-approved pricing rules into a quotation. If an input has no
 * approved rule, the result says so and the owner is asked — nothing is guessed.
 */

export type PricingRuleKind =
  | "fixed" // exact approved price
  | "starting_from" // "from £X" — must be confirmed before it becomes a firm price
  | "load_band" // e.g. waste: min load / quarter / half / three-quarter / full
  | "per_unit" // e.g. per bag, per wheelie bin lift, per window
  | "hourly" // labour rate with a minimum
  | "item_surcharge" // e.g. mattress, sofa, fridge
  | "surcharge" // access/conditions, e.g. stairs per floor, no parking
  | "callout" // fixed call-out / diagnostic fee
  | "requires_photos"
  | "requires_site_visit"
  | "requires_assessment"
  | "manual"; // always ask the owner

export type VatTreatment = "inclusive" | "exclusive" | "outside_scope";

export interface PricingRule {
  id: Id;
  businessId: Id;
  serviceKey: string; // e.g. "household_clearance", "boiler_service", "*" for any service
  label: string;
  kind: PricingRuleKind;
  version: number;
  active: boolean;
  /** Only owner-approved rules are ever used. */
  approved: boolean;
  vatTreatment: VatTreatment;
  amountPence?: Pence;
  bands?: { code: string; label: string; pricePence: Pence }[];
  unitName?: string;
  minUnits?: number;
  hourlyRatePence?: Pence;
  minHours?: number;
  /** item_surcharge / surcharge key, e.g. "mattress", "stairs_per_floor". */
  key?: string;
  minimumChargePence?: Pence;
  /** Internal note — never shown to customers. */
  internalNote?: string;
}

export interface QuoteRequest {
  serviceKey: string | null;
  loadBand?: string | null;
  units?: number | null;
  hours?: number | null;
  items?: { key: string; qty: number }[];
  surcharges?: { key: string; qty: number }[];
  photosProvided?: boolean;
  /** If the thread already contains an agreed price, it wins and is never recalculated. */
  previouslyAgreed?: { totalPence: Pence; reference: string } | null;
}

export type QuoteStatus =
  | "calculated"
  | "starting_price"
  | "estimate"
  | "previously_agreed"
  | "needs_information"
  | "needs_photos"
  | "needs_site_visit"
  | "needs_assessment"
  | "needs_owner_input"
  | "no_rule";

export interface QuoteLine {
  label: string;
  ruleId: Id | null;
  ruleVersion: number | null;
  qty: number;
  unitPence: Pence;
  netPence: Pence;
  vatPence: Pence;
  grossPence: Pence;
}

export interface Quote {
  businessId: Id;
  serviceKey: string | null;
  status: QuoteStatus;
  lines: QuoteLine[];
  netPence: Pence;
  vatPence: Pence;
  /** null whenever the engine cannot stand behind a number. */
  totalPence: Pence | null;
  vatNote: string;
  assumptions: string[];
  missing: string[];
  unpricedItems: string[];
  rulesUsed: { id: Id; version: number }[];
  confidence: "verified" | "estimate" | "unverified";
}

export class CrossBusinessPricingError extends Error {}

export function formatGBP(pence: Pence): string {
  const sign = pence < 0 ? "-" : "";
  const abs = Math.abs(pence);
  const pounds = Math.floor(abs / 100);
  const p = abs % 100;
  return `${sign}£${pounds.toLocaleString("en-GB")}${p ? "." + String(p).padStart(2, "0") : ""}`;
}

function vatSplit(amount: Pence, treatment: VatTreatment, business: Business): { net: Pence; vat: Pence; gross: Pence } {
  const status = business.profile.vatStatus;
  if (status !== "registered" || treatment === "outside_scope") return { net: amount, vat: 0, gross: amount };
  const bp = business.profile.vatRateBp ?? 0;
  if (treatment === "inclusive") {
    const vat = Math.round((amount * bp) / (10000 + bp));
    return { net: amount - vat, vat, gross: amount };
  }
  const vat = Math.round((amount * bp) / 10000);
  return { net: amount, vat, gross: amount + vat };
}

export function calculateQuote(business: Business, rules: PricingRule[], req: QuoteRequest): Quote {
  for (const r of rules) {
    if (r.businessId !== business.id)
      throw new CrossBusinessPricingError(`Pricing rule ${r.id} belongs to another business`);
  }
  const usable = rules.filter((r) => r.active && r.approved);
  const q: Quote = {
    businessId: business.id,
    serviceKey: req.serviceKey,
    status: "calculated",
    lines: [],
    netPence: 0,
    vatPence: 0,
    totalPence: null,
    vatNote: "",
    assumptions: [],
    missing: [],
    unpricedItems: [],
    rulesUsed: [],
    confidence: "unverified",
  };

  if (req.previouslyAgreed) {
    q.status = "previously_agreed";
    q.totalPence = req.previouslyAgreed.totalPence;
    q.assumptions.push(`Price previously agreed in correspondence (${req.previouslyAgreed.reference}); not recalculated.`);
    q.confidence = "verified";
    q.vatNote = "As previously agreed";
    return q;
  }

  if (!req.serviceKey) {
    q.status = "needs_information";
    q.missing.push("Which service the customer needs");
    return q;
  }

  const forService = (kind: PricingRuleKind) =>
    usable.filter((r) => r.kind === kind && (r.serviceKey === req.serviceKey || r.serviceKey === "*"));
  const exact = (kind: PricingRuleKind) => usable.filter((r) => r.kind === kind && r.serviceKey === req.serviceKey);

  // Gatekeeping rules first — they stop a price being produced at all.
  if (exact("manual").length) return { ...q, status: "needs_owner_input", missing: ["Owner to price this service manually"] };
  if (exact("requires_site_visit").length) return { ...q, status: "needs_site_visit", missing: ["Site visit before quoting"] };
  if (exact("requires_assessment").length)
    return { ...q, status: "needs_assessment", missing: ["Technical assessment before quoting"] };
  if (exact("requires_photos").length && !req.photosProvided)
    return { ...q, status: "needs_photos", missing: ["Photographs of the job"] };

  const base =
    exact("fixed")[0] ?? exact("load_band")[0] ?? exact("per_unit")[0] ?? exact("hourly")[0] ?? exact("starting_from")[0];
  if (!base) {
    q.status = "no_rule";
    q.missing.push(`No approved pricing rule for "${req.serviceKey}" — owner input required`);
    return q;
  }

  const addLine = (rule: PricingRule, label: string, qty: number, unit: Pence) => {
    const amount = Math.round(unit * qty);
    const s = vatSplit(amount, rule.vatTreatment, business);
    q.lines.push({ label, ruleId: rule.id, ruleVersion: rule.version, qty, unitPence: unit, netPence: s.net, vatPence: s.vat, grossPence: s.gross });
    if (!q.rulesUsed.some((u) => u.id === rule.id)) q.rulesUsed.push({ id: rule.id, version: rule.version });
  };

  let isStarting = false;
  let isEstimate = false;
  switch (base.kind) {
    case "fixed":
      addLine(base, base.label, 1, base.amountPence ?? 0);
      break;
    case "starting_from":
      addLine(base, `${base.label} (starting price)`, 1, base.amountPence ?? 0);
      isStarting = true;
      break;
    case "load_band": {
      if (!req.loadBand) {
        q.status = "needs_information";
        q.missing.push("Approximate quantity / load size (photos help)");
        return q;
      }
      const band = base.bands?.find((b) => b.code === req.loadBand);
      if (!band) {
        q.status = "needs_owner_input";
        q.missing.push(`No approved price for load size "${req.loadBand}"`);
        return q;
      }
      addLine(base, `${base.label} — ${band.label}`, 1, band.pricePence);
      if (!req.photosProvided) {
        isEstimate = true;
        q.assumptions.push("Load size estimated from the customer's description, not photographs.");
      }
      break;
    }
    case "per_unit": {
      if (!req.units || req.units <= 0) {
        q.status = "needs_information";
        q.missing.push(`Number of ${base.unitName ?? "units"}`);
        return q;
      }
      const units = Math.max(req.units, base.minUnits ?? 0);
      if (units !== req.units) q.assumptions.push(`Minimum of ${base.minUnits} ${base.unitName ?? "units"} applies.`);
      addLine(base, `${base.label} (${units} × ${base.unitName ?? "unit"})`, units, base.amountPence ?? 0);
      break;
    }
    case "hourly": {
      const min = base.minHours ?? 1;
      let hours = req.hours ?? null;
      if (hours == null) {
        hours = min;
        isEstimate = true;
        q.assumptions.push(`Duration unknown — priced at the ${min}-hour minimum; further time charged at the approved rate.`);
      }
      hours = Math.max(hours, min);
      addLine(base, `${base.label} (${hours} h)`, hours, base.hourlyRatePence ?? 0);
      break;
    }
  }

  for (const c of forService("callout")) addLine(c, c.label, 1, c.amountPence ?? 0);

  const priceKeyed = (kind: "item_surcharge" | "surcharge", wanted: { key: string; qty: number }[] | undefined) => {
    for (const w of wanted ?? []) {
      if (w.qty <= 0) continue;
      const rule = forService(kind).find((r) => r.key === w.key);
      if (!rule) {
        q.unpricedItems.push(`${w.key}${w.qty > 1 ? ` × ${w.qty}` : ""}`);
        continue;
      }
      addLine(rule, `${rule.label}${w.qty > 1 ? ` × ${w.qty}` : ""}`, w.qty, rule.amountPence ?? 0);
    }
  };
  priceKeyed("item_surcharge", req.items);
  priceKeyed("surcharge", req.surcharges);

  // Minimum charge (applied to gross so the customer-facing figure never dips below it).
  const gross = q.lines.reduce((s, l) => s + l.grossPence, 0);
  if (base.minimumChargePence && gross < base.minimumChargePence) {
    const shortfallGross = base.minimumChargePence - gross;
    // The minimum is a gross figure, so split the shortfall as VAT-inclusive.
    const s = vatSplit(shortfallGross, base.vatTreatment === "outside_scope" ? "outside_scope" : "inclusive", business);
    q.lines.push({ label: "Minimum charge adjustment", ruleId: base.id, ruleVersion: base.version, qty: 1, unitPence: s.gross, netPence: s.net, vatPence: s.vat, grossPence: s.gross });
    q.assumptions.push(`Minimum charge of ${formatGBP(base.minimumChargePence)} applies.`);
  }

  q.netPence = q.lines.reduce((s, l) => s + l.netPence, 0);
  q.vatPence = q.lines.reduce((s, l) => s + l.vatPence, 0);
  const totalGross = q.lines.reduce((s, l) => s + l.grossPence, 0);

  switch (business.profile.vatStatus) {
    case "registered":
      q.vatNote = q.vatPence > 0 ? `Includes VAT of ${formatGBP(q.vatPence)}` : "No VAT applicable";
      break;
    case "not_registered":
      q.vatNote = "Business not VAT registered — no VAT charged";
      break;
    default:
      q.vatNote = "VAT status not confirmed by the owner";
  }

  if (q.unpricedItems.length) {
    q.status = "needs_owner_input";
    q.missing.push(`No approved price for: ${q.unpricedItems.join(", ")}`);
    q.totalPence = null;
    return q;
  }
  if (business.profile.vatStatus === "unknown") {
    q.status = "needs_owner_input";
    q.missing.push("Confirm the business's VAT status before quoting");
    q.totalPence = null;
    return q;
  }
  q.totalPence = totalGross;
  q.status = isStarting ? "starting_price" : isEstimate ? "estimate" : "calculated";
  q.confidence = q.status === "calculated" ? "verified" : "estimate";
  return q;
}

/** All money figures a customer could legitimately see for this quote. Used to catch invented prices in drafts. */
export function allowedAmounts(quote: Quote | null, extra: Pence[] = []): Set<Pence> {
  const s = new Set<Pence>(extra);
  if (!quote) return s;
  if (quote.totalPence != null) s.add(quote.totalPence);
  if (quote.vatPence) s.add(quote.vatPence);
  for (const l of quote.lines) {
    s.add(l.grossPence);
    s.add(l.unitPence);
  }
  return s;
}
