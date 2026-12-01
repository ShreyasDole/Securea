// The working desk, role by role.
//   GET /api/queue            "My Queue": what needs THIS user's action today, built from the twins, approvals and data findings
//   GET /api/portfolios       the strategies the caller can see, with size, clients, returns against benchmark and mandate status
//   GET /api/portfolios/:id   one strategy: allocation, top holdings, performance by period, mandate rules, the clients in it
// Nothing here is new analysis: it re-uses the twin state, mandate engine, performance engine and approval store, and then routes each
// item to the roles that own it (a PM sees mandate and performance items for their strategies, an RM sees client items for their clients,
// Compliance sees breaches and approvals, Ops sees data and sync items).
import type { FastifyInstance } from "fastify";
import { AccessDenied, accessibleAccounts, accessibleInvestors, can, requireCap, type Principal } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { q } from "../db/client.js";
import { actionsFor, canSee, isOpen, listAll, STAGE_LABEL, waitingOn } from "../decisions/engine.js";
import { listApprovals } from "../documents/write-layer.js";
import { checkMandate } from "../domain/mandate.js";
import { performance, type Period } from "../domain/performance.js";
import { overview } from "../domain/portfolio.js";
import { latestDate } from "../domain/scope.js";
import { investorAccounts, computeInvestorState } from "../monitor/state.js";
import { latestSnapshot, listEvents } from "../monitor/store.js";
import type { InvestorState } from "../monitor/types.js";
import { allFindings, scopedFindings, type Finding } from "../domain/quality.js";

type Sev = "high" | "medium" | "low";
type RoleId = "ROLE_CIO" | "ROLE_PM" | "ROLE_RM" | "ROLE_ANALYST" | "ROLE_COMPLIANCE" | "ROLE_OPS" | "ROLE_ADMIN";

export interface QueueItem {
  id: string;
  kind: string;
  group: "Decide" | "Client" | "Portfolio" | "Controls" | "Data";
  severity: Sev;
  title: string;
  detail: string;
  entity: { type: "INVESTOR" | "PORTFOLIO" | "APPROVAL" | "DATA" | "DECISION"; id: string; name?: string };
  roles: RoleId[];
  href: string;
  portfolioId?: string;
  approval?: { id: string; canDecide: boolean; slaBreached: boolean; requestedBy: string; requestedAt: string };
}

const SEV_RANK: Record<Sev, number> = { high: 0, medium: 1, low: 2 };

let findingsMemo: { at: number; v: Promise<Finding[]> } | null = null;
const cachedFindings = () => {
  if (!findingsMemo || Date.now() - findingsMemo.at > 30_000) findingsMemo = { at: Date.now(), v: allFindings() };
  return findingsMemo.v;
};

/** Which role owns which kind of data finding. */
const FINDING_OWNER: Record<string, RoleId[]> = {
  OVERDUE_FOLLOWUP: ["ROLE_RM"],
  MAKER_CHECKER_VIOLATION: ["ROLE_COMPLIANCE"],
  SLA_BREACH: ["ROLE_COMPLIANCE"],
  PERMISSION_DENIED_PROBE: ["ROLE_COMPLIANCE"],
  SECURITY_PROMPT_INJECTION: ["ROLE_COMPLIANCE", "ROLE_OPS"],
  KYC_RENEWAL_PENDING: ["ROLE_COMPLIANCE", "ROLE_RM"],
  FROZEN_ACCOUNT_TRADE: ["ROLE_COMPLIANCE", "ROLE_OPS"],
  HISTORICAL_MANDATE_BREACH: ["ROLE_COMPLIANCE"],
  RISK_FIT_PARTIAL_VIEW: ["ROLE_RM", "ROLE_COMPLIANCE"],
  UNEXPLAINED_MOVE: ["ROLE_ANALYST", "ROLE_PM"],
  MATURED_BOND_ACTIVE: ["ROLE_OPS", "ROLE_PM"],
};
const DATA_OPS: RoleId[] = ["ROLE_OPS", "ROLE_ADMIN"];

const humanise = (c: string) => c.toLowerCase().replace(/_/g, " ").replace(/^./, (m) => m.toUpperCase());

async function twinStates(p: Principal): Promise<InvestorState[]> {
  const visible = new Set(await accessibleAccounts(p));
  const findings = await cachedFindings();
  const states = await Promise.all((await accessibleInvestors(p)).map(async (id): Promise<InvestorState | null> => {
    const all = await investorAccounts(id);
    const mine = all.filter((a) => visible.has(a.accountId));
    if (!mine.length) return null;
    if (mine.length === all.length) {
      const snap = await latestSnapshot(id);
      if (snap) return snap.state;
    }
    const c = await computeInvestorState(id, findings, mine.length === all.length ? undefined : mine.map((x) => x.accountId));
    return c ? c.state : null;
  }));
  return states.filter((s): s is InvestorState => !!s);
}


/** Breaches an open decision already addresses (by trade or by exception request): the queue should not nag about them. */
async function coveredByOpenDecisions(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const d of await listAll()) {
    if (!isOpen(d.stage)) continue;
    for (const t of d.trades) out.add(`${t.ruleId}:${t.accountId}`);
    if (d.type === "EXCEPTION_REQUEST") for (const b of d.breaches) out.add(`${b.ruleId}:${b.accountId}`);
  }
  return out;
}

function clientItems(states: InvestorState[], covered: Set<string>): QueueItem[] {
  const items: QueueItem[] = [];
  for (const s of states) {
    const href = `/workbench/clients/${s.investorId}`;
    const ent = { type: "INVESTOR" as const, id: s.investorId, name: s.name };
    const add = (kind: string, group: QueueItem["group"], severity: Sev, title: string, detail: string, roles: RoleId[], suffix = "") =>
      items.push({ id: `${kind}:${s.investorId}${suffix}`, kind, group, severity, title, detail, entity: ent, roles, href });

    for (const r of s.mandate.rules) {
      if (r.status !== "BREACH" || covered.has(`${r.ruleId}:${r.accountId}`)) continue; // already being handled by an open decision
      const pid = s.accounts.find((a) => a.accountId === r.accountId)?.portfolioId;
      add("MANDATE_BREACH", "Portfolio", r.severity === "HARD" ? "high" : "medium", `${r.strategy}: ${r.ruleType.replace(/_/g, " ").toLowerCase()} breached${r.offender ? ` (${r.offender})` : ""}`,
        `${s.name}: ${r.actual}% against a limit of ${r.operator} ${r.limit}% (${r.severity.toLowerCase()} rule).`,
        ["ROLE_PM", "ROLE_COMPLIANCE", "ROLE_CIO"], `:${r.ruleId}:${r.accountId}`);
      if (pid) items[items.length - 1].portfolioId = pid;
    }
    if (s.risk.withinCap === false && s.risk.gapPct != null)
      add("RISK_FIT", "Client", "medium", "Equity above the risk-profile cap", `${s.name}: equity ${s.risk.equityPct.toFixed(1)}% against a cap of ${s.risk.maxEquityPct}% (PMS assets only).`, ["ROLE_RM", "ROLE_COMPLIANCE"]);
    if (!s.risk.category) add("RISK_REVIEW", "Client", "medium", "No risk assessment on file", `${s.name} has no risk profile, so suitability cannot be shown.`, ["ROLE_RM", "ROLE_COMPLIANCE"]);
    else if (s.risk.stale) add("RISK_REVIEW", "Client", "medium", "Risk assessment expired", `${s.name}: the assessment was valid until ${s.risk.validUntil}. Re-assess before any new advice.`, ["ROLE_RM", "ROLE_COMPLIANCE"]);
    if (s.kycStatus !== "VERIFIED") add("KYC", "Controls", "high", "KYC is not verified", `${s.name}: status ${s.kycStatus.toLowerCase()}.`, ["ROLE_RM", "ROLE_COMPLIANCE", "ROLE_OPS"]);
    for (const g of s.goals.filter((x) => x.status === "AT_RISK"))
      add("GOAL_OFF_TRACK", "Client", "medium", `Goal off track: ${g.name}`, `${s.name}: ${g.why}`, ["ROLE_RM"], `:${g.goalId}`);
    if (s.concentration.top1 && s.concentration.top1.weight > 12)
      add("CONCENTRATION", "Portfolio", "low", `${s.concentration.top1.symbol} is a large single position`, `${s.name}: ${s.concentration.top1.symbol} is ${s.concentration.top1.weight.toFixed(1)}% of their portfolio.`, ["ROLE_PM"]);
  }
  return items;
}


/** The same breach or headline across several clients is one piece of work, not several: merge by title. */
function collapse(items: QueueItem[], hideNames = false): QueueItem[] {
  const merge = new Set(["MANDATE_BREACH", "MARKET_ALERT"]);
  const out: QueueItem[] = [];
  const seen = new Map<string, { item: QueueItem; names: string[] }>();
  for (const i of items) {
    if (!merge.has(i.kind)) {
      out.push(i);
      continue;
    }
    const k = `${i.kind}|${i.title}`;
    const hit = seen.get(k);
    if (!hit) {
      const g = { item: { ...i }, names: [i.entity.name ?? i.entity.id] };
      seen.set(k, g);
      out.push(g.item);
    } else {
      hit.names.push(i.entity.name ?? i.entity.id);
      if (SEV_RANK[i.severity] < SEV_RANK[hit.item.severity]) hit.item.severity = i.severity;
    }
  }
  for (const { item, names } of seen.values()) {
    const uniq = [...new Set(names)];
    if (hideNames) {
      // a role without access to investor personal data sees the work at portfolio level, never a client's name
      item.detail = item.kind === "MARKET_ALERT" ? item.detail.replace(/^[^:]+: /, "") : `${uniq.length} client${uniq.length === 1 ? "" : "s"} affected.`;
      if (item.kind === "MARKET_ALERT" && uniq.length > 1) item.detail = `${item.detail} (${uniq.length} clients exposed)`;
      item.entity = item.portfolioId ? { type: "PORTFOLIO", id: item.portfolioId } : { type: "DATA", id: item.kind };
      item.href = item.portfolioId ? `/workbench/portfolios/${item.portfolioId}` : "/workbench/queue";
      continue;
    }
    if (uniq.length > 1) {
      item.detail = `${uniq.length} clients affected: ${uniq.slice(0, 3).join(", ")}${uniq.length > 3 ? ` and ${uniq.length - 3} more` : ""}.`;
      if (item.portfolioId) {
        item.entity = { type: "PORTFOLIO", id: item.portfolioId };
        item.href = `/workbench/portfolios/${item.portfolioId}`;
      }
    } else if (item.kind === "MARKET_ALERT") item.detail = item.detail.replace(/^[^:]+: /, "");
  }
  return out;
}


/** One item per strategy that trails its benchmark over a year: the portfolio's own return, not a blend per client. */
async function portfolioItems(p: Principal): Promise<QueueItem[]> {
  const ids = await accessibleAccounts(p);
  if (!ids.length) return [];
  const rows = await q<any>(
    `SELECT a.portfolio_id, p.portfolio_name, p.benchmark_id, array_agg(DISTINCT a.account_id) AS accounts, COUNT(DISTINCT a.investor_id) AS clients
     FROM account_master a JOIN portfolio_master p ON p.portfolio_id = a.portfolio_id
     WHERE a.account_id = ANY($1::text[]) AND p.status = 'ACTIVE' GROUP BY 1,2,3 ORDER BY 1`,
    [ids],
  );
  const perfs = await Promise.all(rows.map((r: any) => performance(r.accounts, "1Y" as Period, r.benchmark_id, { attribution: false })));
  const out: QueueItem[] = [];
  for (const [i, r] of rows.entries()) {
    const perf = perfs[i];
    if (perf.excessPct == null || perf.excessPct > -2) continue;
    out.push({
      id: `UNDERPERFORMING:${r.portfolio_id}`, kind: "UNDERPERFORMING", group: "Portfolio", severity: perf.excessPct <= -4 ? "high" : "medium",
      title: `${r.portfolio_name}: behind benchmark over 1 year`,
      detail: `${perf.returnPct.toFixed(1)}% against ${perf.benchmarkReturnPct?.toFixed(1)}% (${perf.excessPct.toFixed(1)}pp), ${r.clients} client${Number(r.clients) === 1 ? "" : "s"}.`,
      entity: { type: "PORTFOLIO", id: r.portfolio_id }, roles: ["ROLE_PM", "ROLE_ANALYST", "ROLE_CIO"], href: `/workbench/portfolios/${r.portfolio_id}`, portfolioId: r.portfolio_id,
    });
  }
  return out;
}

async function eventItems(states: InvestorState[]): Promise<QueueItem[]> {
  const items: QueueItem[] = [];
  const events = await Promise.all(states.map((s) => listEvents(s.investorId, 6)));
  for (const [i, s] of states.entries()) {
    for (const e of events[i].filter((x) => (x.kind === "MARKET_ALERT" || x.kind === "PREDICTIVE_ALERT") && x.severity !== "low").slice(0, 2)) {
      items.push({
        id: `MARKET:${s.investorId}:${e.id}`, kind: "MARKET_ALERT", group: "Portfolio", severity: e.severity, title: e.title, detail: `${s.name}: ${e.detail}`,
        entity: { type: "INVESTOR", id: s.investorId, name: s.name }, roles: e.kind === "PREDICTIVE_ALERT" ? ["ROLE_RM", "ROLE_PM", "ROLE_ANALYST"] : ["ROLE_PM", "ROLE_ANALYST"], href: `/workbench/clients/${s.investorId}`,
        portfolioId: s.accounts[0]?.portfolioId,
      });
    }
  }
  return items;
}

async function approvalItems(p: Principal): Promise<QueueItem[]> {
  const all = await listApprovals({ status: "PENDING" });
  const out: QueueItem[] = [];
  for (const a of all) {
    const canDecide = a.approverRoles.includes(p.role) && a.requestedBy !== p.userId && a.payload?.uploader !== p.userId;
    const mine = a.requestedBy === p.userId;
    if (!canDecide && !mine && !a.approverRoles.includes(p.role)) continue;
    out.push({
      id: `APPROVAL:${a.id}`, kind: "APPROVAL", group: "Decide", severity: a.slaBreached ? "high" : "medium",
      title: canDecide ? `Decide: ${humanise(a.actionType)}` : mine ? `Waiting on approval: ${humanise(a.actionType)}` : `Pending approval: ${humanise(a.actionType)}`,
      detail: `${a.subjectType} ${a.subjectId} · raised by ${a.requestedBy}${a.slaBreached ? " · SLA breached" : ""}`,
      entity: { type: "APPROVAL", id: a.id }, roles: [p.role as RoleId], href: "/workbench/activity",
      approval: { id: a.id, canDecide, slaBreached: a.slaBreached, requestedBy: a.requestedBy, requestedAt: a.requestedAt },
    });
  }
  return out;
}


async function decisionItems(p: Principal): Promise<QueueItem[]> {
  const out: QueueItem[] = [];
  for (const d of await listAll()) {
    if (!isOpen(d.stage) || !(await canSee(p, d))) continue;
    const acts = await actionsFor(p, d);
    const move = acts.find((a) => !a.disabledReason && a.action !== "WITHDRAW");
    const mine = d.createdBy === p.userId;
    if (!move && !mine) continue;
    const w = waitingOn(d);
    out.push({
      id: `DECISION:${d.id}`, kind: "DECISION", group: "Decide", severity: move ? (d.stage === "CIO_APPROVAL" || d.stage === "COMPLIANCE_REVIEW" ? "high" : "medium") : "low",
      title: move ? `${move.label}: ${d.title}` : `Waiting on ${w?.label.toLowerCase() ?? "the next step"}: ${d.title}`,
      detail: `${d.id} · ${d.portfolioName} · ${STAGE_LABEL[d.stage].toLowerCase()} · prepared by ${d.createdByName}${d.notionalInr ? ` · ₹${Math.round(d.notionalInr).toLocaleString("en-IN")}` : ""}`,
      entity: { type: "DECISION", id: d.id }, roles: [p.role as RoleId], href: `/workbench/decisions/${d.id}`,
    });
  }
  return out;
}

async function findingItems(p: Principal): Promise<QueueItem[]> {
  const found = await scopedFindings(await accessibleAccounts(p), await accessibleInvestors(p));
  const by = new Map<string, Finding[]>();
  for (const f of found) by.set(f.category, [...(by.get(f.category) ?? []), f]);
  const out: QueueItem[] = [];
  for (const [category, list] of by) {
    const sev = list.reduce<Sev>((m, f) => (SEV_RANK[f.severity] < SEV_RANK[m] ? f.severity : m), "low");
    out.push({
      id: `DATA:${category}`, kind: "DATA_FINDING", group: DATA_OPS.some((r) => r === p.role) ? "Data" : "Controls", severity: sev,
      title: `${humanise(category)}${list.length > 1 ? ` (${list.length})` : ""}`, detail: list[0].summary,
      entity: { type: "DATA", id: category }, roles: FINDING_OWNER[category] ?? DATA_OPS, href: "/workbench/connections",
    });
  }
  return out;
}

export async function register(app: FastifyInstance) {
  app.get("/api/queue", async (req) => {
    const p = await principalOf(req);
    const role = p.role as RoleId;
    const canSeePortfolios = (await accessibleAccounts(p)).length > 0;
    const hideNames = !can(p, "VIEW_INVESTOR_PII");
    // Everything below is independent: run it side by side instead of one query after another.
    const [states, covered, portfolio, approvals, decisions, findings] = await Promise.all([
      canSeePortfolios ? twinStates(p) : Promise.resolve([] as InvestorState[]),
      coveredByOpenDecisions(),
      canSeePortfolios ? portfolioItems(p) : Promise.resolve([] as QueueItem[]),
      approvalItems(p),
      decisionItems(p),
      findingItems(p).catch(() => [] as QueueItem[]),
    ]);
    const events = canSeePortfolios ? await eventItems(states) : [];
    const items = collapse([
      ...clientItems(states, covered),
      ...events,
      ...portfolio,
      ...approvals,
      ...decisions,
      ...findings,
    ], hideNames).filter((i) => i.roles.includes(role) || i.kind === "APPROVAL" || i.kind === "DECISION");
    items.sort((a, b) => Number(!!b.approval?.canDecide) - Number(!!a.approval?.canDecide) || SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.title.localeCompare(b.title));
    const count = (s: Sev) => items.filter((i) => i.severity === s).length;
    return {
      role: p.role, roleName: p.roleName, userName: p.name, asOf: await latestDate(),
      counts: { total: items.length, high: count("high"), medium: count("medium"), low: count("low"), toDecide: items.filter((i) => i.approval?.canDecide).length },
      clientsInScope: states.length,
      canSeeClients: can(p, "VIEW_INVESTOR_PII"),
      canDecide: ["APPROVE_DECISION", "REVIEW_PROPOSAL", "RECORD_CONSENT", "BOOK_EXECUTION", "PREPARE_PROPOSAL", "APPROVE_REQUESTS"].some((c) => can(p, c)),
      items: items.filter((i) => !hideNames || (i.entity.type !== "INVESTOR")),
    };
  });

  app.get("/api/portfolios", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const ids = await accessibleAccounts(p);
    if (!ids.length) return [];
    const rows = await q<any>(
      `SELECT a.portfolio_id, p.portfolio_name, p.strategy_description, p.asset_class_focus, p.benchmark_id, b.benchmark_name, p.pm_user_id, u.full_name AS pm_name,
              p.management_fee_pct_pa, p.performance_fee_pct, array_agg(DISTINCT a.account_id) AS accounts, COUNT(DISTINCT a.investor_id) AS clients
       FROM account_master a JOIN portfolio_master p ON p.portfolio_id = a.portfolio_id
       LEFT JOIN benchmark_master b ON b.benchmark_id = p.benchmark_id LEFT JOIN users u ON u.user_id = p.pm_user_id
       WHERE a.account_id = ANY($1::text[]) AND p.status = 'ACTIVE' GROUP BY 1,2,3,4,5,6,7,8,9,10 ORDER BY 1`,
      [ids],
    );
    const out = [];
    for (const r of rows) {
      const acc: string[] = r.accounts;
      const [ov, p1y, pm1, psi, rules] = await Promise.all([
        overview(acc), performance(acc, "1Y" as Period, r.benchmark_id, { attribution: false }), performance(acc, "1M" as Period, r.benchmark_id, { attribution: false }),
        performance(acc, "SI" as Period, r.benchmark_id, { attribution: false }), checkMandate(acc),
      ]);
      out.push({
        portfolioId: r.portfolio_id, name: r.portfolio_name, description: r.strategy_description, assetClass: r.asset_class_focus, benchmark: r.benchmark_name, pmName: r.pm_name,
        feePct: Number(r.management_fee_pct_pa), accounts: acc.length, clients: Number(r.clients), aum: ov.nav, asOf: ov.asOf, cashPct: ov.cashPct, positions: ov.positions,
        returns: { "1M": { returnPct: pm1.returnPct, excessPct: pm1.excessPct }, "1Y": { returnPct: p1y.returnPct, excessPct: p1y.excessPct }, SI: { returnPct: psi.returnPct, excessPct: psi.excessPct } },
        mandate: { breach: rules.filter((x) => x.status === "BREACH").length, near: rules.filter((x) => x.status === "NEAR").length, pass: rules.filter((x) => x.status === "PASS").length },
      });
    }
    return out.sort((a, b) => b.aum - a.aum);
  });

  app.get("/api/portfolios/:id", async (req, reply) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const pid = String((req.params as any).id).toUpperCase();
    const visible = await accessibleAccounts(p);
    const rows = await q<any>(
      `SELECT a.account_id, a.investor_id, i.investor_name, a.status FROM account_master a LEFT JOIN investor_master i ON i.investor_id = a.investor_id
       WHERE a.portfolio_id = $1 AND a.account_id = ANY($2::text[]) ORDER BY 1`,
      [pid, visible],
    );
    if (!rows.length) {
      const exists = await q<any>("SELECT 1 FROM portfolio_master WHERE portfolio_id = $1", [pid]);
      if (!exists.length) return reply.code(404).send({ error: `No portfolio ${pid}.` });
      throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access portfolio ${pid}.`);
    }
    const [meta] = await q<any>(
      `SELECT p.*, b.benchmark_name, u.full_name AS pm_name FROM portfolio_master p LEFT JOIN benchmark_master b ON b.benchmark_id = p.benchmark_id LEFT JOIN users u ON u.user_id = p.pm_user_id WHERE p.portfolio_id = $1`,
      [pid],
    );
    const acc: string[] = rows.map((r: any) => r.account_id);
    const asOf = await latestDate();
    const periods: Period[] = ["1M", "3M", "6M", "YTD", "1Y", "SI"];
    const [ov, rules, perf, navs] = await Promise.all([
      overview(acc), checkMandate(acc), Promise.all(periods.map((x) => performance(acc, x, meta.benchmark_id, { attribution: false }))),
      q<any>("SELECT account_id, nav FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [asOf, acc]),
    ]);
    const navOf = new Map(navs.map((n: any) => [n.account_id, Number(n.nav)]));
    return {
      portfolioId: pid, name: meta.portfolio_name, description: meta.strategy_description, assetClass: meta.asset_class_focus, pmName: meta.pm_name, benchmark: meta.benchmark_name,
      fees: { managementPct: Number(meta.management_fee_pct_pa), performancePct: Number(meta.performance_fee_pct), hurdlePct: Number(meta.hurdle_rate_pct) }, minInvestment: Number(meta.min_investment_inr),
      asOf: ov.asOf, aum: ov.nav, cashPct: ov.cashPct, positions: ov.positions, unrealisedGainPct: ov.unrealisedGainPct,
      returns: perf.map((r) => ({ period: r.period, returnPct: r.returnPct, benchmarkPct: r.benchmarkReturnPct, excessPct: r.excessPct })),
      allocation: { assetClass: ov.byAssetClass, sector: ov.bySector, marketCap: ov.byMarketCap }, top: ov.top,
      mandate: rules.map((r) => ({ ruleId: r.ruleId, accountId: r.accountId, ruleType: r.ruleType, scope: r.scope, operator: r.operator, limit: r.limit, actual: r.actual, status: r.status, severity: r.severity, offender: r.offender ?? null, detail: r.detail })),
      clientCount: new Set(rows.map((r: any) => r.investor_id)).size,
      canSeeClients: can(p, "VIEW_INVESTOR_PII"),
      clients: can(p, "VIEW_INVESTOR_PII") ? rows.map((r: any) => ({ investorId: r.investor_id, name: r.investor_name, accountId: r.account_id, status: r.status, nav: navOf.get(r.account_id) ?? 0 })).sort((a: any, b: any) => b.nav - a.nav) : [],
    };
  });
}
