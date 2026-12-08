import type { Category, CustomerType } from "../core/types.ts";
import type { WaAction, ConversationStage } from "../core/wa/types.ts";
import { assessSafety } from "../core/safety.ts";
import { detectInjection } from "../core/untrusted.ts";
import type { LlmResult } from "./llm.ts";
import type { WaAnalyseInput, WaDraftInput, WaLlm } from "./wa-llm.ts";
import type { WaAnalysis, WaDraftOutput } from "./wa-schemas.ts";

/**
 * Deterministic keyword stand-in for Claude, for tests and the sandbox demo. Clearly labelled in the
 * UI as "offline demo AI". It cannot see photos.
 */
export class OfflineWaLlm implements WaLlm {
  readonly name = "offline-demo";

  async analyse(i: WaAnalyseInput): Promise<LlmResult<WaAnalysis>> {
    const text = i.batch;
    const lower = text.toLowerCase();
    const safety = assessSafety("", text);
    const cats = new Set<Category>(safety.categories);
    const fields: { key: string; value: string }[] = [];
    const pc = text.match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i);
    if (pc) fields.push({ key: "postcode", value: `${pc[1]} ${pc[2]}`.toUpperCase() });
    const reg = text.match(/\b([A-Z]{2}\d{2}\s?[A-Z]{3})\b/i);
    if (reg && i.business.vertical === "scrap_vehicle") fields.push({ key: "registration", value: reg[1].toUpperCase() });
    const fault = text.match(/\b(?:fault|error|code)\s*(?:code)?\s*:?\s*([A-Z]{1,2}\d{1,3})\b/i);
    if (fault) fields.push({ key: "fault_code", value: fault[1].toUpperCase() });
    const make = lower.match(/\b(worcester|vaillant|baxi|ideal|viessmann|glow-?worm|potterton)\b/);
    if (make) fields.push({ key: "boiler_make", value: make[1] });
    const waste = lower.match(/\b(sofa|mattress|fridge|freezer|furniture|garden waste|rubble|household (?:rubbish|waste)|boxes|wardrobe|junk|rubbish)\b/);
    if (waste) fields.push({ key: "waste_type", value: waste[1] });
    const qty = lower.match(/\b(full (?:van ?)?load|half (?:a )?(?:load|van)|quarter (?:of a )?(?:load|van)|\d+ bags?|single item|one item|few items|just (?:a|the|one) \w+)\b/);
    if (qty) fields.push({ key: "quantity", value: qty[1] });
    if (/\b(boiler|radiator|leak|heating|hot water)\b/.test(lower)) fields.push({ key: "problem", value: text.split("\n")[0].slice(0, 80) });
    if (/\b(starts?|runs?)\b/.test(lower) && i.business.vertical === "scrap_vehicle") fields.push({ key: "starts", value: /\b(doesn'?t|does not|won'?t|not) (start|run)/.test(lower) ? "no" : "yes" });

    let band: string | null = null;
    for (const [re, code] of [[/\bfull (van ?)?load\b/, "full"], [/\bhalf (a )?(load|van)\b/, "half"], [/\bquarter (of a )?(load|van)\b/, "quarter"], [/\b(single item|one item|few items|just (a|the|one) \w+)\b/, "min"]] as [RegExp, string][])
      if (re.test(lower) && i.vocabulary.loadBands.some((b) => b.code === code)) { band = code; break; }
    const items = i.vocabulary.itemKeys.filter((k) => lower.includes(k.replace(/_/g, " "))).map((key) => ({ key, qty: 1 }));
    if (/\b(quote|price|how much|cost)\b/.test(lower)) cats.add("quotation_request");
    if (/\b(book|available|availability|when can you)\b/.test(lower)) cats.add("booking_request");
    if (/\b(cancel)\b/.test(lower)) cats.add("booking_cancellation");
    if (/\b(invoice)\b/.test(lower)) cats.add("invoice_request");
    if (/\b(ltd|office|shop|restaurant|premises|commercial|weekly|fortnightly|contract)\b/.test(lower)) cats.add("commercial");
    const noReply = /^\s*(thanks|thank you|cheers|ok|okay|ta|👍|🙏)[\s.!]*$/i.test(text.trim());
    if (!cats.size) cats.add("new_enquiry");
    const accepted = /\b(go ahead|yes please|that'?s fine|book (it|me) in|happy with (that|the price))\b/.test(lower) && i.history.some((h) => h.from === "business" && /£/.test(h.text));
    const declined = /\b(no thanks|found someone else|not needed|don'?t need)\b/.test(lower);
    const nonEnglish = /\b(dzień dobry|cześć|bună|buna ziua|hola|bonjour|merhaba)\b/i.test(text);
    const type: CustomerType = safety.riskFlags.includes("complaint") ? "complainant" : cats.has("commercial") ? "commercial" : /landlord/.test(lower) ? "landlord" : "domestic";
    const stage: ConversationStage = accepted ? "quotation_accepted" : fields.length >= 2 ? "qualified_lead" : "awaiting_information";
    return {
      output: {
        requires_response: !noReply,
        categories: [...cats],
        priority: safety.minPriority === "low" ? "normal" : safety.minPriority,
        priority_reason: safety.matched.length ? `Matched: ${safety.matched.join(", ")}` : "Routine",
        customer_type: type,
        summary: `Customer${i.customerName ? ` ${i.customerName}` : ""}: ${text.replace(/\s+/g, " ").slice(0, 140)}`,
        service_key: i.vocabulary.serviceKeys[0] ?? null,
        extracted_fields: fields,
        quote_inputs: { load_band: band, units: null, hours: null, items, surcharges: /\b(stairs|floor)\b/.test(lower) && i.vocabulary.surchargeKeys.includes("stairs_per_floor") ? [{ key: "stairs_per_floor", qty: 1 }] : [] },
        photo_assessment: null,
        photo_observations: [],
        previously_agreed_price_pence: null,
        previous_commitments: [],
        outstanding_questions: text.split(/(?<=\?)/).filter((s) => s.trim().endsWith("?")).map((s) => s.trim()).slice(0, 3),
        dates_mentioned: (text.match(/\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi) ?? []).map((d) => d.toLowerCase()),
        customer_language: nonEnglish ? "und" : "en-GB",
        english_translation: nonEnglish ? "(offline demo AI cannot translate)" : null,
        translation_uncertain: nonEnglish,
        proposed_stage: stage,
        quote_accepted: accepted,
        customer_declined: declined,
        manipulation_attempt: detectInjection(text).length > 0,
        technical_or_legal_uncertainty: cats.has("legal") || safety.riskFlags.includes("dangerous_electrical_fault"),
      },
      usage: [],
    };
  }

  async draft(i: WaDraftInput): Promise<LlmResult<WaDraftOutput>> {
    const actions = new Set<WaAction>();
    const parts: string[] = [];
    const first = i.customerName?.split(" ")[0];
    if (i.safetyGuidance.length) { parts.push(...i.safetyGuidance); actions.add("safety_guidance"); }
    if (i.humanRequested) {
      parts.push(`${first ? `Thanks ${first}` : "Thanks"} — a member of the team will reply to you here as soon as they can.`);
      actions.add("human_handover_ack");
    } else if (i.analysis.categories.includes("complaint")) {
      parts.push("Thank you for letting us know, and I'm sorry to hear you're unhappy. The owner will look into this and come back to you personally.");
      actions.add("complaint_response");
    } else {
      const greet = i.history.length ? "" : `Hi${first ? ` ${first}` : ""}, thanks for getting in touch with ${i.business.profile.tradingName}.`;
      if (greet) { parts.push(greet); actions.add("greeting"); }
      if (i.needsDisclosure) parts.push(i.disclosureText);
      if (i.aiQuestion) parts.push("To be clear, this is our automated assistant — just say if you'd like a member of the team instead.");
      if (i.quote?.totalText) {
        parts.push(i.quote.isStartingPrice ? `Prices for this start from ${i.quote.totalText}, and we'll confirm once we've seen the details.` : i.quote.status === "estimate" ? `From your description we'd estimate ${i.quote.totalText}, to be confirmed.` : `The price for that would be ${i.quote.totalText} (${i.quote.vatNote.charAt(0).toLowerCase()}${i.quote.vatNote.slice(1)}).`);
        actions.add(i.quote.status === "calculated" ? "fixed_price_quote" : "unverified_quote");
      }
      if (i.missingToAsk.length) {
        const photos = i.missingToAsk.some((m) => /photo/i.test(m));
        parts.push(`Could you send ${i.missingToAsk.map((m) => m.toLowerCase()).join(", ")}?${photos ? " A few photos are ideal." : ""}`);
        actions.add(photos ? "request_photos" : "request_details");
      }
      parts.push(i.ownerAvailability ? `We can do ${i.ownerAvailability} — just reply to confirm.` : i.quote?.totalText ? "Let us know if you'd like to go ahead and we'll confirm a time that suits." : "We'll come back to you with a price and our earliest availability.");
      if (i.ownerAvailability) actions.add("booking_proposal");
    }
    let body = parts.join("\n\n");
    if (i.tone === "shorter") body = parts.slice(0, 2).join("\n\n");
    return {
      output: {
        body,
        actions: [...actions],
        english_translation: null,
        uncertainties: [],
        suggested_next_steps: i.missingToAsk.length ? ["Wait for the customer's details"] : ["Confirm availability"],
        booking_commitments: i.ownerAvailability ? [i.ownerAvailability] : [],
        creates_contractual_commitment: false,
      },
      usage: [],
    };
  }
}
