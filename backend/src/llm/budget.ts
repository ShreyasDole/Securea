// Hard cap on Gemini spend. Every Gemini call must check llmAllowed() first and report its token usage
// with recordLlmUsage(). Once spend reaches GEMINI_BUDGET_USD (default $10) the product falls back to the
// offline planner, so it keeps working at zero cost.
//
// Prices are per million tokens and come from env so they can be corrected without a code change.
// Defaults are deliberately on the high side so the cap trips early rather than late: check them against
// Google's current price list for the model in GEMINI_MODEL. Thinking tokens are billed as output.
import { q } from "../db/client.js";

const num = (v: string | undefined, d: number) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

export const budget = {
  get limitUsd() {
    return num(process.env.GEMINI_BUDGET_USD, 10);
  },
  get inputPerM() {
    return num(process.env.GEMINI_PRICE_INPUT_PER_M, 1.0);
  },
  get outputPerM() {
    return num(process.env.GEMINI_PRICE_OUTPUT_PER_M, 8.0);
  },
  /** Stop a little before the limit, because one chat turn can make several calls. */
  /** Google Search grounding is billed per grounded prompt, on top of tokens. */
  get groundingPerCall() {
    return num(process.env.GEMINI_GROUNDING_COST_PER_CALL, 0.035);
  },
  get reserveUsd() {
    return num(process.env.GEMINI_BUDGET_RESERVE_USD, 0.05);
  },
};

let cachedSpend: number | null = null;

export function costOf(inputTokens: number, outputTokens: number, groundingCalls = 0): number {
  return (inputTokens / 1e6) * budget.inputPerM + (outputTokens / 1e6) * budget.outputPerM + Math.max(0, groundingCalls) * budget.groundingPerCall;
}

export async function llmSpend(): Promise<number> {
  if (cachedSpend == null) {
    const [r] = await q<{ s: number | null }>("SELECT COALESCE(SUM(cost_usd), 0) AS s FROM app.llm_usage");
    cachedSpend = Number(r?.s ?? 0);
  }
  return cachedSpend;
}

export async function llmAllowed(): Promise<boolean> {
  return (await llmSpend()) < budget.limitUsd - budget.reserveUsd;
}

export interface UsageInput {
  model: string;
  purpose: string;
  inputTokens: number;
  outputTokens: number;
  /** Grounded (Google Search) prompts in this call; each costs GEMINI_GROUNDING_COST_PER_CALL. */
  groundingCalls?: number;
}

export async function recordLlmUsage(u: UsageInput): Promise<number> {
  const cost = costOf(u.inputTokens, u.outputTokens, u.groundingCalls ?? 0);
  await q("INSERT INTO app.llm_usage (model, purpose, input_tokens, output_tokens, cost_usd) VALUES ($1, $2, $3, $4, $5)", [
    u.model,
    u.purpose,
    Math.round(u.inputTokens),
    Math.round(u.outputTokens),
    cost,
  ]);
  cachedSpend = (await llmSpend()) + cost;
  return cost;
}

/** Reads Gemini usageMetadata into token counts (prompt, and output = candidates + thoughts + tool-use prompt). */
export function tokensFrom(meta: any): { inputTokens: number; outputTokens: number } {
  if (!meta) return { inputTokens: 0, outputTokens: 0 };
  const input = Number(meta.promptTokenCount ?? 0) + Number(meta.toolUsePromptTokenCount ?? 0);
  const output = Number(meta.candidatesTokenCount ?? 0) + Number(meta.thoughtsTokenCount ?? 0);
  return { inputTokens: input, outputTokens: output };
}

export async function usageSummary() {
  const spend = await llmSpend();
  const [calls] = await q<{ n: number; input: number; output: number }>(
    "SELECT COUNT(*) AS n, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output FROM app.llm_usage",
  );
  const byPurpose = await q("SELECT purpose, COUNT(*)::int AS calls, SUM(input_tokens)::int AS input_tokens, SUM(output_tokens)::int AS output_tokens, SUM(cost_usd) AS cost_usd FROM app.llm_usage GROUP BY 1 ORDER BY cost_usd DESC");
  return {
    spendUsd: Math.round(spend * 10000) / 10000,
    limitUsd: budget.limitUsd,
    remainingUsd: Math.max(0, Math.round((budget.limitUsd - spend) * 10000) / 10000),
    exhausted: !(await llmAllowed()),
    prices: { inputPerM: budget.inputPerM, outputPerM: budget.outputPerM, groundingPerCall: budget.groundingPerCall },
    calls: calls?.n ?? 0,
    inputTokens: calls?.input ?? 0,
    outputTokens: calls?.output ?? 0,
    byPurpose,
  };
}

/** Test helper. */
export function resetSpendCache() {
  cachedSpend = null;
}
