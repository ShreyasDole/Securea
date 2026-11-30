// Turns a person's InvestorState into a Brief (what happened, trends, strengths, weaknesses, actions) and diffs two states
// into change events. All of it is rule-based over computed facts, with the evidence attached. Gemini only phrases the narrative.
import { generateOnce } from "../llm/gemini.js";
import type { ActionSuggestion, Brief, InvestorState, Insight, MarketIntelItem, SeriesPoint, TrendNote, TwinEvent } from "./types.js";

const inr = (n: number) => `${n < 0 ? "-" : ""}₹${Math.abs(n) >= 1e7 ? (Math.abs(n) / 1e7).toFixed(2) + " Cr" : Math.abs(n) >= 1e5 ? (Math.abs(n) / 1e5).toFixed(2) + " L" : Math.round(Math.abs(n)).toLocaleString("en-IN")}`;
const pp = (n: number | null | undefined) => (n == null ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}`);
const ret = (s: InvestorState, p: string) => s.returns.find((r) => r.period === p);
const ruleTag = (r: InvestorState["mandate"]["rules"][number]) => `${r.strategy}: ${r.ruleType.replace(/_/g, " ").toLowerCase()}${r.offender ? " " + r.offender : ""}`;
const who = (s: InvestorState) => `${s.name} (${s.investorId})`;

// ── Change events ────────────────────────────────────────────────────────────

export function diffStates(prev: InvestorState | null, cur: InvestorState): TwinEvent[] {
  const id = cur.investorId;
  if (!prev) return [{ investorId: id, kind: "MONITORING_STARTED", severity: "low", title: `Monitoring started for ${cur.name}`, detail: `Baseline: ${inr(cur.nav)} across ${cur.accounts.length} account(s), health ${cur.health.score}/100 (${cur.health.label}), as of ${cur.asOf}.` }];
  const ev: TwinEvent[] = [];
  const push = (kind: string, severity: TwinEvent["severity"], title: string, detail: string, evidence?: Record<string, unknown>) => ev.push({ investorId: id, kind, severity, title, detail, evidence });

  const prevRules = new Map(prev.mandate.rules.map((r) => [`${r.accountId}|${r.ruleId}`, r]));
  for (const r of cur.mandate.rules) {
    const was = prevRules.get(`${r.accountId}|${r.ruleId}`)?.status ?? "PASS";
    if (was === r.status) continue;
    const worse = r.status === "BREACH" || (r.status === "NEAR" && was === "PASS");
    push(worse ? "MANDATE_WORSENED" : "MANDATE_IMPROVED", r.status === "BREACH" ? (r.severity === "HARD" ? "high" : "medium") : worse ? "medium" : "low", `${ruleTag(r)}: ${was} → ${r.status}`, r.detail + (r.limit != null ? ` (limit ${r.operator} ${r.limit}%)` : ""), { ruleId: r.ruleId, accountId: r.accountId, from: was, to: r.status });
  }

  const prevGoals = new Map(prev.goals.map((g) => [g.goalId, g]));
  for (const g of cur.goals) {
    const was = prevGoals.get(g.goalId)?.status;
    if (was && was !== g.status) push("GOAL_STATUS", g.status === "AT_RISK" ? "high" : g.status === "STRETCH" ? "medium" : "low", `Goal "${g.name}": ${was.replace("_", " ").toLowerCase()} → ${g.status.replace("_", " ").toLowerCase()}`, g.why);
  }

  if (prev.risk.withinCap !== false && cur.risk.withinCap === false) push("RISK_CAP_CROSSED", "medium", "Equity above the risk-profile cap", `Equity ${cur.risk.equityPct}% vs cap ${cur.risk.maxEquityPct}% (PMS assets only).`);
  if (prev.risk.withinCap === false && cur.risk.withinCap === true) push("RISK_CAP_CLEARED", "low", "Equity back within the risk-profile cap", `Equity ${cur.risk.equityPct}% vs cap ${cur.risk.maxEquityPct}%.`);
  if (!prev.risk.stale && cur.risk.stale) push("RISK_EXPIRED", "medium", "Risk assessment has expired", `Valid until ${cur.risk.validUntil}.`);
  if (prev.kycStatus !== cur.kycStatus) push("KYC_CHANGED", cur.kycStatus === "VERIFIED" ? "low" : "high", `KYC ${prev.kycStatus.toLowerCase()} → ${cur.kycStatus.toLowerCase()}`, "KYC status changed in the source system.");

  const scoreMove = cur.health.score - prev.health.score;
  if (Math.abs(scoreMove) >= 3) push(scoreMove < 0 ? "HEALTH_DOWN" : "HEALTH_UP", scoreMove <= -8 ? "high" : scoreMove < 0 ? "medium" : "low", `Health ${prev.health.score} → ${cur.health.score}`, cur.health.components.slice(0, 3).map((c) => `${c.name}: ${c.why}`).join("; ") || "No open deductions.");

  const navMove = prev.nav ? ((cur.nav - prev.nav) / prev.nav) * 100 : 0;
  if (Math.abs(navMove) >= 1.5) push("NAV_MOVE", Math.abs(navMove) >= 5 ? "medium" : "low", `Portfolio value ${navMove >= 0 ? "up" : "down"} ${Math.abs(navMove).toFixed(2)}%`, `${inr(prev.nav)} → ${inr(cur.nav)} (as of ${cur.asOf}).`);

  const e1 = ret(prev, "1Y")?.excessPct, e2 = ret(cur, "1Y")?.excessPct;
  if (e1 != null && e2 != null && Math.sign(e1) !== Math.sign(e2)) push("BENCHMARK_CROSS", e2 < 0 ? "medium" : "low", e2 < 0 ? "Fell behind the benchmark" : "Moved ahead of the benchmark", `1Y excess ${pp(e1)}pp → ${pp(e2)}pp.`);

  if (cur.concentration.top1 && prev.concentration.top1 && cur.concentration.top1.weight - prev.concentration.top1.weight >= 1.5) push("CONCENTRATION_UP", "medium", `${cur.concentration.top1.symbol} weight rising`, `${prev.concentration.top1.weight}% → ${cur.concentration.top1.weight}% of their holdings.`);

  if (cur.findings.dataHigh > prev.findings.dataHigh) push("NEW_HIGH_FINDINGS", "high", `${cur.findings.dataHigh - prev.findings.dataHigh} new high-severity data finding(s)`, cur.findings.top.filter((f) => f.severity === "high" && !f.category.includes("MANDATE")).slice(0, 3).map((f) => f.summary).join(" "));
  else if (cur.findings.dataHigh < prev.findings.dataHigh) push("FINDINGS_RESOLVED", "low", `${prev.findings.dataHigh - cur.findings.dataHigh} high-severity finding(s) cleared`, `Data confidence ${prev.findings.confidence} → ${cur.findings.confidence}.`);

  if (cur.asOf !== prev.asOf) push("DATA_REFRESHED", "low", `New data as of ${cur.asOf}`, `Previous as-of ${prev.asOf}.`);
  return ev;
}

// ── Brief ────────────────────────────────────────────────────────────────────

function trends(s: InvestorState, series: SeriesPoint[]): TrendNote[] {
  const out: TrendNote[] = [];
  const m1 = ret(s, "1M"), m3 = ret(s, "3M"), y1 = ret(s, "1Y");
  if (m1 && m3) {
    const pace = m3.returnPct / 3;
    const dir = m1.returnPct > pace + 0.3 ? "up" : m1.returnPct < pace - 0.3 ? "down" : "flat";
    out.push({ id: "momentum", direction: dir, label: dir === "up" ? "Momentum building" : dir === "down" ? "Momentum fading" : "Steady pace", detail: `Last month ${pp(m1.returnPct)}% against a 3-month pace of ${pp(pace)}% per month.` });
  }
  if (m3?.excessPct != null && y1?.excessPct != null) {
    const dir = m3.excessPct > y1.excessPct / 4 + 0.3 ? "up" : m3.excessPct < y1.excessPct / 4 - 0.3 ? "down" : "flat";
    out.push({ id: "relative", direction: dir, label: dir === "up" ? "Relative strength improving" : dir === "down" ? "Relative strength slipping" : "Relative performance stable", detail: `3M excess ${pp(m3.excessPct)}pp, 1Y excess ${pp(y1.excessPct)}pp versus their blended benchmark.` });
  }
  const t = series.filter((p) => p.top1Pct != null);
  if (t.length >= 4) {
    const a = t[t.length - 4].top1Pct!, b = t[t.length - 1].top1Pct!;
    out.push({ id: "concentration", direction: b - a > 0.8 ? "up" : b - a < -0.8 ? "down" : "flat", label: b - a > 0.8 ? "Concentration rising" : b - a < -0.8 ? "Concentration easing" : "Concentration steady", detail: `Largest position ${a}% → ${b}% over three months.` });
  }
  const c = series.filter((p) => p.cashPct != null);
  if (c.length >= 4) {
    const a = c[c.length - 4].cashPct!, b = c[c.length - 1].cashPct!;
    out.push({ id: "cash", direction: b - a > 0.8 ? "up" : b - a < -0.8 ? "down" : "flat", label: b - a > 0.8 ? "Cash building" : b - a < -0.8 ? "Cash being deployed" : "Cash steady", detail: `Cash ${a}% → ${b}% of their portfolio.` });
  }
  if (series.length >= 7) {
    const a = series[series.length - 7].nav, b = series[series.length - 1].nav;
    out.push({ id: "nav", direction: b > a * 1.01 ? "up" : b < a * 0.99 ? "down" : "flat", label: b > a ? "Wealth under management growing" : "Wealth under management shrinking", detail: `${inr(a)} → ${inr(b)} over six months (includes deposits and withdrawals).` });
  }
  return out;
}

function strengths(s: InvestorState): Insight[] {
  const out: Insight[] = [];
  const y1 = ret(s, "1Y"), m3 = ret(s, "3M"), si = ret(s, "SI");
  const lead = y1?.excessPct != null ? (y1.excessPct > 0 ? y1 : null) : si?.excessPct != null && si.excessPct > 0 ? si : null;
  if (lead) out.push({ id: "alpha", title: `Ahead of their benchmark ${lead.period === "SI" ? "since inception" : "over " + lead.period}`, detail: `${lead.period} return ${pp(lead.returnPct)}% vs ${pp(lead.benchmarkPct)}% (${pp(lead.excessPct)}pp).`, weight: lead.excessPct! > 3 ? 3 : 2 });
  if (m3?.excessPct != null && m3.excessPct > 0.5) out.push({ id: "recent-alpha", title: "Recent outperformance", detail: `3M excess ${pp(m3.excessPct)}pp.`, weight: 1 });
  const onTrack = s.goals.filter((g) => g.status === "ON_TRACK");
  if (onTrack.length) out.push({ id: "goals-ok", title: `${onTrack.length} of ${s.goals.length} goals on track`, detail: onTrack.map((g) => g.name).join(", ") + ".", weight: onTrack.length === s.goals.length ? 3 : 2 });
  if (s.mandate.breach === 0 && s.mandate.rules.length) out.push({ id: "mandate-clean", title: "Within every mandate limit", detail: `${s.mandate.pass + s.mandate.near} of ${s.mandate.rules.length} checks pass across ${s.accounts.length} account(s).`, weight: 2 });
  if (s.risk.withinCap === true) out.push({ id: "risk-ok", title: "Within their risk profile", detail: `Equity ${s.risk.equityPct}% against a ${s.risk.maxEquityPct}% cap for ${String(s.risk.category).replace(/_/g, " ").toLowerCase()}.`, weight: 2 });
  if (s.accounts.length > 1) out.push({ id: "spread", title: `Spread across ${s.accounts.length} strategies`, detail: s.accounts.map((a) => `${a.strategy} ${a.sharePct}%`).join(", ") + ".", weight: 1 });
  if (s.concentration.effectivePositions >= 15 && s.concentration.top5Pct < 45) out.push({ id: "diversified", title: "Well diversified", detail: `About ${s.concentration.effectivePositions} effective positions; top five are ${s.concentration.top5Pct}%.`, weight: 1 });
  if (s.kycStatus === "VERIFIED" && s.risk.category && !s.risk.stale) out.push({ id: "paperwork", title: "KYC verified and risk profile current", detail: `Risk assessment valid until ${s.risk.validUntil}.`, weight: 1 });
  if (s.findings.confidence >= 90) out.push({ id: "clean-data", title: "Clean underlying data", detail: `Data confidence ${s.findings.confidence}/100.`, weight: 1 });
  if (s.contributors[0] && s.contributors[0].contributionPct > 0) out.push({ id: "top-contributor", title: `${s.contributors[0].symbol} is carrying returns`, detail: `Added ${inr(s.contributors[0].pnl)} over the last month.`, weight: 1 });
  return out.sort((a, b) => b.weight - a.weight);
}

function weaknesses(s: InvestorState): Insight[] {
  const out: Insight[] = [];
  for (const r of s.mandate.rules.filter((x) => x.status === "BREACH")) out.push({ id: `breach-${r.accountId}-${r.ruleId}`, title: `${r.severity === "HARD" ? "Hard" : "Soft"} mandate breach in ${ruleTag(r)}`, detail: `${r.detail}; limit ${r.operator} ${r.limit ?? "n/a"}% (account ${r.accountId}).`, weight: r.severity === "HARD" ? 3 : 2 });
  const near = s.mandate.rules.filter((x) => x.status === "NEAR");
  if (near.length) out.push({ id: "near", title: `${near.length} mandate rule(s) close to the limit`, detail: near.slice(0, 3).map((r) => `${ruleTag(r)} (${r.headroom}pp left)`).join("; ") + ".", weight: 1 });
  for (const g of s.goals.filter((x) => x.status === "AT_RISK")) out.push({ id: `goal-${g.goalId}`, title: `Goal at risk: ${g.name}`, detail: g.why, weight: g.priority <= 1 ? 3 : 2 });
  for (const g of s.goals.filter((x) => x.status === "STRETCH")) out.push({ id: `goal-${g.goalId}`, title: `Goal is a stretch: ${g.name}`, detail: g.why, weight: 1 });
  for (const g of s.goals.filter((x) => x.status === "UNKNOWN" && !x.targetDate)) out.push({ id: `goal-${g.goalId}`, title: `Goal has no target date: ${g.name}`, detail: "Progress cannot be judged without a horizon.", weight: 1 });
  if (s.risk.withinCap === false) out.push({ id: "risk-cap", title: "Equity above their risk-profile cap", detail: `Equity ${s.risk.equityPct}% vs a ${s.risk.maxEquityPct}% cap (${String(s.risk.category).replace(/_/g, " ").toLowerCase()}). Only PMS assets are visible, so treat as a prompt to review, not a confirmed mismatch.`, weight: 2 });
  if (!s.risk.category) out.push({ id: "no-risk", title: "No risk assessment on file", detail: "Suitability cannot be checked.", weight: 2 });
  else if (s.risk.stale) out.push({ id: "risk-stale", title: "Risk assessment has expired", detail: `Valid until ${s.risk.validUntil}; risk-fit answers carry a caveat.`, weight: 2 });
  if (s.kycStatus !== "VERIFIED") out.push({ id: "kyc", title: `KYC is ${s.kycStatus.toLowerCase()}`, detail: "Resolve before any new action.", weight: 3 });
  const y1 = ret(s, "1Y"), si = ret(s, "SI");
  const lag = y1?.excessPct != null ? (y1.excessPct < 0 ? y1 : null) : si?.excessPct != null && si.excessPct < 0 ? si : null;
  if (lag) out.push({ id: "lagging", title: `Behind their benchmark ${lag.period === "SI" ? "since inception" : "over " + lag.period}`, detail: `${lag.period} return ${pp(lag.returnPct)}% vs ${pp(lag.benchmarkPct)}% (${pp(lag.excessPct)}pp).`, weight: lag.excessPct! < -3 ? 3 : 2 });
  if (s.concentration.top1 && s.concentration.top1.weight > 12) out.push({ id: "single-name", title: `Heavy in ${s.concentration.top1.symbol}`, detail: `${s.concentration.top1.weight}% of their holdings; top five are ${s.concentration.top5Pct}%.`, weight: s.concentration.top1.weight > 18 ? 3 : 2 });
  for (const a of s.accounts.filter((x) => x.status === "RESTRICTED")) out.push({ id: `restricted-${a.accountId}`, title: `Account ${a.accountId} is restricted`, detail: a.restrictionNote ?? "See account notes.", weight: 2 });
  if (s.maxDrawdownPct < -10) out.push({ id: "drawdown", title: "Deep drawdown in history", detail: `Peak-to-trough ${s.maxDrawdownPct}% on month-end value.`, weight: 2 });
  if (s.findings.dataHigh > 0) out.push({ id: "data-high", title: `${s.findings.dataHigh} high-severity data finding(s)`, detail: s.findings.top.filter((f) => f.severity === "high" && !f.category.includes("MANDATE")).slice(0, 2).map((f) => f.summary).join(" "), weight: 2 });
  else if (s.findings.confidence < 90) out.push({ id: "data-conf", title: "Data confidence below 90", detail: `Confidence ${s.findings.confidence}/100 with ${s.findings.medium + s.findings.low} open findings.`, weight: 1 });
  if (s.netWorth.conflict) out.push({ id: "networth-conflict", title: "Net-worth sources disagree", detail: "Two sources report different net worth for the same date.", weight: 1 });
  if (s.staleAccounts.length) out.push({ id: "stale", title: "Stale prices", detail: `${s.staleAccounts.length} account(s) carry prices older than ${s.asOf}.`, weight: 1 });
  if (s.detractors[0] && s.detractors[0].pnl < 0) out.push({ id: "detractor", title: `${s.detractors[0].symbol} is the biggest detractor`, detail: `Cost ${inr(Math.abs(s.detractors[0].pnl))} over the last month.`, weight: 1 });
  return out.sort((a, b) => b.weight - a.weight);
}

function actions(s: InvestorState, weak: Insight[]): ActionSuggestion[] {
  const out: ActionSuggestion[] = [];
  for (const r of s.mandate.rules.filter((x) => x.status === "BREACH")) out.push({ id: `fix-${r.accountId}-${r.ruleId}`, title: `Cure breach: ${ruleTag(r)}`, why: `${r.detail}; limit ${r.operator} ${r.limit}%.`, chatPrompt: `Prepare a rebalance for ${who(s)} account ${r.accountId} that cures the ${r.ruleType} breach (${r.actual}% vs limit ${r.limit}%). Show the trades and the post-trade mandate check, and route it for approval.`, weight: r.severity === "HARD" ? 3 : 2 });
  for (const g of s.goals.filter((x) => x.status === "AT_RISK" || x.status === "STRETCH")) out.push({ id: `goal-${g.goalId}`, title: `Review the plan for "${g.name}"`, why: g.why, chatPrompt: `${who(s)} has the goal "${g.name}" (target ${inr(g.target)}${g.targetDate ? " by " + g.targetDate : ""}). Show progress, what return is required, and what changes would improve the odds.`, weight: g.status === "AT_RISK" ? 3 : 1 });
  if (weak.some((w) => w.id === "risk-stale" || w.id === "no-risk")) out.push({ id: "risk-review", title: "Schedule a risk reassessment", why: "The current assessment is missing or expired.", chatPrompt: `What does ${who(s)}'s risk profile history look like, and is the current portfolio suitable while the assessment is out of date?`, weight: 2 });
  if (weak.some((w) => w.id === "risk-cap")) out.push({ id: "risk-cap", title: "Review equity against the risk profile", why: `Equity ${s.risk.equityPct}% vs cap ${s.risk.maxEquityPct}%.`, chatPrompt: `Check whether ${who(s)}'s equity allocation fits their risk profile and, if not, propose how to bring it within the cap.`, weight: 2 });
  if (weak.some((w) => w.id === "lagging")) out.push({ id: "review-lag", title: "Review why returns are lagging", why: "Underperforming the blended benchmark.", chatPrompt: `Why is ${who(s)} lagging their benchmark? Break down contributors, detractors and attribution by strategy.`, weight: 2 });
  if (weak.some((w) => w.id === "single-name") && s.concentration.top1) out.push({ id: "trim-top", title: `Consider trimming ${s.concentration.top1.symbol}`, why: `${s.concentration.top1.weight}% of their holdings.`, chatPrompt: `Propose trimming ${s.concentration.top1.symbol} for ${who(s)} to reduce concentration. Check the mandates and investor restrictions before proposing.`, weight: 2 });
  if (weak.some((w) => w.id === "kyc")) out.push({ id: "kyc", title: "Resolve KYC", why: `KYC is ${s.kycStatus.toLowerCase()}.`, chatPrompt: `What is outstanding on ${who(s)}'s KYC, and which actions are blocked until it is resolved?`, weight: 3 });
  if (s.findings.dataHigh > 0) out.push({ id: "data", title: "Resolve high-severity data findings", why: `${s.findings.dataHigh} open; they lower confidence in every number above.`, chatPrompt: `List the open data-quality findings affecting ${who(s)} and explain which to fix first.`, weight: 2 });
  return out.sort((a, b) => b.weight - a.weight).slice(0, 6);
}

function whatHappened(s: InvestorState): string[] {
  const out: string[] = [];
  const m1 = ret(s, "1M"), ytd = ret(s, "YTD");
  out.push(`${inr(s.nav)} is managed across ${s.accounts.length} account(s) in ${[...new Set(s.accounts.map((a) => a.strategy))].join(", ")}, as of ${s.asOf}.${s.netWorth.pmsSharePct != null ? ` That is ${s.netWorth.pmsSharePct}% of their reported net worth.` : ""}`);
  if (m1) out.push(`Last month: ${pp(m1.returnPct)}%${m1.benchmarkPct != null ? ` vs ${pp(m1.benchmarkPct)}% for their blended benchmark (${pp(m1.excessPct)}pp)` : ""}.`);
  if (ytd) out.push(`Year to date: ${pp(ytd.returnPct)}%${ytd.benchmarkPct != null ? ` vs ${pp(ytd.benchmarkPct)}% (${pp(ytd.excessPct)}pp)` : ""}.`);
  if (s.contributors.length) out.push(`Top contributors last month: ${s.contributors.slice(0, 3).map((c) => `${c.symbol} (${inr(c.pnl)})`).join(", ")}.`);
  const neg = s.detractors.filter((d) => d.pnl < 0);
  if (neg.length) out.push(`Biggest detractors: ${neg.slice(0, 3).map((c) => `${c.symbol} (${inr(c.pnl)})`).join(", ")}.`);
  if (s.goals.length) out.push(`Goals: ${s.goals.map((g) => `${g.name} ${g.status.replace("_", " ").toLowerCase()}`).join("; ")}.`);
  return out;
}

export async function buildBrief(s: InvestorState, series: SeriesPoint[], intel: MarketIntelItem[] = [], opts: { narrate?: boolean } = {}): Promise<Brief> {
  const strong = strengths(s);
  const weak = weaknesses(s);
  const trendNotes = trends(s, series);
  const acts = actions(s, weak);
  const happened = whatHappened(s);
  const headline = `${s.name}: ${s.health.label === "HEALTHY" ? "in good shape" : s.health.label === "WATCH" ? "needs attention" : "at risk"} (${s.health.score}/100). ${weak[0] ? weak[0].title + "." : strong[0] ? strong[0].title + "." : ""}`.trim();

  const facts = {
    person: `${s.name} (${s.classification ?? s.type})`, asOf: s.asOf, health: s.health, portfolioValue: inr(s.nav), returns: s.returns, whatHappened: happened,
    goals: s.goals.map((g) => `${g.name}: ${g.status} (${g.why})`), trends: trendNotes.map((t) => `${t.label}: ${t.detail}`),
    strengths: strong.map((x) => `${x.title}: ${x.detail}`), weaknesses: weak.map((x) => `${x.title}: ${x.detail}`),
    marketHeadlines: intel.filter((i) => i.impact !== "low").slice(0, 4).map((i) => `${i.headline} [${i.sentiment}]`),
  };
  const generated = opts.narrate === false ? null : await generateOnce({
    purpose: "client_brief",
    maxOutputTokens: 2000,
    temperature: 0.2,
    system: "You write a 4-6 sentence status note about one client for their relationship manager. Use ONLY the facts in the JSON. Do not invent numbers, causes or news. Lead with the client's overall state, then their goals, the biggest strength, the biggest weakness and the one thing to do next. Plain prose, no bullets, no headings. Refer to the client by name or as \"they\"; never guess their gender from the name.",
    prompt: JSON.stringify(facts),
  });
  const usable = !!generated && generated.trim().length >= 120 && /[.!?]$/.test(generated.trim());
  if (opts.narrate !== false && !usable) console.warn(`client_brief ${s.investorId}: narrative not usable (${generated == null ? "no response: key missing, over budget or call failed" : `len ${generated.trim().length}, tail ${JSON.stringify(generated.trim().slice(-40))}`}); using rules summary`);
  const fallback = `${headline} ${happened[1] ?? ""} ${strong[0] ? `Strength: ${strong[0].title}. ` : ""}${weak[0] ? `Main concern: ${weak[0].title}. ` : ""}${acts[0] ? `Next step: ${acts[0].title}.` : ""}`.replace(/\s+/g, " ").trim();
  return { headline, narrative: usable ? generated!.trim() : fallback, narrativeSource: usable ? "gemini" : "rules", whatHappened: happened, trends: trendNotes, strengths: strong, weaknesses: weak, actions: acts };
}
