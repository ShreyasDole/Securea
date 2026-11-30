// Recommendations: what to do next on a portfolio or a client, derived on demand from live state (no stored copy to go stale).
//
// Two kinds of recommendation:
//   DECISION  - can start the decision flow (a REBALANCE or an EXCEPTION_REQUEST). Drafting it passes the recommendation id to
//               POST /api/decisions, which records the link and refuses a second open decision for the same recommendation.
//   REVIEW    - advice a person acts on outside the decision flow (KYC, risk profile, goals ...). It never creates a decision.
// Ids are stable ("REBAL:PF001", "KYC:INV007"), so a decision stays attached to the recommendation that produced it.
// Visibility follows the same row scoping as the rest of the product.
import { AccessDenied, accessibleAccounts, can, type Principal } from "../auth/principal.js";
import { q } from "../db/client.js";
import { isOpen, listAll, STAGE_LABEL, type DecisionType, type Stage } from "../decisions/engine.js";
import { allFindings } from "../domain/quality.js";
import { checkMandate, type RuleResult } from "../domain/mandate.js";
import { prepareRebalance } from "../domain/rebalance.js";
import { latestDate } from "../domain/scope.js";
import { computeInvestorState, investorAccounts } from "../monitor/state.js";
import { latestSnapshot } from "../monitor/store.js";
import type { InvestorState } from "../monitor/types.js";

export type Priority = "high" | "medium" | "low";
export interface Recommendation {
  id: string;
  scope: "PORTFOLIO" | "CLIENT";
  kind: string;
  priority: Priority;
  title: string;
  why: string;
  evidence: string[];
  accountIds: string[];
  action:
    | { kind: "DECISION"; type: DecisionType; portfolioId: string; label: string; note: string }
    | { kind: "REVIEW"; label: string; tab?: string }
    | null;
  /** Decisions already drafted from this recommendation (open ones first). */
  decisions: { id: string; stage: Stage; stageLabel: string; open: boolean }[];
}
export interface RecommendationSet { asOf: string; canAct: boolean; items: Recommendation[] }

const RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
const words = (s: string) => s.replace(/_/g, " ").toLowerCase();
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const rule = (r: Pick<RuleResult, "ruleType" | "offender" | "actual" | "limit" | "accountId">) =>
  `${words(r.ruleType)}${r.offender ? ` (${r.offender})` : ""} in ${r.accountId}${r.actual != null && r.limit != null ? `: ${r.actual}% against ${r.limit}%` : ""}`;

async function attachDecisions(items: Recommendation[]): Promise<Recommendation[]> {
  const all = await listAll();
  for (const it of items) {
    it.decisions = all
      .filter((d) => d.recommendationId === it.id)
      .map((d) => ({ id: d.id, stage: d.stage, stageLabel: STAGE_LABEL[d.stage], open: isOpen(d.stage) }))
      .sort((a, b) => Number(b.open) - Number(a.open) || b.id.localeCompare(a.id));
  }
  return items.sort((a, b) => RANK[a.priority] - RANK[b.priority]);
}

// ── portfolio ────────────────────────────────────────────────────────────────

/** Only the discretionary accounts of this portfolio the caller can see: the same set a draft decision would act on. */
async function portfolioAccounts(p: Principal, portfolioId: string): Promise<string[]> {
  const mine = new Set(await accessibleAccounts(p));
  const rows = await q<any>("SELECT account_id FROM account_master WHERE portfolio_id = $1 AND account_type = 'PMS_DISCRETIONARY' ORDER BY 1", [portfolioId]);
  return rows.map((r: any) => r.account_id).filter((a: string) => mine.has(a));
}

async function portfolioItems(p: Principal, portfolioId: string): Promise<{ asOf: string; items: Recommendation[] }> {
  const [pf] = await q<any>("SELECT portfolio_id, portfolio_name FROM portfolio_master WHERE portfolio_id = $1", [portfolioId]);
  if (!pf) throw new Error(`No portfolio ${portfolioId}.`);
  const ids = await portfolioAccounts(p, portfolioId);
  if (!ids.length) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised for portfolio ${portfolioId}.`);
  const rules = await checkMandate(ids);
  const hard = rules.filter((r) => r.status === "BREACH" && r.severity === "HARD");
  const soft = rules.filter((r) => r.status === "BREACH" && r.severity === "SOFT");
  const near = rules.filter((r) => r.status === "NEAR");
  const items: Recommendation[] = [];
  const base = { scope: "PORTFOLIO" as const, decisions: [] };

  // What trading can cure: the same engine a draft uses, so the recommendation never promises more than the draft delivers.
  const covered = new Set<string>();
  let proceeds = 0;
  let tradeCount = 0;
  const touched = new Set<string>();
  for (const acc of [...new Set(hard.map((r) => r.accountId))]) {
    const prop = await prepareRebalance(acc);
    for (const t of prop.trades) {
      covered.add(`${t.rule}:${acc}`);
      proceeds += t.proceeds;
      tradeCount++;
      touched.add(acc);
    }
  }
  if (tradeCount) {
    const cured = hard.filter((r) => covered.has(`${r.ruleId}:${r.accountId}`));
    items.push({
      ...base, id: `REBAL:${portfolioId}`, kind: "CURE_BREACH", priority: "high",
      title: `Trim ${pf.portfolio_name} to cure ${cured.length} hard mandate breach${cured.length === 1 ? "" : "es"}`,
      why: `Selling ${tradeCount} position${tradeCount === 1 ? "" : "s"} (about ${inr(proceeds)}) brings these rules back inside their limits. Sell-only: it cannot create a new breach.`,
      evidence: cured.map(rule), accountIds: [...touched],
      action: { kind: "DECISION", type: "REBALANCE", portfolioId, label: "Draft a rebalance", note: "Acts on the whole portfolio. Compliance reviews; the CIO signs off when it is large." },
    });
  }
  const uncured = hard.filter((r) => !covered.has(`${r.ruleId}:${r.accountId}`));
  if (uncured.length) {
    items.push({
      ...base, id: `EXC:${portfolioId}`, kind: "EXCEPTION", priority: "high",
      title: `${uncured.length} hard breach${uncured.length === 1 ? "" : "es"} in ${pf.portfolio_name} that trading will not cure`,
      why: "Selling cannot bring these back inside the limit (for example a minimum-holding rule). Either fix the cause or document an exception with an end date; an exception always goes to the CIO.",
      evidence: uncured.map(rule), accountIds: [...new Set(uncured.map((r) => r.accountId))],
      action: { kind: "DECISION", type: "EXCEPTION_REQUEST", portfolioId, label: "Request an exception", note: "Needs a written reason of a couple of sentences before it can be submitted." },
    });
  }
  if (soft.length) {
    items.push({
      ...base, id: `SOFT:${portfolioId}`, kind: "SOFT_BREACH", priority: "medium",
      title: `${soft.length} soft mandate limit${soft.length === 1 ? "" : "s"} exceeded in ${pf.portfolio_name}`,
      why: "Soft limits do not block trading but should be acknowledged and either brought back or explained to the client.",
      evidence: soft.map(rule), accountIds: [...new Set(soft.map((r) => r.accountId))],
      action: { kind: "REVIEW", label: "Review the mandate rules", tab: "Mandate" },
    });
  }
  if (near.length) {
    items.push({
      ...base, id: `NEAR:${portfolioId}`, kind: "NEAR_LIMIT", priority: "low",
      title: `${near.length} rule${near.length === 1 ? " is" : "s are"} close to the limit in ${pf.portfolio_name}`,
      why: "No breach yet. Avoid adding to these positions, and watch them at the next review.",
      evidence: near.map(rule), accountIds: [...new Set(near.map((r) => r.accountId))],
      action: { kind: "REVIEW", label: "See the rules", tab: "Mandate" },
    });
  }
  return { asOf: await latestDate(), items };
}

export async function portfolioRecommendations(p: Principal, portfolioId: string): Promise<RecommendationSet> {
  const { asOf, items } = await portfolioItems(p, portfolioId);
  return { asOf, canAct: can(p, "PREPARE_PROPOSAL"), items: await attachDecisions(items) };
}

// ── client ───────────────────────────────────────────────────────────────────

async function clientState(p: Principal, investorId: string): Promise<{ state: InvestorState; mine: string[] } | null> {
  const visible = new Set(await accessibleAccounts(p));
  const all = await investorAccounts(investorId);
  if (!all.length) return null;
  const mine = all.filter((a) => visible.has(a.accountId)).map((a) => a.accountId);
  if (!mine.length) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${investorId}.`);
  if (mine.length === all.length) {
    const snap = await latestSnapshot(investorId);
    if (snap) return { state: snap.state, mine };
  }
  const c = await computeInvestorState(investorId, await allFindings(), mine);
  return c ? { state: c.state, mine } : null;
}

export async function clientRecommendations(p: Principal, investorId: string): Promise<RecommendationSet | null> {
  const got = await clientState(p, investorId);
  if (!got) return null;
  const { state: s, mine } = got;
  const items: Recommendation[] = [];
  const base = { scope: "CLIENT" as const, decisions: [] };

  // Mandate breaches act on a whole portfolio, so they come from the portfolio engine (same ids, same decisions).
  const mineSet = new Set(mine);
  for (const pid of [...new Set(s.accounts.map((a) => a.portfolioId))]) {
    const { items: pi } = await portfolioItems(p, pid).catch(() => ({ items: [] as Recommendation[] }));
    for (const it of pi) {
      if (it.kind === "NEAR_LIMIT") continue;
      if (!it.accountIds.some((a) => mineSet.has(a))) continue;
      const who = it.action?.kind === "DECISION" ? " It acts on the whole portfolio, so other clients in it are included." : "";
      items.push({ ...it, scope: "CLIENT", why: it.why + who, evidence: it.evidence.filter((e) => [...mineSet].some((a) => e.includes(` in ${a}`))) });
    }
  }
  if (s.kycStatus !== "VERIFIED") {
    items.push({
      ...base, id: `KYC:${investorId}`, kind: "KYC", priority: "high",
      title: `Resolve KYC for ${s.name}`, why: "KYC is not verified, so a proposal touching this client fails its pre-trade check until it is.",
      evidence: [`KYC status: ${words(s.kycStatus)}`], accountIds: mine, action: { kind: "REVIEW", label: "Open the records", tab: "Records" },
    });
  }
  const restricted = s.accounts.filter((a) => mine.includes(a.accountId) && a.status !== "ACTIVE");
  if (restricted.length) {
    items.push({
      ...base, id: `RESTRICT:${investorId}`, kind: "RESTRICTED", priority: "high",
      title: `${restricted.length} account${restricted.length === 1 ? " is" : "s are"} not open for trading`,
      why: "A rebalance cannot be drafted on a restricted or frozen account. Find out why and who lifts it.",
      evidence: restricted.map((a) => `${a.accountId} is ${words(a.status)}${a.restrictionNote ? `: ${a.restrictionNote}` : ""}`), accountIds: restricted.map((a) => a.accountId),
      action: { kind: "REVIEW", label: "See the accounts", tab: "Overview" },
    });
  }
  if (s.risk.withinCap === false) {
    items.push({
      ...base, id: `RISKCAP:${investorId}`, kind: "RISK_CAP", priority: "high",
      title: `${s.name} holds more equity than their risk profile allows`,
      why: `Equity is ${s.risk.equityPct}% against a cap of ${s.risk.maxEquityPct}%${s.risk.gapPct != null ? ` (${s.risk.gapPct}pp over)` : ""}. Discuss it with them and either reduce the exposure or update the profile on record.`,
      evidence: [`Risk category: ${s.risk.category ?? "none"}`], accountIds: mine, action: { kind: "REVIEW", label: "Open mandate & risk", tab: "Mandate & risk" },
    });
  }
  if (s.risk.stale) {
    items.push({
      ...base, id: `RISKSTALE:${investorId}`, kind: "RISK_PROFILE", priority: "medium",
      title: "Risk profile is out of date", why: `The profile${s.risk.validUntil ? ` expired on ${s.risk.validUntil}` : " has no valid date"}. Suitability checks lean on it, so re-assess it with the client.`,
      evidence: [], accountIds: mine, action: { kind: "REVIEW", label: "Open mandate & risk", tab: "Mandate & risk" },
    });
  }
  for (const g of s.goals.filter((x) => x.status === "AT_RISK" || x.status === "STRETCH")) {
    items.push({
      ...base, id: `GOAL:${investorId}:${g.goalId}`, kind: "GOAL", priority: g.status === "AT_RISK" ? "medium" : "low",
      title: g.status === "AT_RISK" ? `Goal "${g.name}" is at risk` : `Goal "${g.name}" is a stretch`,
      why: g.why, evidence: g.requiredCagrPct != null ? [`Needs ${g.requiredCagrPct}% a year${s.historicalCagrPct != null ? `; achieved ${s.historicalCagrPct}%` : ""}`] : [],
      accountIds: mine, action: { kind: "REVIEW", label: "Open goals", tab: "Goals" },
    });
  }
  if (s.findings.high > 0 || s.findings.dataHigh > 0) {
    items.push({
      ...base, id: `DATA:${investorId}`, kind: "DATA", priority: "medium",
      title: `${s.findings.high + s.findings.dataHigh} high-severity data finding${s.findings.high + s.findings.dataHigh === 1 ? "" : "s"} on this record`,
      why: "Numbers shown for this client may be affected. Fix the records before relying on them in a proposal.",
      evidence: s.findings.top.filter((f) => f.severity === "high").slice(0, 4).map((f) => f.summary), accountIds: mine, action: { kind: "REVIEW", label: "Open records", tab: "Records" },
    });
  }
  return { asOf: s.asOf, canAct: can(p, "PREPARE_PROPOSAL"), items: await attachDecisions(items) };
}
