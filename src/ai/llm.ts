import type { Business, KnowledgeEntry, AttachmentMeta } from "../core/types.ts";
import type { FieldSpec } from "../core/verticals.ts";
import type { Analysis, DraftOutput } from "./schemas.ts";

export interface HistoryItem {
  direction: "inbound" | "outbound";
  at: string;
  text: string;
}

export interface PricingVocabulary {
  serviceKeys: string[];
  loadBands: { code: string; label: string }[];
  itemKeys: string[];
  surchargeKeys: string[];
}

export interface AnalyseInput {
  business: Business;
  knowledge: KnowledgeEntry[];
  vocabulary: PricingVocabulary;
  fields: FieldSpec[];
  email: { fromName?: string; fromAddress: string; subject: string; body: string; receivedAt: string; attachments: AttachmentMeta[] };
  history: HistoryItem[];
  /** Images the owner allowed the AI to look at (base64). */
  images?: { mediaType: string; base64: string; filename: string }[];
  nonce: string;
}

export type ToneInstruction = "shorter" | "more_professional" | "friendlier" | "more_direct";

export interface CustomerFacingQuote {
  status: string;
  totalText: string | null;
  lines: string[];
  vatNote: string;
  isStartingPrice: boolean;
  assumptions: string[];
}

export interface DraftInput extends AnalyseInput {
  analysis: Analysis;
  quote: CustomerFacingQuote | null;
  missingToAsk: string[];
  safetyGuidance: string[];
  styleExamples: string[];
  stylePreferences: string[];
  ownerAvailability: string | null;
  ownerInstructions: string | null;
  tone: ToneInstruction | null;
}

export interface LlmUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsdMicros: number;
}

export interface LlmResult<T> {
  output: T | null;
  /** Model declined or output failed validation — route to the owner. */
  failure?: string;
  usage: LlmUsage[];
}

export interface Llm {
  readonly name: string;
  analyse(input: AnalyseInput): Promise<LlmResult<Analysis>>;
  draft(input: DraftInput): Promise<LlmResult<DraftOutput>>;
}
