import type { Category, Priority } from "./types.ts";

/**
 * Deterministic safety, risk and loop rules. These run on every inbound email regardless of
 * what the AI says, and they can only ever *raise* priority or *add* risk — never lower them.
 */

interface Pattern {
  id: string;
  re: RegExp;
  priority?: Priority;
  categories?: Category[];
  risk?: string;
  guidanceKey?: keyof typeof SAFETY_GUIDANCE;
}

const PATTERNS: Pattern[] = [
  { id: "gas_leak", re: /\b(smell(s|ing)? (of )?gas|gas (smell|leak)|leaking gas)\b/i, priority: "critical", categories: ["emergency"], risk: "suspected_gas_leak", guidanceKey: "gas" },
  { id: "carbon_monoxide", re: /\b(carbon monoxide|co alarm|co detector|co2? alarm (is )?(going off|beeping|sounding))\b/i, priority: "critical", categories: ["emergency"], risk: "carbon_monoxide_concern", guidanceKey: "carbon_monoxide" },
  { id: "electrical_danger", re: /\b(sparks?|sparking|burning smell|smoke) (from|coming from|out of)? ?(the |a |my )?(socket|plug|switch|fuse ?box|consumer unit|light|wiring)|\b(electric(al)? shock|got a shock|exposed (live )?wires?|socket (is )?(melting|melted|scorched))\b/i, priority: "critical", categories: ["emergency"], risk: "dangerous_electrical_fault", guidanceKey: "electrical" },
  { id: "serious_leak", re: /\b(burst pipe|water (pouring|coming) through (the )?ceiling|flood(ing|ed)|major leak|water everywhere|ceiling (is )?(collapsing|bulging))\b/i, priority: "critical", categories: ["emergency"], risk: "serious_water_leak", guidanceKey: "water" },
  { id: "stranded_vehicle", re: /\b(stranded|broken down|breakdown) (on|at) (the )?(motorway|hard shoulder|dual carriageway|m\d+|a\d+)\b|\bhard shoulder\b/i, priority: "critical", categories: ["emergency"], risk: "stranded_motorist", guidanceKey: "roadside" },
  { id: "no_heating", re: /\b(no heating|no hot water|boiler (has )?(broken|stopped|not working|won'?t (fire|start))|fault code|error code)\b/i, priority: "high" },
  { id: "same_day", re: /\b(today|this afternoon|this morning|tonight|asap|as soon as possible|urgent(ly)?|same[- ]day|emergency)\b/i, priority: "high" },
  { id: "power_out", re: /\b(no power|power (is )?(off|out)|keeps tripping|trip switch|rcd (keeps )?trip)/i, priority: "high" },
  { id: "complaint", re: /\b(complain(t|ing)?|unhappy|disappointed|unacceptable|poor service|not happy|terrible service|rude)\b/i, categories: ["complaint"], risk: "complaint" },
  { id: "refund", re: /\b(refund|money back|reimburse(ment)?|chargeback)\b/i, risk: "refund_request" },
  { id: "compensation", re: /\b(compensat(e|ion)|pay for the damage|cover the cost of (the )?damage)\b/i, risk: "compensation_request" },
  { id: "damage", re: /\b(you|your (driver|team|engineer|staff|operative)s?) (have |has )?(damaged|broke|scratched|smashed|cracked)\b|\bdamage(d)? (to )?(my|our|the) (property|wall|floor|car|door|garden|fence|carpet)\b/i, risk: "property_damage_allegation" },
  { id: "legal", re: /\b(solicitor|legal action|court|small claims|letter before (action|claim)|lawyer|sue|tribunal|pre-action)\b/i, categories: ["legal"], risk: "legal_correspondence", priority: "high" },
  { id: "regulatory", re: /\b(environment agency|trading standards|hmrc|ico\b|information commissioner|council enforcement|fly[- ]?tipping (notice|investigation)|fixed penalty|duty of care (notice|investigation))\b/i, categories: ["regulatory"], risk: "regulatory_correspondence", priority: "high" },
  { id: "dsar", re: /\b(subject access request|dsar|gdpr request|delete (all )?my (data|details|information)|right to (be forgotten|erasure)|what (personal )?data (do )?you hold)\b/i, categories: ["data_protection_request"], risk: "data_protection_request", priority: "high" },
  { id: "bank_change", re: /\b((new|change[ds]?|updated?) (our |my )?(bank|account|payment) (details|account|information)|pay(ment)? (in)?to (this|our|the) new account|sort code)\b/i, categories: ["payment_details_change"], risk: "payment_details_change_request", priority: "high" },
  { id: "insurance", re: /\b(insurance claim|insurer|loss adjuster|claim number|policy number)\b/i, categories: ["insurance"], risk: "insurance_matter" },
  { id: "debt", re: /\b(debt (recovery|collect(ion|or))|final demand|county court judgment|ccj)\b/i, risk: "debt_recovery" },
  { id: "opt_out", re: /\b(stop (emailing|contacting) me|unsubscribe me|do not contact|remove me from (your|the) (list|mailing))\b/i, risk: "do_not_contact" },
];

/**
 * Verified public safety guidance (UK). Shown to the owner for inclusion; never presented as
 * the business monitoring the emergency. Owner should re-verify periodically.
 * Sources: National Gas Emergency Service (0800 111 999), Energy Networks Association power cut line (105), 999.
 */
export const SAFETY_GUIDANCE = {
  gas: "If you can smell gas, please call the National Gas Emergency Service on 0800 111 999 straight away (free, 24 hours). Open doors and windows, don't use light switches or naked flames, and turn the gas off at the meter if it is safe to do so.",
  carbon_monoxide: "If you think there may be carbon monoxide, please get everyone into fresh air immediately, turn off gas appliances if safe to do so, and call the National Gas Emergency Service on 0800 111 999. If anyone feels unwell, contact NHS 111 or call 999 in an emergency.",
  electrical: "Please don't touch the affected socket, switch or wiring. If it is safe to do so, switch off the power at the consumer unit. If there is fire, smoke or anyone has had a shock, call 999. For a power cut affecting the street, call 105.",
  water: "If it is safe to do so, please turn off the water at the internal stopcock (often under the kitchen sink) and switch off electrics near the leak.",
  roadside: "If you are on a motorway or fast road, please leave the vehicle by the nearside door if safe, wait behind the barrier away from traffic, and call 999 if you are in danger.",
} as const;

export interface SafetyAssessment {
  minPriority: Priority;
  categories: Category[];
  riskFlags: string[];
  matched: string[];
  guidance: string[];
}

const RANK: Record<Priority, number> = { low: 0, normal: 1, high: 2, critical: 3 };
export const maxPriority = (a: Priority, b: Priority): Priority => (RANK[a] >= RANK[b] ? a : b);

export function assessSafety(subject: string, body: string): SafetyAssessment {
  const text = `${subject}\n${body}`;
  const out: SafetyAssessment = { minPriority: "low", categories: [], riskFlags: [], matched: [], guidance: [] };
  for (const p of PATTERNS) {
    if (!p.re.test(text)) continue;
    out.matched.push(p.id);
    if (p.priority) out.minPriority = maxPriority(out.minPriority, p.priority);
    for (const c of p.categories ?? []) if (!out.categories.includes(c)) out.categories.push(c);
    if (p.risk && !out.riskFlags.includes(p.risk)) out.riskFlags.push(p.risk);
    if (p.guidanceKey && !out.guidance.includes(SAFETY_GUIDANCE[p.guidanceKey])) out.guidance.push(SAFETY_GUIDANCE[p.guidanceKey]);
  }
  // Serious complaints (complaint + legal/damage/refund) are critical for owner attention.
  if (out.riskFlags.includes("complaint") && out.riskFlags.some((r) => ["legal_correspondence", "property_damage_allegation", "compensation_request"].includes(r)))
    out.minPriority = maxPriority(out.minPriority, "critical");
  return out;
}

/** Risk flags that always force the high-risk review category. */
export const HIGH_RISK_FLAGS = new Set([
  "suspected_gas_leak",
  "carbon_monoxide_concern",
  "dangerous_electrical_fault",
  "stranded_motorist",
  "complaint",
  "refund_request",
  "compensation_request",
  "property_damage_allegation",
  "legal_correspondence",
  "regulatory_correspondence",
  "data_protection_request",
  "payment_details_change_request",
  "insurance_matter",
  "debt_recovery",
  "possible_prompt_injection",
  "suspicious_attachment",
  "possible_fraud",
]);

/** Phrases a draft must never contain unless the owner typed them. */
const FORBIDDEN_IN_AI_DRAFT: { re: RegExp; reason: string }[] = [
  { re: /\b(we (accept|admit) (full )?(liability|responsibility)|(it|this) was (entirely )?our fault|we are liable)\b/i, reason: "Admits liability" },
  { re: /\b(we (will|have|can) (issue|process|arrange|give) (you )?(a |the )?(full |partial )?refund|refund (has been|will be) (issued|processed))\b/i, reason: "Authorises a refund" },
  { re: /\b(we (will|can) (pay|offer) (you )?(compensation|for the damage)|compensation of)\b/i, reason: "Agrees compensation" },
  { re: /\b(our (new )?bank details (are|have changed)|sort code[: ]+\d{2}-?\d{2}-?\d{2}|account (number|no\.?)[: ]+\d{6,8})\b/i, reason: "Contains or changes bank details" },
  { re: /\b(guarantee(d)? (that )?(we|the price|arrival|to arrive)|we guarantee)\b/i, reason: "Makes a guarantee" },
  { re: /\b(as an ai|language model|i am an ai|ai assistant|this (email|reply) was (generated|written) by)\b/i, reason: "Mentions AI drafting" },
  { re: /\b(reset (the )?boiler (pcb|board)|remove (the )?(boiler )?(case|cover) and|bypass (the )?(rcd|fuse|trip)|swap (the )?fuse wire)\b/i, reason: "Unsafe DIY technical instruction" },
];

export function forbiddenContent(body: string): string[] {
  return FORBIDDEN_IN_AI_DRAFT.filter((f) => f.re.test(body)).map((f) => f.reason);
}
