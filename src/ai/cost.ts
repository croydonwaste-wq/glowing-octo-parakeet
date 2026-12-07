/**
 * Anthropic list prices, USD per million tokens. Source: Anthropic model pricing table as
 * published on 2026-11-03 (Claude API skill reference). Re-check https://platform.claude.com/docs/en/about-claude/pricing
 * before relying on these for budgeting; update here if they change.
 */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  /** 5-minute cache write multiplier is 1.25× input. */
  cacheWrite: number;
}

export const MODEL_PRICES_USD_PER_MTOK: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // Haiku 5.5: prompts up to 100K tokens. Our prompts are far below that.
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export const PRICES_AS_OF = "2026-11-03";

export function costUsdMicros(model: string, u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number {
  const p = MODEL_PRICES_USD_PER_MTOK[model];
  if (!p) return 0;
  // price per MTok in USD == micro-dollars per token
  return Math.round(u.inputTokens * p.input + u.outputTokens * p.output + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite);
}

/** Planning estimate only — real cost is recorded per call from API usage. */
export function estimatePerEmail(opts: {
  classifyModel: string;
  draftModel: string;
  classifyIn: number;
  classifyOut: number;
  draftIn: number;
  draftOut: number;
  cachedShare: number; // share of input tokens served from cache
}): { classifyUsd: number; draftUsd: number } {
  const c = (model: string, inTok: number, outTok: number) => {
    const cached = Math.round(inTok * opts.cachedShare);
    return costUsdMicros(model, { inputTokens: inTok - cached, outputTokens: outTok, cacheReadTokens: cached, cacheWriteTokens: 0 }) / 1e6;
  };
  return { classifyUsd: c(opts.classifyModel, opts.classifyIn, opts.classifyOut), draftUsd: c(opts.draftModel, opts.draftIn, opts.draftOut) };
}
