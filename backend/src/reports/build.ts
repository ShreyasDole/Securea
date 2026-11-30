// Builds a report by running the same tools the assistant uses, so every figure in a report is one the tools
// already produced for this user. Commentary is a template that restates those figures; no model is involved,
// and nothing here can add a number that is not in a section's data.
import { AccessDenied, type Principal } from "../auth/principal.js";
import type { Block, Source } from "../blocks.js";
import { CORE_TOOLS, actionRule } from "../tools/core.js";
import { TOOLS as ANALYTICS_TOOLS } from "../tools/analytics.js";
import type { ToolCtx, ToolDef } from "../tools/types.js";
import { REPORT_TITLE, REPORT_TYPES, type ReportSection, type ReportSpec, type ReportType } from "./types.js";

const BY_NAME = new Map<string, ToolDef>([...CORE_TOOLS, ...ANALYTICS_TOOLS].map((t) => [t.name, t]));

const fmt = (n: unknown, d = 2) => (typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("en-IN", { maximumFractionDigits: d }) : "n/a");
const signed = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? `${n >= 0 ? "+" : "-"}${Math.abs(n).toFixed(2)}%` : "n/a");

interface SectionDef {
  title: string;
  tool: string;
  args: (scope: { kind?: string; id?: string }, period: string | null, investor: string | undefined) => Record<string, unknown>;
  /** Restates numbers that are in `data`. Never computes a new figure. */
  say: (data: any) => string;
}

const scopeArgs = (s: { kind?: string; id?: string }) => ({ ...(s.kind ? { scope_kind: s.kind } : {}), ...(s.id ? { scope_id: s.id } : {}) });

const OVERVIEW: SectionDef = {
  title: "Valuation and allocation",
  tool: "get_portfolio_overview",
  args: (s) => scopeArgs(s),
  say: (d) => `${d.scope} is valued at INR ${fmt(d.nav, 0)} as of ${d.asOf}, across ${d.positions} positions. Cash is ${fmt(d.cashPct)}% of NAV and the unrealised gain is ${signed(d.unrealisedGainPct)}.`,
};

const performanceDef = (title: string): SectionDef => ({
  title,
  tool: "get_performance",
  args: (s, p) => ({ ...scopeArgs(s), period: p ?? "1Y" }),
  say: (d) =>
    `Over ${d.period} (${d.from} to ${d.to}) the time-weighted return is ${signed(d.returnPct)}` +
    (d.benchmarkReturnPct != null ? `, against ${signed(d.benchmarkReturnPct)} for ${d.benchmark}, an excess of ${signed(d.excessPct)}.` : `. ${d.note ?? "No single benchmark applies to this scope."}`),
});

const MANDATE: SectionDef = {
  title: "Mandate compliance",
  tool: "check_mandate",
  args: (s) => scopeArgs(s),
  say: (d) => `${d.rulesChecked} mandate rules were checked: ${d.breaches?.length ?? 0} in breach, ${d.nearLimit?.length ?? 0} within 10% of a limit and ${d.passing} passing.`,
};

const QUALITY: SectionDef = {
  title: "Data quality",
  tool: "get_data_quality",
  args: (s) => scopeArgs(s),
  say: (d) => (d.count ? `${d.count} open data-quality finding${d.count === 1 ? "" : "s"} affect this scope; the most severe are listed below and should be read with the figures above.` : "No open data-quality findings affect this scope."),
};

const EXPOSURE: SectionDef = {
  title: "Look-through exposure",
  tool: "get_exposure",
  args: (s) => scopeArgs(s),
  say: (d) => `Funds are ${fmt(d.fundsPctOfNav)}% of NAV and are looked through into their constituents.${d.flags?.length ? ` ${d.flags.join(" ")}` : ""}`,
};

const DEFS: Record<ReportType, SectionDef[]> = {
  PORTFOLIO_REVIEW: [OVERVIEW, performanceDef("Performance"), MANDATE, QUALITY],
  INVESTOR_SUMMARY: [
    {
      title: "Investor profile",
      tool: "get_investor_profile",
      args: (_s, _p, inv) => ({ investor_id: inv }),
      say: (d) => `Profile of ${d.investor?.investor_name ?? "the investor"}${d.investor?.kyc_status ? ` (KYC ${String(d.investor.kyc_status).toLowerCase()})` : ""}${d.risk ? `, risk category ${d.risk.risk_category}` : ""}${d.riskExpired ? ", assessment expired" : ""}.`,
    },
    OVERVIEW,
    {
      title: "Goals",
      tool: "get_goal_progress",
      args: (_s, _p, inv) => ({ investor_id: inv }),
      say: (d) => `${d.goals?.length ?? 0} goal${(d.goals?.length ?? 0) === 1 ? "" : "s"} on record. The figures are the return the PMS assets alone would need and are indicative only.`,
    },
    {
      title: "Risk fit",
      tool: "check_investor_fit",
      args: (_s, _p, inv) => ({ investor_id: inv }),
      say: (d) => `Equity is ${fmt(d.equityPctOfNav)}% of NAV against a profile cap of ${d.riskProfile?.max_equity_allocation_pct ?? "n/a"}%.${d.assessmentExpired ? " The risk assessment has expired." : ""}`,
    },
  ],
  PERFORMANCE_COMMENTARY: [performanceDef("Return and benchmark"), OVERVIEW],
  RISK: [MANDATE, EXPOSURE, QUALITY, OVERVIEW],
  SCENARIO: [
    {
      title: "Rate shock: +100 bps",
      tool: "scenario_rate_shock",
      args: (s) => ({ ...scopeArgs(s), bps: 100 }),
      say: (d) => `A parallel rise of ${d.shiftBps} bps changes direct bond value by about INR ${fmt(d.impactInr, 0)}, ${fmt(d.impactPctOfNav)}% of NAV. This is a sensitivity estimate, not a forecast.`,
    },
    {
      title: "Rate shock: -100 bps",
      tool: "scenario_rate_shock",
      args: (s) => ({ ...scopeArgs(s), bps: -100 }),
      say: (d) => `A parallel fall of ${Math.abs(d.shiftBps)} bps changes direct bond value by about INR ${fmt(d.impactInr, 0)}, ${fmt(d.impactPctOfNav)}% of NAV. This is a sensitivity estimate, not a forecast.`,
    },
    OVERVIEW,
  ],
};

const PERIODS = new Set(["1M", "3M", "6M", "YTD", "1Y", "SI"]);

export const isReportType = (t: unknown): t is ReportType => REPORT_TYPES.includes(t as ReportType);

export interface GenerateInput {
  type: ReportType;
  scope?: { kind?: string; id?: string };
  period?: string | null;
  investorId?: string;
}

const sameSource = (a: Source, b: Source) => a.label === b.label && a.detail === b.detail;

/** Collects the sections, as the user, so scope and capability checks apply exactly as they do in chat. */
export async function buildReport(input: GenerateInput, ctx: ToolCtx): Promise<Omit<ReportSpec, "pages">> {
  const p: Principal = ctx.principal;
  const rule = await actionRule(p, "GENERATE_SUMMARY_OR_REPORT");
  if (!rule.allowed) throw new AccessDenied(rule.note ?? `Generating reports is not available to ${p.roleName}.`);

  const period = input.period ? input.period.toUpperCase() : null;
  if (period && !PERIODS.has(period)) throw new Error(`Unknown period ${input.period}. Use one of 1M, 3M, 6M, YTD, 1Y, SI.`);

  let scope = input.scope ?? {};
  let investor = input.investorId ?? (scope.kind === "investor" ? scope.id : undefined);
  if (input.type === "INVESTOR_SUMMARY") {
    investor ??= ctx.defaultInvestorId;
    if (!investor) throw new Error("Which investor is the summary for?");
    scope = { kind: "investor", id: investor };
  } else if (!scope.kind && !ctx.defaultInvestorId) {
    scope = { kind: "all" };
  }

  const sections: ReportSection[] = [];
  const sources: Source[] = [];
  const notes: string[] = [];
  let scopeLabel = "";
  let asOf: string | null = null;

  for (const def of DEFS[input.type]) {
    const tool = BY_NAME.get(def.tool);
    if (!tool) {
      sections.push({ title: def.title, tool: def.tool, commentary: "", blocks: [], error: `${def.tool} is not available.` });
      continue;
    }
    try {
      const res = await tool.run(def.args(scope, period, investor), ctx);
      const d: any = res.data;
      scopeLabel ||= String(d?.scope ?? "");
      for (const c of [d?.asOf, d?.to]) if (typeof c === "string" && (!asOf || c > asOf)) asOf = c;
      if (d?.method) notes.push(String(d.method));
      if (Array.isArray(d?.assumptions)) notes.push(...d.assumptions.map(String));
      if (d?.weightsAre) notes.push(`Weights are ${d.weightsAre}.`);
      for (const s of res.sources ?? []) if (!sources.some((x) => sameSource(x, s))) sources.push(s);
      sections.push({ title: def.title, tool: def.tool, commentary: def.say(d), blocks: (res.blocks ?? []) as Block[] });
    } catch (e: any) {
      // a scope the user may not see fails the whole report; an analysis that simply has nothing to show does not
      if (e instanceof AccessDenied) throw e;
      sections.push({ title: def.title, tool: def.tool, commentary: "", blocks: [], error: e.message });
    }
  }

  if (sections.every((s) => s.error)) throw new Error(sections[0]?.error ?? "Nothing could be computed for this scope.");
  if (!scopeLabel) scopeLabel = scope.id ?? "All accessible accounts";
  sources.push({ label: "SECUREA", detail: `${REPORT_TITLE[input.type]} generated by the calculation engine; no figure is estimated by a model` });

  return {
    title: `${REPORT_TITLE[input.type]} · ${scopeLabel}`,
    type: input.type,
    scopeLabel,
    scope,
    period,
    asOf,
    generatedAt: new Date().toISOString(),
    generatedBy: { userId: p.userId, name: p.name, role: p.roleName },
    sections,
    sources,
    methodNotes: [...new Set(notes)],
  };
}
