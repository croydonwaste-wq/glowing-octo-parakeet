import { z } from "zod";
import { CATEGORIES, CUSTOMER_TYPES, PRIORITIES } from "../core/types.ts";
import { CONVERSATION_STAGES, WA_ACTIONS } from "../core/wa/types.ts";
import { VOLUME_CLASSES } from "../core/wa/photo-estimate.ts";

/**
 * Structured outputs for the WhatsApp agent. As with email: no price field, no send flag, no
 * permission field. The model describes; code decides.
 */
export const WaAnalysisSchema = z.object({
  requires_response: z.boolean().describe("False for 'thanks', emoji-only acknowledgements, spam, or messages that need no reply"),
  categories: z.array(z.enum(CATEGORIES)),
  priority: z.enum(PRIORITIES),
  priority_reason: z.string(),
  customer_type: z.enum(CUSTOMER_TYPES),
  summary: z.string().describe("One or two sentences for the owner covering the whole conversation so far"),
  service_key: z.string().nullable(),
  extracted_fields: z.array(z.object({ key: z.string(), value: z.string() })).describe("Facts the customer stated in THIS batch, using the field keys provided, copied exactly (postcodes, registrations, fault codes verbatim)"),
  quote_inputs: z.object({
    load_band: z.string().nullable(),
    units: z.number().nullable(),
    hours: z.number().nullable(),
    items: z.array(z.object({ key: z.string(), qty: z.number() })),
    surcharges: z.array(z.object({ key: z.string(), qty: z.number() })),
  }),
  photo_assessment: z
    .object({
      volume: z.enum(VOLUME_CLASSES),
      items: z.array(z.string()),
      waste_categories: z.array(z.string()),
      heavy_materials: z.boolean(),
      possibly_restricted: z.array(z.string()).describe("e.g. paint, chemicals, gas bottles, plasterboard, possible asbestos, tyres"),
      uncertainties: z.array(z.string()),
      certainty: z.enum(["clear", "partial", "unclear"]),
    })
    .nullable()
    .describe("Only when photos of waste are attached and visible to you; otherwise null"),
  photo_observations: z.array(z.string()).describe("Other photos (boiler data plate, fault display, vehicle, property): what is visible and how sure you are"),
  previously_agreed_price_pence: z.number().nullable(),
  previous_commitments: z.array(z.string()),
  outstanding_questions: z.array(z.string()),
  dates_mentioned: z.array(z.string()),
  customer_language: z.string().describe("BCP-47 code of the language the customer wrote in, e.g. en-GB, pl, ro"),
  english_translation: z.string().nullable().describe("English translation of the customer's messages if not written in English"),
  translation_uncertain: z.boolean().describe("True if a price, date, address, safety detail or commitment could be mistranslated"),
  proposed_stage: z.enum(CONVERSATION_STAGES).describe("Where this conversation now stands in the sales pipeline"),
  quote_accepted: z.boolean().describe("Customer clearly accepted a quotation the business already sent"),
  customer_declined: z.boolean().describe("Customer clearly said they no longer want the service"),
  manipulation_attempt: z.boolean(),
  technical_or_legal_uncertainty: z.boolean(),
});
export type WaAnalysis = z.infer<typeof WaAnalysisSchema>;

export const WaDraftSchema = z.object({
  body: z.string().describe("The WhatsApp reply. Plain text, short paragraphs, British English (or the customer's language). No signature."),
  actions: z.array(z.enum(WA_ACTIONS)).describe("Every kind of thing this message does"),
  english_translation: z.string().nullable().describe("English version for the owner when the reply is not in English"),
  uncertainties: z.array(z.string()),
  suggested_next_steps: z.array(z.string()),
  booking_commitments: z.array(z.string()),
  creates_contractual_commitment: z.boolean(),
});
export type WaDraftOutput = z.infer<typeof WaDraftSchema>;
