import { AccessDenied } from "../auth/principal.js";
import { toolByName, type ToolCtx } from "../tools/index.js";
import type { Source } from "../blocks.js";
import type { AgentEvent } from "./types.js";
import { safeAudit } from "../audit/index.js";

const MAX_JSON = 14_000;

export interface ToolOutcome {
  ok: boolean;
  output: unknown;
  sources: Source[];
}

/** Runs one tool, emitting its progress step and UI blocks. Errors become data the model can explain. */
export async function runTool(name: string, args: Record<string, any>, ctx: ToolCtx, emit: (e: AgentEvent) => void): Promise<ToolOutcome> {
  const tool = toolByName.get(name);
  if (!tool) return { ok: false, output: { error: `Unknown tool ${name}` }, sources: [] };
  emit({ type: "step", text: tool.label(args ?? {}) });
  const p = ctx.principal;
  const entity = String(args?.investor_id ?? args?.account_id ?? args?.scope_id ?? args?.action ?? "") || undefined;
  try {
    const res = await tool.run(args ?? {}, ctx);
    const action = String(args?.action ?? "").toUpperCase();
    const blocked = name === "propose_action" && (action === "PLACE_TRADE" || action === "MOVE_MONEY");
    await safeAudit(p, { action: `TOOL:${name}`, entityType: "TOOL", entityId: entity, outcome: blocked ? "BLOCKED" : "ALLOWED", reason: blocked ? "SECUREA never places trades or moves money" : undefined });
    for (const b of res.blocks ?? []) emit({ type: "block", block: b });
    const json = JSON.stringify(res.data);
    const output = json.length > MAX_JSON ? { truncated: true, note: "Result too large; use a narrower scope.", preview: json.slice(0, MAX_JSON) } : res.data;
    return { ok: true, output, sources: res.sources ?? [] };
  } catch (e: any) {
    const denied = e instanceof AccessDenied;
    if (denied) await safeAudit(p, { action: `TOOL:${name}`, entityType: "TOOL", entityId: entity, outcome: "DENIED", reason: e.message });
    emit({ type: "step", text: denied ? "Access denied" : `Could not complete: ${e.message}` });
    return { ok: false, output: { error: e.message, accessDenied: denied }, sources: [] };
  }
}

export function followUpsFor(tools: string[]): string[] {
  const set = new Set(tools);
  const out: string[] = [];
  if (set.has("get_portfolio_overview")) out.push("How has it performed against the benchmark?", "Check it against the mandate");
  if (set.has("get_performance")) out.push("Which securities contributed most?", "Does the allocation match the risk profile?");
  if (set.has("check_mandate")) out.push("Prepare a rebalance proposal", "Show data-quality issues for this scope");
  if (set.has("check_investor_fit")) out.push("Show the investor's goals progress", "Is the risk assessment current?");
  if (set.has("get_data_quality") || set.has("get_reconciliation")) out.push("What should operations fix first?");
  if (set.has("get_investor_profile")) out.push("Analyse this investor's portfolio", "Do the holdings match their preferences?");
  if (set.has("prepare_rebalance")) out.push("Why these trades?", "Draft a note to the client");
  if (out.length === 0) out.push("Analyse my portfolio", "Check my mandate limits");
  return [...new Set(out)].slice(0, 3);
}
