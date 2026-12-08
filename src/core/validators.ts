import type { Business, Pence } from "./types.ts";
import { forbiddenContent } from "./safety.ts";

/** Find identifying details of *other* businesses in a draft (phones, emails, domains, names, reg numbers). */
export function crossBusinessLeaks(text: string, self: Business, all: Business[]): string[] {
  const leaks: string[] = [];
  const hay = text.toLowerCase();
  const digits = text.replace(/\D/g, "");
  const ownMarkers = new Set(markersOf(self).map((m) => m.toLowerCase()));
  for (const other of all) {
    if (other.id === self.id) continue;
    for (const m of markersOf(other)) {
      const lower = m.toLowerCase();
      if (ownMarkers.has(lower)) continue; // shared marker (e.g. same group phone) is not a leak
      // A name inside this business's own details (e.g. its registered company name contains another trading name) is not a leak.
      if ([...ownMarkers].some((own) => own.includes(lower))) continue;
      const isNumeric = /^[\d\s+()-]+$/.test(m);
      if (isNumeric) {
        const d = m.replace(/\D/g, "").replace(/^44/, "0");
        if (d.length >= 7 && digits.includes(d)) leaks.push(`${other.name}: ${m}`);
      } else if (lower.length >= 5 && hay.includes(lower)) {
        leaks.push(`${other.name}: ${m}`);
      }
    }
  }
  return [...new Set(leaks)];
}

function markersOf(b: Business): string[] {
  const p = b.profile;
  const out = [b.name, p.tradingName, p.registeredName, p.email, p.phone, p.whatsapp, p.website, p.companyNumber, p.vatNumber, ...b.identityMarkers];
  if (p.website) out.push(p.website.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""));
  if (p.email) out.push(p.email.split("@")[1] ?? "");
  return out.filter((x): x is string => !!x && x.trim().length > 0);
}

/** Every £ amount mentioned in text, as pence. */
export function moneyMentions(text: string): Pence[] {
  const out: Pence[] = [];
  for (const m of text.matchAll(/£\s?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?/g)) {
    const pounds = Number(m[1].replace(/,/g, ""));
    const pence = m[2] ? Number(m[2].padEnd(2, "0")) : 0;
    out.push(pounds * 100 + pence);
  }
  return out;
}

const DATE_COMMITMENT =
  /\b(we('| a)?ll (be|come(?! back)|arrive|attend|collect|see you)|(booked|confirmed|scheduled) (you )?(in )?for|see you (on|at|tomorrow)|(our|the) (driver|engineer|team|electrician|plumber) will (be|arrive|attend))\b/i;

export interface DraftCheckInput {
  body: string;
  business: Business;
  allBusinesses: Business[];
  allowedAmounts: Set<Pence>;
  availabilityVerified: boolean;
  signature: string;
  authoredByAi: boolean;
}

/**
 * Code-level checks on a draft. Blocks prevent approval of an AI-authored draft until the owner
 * edits it; warnings are shown alongside. Owner-typed content is the owner's decision, so for
 * owner edits the same findings are downgraded to warnings — except cross-business leaks, which
 * always block.
 */
/** Amounts the owner wrote into the business's own policies (e.g. a cancellation fee) may be quoted as written. */
export function profileAmounts(b: Business): Pence[] {
  const p = b.profile;
  return [p.paymentTerms, p.bookingPolicy, p.cancellationPolicy, p.customerServicePolicy].filter(Boolean).flatMap((t) => moneyMentions(t!));
}

export function checkDraft(input: DraftCheckInput): { blocks: string[]; warnings: string[] } {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const target = (msg: string) => (input.authoredByAi ? blocks : warnings).push(msg);

  for (const leak of crossBusinessLeaks(input.body, input.business, input.allBusinesses))
    blocks.push(`Contains another business's details — ${leak}`);

  for (const amount of moneyMentions(input.body)) {
    if (!input.allowedAmounts.has(amount))
      target(`Mentions £${(amount / 100).toFixed(2)}, which is not from an approved pricing rule or agreed quote`);
  }
  for (const reason of forbiddenContent(input.body)) target(`Unsafe commitment: ${reason}`);

  if (!input.availabilityVerified && DATE_COMMITMENT.test(input.body))
    target("Appears to commit to an appointment or collection time without verified availability");

  if (input.signature && !input.body.includes(input.signature.trim().split("\n")[0]))
    warnings.push("Business signature is missing or has been altered");

  const words = input.body.split(/\s+/).filter(Boolean).length;
  if (words > 350) warnings.push(`Draft is long (${words} words)`);
  const bullets = input.body.split("\n").filter((l) => /^\s*([-*•]|\d+\.)\s/.test(l)).length;
  if (bullets > 8) warnings.push("Heavy use of bullet points");
  if (/\*\*[^*]+\*\*/.test(input.body)) warnings.push("Contains markdown bold formatting");
  if (/[\u{1F300}-\u{1FAFF}]/u.test(input.body)) warnings.push("Contains emoji");
  return { blocks, warnings };
}
