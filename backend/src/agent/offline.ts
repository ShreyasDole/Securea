// Offline planner: routes a question to the same tools the model would use, then explains the
// results from a template. Used when no GEMINI_API_KEY is set (and as a fallback if the model fails).
import { q } from "../db/client.js";
import { accessibleInvestors } from "../auth/principal.js";
import { OFFLINE_ROUTES, toolByName, type ToolCtx } from "../tools/index.js";
import type { Source } from "../blocks.js";
import { inr, pct, plain, longDate } from "../format.js";
import { followUpsFor, runTool } from "./run-tool.js";
import type { AgentEvent } from "./types.js";
import type { AgentInput } from "./agent.js";

type Call = { name: string; args: Record<string, any> };
const has = (s: string, ...w: string[]) => w.some((x) => s.includes(x));

async function detectScope(msg: string, ctx: ToolCtx): Promise<{ scope_kind?: string; scope_id?: string; investorId?: string }> {
  const up = msg.toUpperCase();
  const inv = up.match(/INV\d{3}/)?.[0];
  if (inv) return { scope_kind: "investor", scope_id: inv, investorId: inv };
  const acc = up.match(/ACC\d{3}/)?.[0];
  if (acc) return { scope_kind: "account", scope_id: acc };
  const pf = up.match(/PF0\d/)?.[0];
  if (pf) return { scope_kind: "portfolio", scope_id: pf };
  const low = msg.toLowerCase();
  const pfs = await q<{ portfolio_id: string; portfolio_name: string }>("SELECT portfolio_id, portfolio_name FROM portfolio_master");
  const hit = pfs.find((p) => low.includes(p.portfolio_name.toLowerCase()));
  if (hit) return { scope_kind: "portfolio", scope_id: hit.portfolio_id };
  const ok = await accessibleInvestors(ctx.principal);
  const names = await q<{ investor_id: string; investor_name: string }>("SELECT investor_id, investor_name FROM investor_master");
  const byName = names
    .filter((n) => ok.includes(n.investor_id))
    .map((n) => ({ n, score: n.investor_name.toLowerCase().split(/\s+/).filter((t) => t.length > 3 && low.includes(t)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)[0];
  if (byName) return { scope_kind: "investor", scope_id: byName.n.investor_id, investorId: byName.n.investor_id };
  // a named investor the user cannot see: let the tool refuse explicitly
  const forbidden = names.find((n) => !ok.includes(n.investor_id) && n.investor_name.toLowerCase().split(/\s+/).some((t) => t.length > 4 && low.includes(t)));
  if (forbidden) return { scope_kind: "investor", scope_id: forbidden.investor_id, investorId: forbidden.investor_id };
  return {};
}

function period(msg: string): string {
  if (has(msg, "ytd", "year to date", "this year")) return "YTD";
  if (has(msg, "inception", "since start", "since launch")) return "SI";
  if (has(msg, "1 month", "one month", "last month")) return "1M";
  if (has(msg, "3 month", "three month", "quarter")) return "3M";
  if (has(msg, "6 month", "six month", "half")) return "6M";
  return "1Y";
}

async function plan(msg: string, sc: Awaited<ReturnType<typeof detectScope>>): Promise<Call[]> {
  const s = msg.toLowerCase();
  const scope = { scope_kind: sc.scope_kind, scope_id: sc.scope_id };
  if (has(s, "place a trade", "buy ", "sell ", "execute", "transfer money", "move money", "wire")) {
    return [{ name: "propose_action", args: { action: has(s, "transfer", "move money", "wire") ? "MOVE_MONEY" : "PLACE_TRADE" } }];
  }
  // Module routes (predictions, alerts, approvals, documents, ...) come after the trade/money refusal and before the built-in rules.
  const route = OFFLINE_ROUTES.find((r) => r.match(s));
  if (route) return route.plan(s, sc);
  if (has(s, "rebalanc")) {
    const calls: Call[] = [{ name: "check_mandate", args: scope }];
    if (sc.scope_kind === "account") calls.push({ name: "prepare_rebalance", args: { account_id: sc.scope_id } });
    return calls;
  }
  if (has(s, "mandate", "limit", "breach", "compliance", "within")) return [{ name: "check_mandate", args: scope }];
  if (has(s, "risk profile", "match my risk", "suitab", "fit ", "risk-fit")) return [{ name: "check_investor_fit", args: { investor_id: sc.investorId } }];
  if (has(s, "reconcil", "custodian", "break", "settle")) return [{ name: "get_reconciliation", args: scope }];
  if (has(s, "data quality", "twin health", "missing", "stale", "conflict", "duplicate", "issues")) return [{ name: "get_data_quality", args: scope }];
  if (has(s, "goal", "retire", "on track")) return [{ name: "get_goal_progress", args: { investor_id: sc.investorId } }];
  if (has(s, "kyc", "profile", "who is", "tell me about")) return [{ name: "get_investor_profile", args: { investor_id: sc.investorId } }];
  if (has(s, "dividend", "fee", "transaction", "traded", "bought")) {
    const types = has(s, "dividend") ? ["DIVIDEND"] : has(s, "fee") ? ["MANAGEMENT_FEE"] : undefined;
    return [{ name: "get_transactions", args: { ...scope, types, from: "2025-12-31" } }];
  }
  if (has(s, "return", "perform", "benchmark", "decline", "decreas", "contribut", "attribution")) return [{ name: "get_performance", args: { ...scope, period: period(s) } }];
  return [{ name: "get_portfolio_overview", args: scope }];
}

function explain(c: Call, out: any, ctx: ToolCtx): string {
  const d = out;
  switch (c.name) {
    case "get_portfolio_overview": {
      const eq = d.byAssetClass.find((a: any) => a.name === "EQUITY");
      const top = d.top10[0];
      return `${d.scope} is worth **${inr(d.nav)}** as of ${longDate(d.asOf)}, with an unrealised gain of **${inr(d.unrealisedGain)}** (${pct(d.unrealisedGainPct)} on cost). Equity is ${plain(eq?.weight ?? 0)} of NAV and cash ${plain(d.cashPct)}. The largest position is **${top.symbol}** at ${plain(top.weight)} of NAV. Weights are % of NAV including cash.`;
    }
    case "get_performance": {
      const lead = d.excessPct == null ? "" : ` against **${pct(d.benchmarkReturnPct)}** for ${d.benchmark}, ${d.excessPct >= 0 ? "ahead by" : "behind by"} ${Math.abs(d.excessPct).toFixed(1)} points`;
      const best = d.topContributors[0];
      const worst = d.topDetractors[0];
      return `${d.scope} returned **${pct(d.returnPct)}** over ${d.period} (${longDate(d.from)} to ${longDate(d.to)})${lead}. ${best ? `The biggest contributor was **${best.symbol}** (${inr(best.pnl)}).` : ""} ${worst ? `The biggest drag was **${worst.symbol}** (${inr(worst.pnl)}).` : ""} Returns are time-weighted, monthly Modified Dietz.`.replace(/\s+/g, " ");
    }
    case "check_mandate": {
      if (d.breaches.length === 0) return `${d.scope}: all ${d.rulesChecked} mandate rules pass${d.nearLimit.length ? `, with ${d.nearLimit.length} within 10% of a limit` : ""}.`;
      const lines = d.breaches.slice(0, 4).map((b: any) => `${b.accountId}: ${b.offender ?? b.ruleType} at ${b.actual}% against ${b.operator} ${b.limit}% (${b.severity.toLowerCase()})`);
      return `**${d.breaches.length} mandate breach${d.breaches.length > 1 ? "es" : ""}** in ${d.scope}: ${lines.join("; ")}. ${d.rulesChecked - d.breaches.length} other checks pass or are near limits.`;
    }
    case "check_investor_fit": {
      const r = d.riskProfile;
      if (!r) return "There is no current risk assessment on file, so I cannot judge fit.";
      const verdict = d.withinProfileCap === false ? `**No.** Equity is ${plain(d.equityPctOfNav)} of NAV against a ${r.risk_category.toLowerCase()} profile capped at ${r.max_equity_allocation_pct}%, a gap of ${d.gapPoints.toFixed(1)} points.` : `Yes. Equity is ${plain(d.equityPctOfNav)} of NAV, inside the ${r.max_equity_allocation_pct}% cap.`;
      const hist = d.assessmentHistory.length > 1 ? ` The profile has changed ${d.assessmentHistory.length - 1} time(s); the latest is dated ${r.assessment_date}.` : "";
      return `${verdict}${d.assessmentExpired ? ` Note the assessment expired on ${r.valid_until}, so treat this with caution.` : ""}${hist}`;
    }
    case "get_data_quality":
      return d.count === 0 ? `No data-quality findings for ${d.scope}.` : `${d.count} finding(s) for ${d.scope}. The most serious: ${d.findings.slice(0, 3).map((f: any) => f.summary).join(" ")}`;
    case "get_reconciliation":
      return d.breaks.length === 0 ? `PMS and custodian agree for ${d.scope} at the latest month-end.` : `${d.breaks.length} break(s) for ${d.scope}: ${d.breaks.map((b: any) => b.summary).join(" ")}`;
    case "get_goal_progress":
      return d.goals.length === 0 ? "No active goals on file." : d.goals.map((g: any) => `**${g.name}**: ${g.requiredCagrPct == null ? "no target date, so the horizon is unknown" : `${inr(g.target)} by ${g.targetDate} needs ${plain(g.requiredCagrPct)} a year from the PMS assets alone`}.`).join(" ") + " Indicative only.";
    case "get_investor_profile": {
      const i = d.investor;
      return `**${i.investor_name}** (${i.investor_id}), ${i.investor_classification}. KYC is ${i.kyc_status.toLowerCase()}. ${d.flags.length ? `Points to note: ${d.flags.join("; ")}.` : "No open flags."}`;
    }
    case "get_transactions":
      return `${d.totalsByType.length ? d.totalsByType.map((t: any) => `${t.n} ${t.txn_type.toLowerCase().replace(/_/g, " ")} totalling ${inr(t.total)}`).join(", ") : "No transactions in that range"} for ${d.scope} between ${d.from} and ${d.to}.`;
    case "propose_action":
      return d.allowed ? `${d.label} is allowed for your role${d.requiresApproval ? " but needs human approval" : ""}.` : d.note ?? "That is not available.";
    case "prepare_rebalance":
      return d.trades.length ? `I prepared a rebalance proposal for ${d.accountName}: ${d.trades.map((t: any) => `sell ${t.qty.toLocaleString("en-IN")} ${t.symbol}`).join(", ")}. It is a proposal only and needs the portfolio manager's approval. ${d.notes.join(" ")}` : `No automatic proposal: ${d.notes.join(" ") || "no hard breaches to cure."}`;
    default: {
      const t = toolByName.get(c.name);
      return t?.explain ? t.explain(d, ctx) : "Done.";
    }
  }
}

export async function offlineRun(input: AgentInput, ctx: ToolCtx, emit: (e: AgentEvent) => void) {
  const sc = await detectScope(input.message, ctx);
  const calls = await plan(input.message, sc);
  const sources = new Map<string, Source>();
  const used: string[] = [];
  const texts: string[] = [];
  for (const c of calls) {
    used.push(c.name);
    const out = await runTool(c.name, c.args, ctx, emit);
    out.sources.forEach((s) => sources.set(s.label, s));
    if (!out.ok) {
      texts.push((out.output as any).accessDenied ? `I can't help with that: ${(out.output as any).error}` : `I couldn't complete that: ${(out.output as any).error}`);
      break;
    }
    texts.push(explain(c, out.output, ctx));
  }
  emit({ type: "text", delta: texts.join("\n\n") });
  if (sources.size) emit({ type: "sources", sources: [...sources.values()] });
  emit({ type: "followups", items: followUpsFor(used) });
  emit({ type: "done", toolsUsed: used, engine: "offline" });
}
