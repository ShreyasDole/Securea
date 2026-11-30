// The conversation agent. Gemini plans and calls tools; code runs the tools and enforces access.
// Without a GEMINI_API_KEY the offline planner drives the same tools, so the product still runs.
import { config } from "../config.js";
import type { Principal } from "../auth/principal.js";
import { q } from "../db/client.js";
import { TOOLS, type ToolCtx } from "../tools/index.js";
import type { Source } from "../blocks.js";
import { systemPrompt } from "./prompt.js";
import { followUpsFor, runTool } from "./run-tool.js";
import { offlineRun } from "./offline.js";
import { geminiClient } from "../llm/gemini.js";
import { recordLlmUsage, tokensFrom } from "../llm/budget.js";
import type { AgentEvent, ChatTurn } from "./types.js";

const MAX_ROUNDS = 6;

export interface AgentInput {
  principal: Principal;
  message: string;
  history?: ChatTurn[];
  investorId?: string;
}

export async function runAgent(input: AgentInput, emit: (e: AgentEvent) => void): Promise<void> {
  const { principal } = input;
  let defaultInvestor: { id: string; name: string } | undefined;
  if (input.investorId) {
    const [i] = await q<{ investor_name: string }>("SELECT investor_name FROM investor_master WHERE investor_id = $1", [input.investorId]);
    if (i) defaultInvestor = { id: input.investorId, name: i.investor_name };
  }
  const ctx: ToolCtx = { principal, defaultInvestorId: input.investorId };

  if (!principal.caps.has("ASK_SECUREA")) {
    emit({ type: "text", delta: `${principal.roleName} does not have access to Ask SECUREA.` });
    emit({ type: "done", toolsUsed: [], engine: config.geminiKey ? "gemini" : "offline" });
    return;
  }

  // No key, or the Gemini budget (GEMINI_BUDGET_USD, default $10) is used up: the offline planner answers.
  const ai = await geminiClient();
  if (!ai) return offlineRun(input, ctx, emit);
  const contents: any[] = [
    ...(input.history ?? []).slice(-12).map((t) => ({ role: t.role === "user" ? "user" : "model", parts: [{ text: t.text }] })),
    { role: "user", parts: [{ text: input.message }] },
  ];
  const sources = new Map<string, Source>();
  const used: string[] = [];

  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const stream = await ai.models.generateContentStream({
        model: config.geminiModel,
        contents,
        config: {
          systemInstruction: systemPrompt(principal, defaultInvestor),
          temperature: 0.2,
          maxOutputTokens: 2048,
          tools: [{ functionDeclarations: TOOLS.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
        },
      });
      const parts: any[] = [];
      let usage: any = null;
      for await (const chunk of stream) {
        if (chunk.usageMetadata) usage = chunk.usageMetadata;
        const cp = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const part of cp) {
          parts.push(part);
          if (part.text && !part.thought) emit({ type: "text", delta: part.text });
        }
      }
      await recordLlmUsage({ model: config.geminiModel, purpose: "chat", ...tokensFrom(usage) });
      const calls = parts.filter((p) => p.functionCall);
      contents.push({ role: "model", parts });
      if (calls.length === 0) break;

      const responses = await Promise.all(
        calls.map(async (c) => {
          used.push(c.functionCall.name);
          const out = await runTool(c.functionCall.name, c.functionCall.args ?? {}, ctx, emit);
          out.sources.forEach((s) => sources.set(s.label, s));
          return { functionResponse: { name: c.functionCall.name, response: out.ok ? { output: out.output } : { error: out.output } } };
        }),
      );
      contents.push({ role: "user", parts: responses });
    }
  } catch (e: any) {
    emit({ type: "error", message: `The language model is unavailable (${e.message}). Falling back to the built-in planner.` });
    return offlineRun(input, ctx, emit);
  }

  if (sources.size) emit({ type: "sources", sources: [...sources.values()] });
  emit({ type: "followups", items: followUpsFor(used) });
  emit({ type: "done", toolsUsed: used, engine: "gemini" });
}
