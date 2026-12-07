import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Llm, AnalyseInput, DraftInput, LlmResult, LlmUsage } from "./llm.ts";
import { AnalysisSchema, DraftSchema, type Analysis, type DraftOutput } from "./schemas.ts";
import { ANALYSE_SYSTEM, DRAFT_SYSTEM, businessBlock, emailBlock, draftInstructions } from "./prompts.ts";
import { costUsdMicros } from "./cost.ts";

export interface ClaudeConfig {
  apiKey?: string;
  /** Lower-cost model for classification/extraction. */
  classifyModel?: string;
  /** More capable model for customer-facing drafts. */
  draftModel?: string;
}

/**
 * Claude integration. The model only ever returns structured JSON; it has no tools, so it cannot
 * send email, read other inboxes or change data. Everything it returns is validated by code.
 */
export class ClaudeLlm implements Llm {
  readonly name = "claude";
  private client: Anthropic;
  private classifyModel: string;
  private draftModel: string;

  constructor(cfg: ClaudeConfig = {}) {
    this.client = new Anthropic(cfg.apiKey ? { apiKey: cfg.apiKey } : {});
    this.classifyModel = cfg.classifyModel ?? "claude-haiku-5-5";
    this.draftModel = cfg.draftModel ?? "claude-opus-5-5";
  }

  private usage(model: string, u: Anthropic.Beta.BetaUsage): LlmUsage {
    const x = {
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    };
    return { model, ...x, costUsdMicros: costUsdMicros(model, x) };
  }

  private userContent(input: AnalyseInput, extra?: string): Anthropic.Beta.BetaContentBlockParam[] {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const img of input.images ?? []) {
      content.push({ type: "image", source: { type: "base64", media_type: img.mediaType as "image/jpeg", data: img.base64 } });
    }
    content.push({ type: "text", text: emailBlock(input) });
    if (extra) content.push({ type: "text", text: extra });
    return content;
  }

  async analyse(input: AnalyseInput): Promise<LlmResult<Analysis>> {
    try {
      const res = await this.client.beta.messages.parse({
        model: this.classifyModel,
        max_tokens: 8000,
        output_config: { effort: "low", format: betaZodOutputFormat(AnalysisSchema) },
        system: [
          { type: "text", text: ANALYSE_SYSTEM, cache_control: { type: "ephemeral" } },
          { type: "text", text: businessBlock(input), cache_control: { type: "ephemeral" } },
        ],
        messages: [{ role: "user", content: this.userContent(input) }],
      });
      const usage = [this.usage(res.model, res.usage)];
      if (res.stop_reason === "refusal") return { output: null, failure: "Model declined to analyse this email", usage };
      if (res.stop_reason === "max_tokens") return { output: null, failure: "Analysis was cut off", usage };
      if (!res.parsed_output) return { output: null, failure: "Analysis did not match the expected structure", usage };
      return { output: res.parsed_output, usage };
    } catch (err) {
      return { output: null, failure: describeError(err), usage: [] };
    }
  }

  async draft(input: DraftInput): Promise<LlmResult<DraftOutput>> {
    try {
      const res = await this.client.beta.messages.parse({
        model: this.draftModel,
        max_tokens: 16000,
        // If the drafting model declines, the API retries on a suitable fallback model in the same call.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium", format: betaZodOutputFormat(DraftSchema) },
        system: [
          { type: "text", text: DRAFT_SYSTEM, cache_control: { type: "ephemeral" } },
          { type: "text", text: businessBlock(input), cache_control: { type: "ephemeral" } },
        ],
        messages: [{ role: "user", content: this.userContent(input, draftInstructions(input)) }],
      });
      const usage = [this.usage(res.model, res.usage)];
      if (res.stop_reason === "refusal") return { output: null, failure: "Model declined to draft this reply — owner to write it", usage };
      if (res.stop_reason === "max_tokens") return { output: null, failure: "Draft was cut off", usage };
      if (!res.parsed_output) return { output: null, failure: "Draft did not match the expected structure", usage };
      return { output: res.parsed_output, usage };
    } catch (err) {
      return { output: null, failure: describeError(err), usage: [] };
    }
  }
}

function describeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "Claude API key is invalid or missing";
  if (err instanceof Anthropic.RateLimitError) return "Claude rate limit reached — will retry";
  if (err instanceof Anthropic.BadRequestError) return `Claude rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status ?? ""}: ${err.message}`;
  return `AI call failed: ${err instanceof Error ? err.message : String(err)}`;
}
