// Test helpers. Tests that check routing drive the offline planner directly, so they are
// deterministic and do not depend on whether GEMINI_API_KEY is set in .env.
import { loadPrincipal } from "../src/auth/principal.js";
import { offlineRun } from "../src/agent/offline.js";
import type { AgentEvent } from "../src/agent/types.js";

export async function offlineAsk(userId: string, message: string, investorId?: string, documentIds?: string[]) {
  const principal = await loadPrincipal(userId);
  const events: AgentEvent[] = [];
  await offlineRun({ principal, message, investorId, documentIds }, { principal, defaultInvestorId: investorId, attachedDocumentIds: documentIds }, (e) => events.push(e));
  const text = events.filter((e: any) => e.type === "text").map((e: any) => e.delta).join("\n");
  const done: any = events.find((e) => e.type === "done");
  const blocks = events.filter((e: any) => e.type === "block").map((e: any) => e.block);
  return { events, text, tools: (done?.toolsUsed ?? []) as string[], blocks };
}
