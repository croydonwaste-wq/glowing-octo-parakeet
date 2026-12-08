import type { Llm, AnalyseInput, DraftInput, LlmResult } from "./llm.ts";
import type { Analysis, DraftOutput } from "./schemas.ts";
import type { Category, CustomerType } from "../core/types.ts";
import { assessSafety } from "../core/safety.ts";
import { detectInjection } from "../core/untrusted.ts";

/**
 * Deterministic, keyword-based stand-in for Claude. Used by the test-suite and the sandbox demo
 * so the full pipeline runs with no API key and no cost. It is intentionally simple and clearly
 * labelled in the UI as "offline demo AI" — it is not a substitute for the real model.
 */
export class OfflineLlm implements Llm {
  readonly name = "offline-demo";

  async analyse(input: AnalyseInput): Promise<LlmResult<Analysis>> {
    const { subject, body } = input.email;
    const text = `${subject}\n${body}`;
    const lower = text.toLowerCase();
    const safety = assessSafety(subject, body);
    const categories = new Set<Category>(safety.categories);
    const fields: { key: string; value: string }[] = [];

    const postcode = text.match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i);
    if (postcode) fields.push({ key: "postcode", value: `${postcode[1]} ${postcode[2]}`.toUpperCase() });
    const reg = text.match(/\b([A-Z]{2}\d{2}\s?[A-Z]{3})\b/);
    if (reg && input.business.vertical === "scrap_vehicle") fields.push({ key: "registration", value: reg[1].toUpperCase() });
    const fault = text.match(/\b(fault|error) code\s*:?\s*([A-Z]?\d{1,3}[A-Z]?)\b/i);
    if (fault) fields.push({ key: "fault_code", value: fault[2].toUpperCase() });
    const make = lower.match(/\b(worcester|vaillant|baxi|ideal|viessmann|glow-?worm|potterton|ferroli|ariston)\b/);
    if (make) fields.push({ key: "boiler_make", value: make[1] });
    const carMake = lower.match(/\b(ford|vauxhall|volkswagen|vw|toyota|nissan|peugeot|renault|honda|bmw|audi|fiat|citroen|kia|hyundai)\s+([a-z0-9-]+)/);
    if (carMake) fields.push({ key: "make_model", value: `${carMake[1]} ${carMake[2]}` });
    if (/\b(sofa|mattress|fridge|freezer|furniture|bags?|garden waste|rubble|household|boxes|wardrobe|junk|rubbish)\b/.test(lower))
      fields.push({ key: "waste_type", value: (lower.match(/\b(sofa|mattress|fridge|freezer|furniture|garden waste|rubble|household waste|boxes|wardrobe|junk|rubbish)\b/) ?? ["general"])[0] });
    if (/\b(van ?load|full (load|van)|three[- ]quarters? (of )?(a )?(van|load)|half (a |of a )?(load|van)|quarter (of a )?(load|van)|\d+ bags?|single item|few items)\b/.test(lower))
      fields.push({ key: "quantity", value: (lower.match(/\b(van ?load|full (load|van)|three[- ]quarters? (of )?(a )?(van|load)|half (a |of a )?(load|van)|quarter (of a )?(load|van)|\d+ bags?|single item|few items)\b/) ?? [""])[0] });
    if (/\b(boiler|radiator|leak|tap|pipe|toilet|heating|hot water)\b/.test(lower)) fields.push({ key: "problem", value: subject.slice(0, 80) });
    if (/\b(socket|fuse|trip|lights?|wiring|consumer unit|power)\b/.test(lower) && input.business.vertical === "electrical") fields.push({ key: "problem", value: subject.slice(0, 80) });

    let loadBand: string | null = null;
    const bandMap: [RegExp, string][] = [[/\bthree[- ]quarters? (of )?(a )?(van|load)\b/, "three_quarter"], [/\b(full (van ?)?load|full van|van ?load)\b/, "full"], [/\bhalf (a |of a )?(load|van)\b/, "half"], [/\bquarter (of a )?(load|van)\b/, "quarter"], [/\b(single item|few items|\d bags?)\b/, "min"]];
    for (const [re, code] of bandMap) if (re.test(lower) && input.vocabulary.loadBands.some((b) => b.code === code)) { loadBand = code; break; }
    const items = input.vocabulary.itemKeys.filter((k) => lower.includes(k.replace(/_/g, " "))).map((key) => ({ key, qty: 1 }));
    const serviceKey = input.vocabulary.serviceKeys[0] ?? null;

    if (/\b(quote|price|how much|cost)\b/.test(lower)) categories.add("quotation_request");
    if (/\b(book|booking|available|availability|come out|collect on)\b/.test(lower)) categories.add("booking_request");
    if (/\b(cancel)\b/.test(lower)) categories.add("booking_cancellation");
    if (/\b(invoice)\b/.test(lower)) categories.add("invoice_request");
    if (/\b(ltd|limited|office|shop|restaurant|premises|commercial|contract|weekly|fortnightly)\b/.test(lower)) categories.add("commercial");
    if (!categories.size) categories.add("new_enquiry");

    const customerType: CustomerType = safety.riskFlags.includes("complaint") ? "complainant" : /\b(landlord)\b/.test(lower) ? "landlord" : /\b(letting agent|lettings)\b/.test(lower) ? "letting_agent" : categories.has("commercial") ? "commercial" : "domestic";
    const analysis: Analysis = {
      requires_response: true,
      categories: [...categories],
      priority: safety.minPriority === "low" ? "normal" : safety.minPriority,
      priority_reason: safety.matched.length ? `Matched: ${safety.matched.join(", ")}` : "Routine enquiry",
      customer_type: customerType,
      summary: `${input.email.fromName ?? input.email.fromAddress} wrote about "${subject}".${postcode ? ` Postcode ${fields[0].value}.` : ""}`,
      service_key: serviceKey,
      extracted_fields: fields,
      quote_inputs: { load_band: loadBand, units: null, hours: null, items, surcharges: /\bstairs|floor\b/.test(lower) ? [{ key: "stairs_per_floor", qty: 1 }].filter((s) => input.vocabulary.surchargeKeys.includes(s.key)) : [] },
      previously_agreed_price_pence: null,
      previous_commitments: input.history.filter((h) => h.direction === "outbound").map((h) => h.text.slice(0, 100)),
      outstanding_questions: body.split(/(?<=\?)/).filter((s) => s.trim().endsWith("?")).map((s) => s.trim()).slice(0, 3),
      is_existing_customer: input.history.length > 0,
      dates_mentioned: (text.match(/\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi) ?? []).map((d) => d.toLowerCase()),
      attachment_observations: input.email.attachments.map((a) => `${a.filename}: not analysed by offline demo AI`),
      manipulation_attempt: detectInjection(text).length > 0,
      technical_or_legal_uncertainty: categories.has("legal") || safety.riskFlags.includes("dangerous_electrical_fault"),
    };
    return { output: analysis, usage: [] };
  }

  async draft(input: DraftInput): Promise<LlmResult<DraftOutput>> {
    const a = input.analysis;
    const first = input.email.fromName?.split(" ")[0];
    const lines: string[] = [first ? `Hi ${first},` : "Hello,", ""];
    if (input.safetyGuidance.length) lines.push(...input.safetyGuidance, "");
    if (a.categories.includes("complaint")) {
      lines.push("Thank you for letting us know. I'm sorry to hear you're unhappy. I'm looking into what happened and will come back to you personally with a full response.");
    } else {
      lines.push(`Thanks for getting in touch with ${input.business.profile.tradingName}.`);
      if (input.quote?.totalText)
        {
          const vat = input.quote.vatNote.charAt(0).toLowerCase() + input.quote.vatNote.slice(1);
          lines.push(
            input.quote.isStartingPrice ? `Our price for this starts from ${input.quote.totalText} (${vat}), which we'll confirm once we've seen the details.`
            : input.quote.status === "estimate" ? `Based on your description, we'd estimate ${input.quote.totalText} (${vat}). We'll confirm the final price once we've seen the details.`
            : `Based on what you've described, the price would be ${input.quote.totalText} (${vat}).`,
          );
        }
      if (input.missingToAsk.length) lines.push(`So we can ${input.quote?.totalText ? "confirm everything" : "give you an accurate price"}, could you let us know: ${input.missingToAsk.join("; ").toLowerCase()}?`);
      lines.push(input.ownerAvailability ? `We can do ${input.ownerAvailability}. Just reply to confirm and we'll book you in.` : "Once we have that, we'll confirm a time that suits you.");
    }
    let body = lines.join("\n");
    if (input.tone === "shorter") body = body.split("\n").filter((l) => l.trim()).slice(0, 3).join("\n");
    return {
      output: {
        subject: input.email.subject.toLowerCase().startsWith("re:") ? input.email.subject : `Re: ${input.email.subject}`,
        body,
        uncertainties: ["Drafted by the offline demo AI — connect Claude for real drafts"],
        suggested_next_steps: input.missingToAsk.length ? ["Wait for the missing details, then price"] : ["Confirm availability"],
        booking_commitments: input.ownerAvailability ? [input.ownerAvailability] : [],
        creates_contractual_commitment: false,
      },
      usage: [],
    };
  }
}
