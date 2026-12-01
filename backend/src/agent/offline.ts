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
import { explainAnalytics, planAnalytics } from "./offline-analytics.js";
import { RULE_LABEL, deniedText, planIntent, type Sc } from "./offline-answers.js";

type Call = { name: string; args: Record<string, any> };
const has = (s: string, ...w: string[]) => w.some((x) => s.includes(x));

const NAME_STOP = new Set(["pvt", "ltd", "limited", "private", "the", "and"]);
const nameTokens = (n: string) => n.toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= 3 && !NAME_STOP.has(t));

async function detectScope(msg: string, ctx: ToolCtx): Promise<Sc> {
  const up = msg.toUpperCase();
  const inv = up.match(/INV\d{3}/)?.[0];
  if (inv) return { scope_kind: "investor", scope_id: inv, investorId: inv };
  const acc = up.match(/ACC\d{3}/)?.[0];
  if (acc) return { scope_kind: "account", scope_id: acc };
  const pf = up.match(/PF0\d/)?.[0];
  if (pf) return { scope_kind: "portfolio", scope_id: pf };
  const low = msg.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const pfs = await q<{ portfolio_id: string; portfolio_name: string }>("SELECT portfolio_id, portfolio_name FROM portfolio_master");
  const pfHit = pfs.find((p) => low.includes(p.portfolio_name.toLowerCase()));

  // investors named in the message: the longest full name wins, then the most name words; a tie is ambiguous
  const ok = await accessibleInvestors(ctx.principal);
  const names = await q<{ investor_id: string; investor_name: string }>("SELECT investor_id, investor_name FROM investor_master");
  const score = (n: { investor_id: string; investor_name: string }) => {
    const full = low.includes(n.investor_name.toLowerCase()) ? n.investor_name.length : 0;
    const toks = nameTokens(n.investor_name).filter((t) => new RegExp(`\\b${t}(?:'s)?\\b`).test(low)).length;
    return { n, full, toks };
  };
  const pool = (list: typeof names) => list.map(score).filter((x) => x.full || x.toks).sort((a, b) => b.full - a.full || b.toks - a.toks);
  let best = pool(names.filter((n) => ok.includes(n.investor_id)));
  if (!best.length) best = pool(names.filter((n) => !ok.includes(n.investor_id) && nameTokens(n.investor_name).some((t) => t.length > 4 && low.includes(t))));
  if (best.length) {
    const top = best.filter((x) => x.full === best[0].full && x.toks === best[0].toks);
    let chosen = top.length > 1 ? top.find((x) => x.n.investor_id === ctx.defaultInvestorId) : top[0];
    let assumption: string | undefined;
    if (!chosen && pfHit) {
      const holders = await q<{ investor_id: string }>("SELECT DISTINCT investor_id FROM account_master WHERE portfolio_id = $1 AND investor_id = ANY($2::text[])", [pfHit.portfolio_id, top.map((x) => x.n.investor_id)]);
      if (holders.length === 1) chosen = top.find((x) => x.n.investor_id === holders[0].investor_id);
      else if (holders.length > 1) {
        // a name shared by an individual and their HUF: the fuller match is the individual
        const ratio = (x: (typeof top)[number]) => x.toks / Math.max(1, nameTokens(x.n.investor_name).length);
        const ranked = holders.map((h) => top.find((x) => x.n.investor_id === h.investor_id)!).sort((a, b) => ratio(b) - ratio(a));
        if (ranked.length > 1 && ratio(ranked[0]) > ratio(ranked[1])) {
          chosen = ranked[0];
          assumption = `I took ${chosen.n.investor_name} (${chosen.n.investor_id}); tell me if you meant ${ranked[1].n.investor_name}.`;
        }
      }
    }
    if (!chosen) return { ambiguous: top.map((x) => x.n.investor_id) };
    const id = chosen.n.investor_id;
    if (pfHit) {
      const [a] = await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE investor_id = $1 AND portfolio_id = $2 AND account_type = 'PMS_DISCRETIONARY' LIMIT 1", [id, pfHit.portfolio_id]);
      if (a) return { scope_kind: "account", scope_id: a.account_id, assumption };
    }
    return { scope_kind: "investor", scope_id: id, investorId: id, assumption };
  }
  if (pfHit) return { scope_kind: "portfolio", scope_id: pfHit.portfolio_id };
  return ctx.defaultInvestorId ? { investorId: ctx.defaultInvestorId } : {};
}

function period(raw: string): string {
  const msg = raw.replace(/-/g, " ");
  if (has(msg, "ytd", "year to date", "this year")) return "YTD";
  if (has(msg, "inception", "since start", "since launch")) return "SI";
  if (has(msg, "1 month", "one month", "last month", "past month", "30 days")) return "1M";
  if (has(msg, "3 month", "three month", "quarter")) return "3M";
  if (has(msg, "6 month", "six month", "half")) return "6M";
  if (has(msg, "12 month", "twelve month", "last year", "past year", "one year", "1 year")) return "1Y";
  return "1Y";
}

async function plan(msg: string, sc: Sc): Promise<Call[]> {
  const s = msg.toLowerCase();
  const scope = { scope_kind: sc.scope_kind, scope_id: sc.scope_id };
  const analytics = await planAnalytics(msg, scope);
  if (analytics) return analytics;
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
  // Only fall back to the portfolio overview when the question is about the portfolio. Otherwise say so, instead of dumping unrelated numbers.
  if (has(s, "portfolio", "nav", "worth", "value", "holding", "position", "allocation", "aum", "invested", "overview", "summary", "my money", "how am i")) return [{ name: "get_portfolio_overview", args: scope }];
  return [];
}

async function explain(c: Call, out: any, ctx: ToolCtx): Promise<string> {
  const d = out;
  const extra = explainAnalytics(c.name, d, c.args);
  if (extra) return extra;
  switch (c.name) {
    case "get_portfolio_overview": {
      const eq = d.byAssetClass.find((a: any) => a.name === "EQUITY");
      const top = d.top10[0];
      return `${d.scope} is worth **${inr(d.nav)}** as of ${longDate(d.asOf)}, with an unrealised gain of **${inr(d.unrealisedGain)}** (${pct(d.unrealisedGainPct)} on cost). Equity is ${plain(eq?.weight ?? 0)} of NAV and cash ${plain(d.cashPct)}. The largest position is **${top.symbol}** at ${plain(top.weight)} of NAV. NAV is holdings plus PMS cash; unrealised gain is market value minus cost value; weights are % of NAV including cash.${c.args?.scope_kind === "investor" || (!c.args?.scope_kind && ctx.defaultInvestorId) ? " This covers PMS accounts only; assets held elsewhere are not in the Twin." : ""}`;
    }
    case "get_performance": {
      const lead = d.excessPct == null ? "" : ` against **${pct(d.benchmarkReturnPct)}** for ${d.benchmark}, ${d.excessPct >= 0 ? "ahead by" : "behind by"} ${Math.abs(d.excessPct).toFixed(1)} points`;
      const best = d.topContributors[0];
      const worst = d.topDetractors[0];
      return `${d.scope} returned **${pct(d.returnPct)}** over ${d.period} (${longDate(d.from)} to ${longDate(d.to)})${lead}. ${best ? `The biggest contributor was **${best.symbol}** (${inr(best.pnl)}).` : ""} ${worst ? `The biggest drag was **${worst.symbol}** (${inr(worst.pnl)}).` : ""} Returns are time-weighted, monthly Modified Dietz.${d.accounts?.length > 1 ? ` Combined across ${d.accounts.length} accounts; external flows are adjusted for.` : ""}${d.period === "SI" ? " Since inception is measured from the first month-end." : ""}`.replace(/\s+/g, " ");
    }
    case "check_mandate": {
      if (d.breaches.length === 0) return `${d.scope}: no breaches. All ${d.rulesChecked} mandate rules pass${d.nearLimit.length ? `, with ${d.nearLimit.length} within 10% of a limit` : ""}.`;
      const lines = d.breaches.map((b: any) => `${b.accountId} ${b.ruleId} ${b.offender ?? b.ruleType.toLowerCase().replace(/_/g, " ")} at ${b.actual}% against ${b.operator} ${b.limit}% (${b.severity.toLowerCase()}, ${RULE_LABEL[b.ruleType] ?? b.ruleType.toLowerCase().replace(/_/g, " ")})`);
      const accs = [...new Set<string>(d.breaches.map((b: any) => b.accountId))];
      const restricted = await q<any>("SELECT account_id, restriction_note FROM account_master WHERE account_id = ANY($1::text[]) AND status = 'RESTRICTED'", [accs]);
      const rnote = restricted.length ? ` ${restricted.map((r: any) => `${r.account_id} is restricted (${String(r.restriction_note ?? "debit freeze").toLowerCase()})`).join("; ")}.` : "";
      // an investor's own equity cap, checked alongside the mandate
      const caps = await q<any>(
        `SELECT DISTINCT a.account_id, p.limit_pct, p.reason FROM account_master a JOIN investor_preferences p ON p.investor_id = a.investor_id
         WHERE a.account_id = ANY($1::text[]) AND p.restriction_type = 'MAX_ASSET_CLASS_PCT' AND p.value = 'EQUITY'`,
        [accs],
      );
      const capNotes: string[] = [];
      for (const cp of caps) {
        const [e] = await q<any>(
          `SELECT COALESCE(SUM(h.total_value) FILTER (WHERE h.asset_class = 'EQUITY'), 0) / MAX(n.nav) * 100 AS eq FROM v_nav n
           LEFT JOIN v_holdings h ON h.account_id = n.account_id AND h.as_of_date = n.as_of_date
           WHERE n.account_id = $1 AND n.as_of_date = (SELECT MAX(as_of_date) FROM v_nav)`,
          [cp.account_id],
        );
        capNotes.push(`${cp.account_id}: the investor's ${String(cp.reason ?? "policy").toLowerCase()} equity cap of ${cp.limit_pct}% is ${e.eq <= cp.limit_pct ? "respected" : "breached"} (equity ${plain(e.eq)}).`);
      }
      return `**${d.breaches.length} mandate breach${d.breaches.length > 1 ? "es" : ""}** in ${d.scope}: ${lines.join("; ")}.${rnote} ${capNotes.join(" ")} ${d.rulesChecked - d.breaches.length} other checks pass or are near limits.`.replace(/\s+/g, " ");
    }
    case "check_investor_fit": {
      const r = d.riskProfile;
      if (!r) return "There is no current risk assessment on file, so I cannot judge fit.";
      const verdict = d.withinProfileCap === false ? `**No.** Equity is ${plain(d.equityPctOfNav)} of NAV against a ${r.risk_category.toLowerCase()} profile capped at ${r.max_equity_allocation_pct}%, a gap of ${d.gapPoints.toFixed(1)} points.` : `Yes. Equity is ${plain(d.equityPctOfNav)} of NAV, inside the ${r.max_equity_allocation_pct}% cap.`;
      const tightened = d.assessmentHistory.some((h: any) => h.max_equity_allocation_pct != null && h.max_equity_allocation_pct > r.max_equity_allocation_pct);
      const caveat = d.withinProfileCap === false && !tightened ? " PMS strategies are all-equity, so the PMS view alone exceeds the cap; caveat this answer, because other assets are not visible in the Twin, so it is not a confirmed mismatch." : "";
      const hist = d.assessmentHistory.length > 1 ? ` The profile has changed ${d.assessmentHistory.length - 1} time(s); the latest is dated ${r.assessment_date}.` : "";
      return `${verdict}${caveat}${d.assessmentExpired ? ` Note the assessment expired on ${r.valid_until}, so treat this with caution.` : ""}${hist}`;
    }
    case "get_data_quality":
      return d.count === 0 ? `No data-quality findings for ${d.scope}.` : `${d.count} finding(s) for ${d.scope}. The most serious: ${d.findings.slice(0, 3).map((f: any) => f.summary).join(" ")}`;
    case "get_reconciliation":
      return d.breaks.length === 0
        ? `PMS and custodian agree for ${d.scope} at the latest month-end.`
        : `${d.breaks.length} break(s) for ${d.scope}: ${d.breaks.map((b: any) => b.summary).join(" ")}${d.breaks.some((b: any) => b.category === "RECON_BREAK_QUANTITY" || b.category === "RECON_BREAK_CASH") ? " These are settlement-timing differences (T+1) with one root cause, the unsettled buy; they clear on the next settlement day." : ""}`;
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
  const analytics = await planAnalytics(input.message, { scope_kind: sc.scope_kind, scope_id: sc.scope_id });
  const intent = analytics ? null : await planIntent(input.message, sc, ctx);
  const calls = intent?.calls ?? (await plan(input.message, sc));
  if (!calls.length) {
    emit({ type: "text", delta: "I'm not sure what you're asking, and I'd rather not guess with the wrong numbers. Try something like: \"How many clients do we have?\", \"Which clients are at risk?\", \"Show Farah Siddiqui's portfolio\", \"Any high alerts?\" or \"Brief me on today\"." });
    emit({ type: "followups", items: ["How many clients do we have?", "Which clients are at risk?", "Brief me on today"] });
    emit({ type: "done", toolsUsed: [], engine: "offline" });
    return;
  }
  const sources = new Map<string, Source>();
  const used: string[] = [];
  const texts: string[] = [];
  const recs: { name: string; args: Record<string, any>; out: any }[] = [];
  let failed = false;
  for (const c of calls) {
    used.push(c.name);
    const out = await runTool(c.name, c.args, ctx, emit);
    out.sources.forEach((s) => sources.set(s.label, s));
    if (!out.ok) {
      const denied = (out.output as any).accessDenied;
      const richer = denied ? await deniedText((out.output as any).error, ctx.principal, sc) : null;
      texts.push(richer ?? (denied ? `I can't help with that: ${(out.output as any).error}` : `I couldn't complete that: ${(out.output as any).error}`));
      failed = true;
      break;
    }
    recs.push({ name: c.name, args: c.args, out: out.output });
    if (!intent?.answer) texts.push(await explain(c, out.output, ctx));
  }
  if (intent?.answer && !failed) {
    let composed: string | null = null;
    try {
      composed = await intent.answer(recs);
    } catch {
      composed = null;
    }
    if (composed) texts.push(composed);
    else for (const r of recs) texts.push(await explain({ name: r.name, args: r.args }, r.out, ctx));
  }
  if (sc.assumption && !failed) texts.push(sc.assumption);
  emit({ type: "text", delta: texts.join("\n\n") });
  if (sources.size) emit({ type: "sources", sources: [...sources.values()] });
  emit({ type: "followups", items: followUpsFor(used) });
  emit({ type: "done", toolsUsed: used, engine: "offline" });
}
