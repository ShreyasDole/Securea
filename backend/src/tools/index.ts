// The agent's tools. Each one is permission-checked, deterministic, and returns
//   data   -> what the model reads and explains
//   blocks -> what the UI renders (charts, tables, cards), straight from the calculation
//   sources-> where the numbers came from
import { q } from "../db/client.js";
import { config } from "../config.js";
import { AccessDenied, accessibleInvestors, can, maskPii, requireCap, type Principal } from "../auth/principal.js";
import { resolveScope, latestDate, type Scope, type ScopeKind } from "../domain/scope.js";
import { overview, holdings as getHoldings } from "../domain/portfolio.js";
import { performance, type Period } from "../domain/performance.js";
import { checkMandate } from "../domain/mandate.js";
import { reconciliation, scopedFindings } from "../domain/quality.js";
import { goalProgress, investorFit, investorProfile } from "../domain/investor.js";
import { prepareRebalance } from "../domain/rebalance.js";
import { inr, longDate, monthLabel, pct, plain } from "../format.js";
import type { Block, QuickAction, Source } from "../blocks.js";
import { analyticsTools } from "./analytics.js";
import { documentTools } from "./documents.js";
import { localApprovalTools } from "./local-approvals.js";

export interface ToolCtx {
  principal: Principal;
  /** The investor selected in the UI, used when the user says "my portfolio". */
  defaultInvestorId?: string;
  /** Documents the user attached to this message (already uploaded through /api/documents). */
  attachedDocumentIds?: string[];
}

export interface ToolResult {
  data: unknown;
  blocks?: Block[];
  sources?: Source[];
}

export interface ToolDef {
  name: string;
  label: (args: any) => string;
  description: string;
  parameters: Record<string, any>;
  run: (args: any, ctx: ToolCtx) => Promise<ToolResult>;
}

const SRC = {
  twin: { label: "Financial Twin", detail: "Resolved from connected sources by source priority" } as Source,
  pms: { label: "Orbit PMS", detail: "Positions and transactions (trade-date basis)" } as Source,
  cust: { label: "Trident Custodial Services", detail: "Settled positions and cash (book of record)" } as Source,
  mkt: { label: "MarketFeed Data Services", detail: "Closing prices and NAVs" } as Source,
  idx: { label: "Index provider", detail: "Benchmark levels" } as Source,
  crm: { label: "Client360 CRM", detail: "Investor profile, goals, risk, preferences" } as Source,
  calc: { label: "Calculation engine", detail: "Deterministic; inputs and method logged" } as Source,
  mandate: { label: "PMS agreement schedules", detail: "Mandate rules per strategy" } as Source,
};

const scopeSchema = {
  scope_kind: { type: "string", enum: ["investor", "account", "portfolio", "all"], description: "What the question is about. Omit to use the investor selected in the UI." },
  scope_id: { type: "string", description: "INVxxx, ACCxxx or PFxx. Use search_entities first if you only have a name." },
};

async function scopeFrom(args: any, ctx: ToolCtx) {
  let kind = args.scope_kind as ScopeKind | undefined;
  let id = args.scope_id as string | undefined;
  if (!kind) {
    if (ctx.defaultInvestorId) {
      kind = "investor";
      id = ctx.defaultInvestorId;
    } else {
      kind = "all";
    }
  }
  const s: Scope = { kind, id };
  return resolveScope(ctx.principal, s);
}

const arr = (a: string[]) => a.join(", ");

// ─────────────────────────────────────────────────────────────────────────────

const searchEntities: ToolDef = {
  name: "search_entities",
  label: (a) => `Looking up “${a.query}”`,
  description: "Find investors, accounts, strategies (portfolios) or instruments by name or id. Only returns what the user is allowed to see. Use this to resolve names before other tools.",
  parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  async run({ query }, ctx) {
    const like = `%${String(query).toLowerCase()}%`;
    const ok = await accessibleInvestors(ctx.principal);
    const investors = (
      await q<any>(
        "SELECT investor_id, investor_name, investor_classification, kyc_status FROM investor_master WHERE lower(investor_name) LIKE $1 OR lower(investor_id) = lower($2) ORDER BY 1 LIMIT 8",
        [like, query],
      )
    ).filter((i) => ok.includes(i.investor_id));
    const portfolios = await q<any>("SELECT portfolio_id, portfolio_name, benchmark_id FROM portfolio_master WHERE lower(portfolio_name) LIKE $1 OR lower(portfolio_id) = lower($2)", [like, query]);
    const accounts = ctx.principal.caps.has("VIEW_PORTFOLIO_DATA")
      ? await q<any>(
          "SELECT account_id, account_name, investor_id, portfolio_id FROM account_master WHERE (lower(account_name) LIKE $1 OR lower(account_id) = lower($2)) AND account_type = 'PMS_DISCRETIONARY' LIMIT 8",
          [like, query],
        )
      : [];
    const instruments = await q<any>("SELECT symbol, instrument_name, sector FROM instrument_master WHERE lower(instrument_name) LIKE $1 OR lower(symbol) = lower($2) LIMIT 8", [like, query]);
    return { data: { investors, portfolios, accounts: accounts.filter((a: any) => ok.includes(a.investor_id)), instruments }, sources: [SRC.twin] };
  },
};

const getInvestorProfile: ToolDef = {
  name: "get_investor_profile",
  label: (a) => `Opening the profile of ${a.investor_id}`,
  description: "Profile of one investor: KYC, risk profile, net worth, goals, preferences, relationships, accounts and data flags. Personal fields are masked for roles without PII access.",
  parameters: { type: "object", properties: { investor_id: { type: "string" } }, required: ["investor_id"] },
  async run({ investor_id }, ctx) {
    // Access is by grant, not by having accounts: an investor with no PMS account (a duplicate record) is still viewable.
    const ok = await accessibleInvestors(ctx.principal);
    if (!ok.includes(investor_id)) throw new AccessDenied(`${ctx.principal.name} (${ctx.principal.roleName}) is not authorised to access investor ${investor_id}.`);
    const p = await investorProfile(ctx.principal, investor_id);
    const nw = p.financial?.net_worth_inr;
    const block: Block = {
      type: "investor",
      name: p.investor.investor_name,
      code: p.investor.investor_id,
      kind: p.investor.investor_classification,
      kyc: p.investor.kyc_status,
      risk: p.risk ? `${p.risk.risk_category} (max equity ${p.risk.max_equity_allocation_pct ?? "n/a"}%)` : "No assessment",
      riskNote: p.riskStale ? `Expired ${p.risk!.valid_until}` : undefined,
      rm: p.investor.rm_user_id,
      netWorth: nw ? inr(nw) : "n/a",
      goals: p.goals.map((g) => g.goal_name),
      flags: p.flags,
    };
    return {
      data: {
        investor: p.investor,
        risk: p.risk,
        riskExpired: p.riskStale,
        riskHistory: p.riskHistory.map((r) => ({ date: r.assessment_date, category: r.risk_category, maxEquityPct: r.max_equity_allocation_pct })),
        financial: p.financial,
        financialConflict: p.financialConflict,
        goals: p.goals,
        preferences: p.preferences,
        relationships: p.relationships,
        accounts: p.accounts,
        flags: p.flags,
      },
      blocks: [block],
      sources: [SRC.crm, SRC.pms],
    };
  },
};

const getPortfolioOverview: ToolDef = {
  name: "get_portfolio_overview",
  label: (a) => `Valuing ${a.scope_id ?? "the portfolio"}`,
  description: "Valuation snapshot: NAV, cash, unrealised gain, allocation by asset class / sector / market cap, and the largest holdings. All weights are % of NAV (holdings plus cash).",
  parameters: { type: "object", properties: { ...scopeSchema, as_of: { type: "string", description: "YYYY-MM-DD month-end. Defaults to the latest." } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const s = await scopeFrom(args, ctx);
    const o = await overview(s.accountIds, args.as_of);
    const blocks: Block[] = [
      {
        type: "facts",
        title: s.label,
        items: [
          { label: "NAV", value: inr(o.nav) },
          { label: "Unrealised gain", value: `${inr(o.unrealisedGain)} (${pct(o.unrealisedGainPct)})`, tone: o.unrealisedGain >= 0 ? "up" : "down" },
          { label: "Cash", value: plain(o.cashPct), tone: "flat" },
          { label: "Positions", value: String(o.positions) },
        ],
      },
      { type: "allocation", title: "Asset allocation", data: o.byAssetClass.map((a) => ({ name: a.name, value: a.value, weight: a.weight })), note: `% of NAV as of ${longDate(o.asOf)}` },
      {
        type: "holdings",
        title: "Largest holdings",
        rows: o.top.slice(0, 6).map((t) => ({ name: t.name, cls: t.sector ?? "—", value: inr(t.value), weight: Math.round(t.weight * 10) / 10, pnl: Math.round(t.gainPct * 10) / 10 })),
      },
    ];
    return {
      data: {
        scope: s.label,
        asOf: o.asOf,
        accounts: s.accountIds,
        nav: o.nav,
        holdingsValue: o.holdingsValue,
        cash: o.cash,
        cashPct: o.cashPct,
        unrealisedGain: o.unrealisedGain,
        unrealisedGainPct: o.unrealisedGainPct,
        positions: o.positions,
        byAssetClass: o.byAssetClass,
        bySector: o.bySector.slice(0, 8),
        byMarketCap: o.byMarketCap,
        top10: o.top.slice(0, 10),
        pricesStaleForAccounts: o.staleAccounts,
        weightsAre: "percent of NAV including trade-date cash",
      },
      blocks,
      sources: [SRC.pms, SRC.mkt, SRC.calc],
    };
  },
};

const getHoldingsTool: ToolDef = {
  name: "get_holdings",
  label: () => "Listing holdings",
  description: "All positions for a scope at a date with quantity, cost, price and weight. Prefer get_portfolio_overview for summaries; use this when the user wants the full list or a specific security.",
  parameters: { type: "object", properties: { ...scopeSchema, as_of: { type: "string" }, limit: { type: "number" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const s = await scopeFrom(args, ctx);
    const rows = await getHoldings(s.accountIds, args.as_of);
    const lim = Math.min(Number(args.limit ?? 25), 60);
    return {
      data: { scope: s.label, count: rows.length, rows: rows.slice(0, lim).map((r) => ({ account: r.account_id, symbol: r.symbol, name: r.instrument_name, qty: r.quantity, price: r.price, priceDate: r.price_date, value: r.total_value, weightPctNav: r.weight_pct, gain: r.market_value - r.cost_value })) },
      blocks: [
        {
          type: "holdings",
          title: `Holdings · ${s.label}`,
          rows: rows.slice(0, 10).map((r) => ({ name: r.instrument_name, cls: r.account_id, value: inr(r.total_value), weight: r.weight_pct, pnl: Math.round(((r.market_value - r.cost_value) / r.cost_value) * 1000) / 10 })),
        },
      ],
      sources: [SRC.pms, SRC.mkt],
    };
  },
};

const getPerformance: ToolDef = {
  name: "get_performance",
  label: (a) => `Computing ${a.period ?? "1Y"} returns`,
  description: "Time-weighted return over 1M, 3M, 6M, YTD, 1Y or SI (since inception) with benchmark comparison and the best and worst contributors. Benchmark is the strategy's own benchmark when the scope is a single strategy.",
  parameters: { type: "object", properties: { ...scopeSchema, period: { type: "string", enum: ["1M", "3M", "6M", "YTD", "1Y", "SI"] } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "RUN_ANALYSIS");
    const s = await scopeFrom(args, ctx);
    const period = (args.period ?? "1Y") as Period;
    let bm: string | null = null;
    if (s.portfolioIds.length === 1) bm = (await q<any>("SELECT benchmark_id FROM portfolio_master WHERE portfolio_id = $1", [s.portfolioIds[0]]))[0]?.benchmark_id ?? null;
    const r = await performance(s.accountIds, period, bm);
    let cum = 1;
    let bcum = 1;
    const series = r.monthly.map((m) => {
      cum *= 1 + m.returnPct / 100;
      if (m.benchmarkPct != null) bcum *= 1 + m.benchmarkPct / 100;
      return { month: monthLabel(m.to), portfolio: Math.round((cum - 1) * 1000) / 10, benchmark: bm ? Math.round((bcum - 1) * 1000) / 10 : null };
    });
    const blocks: Block[] = [
      { type: "performance", title: `Cumulative return · ${period}`, data: series, benchmark: r.benchmarkName, method: r.method },
      {
        type: "facts",
        items: [
          { label: `Return (${period})`, value: pct(r.returnPct), tone: r.returnPct >= 0 ? "up" : "down" },
          ...(r.benchmarkReturnPct != null ? [{ label: r.benchmarkName ?? "Benchmark", value: pct(r.benchmarkReturnPct), tone: "flat" as const }, { label: "Excess return", value: pct(r.excessPct), tone: (r.excessPct ?? 0) >= 0 ? ("up" as const) : ("down" as const) }] : []),
          { label: "Window", value: `${longDate(r.from)} → ${longDate(r.to)}` },
        ],
      },
    ];
    return {
      data: {
        scope: s.label,
        accounts: s.accountIds,
        period,
        from: r.from,
        to: r.to,
        returnPct: r.returnPct,
        benchmark: r.benchmarkName,
        benchmarkReturnPct: r.benchmarkReturnPct,
        excessPct: r.excessPct,
        netFlowsInWindow: r.netFlows,
        method: r.method,
        monthly: r.monthly.map((m) => ({ to: m.to, returnPct: m.returnPct, benchmarkPct: m.benchmarkPct })),
        topContributors: r.contributors.map((c) => ({ symbol: c.symbol, pnl: c.pnl, contributionPct: c.contributionPct })),
        topDetractors: r.detractors.map((c) => ({ symbol: c.symbol, pnl: c.pnl, contributionPct: c.contributionPct })),
        note: s.portfolioIds.length === 1 ? undefined : "Scope spans several strategies, so no single benchmark is applied.",
      },
      blocks,
      sources: [SRC.pms, SRC.mkt, SRC.idx, SRC.calc],
    };
  },
};

const checkMandateTool: ToolDef = {
  name: "check_mandate",
  label: () => "Checking mandate limits",
  description: "Evaluates every mandate rule (single security, sector, issuer, cap bucket, asset class, cash, credit rating) for each account in scope. Returns PASS, NEAR (within 10% of a limit) or BREACH with the actual figure.",
  parameters: { type: "object", properties: scopeSchema },
  async run(args, ctx) {
    requireCap(ctx.principal, "RUN_ANALYSIS");
    const s = await scopeFrom(args, ctx);
    const res = await checkMandate(s.accountIds);
    const breaches = res.filter((r) => r.status === "BREACH");
    const near = res.filter((r) => r.status === "NEAR");
    const show = [...breaches, ...near, ...res.filter((r) => r.status === "PASS")].slice(0, breaches.length + near.length > 0 ? breaches.length + near.length + 3 : 6);
    return {
      data: { scope: s.label, rulesChecked: res.length, breaches, nearLimit: near, passing: res.length - breaches.length - near.length, weightsAre: "percent of NAV including trade-date cash" },
      blocks: [
        {
          type: "mandate",
          title: `Mandate check · ${s.label}`,
          rules: show.map((r) => ({ account: r.accountId, rule: `${r.ruleType.replace(/_/g, " ").toLowerCase()}${r.scope && r.scope !== "*" ? ` (${r.scope})` : ""}`, limit: r.limit == null ? "—" : `${r.operator} ${r.limit}%`, actual: r.actual == null ? "—" : `${r.actual}%`, status: r.status, severity: r.severity, detail: r.detail })),
        },
      ],
      sources: [SRC.pms, SRC.mandate, SRC.calc],
    };
  },
};

const checkInvestorFit: ToolDef = {
  name: "check_investor_fit",
  label: () => "Comparing holdings with the risk profile",
  description: "Does the investor's actual allocation match their risk profile and stated preferences? Includes the profile's history and whether it is stale.",
  parameters: { type: "object", properties: { investor_id: { type: "string" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "RUN_ANALYSIS");
    const id = args.investor_id ?? ctx.defaultInvestorId;
    if (!id) throw new Error("Which investor? Ask the user.");
    const s = await resolveScope(ctx.principal, { kind: "investor", id });
    const f = await investorFit(id, s.accountIds);
    const items = [
      { label: "Equity (% of NAV)", value: plain(f.equityPct), tone: (f.withinCap === false ? "down" : "up") as "down" | "up" },
      { label: "Profile cap", value: f.risk?.max_equity_allocation_pct == null ? "n/a" : `${f.risk.max_equity_allocation_pct}%`, tone: "flat" as const },
      { label: "Risk category", value: f.risk?.risk_category ?? "none" },
      { label: "Assessment", value: f.stale ? `Expired ${f.risk?.valid_until}` : "Current", tone: (f.stale ? "warn" : "up") as "warn" | "up" },
    ];
    return {
      data: { investor: id, asOf: f.asOf, equityPctOfNav: f.equityPct, riskProfile: f.risk, assessmentHistory: f.history, assessmentExpired: f.stale, withinProfileCap: f.withinCap, gapPoints: f.gap, preferences: f.preferences, accounts: s.accountIds },
      blocks: [{ type: "facts", title: `Risk fit · ${s.label}`, items }],
      sources: [SRC.crm, SRC.pms, SRC.calc],
    };
  },
};

const getDataQuality: ToolDef = {
  name: "get_data_quality",
  label: () => "Reviewing Twin health",
  description: "Data-quality findings that affect the scope: duplicates, source conflicts, missing or stale values, missing prices, reconciliation breaks, investor-restriction breaches, risk-profile mismatches and mandate breaches. Mention any that affect the answer you give.",
  parameters: { type: "object", properties: { ...scopeSchema, category: { type: "string" } } },
  async run(args, ctx) {
    const s = await scopeFrom(args, ctx);
    let f = await scopedFindings(s.accountIds, s.investorIds);
    if (args.category) f = f.filter((x) => x.category === args.category);
    const order = { high: 0, medium: 1, low: 2 } as const;
    f.sort((a, b) => order[a.severity] - order[b.severity]);
    return {
      data: { scope: s.label, count: f.length, findings: f.slice(0, 25) },
      blocks: [{ type: "findings", title: `Twin health · ${s.label}`, items: f.slice(0, 8).map((x) => ({ category: x.category, key: x.key, severity: x.severity, summary: x.summary })) }],
      sources: [SRC.twin, SRC.cust, SRC.pms],
    };
  },
};

const getReconciliation: ToolDef = {
  name: "get_reconciliation",
  label: () => "Comparing PMS with the custodian",
  description: "Breaks between PMS and custodian positions and cash at the latest month-end, with likely causes (for example settlement timing, T+1).",
  parameters: { type: "object", properties: { ...scopeSchema, as_of: { type: "string", description: "YYYY-MM-DD month-end to reconcile. Defaults to the latest." } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const s = await scopeFrom(args, ctx);
    const f = await reconciliation(s.accountIds, args.as_of ?? (await latestDate()));
    return {
      data: { scope: s.label, breaks: f },
      blocks: f.length ? [{ type: "findings", title: `Reconciliation · ${s.label}`, items: f.map((x) => ({ category: x.category, key: x.key, severity: x.severity, summary: x.summary })) }] : [],
      sources: [SRC.pms, SRC.cust],
    };
  },
};

const getTransactions: ToolDef = {
  name: "get_transactions",
  label: () => "Reading the transaction ledger",
  description: "Transactions for a scope in a date range, optionally filtered by type (BUY, SELL, DIVIDEND, INTEREST, MANAGEMENT_FEE, CAPITAL_INFLOW, ...). Also returns totals by type.",
  parameters: { type: "object", properties: { ...scopeSchema, from: { type: "string" }, to: { type: "string" }, types: { type: "array", items: { type: "string" } }, symbol: { type: "string" }, limit: { type: "number" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const s = await scopeFrom(args, ctx);
    const from = args.from ?? "1900-01-01";
    const to = args.to ?? config.today;
    const types: string[] | null = args.types?.length ? args.types : null;
    const rows = await q<any>(
      `SELECT trade_date, account_id, txn_type, symbol, quantity, price, gross_amount, net_amount, narration FROM transactions
       WHERE account_id = ANY($1::text[]) AND trade_date BETWEEN $2 AND $3
         AND ($4::text[] IS NULL OR txn_type = ANY($4::text[])) AND ($5::text IS NULL OR symbol = $5)
       ORDER BY trade_date DESC, txn_id DESC LIMIT $6`,
      [s.accountIds, from, to, types, args.symbol ?? null, Math.min(Number(args.limit ?? 20), 50)],
    );
    const totals = await q<any>(
      `SELECT txn_type, COUNT(*) AS n, SUM(net_amount) AS total FROM transactions
       WHERE account_id = ANY($1::text[]) AND trade_date BETWEEN $2 AND $3
         AND ($4::text[] IS NULL OR txn_type = ANY($4::text[])) AND ($5::text IS NULL OR symbol = $5) GROUP BY 1 ORDER BY 1`,
      [s.accountIds, from, to, types, args.symbol ?? null],
    );
    return { data: { scope: s.label, from, to, totalsByType: totals, recent: rows }, sources: [SRC.pms] };
  },
};

const getGoalProgress: ToolDef = {
  name: "get_goal_progress",
  label: () => "Checking progress towards goals",
  description: "Investor goals with the return the PMS assets alone would need to reach each one. Indicative only; goals without a target date are reported as unknown.",
  parameters: { type: "object", properties: { investor_id: { type: "string" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "RUN_ANALYSIS");
    const id = args.investor_id ?? ctx.defaultInvestorId;
    if (!id) throw new Error("Which investor? Ask the user.");
    const s = await resolveScope(ctx.principal, { kind: "investor", id });
    const g = await goalProgress(id, s.accountIds);
    return {
      data: { investor: id, goals: g },
      blocks: [{ type: "facts", title: `Goals · ${s.label}`, items: g.slice(0, 4).map((x) => ({ label: x.name, value: x.requiredCagrPct == null ? "Horizon unknown" : `needs ${plain(x.requiredCagrPct)} p.a.`, tone: (x.requiredCagrPct == null ? "warn" : x.requiredCagrPct > 15 ? "down" : "up") as "warn" | "down" | "up" })) }],
      sources: [SRC.crm, SRC.pms, SRC.calc],
    };
  },
};

const ACTION_POLICY: Record<string, string> = {
  SHARE_REPORT_EXTERNALLY: "EXTERNAL_REPORT_SHARE",
  SEND_CLIENT_COMMUNICATION: "CLIENT_COMMUNICATION_SEND",
  UPDATE_TWIN_FROM_DOCUMENT: "DOCUMENT_EXTRACTION_ACCEPT",
  RESOLVE_DATA_CONFLICT: "CONFLICT_RESOLUTION",
  ACTIVATE_TWIN: "TWIN_ACTIVATION",
};

export async function actionRule(p: Principal, action: string): Promise<QuickAction> {
  const [r] = await q<any>("SELECT * FROM action_permissions WHERE action = $1", [action]);
  if (!r) return { id: action, type: action, label: action, allowed: false, requiresApproval: false, inMvp: false, note: "Unknown action." };
  const roles = String(r.allowed_roles);
  let roleOk: boolean;
  if (/^None/i.test(roles)) roleOk = false;
  else if (/^All roles with /i.test(roles)) roleOk = can(p, roles.replace(/^All roles with /i, "").trim());
  else if (/^All roles/i.test(roles)) roleOk = true;
  else roleOk = roles.split(";").map((x: string) => x.trim()).includes(p.role);
  const policyType = ACTION_POLICY[action];
  const [pol] = policyType ? await q<any>("SELECT approver_roles FROM approval_policies WHERE action_type = $1", [policyType]) : [];
  const note =
    action === "PLACE_TRADE" || action === "MOVE_MONEY"
      ? "SECUREA never places trades or moves money. It can prepare a proposal for a human to action."
      : !roleOk
        ? `Not available to ${p.roleName}.`
        : r.ai_may_initiate !== "Y"
          ? "A person must start this."
          : undefined;
  return {
    id: action,
    type: action,
    label: action.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()),
    allowed: roleOk && r.ai_may_initiate === "Y" && action !== "PLACE_TRADE" && action !== "MOVE_MONEY",
    requiresApproval: r.requires_human_approval === "Y",
    approverRoles: pol?.approver_roles ? String(pol.approver_roles).split(";") : undefined,
    inMvp: r.in_mvp === "Y",
    note,
  };
}

const proposeAction: ToolDef = {
  name: "propose_action",
  label: (a) => `Checking whether ${String(a.action ?? "").toLowerCase().replace(/_/g, " ")} is allowed`,
  description: "Check whether an action is allowed for this user and whether it needs human approval. Use before suggesting any action. Actions: GENERATE_SUMMARY_OR_REPORT, EXPORT_FILE, DRAFT_CLIENT_COMMUNICATION, SEND_CLIENT_COMMUNICATION, SHARE_REPORT_EXTERNALLY, PREPARE_REBALANCE_PROPOSAL, UPDATE_TWIN_FROM_DOCUMENT, RESOLVE_DATA_CONFLICT, ACTIVATE_TWIN, CREATE_TASK, PLACE_TRADE, MOVE_MONEY.",
  parameters: { type: "object", properties: { action: { type: "string" } }, required: ["action"] },
  async run({ action }, ctx) {
    const a = await actionRule(ctx.principal, String(action).toUpperCase());
    return { data: a, blocks: [{ type: "actions", actions: [a] }] };
  },
};

const prepareRebalanceTool: ToolDef = {
  name: "prepare_rebalance",
  label: () => "Preparing a rebalance proposal",
  description: "Prepares a proposal that cures hard mandate breaches in one account by trimming the breaching position. Proposal only: it is never executed by SECUREA and needs the portfolio manager's approval.",
  parameters: { type: "object", properties: { account_id: { type: "string" } }, required: ["account_id"] },
  async run({ account_id }, ctx) {
    requireCap(ctx.principal, "RUN_ANALYSIS");
    const rule = await actionRule(ctx.principal, "PREPARE_REBALANCE_PROPOSAL");
    if (!rule.allowed) throw new AccessDenied(rule.note ?? "Preparing rebalance proposals is not available to your role.");
    await resolveScope(ctx.principal, { kind: "account", id: account_id });
    const p = await prepareRebalance(account_id);
    const post = await checkMandate([account_id]);
    const checks = [
      ...p.trades.map((t) => ({ label: `${t.rule}: ${t.symbol} falls to about ${t.toPct.toFixed(1)}% of NAV`, ok: true })),
      { label: `Cash after sale ${plain(p.cashAfterPct)} of NAV${post.find((r) => r.ruleType === "MAX_CASH_PCT" && r.limit != null && p.cashAfterPct > r.limit) ? " exceeds the cash cap" : ""}`, ok: !post.find((r) => r.ruleType === "MAX_CASH_PCT" && r.limit != null && p.cashAfterPct > r.limit) },
      { label: p.restricted ? "Account is restricted: cannot be executed" : "Account is not restricted", ok: !p.restricted },
    ];
    return {
      data: { ...p, requiresApproval: true, approvers: ["Portfolio manager"], executionPath: "Manual or via authorised integration after approval; SECUREA verifies afterwards" },
      blocks: [
        {
          type: "proposal",
          title: `Rebalance proposal · ${p.accountName}`,
          status: "Awaiting PM approval",
          changes: p.trades.map((t) => ({ label: `Sell ${t.qty.toLocaleString("en-IN")} ${t.symbol} @ ₹${t.price}`, from: plain(t.fromPct, 2), to: plain(t.toPct, 2) })),
          checks,
          note: p.notes.join(" "),
        },
        { type: "actions", actions: [{ ...rule, label: "Send for PM approval" }] },
      ],
      sources: [SRC.pms, SRC.mandate, SRC.calc],
    };
  },
};

export const TOOLS: ToolDef[] = [
  searchEntities,
  getInvestorProfile,
  getPortfolioOverview,
  getHoldingsTool,
  getPerformance,
  checkMandateTool,
  checkInvestorFit,
  getDataQuality,
  getReconciliation,
  getTransactions,
  getGoalProgress,
  proposeAction,
  prepareRebalanceTool,
  ...analyticsTools,
  ...documentTools,
  ...localApprovalTools,
];

export const toolByName = new Map(TOOLS.map((t) => [t.name, t]));
export { maskPii, arr };
