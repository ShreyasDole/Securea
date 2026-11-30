// The only place that constructs a Gemini client. Use generateOnce() for small one-off calls
// (titles, summaries); the chat agent uses geminiClient() plus the budget helpers directly.
import { GoogleGenAI } from "@google/genai";
import { config } from "../config.js";
import { llmAllowed, recordLlmUsage, tokensFrom } from "./budget.js";

let client: GoogleGenAI | null = null;

/** Returns a client, or null when there is no key or the budget is used up. */
export async function geminiClient(): Promise<GoogleGenAI | null> {
  if (!config.geminiKey) return null;
  if (!(await llmAllowed())) return null;
  client ??= new GoogleGenAI({ apiKey: config.geminiKey });
  return client;
}

export interface OnceInput {
  prompt: string;
  system?: string;
  purpose: string;
  maxOutputTokens?: number;
  temperature?: number;
}

/** One non-streaming call within budget. Returns null when Gemini is unavailable, over budget, or fails. */
export async function generateOnce(input: OnceInput): Promise<string | null> {
  const ai = await geminiClient();
  if (!ai) return null;
  try {
    const res = await ai.models.generateContent({
      model: config.geminiModel,
      contents: [{ role: "user", parts: [{ text: input.prompt }] }],
      config: {
        systemInstruction: input.system,
        temperature: input.temperature ?? 0.2,
        maxOutputTokens: input.maxOutputTokens ?? 256,
      },
    });
    const t = tokensFrom(res.usageMetadata);
    await recordLlmUsage({ model: config.geminiModel, purpose: input.purpose, ...t });
    return res.text ?? null;
  } catch (e: any) {
    console.error(`gemini ${input.purpose} failed:`, e.message);
    return null;
  }
}
