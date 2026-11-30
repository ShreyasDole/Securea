// Report and export tools (owner: Shreyas). generate_report builds a stored report from the analytics tools;
// draft_client_update writes a draft only. Nothing here sends anything: sending is a separate action that needs
// Compliance approval (policy AP07), and SECUREA never does it on its own.
import { AccessDenied, accessibleInvestors, requireCap } from "../auth/principal.js";
import { safeAudit } from "../audit/index.js";
import { resolveScope } from "../domain/scope.js";
import { isReportType } from "../reports/build.js";
import { generateReport, reportBlock } from "../reports/service.js";
import { REPORT_TYPES, type ReportType } from "../reports/types.js";
import { listReports } from "../reports/store.js";
import { releasesOf, sharedWithMe, sharesOf } from "../reports/sharing.js";
import { actionRule, SRC, scopeSchema } from "./core.js";
import { TOOLS as ANALYTICS } from "./analytics.js";
import { CORE_TOOLS } from "./core.js";
import type { OfflineRoute, ToolDef } from "./types.js";

const generateReportTool: ToolDef = {
  name: "generate_report",
  label: (a) => `Generating the ${String(a.type ?? "portfolio review").toLowerCase().replace(/_/g, " ")}`,
  description:
    "Builds a formatted report from the same calculations the other tools use and returns a report card with PDF and XLSX downloads. Types: PORTFOLIO_REVIEW, INVESTOR_SUMMARY (needs an investor), PERFORMANCE_COMMENTARY, RISK, SCENARIO (rate shocks on direct bonds). Every report states its as-of date, method and sources. It is for internal use: sharing it outside the firm needs approval.",
  parameters: {
    type: "object",
    properties: {
      type: { type: "string", enum: REPORT_TYPES },
      ...scopeSchema,
      investor_id: { type: "string", description: "Required for INVESTOR_SUMMARY if no investor is selected." },
      period: { type: "string", enum: ["1M", "3M", "6M", "YTD", "1Y", "SI"], description: "Return window for performance sections. Default 1Y." },
    },
    required: ["type"],
  },
  async run(args, ctx) {
    const type = String(args.type ?? "PORTFOLIO_REVIEW").toUpperCase().replace(/[\s-]+/g, "_");
    if (!isReportType(type)) throw new Error(`Unknown report type ${args.type}. Use one of ${REPORT_TYPES.join(", ")}.`);
    const r = await generateReport({ type, scope: { kind: args.scope_kind, id: args.scope_id }, period: args.period ?? null, investorId: args.investor_id }, ctx);
    const failed = r.spec.sections.filter((s) => s.error);
    return {
      data: {
        reportId: r.id,
        type: r.type,
        title: r.title,
        scope: r.scopeLabel,
        asOf: r.spec.asOf,
        period: r.spec.period,
        pages: r.spec.pages,
        sections: r.spec.sections.map((s) => ({ title: s.title, tool: s.tool, summary: s.error ? undefined : s.commentary, notAvailable: s.error })),
        methodNotes: r.spec.methodNotes,
        sources: r.spec.sources.map((s) => `${s.label}: ${s.detail}`),
        downloads: { pdf: `/api/reports/${r.id}.pdf`, xlsx: `/api/reports/${r.id}.xlsx` },
        internalUseOnly: "Sharing this report outside the firm needs Compliance approval (SHARE_REPORT_EXTERNALLY).",
        ...(failed.length ? { incompleteSections: failed.map((s) => `${s.title}: ${s.error}`) } : {}),
      },
      blocks: [reportBlock(r)],
      sources: r.spec.sources,
    };
  },
  explain: (d) =>
    `I generated the ${String(d.type).toLowerCase().replace(/_/g, " ")} for ${d.scope} (${d.reportId}, ${d.pages} page${d.pages === 1 ? "" : "s"}), as of ${d.asOf ?? "the latest data"}. ` +
    `It covers ${d.sections.map((s: any) => s.title.toLowerCase()).join(", ")}; every figure comes from the calculation engine, and the method and sources are on each page. ` +
    (d.incompleteSections?.length ? `Not available: ${d.incompleteSections.join("; ")}. ` : "") +
    `Download it as PDF or XLSX from the card. It is for internal use; sharing it outside the firm needs Compliance approval.`,
};

const TOPICS: Record<string, string> = { performance: "performance", mandate: "mandate", valuation: "valuation", review: "valuation", general: "valuation" };

const topicOf = (t: unknown) => {
  const s = String(t ?? "").toLowerCase();
  return Object.keys(TOPICS).find((k) => s.includes(k)) ?? "general";
};

const run = async (name: string, args: any, ctx: any) => {
  const tool = [...CORE_TOOLS, ...ANALYTICS].find((t) => t.name === name)!;
  return tool.run(args, ctx);
};

const draftClientUpdate: ToolDef = {
  name: "draft_client_update",
  label: (a) => `Drafting a client update for ${a.investor_id ?? "the client"}`,
  description:
    "Drafts a short update to a client (topic: performance, mandate or valuation) from the calculated figures. Returns a DRAFT only: it is never sent. Sending is a separate step that needs Compliance approval (CLIENT_COMMUNICATION_SEND), and only a relationship manager may draft.",
  parameters: {
    type: "object",
    properties: { investor_id: { type: "string" }, topic: { type: "string", description: "performance, mandate or valuation. Default valuation." } },
  },
  async run(args, ctx) {
    requireCap(ctx.principal, "RUN_ANALYSIS");
    const rule = await actionRule(ctx.principal, "DRAFT_CLIENT_COMMUNICATION");
    if (!rule.allowed) {
      await safeAudit(ctx.principal, { action: "DRAFT_CLIENT_UPDATE", entityType: "INVESTOR", entityId: args.investor_id, outcome: "DENIED", reason: rule.note });
      throw new AccessDenied(rule.note ?? `Drafting client communication is not available to ${ctx.principal.roleName}.`);
    }
    const id = String(args.investor_id ?? ctx.defaultInvestorId ?? "").toUpperCase();
    if (!id) throw new Error("Which investor is the update for? Ask the user.");
    if (!(await accessibleInvestors(ctx.principal)).includes(id)) throw new AccessDenied(`${ctx.principal.name} (${ctx.principal.roleName}) is not authorised to access investor ${id}.`);
    const s = await resolveScope(ctx.principal, { kind: "investor", id });
    const topic = topicOf(args.topic);

    const prof: any = (await run("get_investor_profile", { investor_id: id }, ctx)).data;
    const name = String(prof.investor?.investor_name ?? id);
    const first = name.split(/\s+/)[0];
    const ov: any = (await run("get_portfolio_overview", { scope_kind: "investor", scope_id: id }, ctx)).data;
    const lines: string[] = [];
    const facts: string[] = [`Valuation of INR ${Math.round(ov.nav).toLocaleString("en-IN")} as of ${ov.asOf}`];
    if (topic === "performance") {
      const pf: any = (await run("get_performance", { scope_kind: "investor", scope_id: id, period: "1Y" }, ctx)).data;
      lines.push(`Over the last year (${pf.from} to ${pf.to}) your portfolio returned ${pf.returnPct >= 0 ? "+" : "-"}${Math.abs(pf.returnPct).toFixed(2)}%.`);
      if (pf.benchmarkReturnPct != null) lines.push(`The benchmark, ${pf.benchmark}, returned ${pf.benchmarkReturnPct >= 0 ? "+" : "-"}${Math.abs(pf.benchmarkReturnPct).toFixed(2)}% over the same period.`);
      facts.push(`1Y time-weighted return ${pf.returnPct.toFixed(2)}%`);
    } else if (topic === "mandate") {
      const m: any = (await run("check_mandate", { scope_kind: "investor", scope_id: id }, ctx)).data;
      lines.push(`We reviewed your portfolio against its investment mandate: ${m.rulesChecked} rules were checked, ${m.breaches.length} outside limits and ${m.nearLimit.length} close to a limit.`);
      if (m.breaches.length) lines.push("We are reviewing the items outside limits and will come back to you with next steps.");
      facts.push(`${m.rulesChecked} mandate rules checked, ${m.breaches.length} in breach`);
    } else {
      lines.push(`Your portfolio is valued at INR ${Math.round(ov.nav).toLocaleString("en-IN")} as of ${ov.asOf}, across ${ov.positions} positions, with cash at ${ov.cashPct.toFixed(1)}% of the portfolio.`);
      lines.push(`The unrealised gain on your holdings stands at ${ov.unrealisedGainPct >= 0 ? "+" : "-"}${Math.abs(ov.unrealisedGainPct).toFixed(2)}%.`);
    }
    const subject = `Your portfolio update, ${topic === "valuation" ? "valuation" : topic}`;
    const body = [`Dear ${first},`, "", ...lines, "", "Happy to walk you through this whenever suits you.", "", "Regards"].join("\n");

    await safeAudit(ctx.principal, { action: "DRAFT_CLIENT_UPDATE", entityType: "INVESTOR", entityId: id, outcome: "ALLOWED", reason: `topic ${topic}; draft only, not sent` });
    return {
      data: {
        investor: id,
        to: name,
        topic,
        subject,
        body,
        status: "DRAFT",
        sent: false,
        figuresUsed: facts,
        asOf: ov.asOf,
        sendRequires: "Compliance approval (CLIENT_COMMUNICATION_SEND, policy AP07). SECUREA does not send client communication.",
      },
      blocks: [{ type: "draft", title: `Draft · ${name}`, to: name, subject, body, status: "Draft, not sent", note: "Sending needs Compliance approval. SECUREA does not send client messages." }],
      sources: [SRC.pms, SRC.mkt, SRC.crm, SRC.calc],
    };
  },
  explain: (d) => `I drafted a ${d.topic} update for ${d.to} using figures as of ${d.asOf}. It is a draft only and has not been sent: sending a client communication needs Compliance approval, and SECUREA never sends on its own.`,
};

const has = (s: string, ...w: string[]) => w.some((x) => s.includes(x));

const periodIn = (s: string): string | undefined => {
  const m = s.match(/\b(1m|3m|6m|ytd|1y|si)\b/i);
  if (m) return m[1].toUpperCase();
  if (has(s, "year to date")) return "YTD";
  if (has(s, "last month", "past month")) return "1M";
  if (has(s, "quarter")) return "3M";
  if (has(s, "since inception")) return "SI";
  return undefined;
};

export function reportTypeIn(s: string): ReportType {
  if (has(s, "scenario", "stress", "rate shock", "what if")) return "SCENARIO";
  if (has(s, "risk")) return "RISK";
  if (has(s, "performance", "commentary", "returns")) return "PERFORMANCE_COMMENTARY";
  if (has(s, "investor summary", "client summary", "summary of")) return "INVESTOR_SUMMARY";
  return "PORTFOLIO_REVIEW";
}

const STATE_TEXT = { PENDING: "waiting for Compliance", APPROVED: "approved, not yet sent", REJECTED: "rejected by Compliance", SENT: "sent" } as const;

// Read-only on purpose. Sharing inside the firm is a person's click on the report page, and releasing a report outside the firm is
// SHARE_REPORT_EXTERNALLY: a person asks, Compliance approves (policy AP06). AI may not initiate either (action_permissions.csv).
const getReportSharing: ToolDef = {
  name: "get_report_sharing",
  label: (a) => `Checking who ${a.report_id ?? "your reports"} are shared with`,
  description:
    "Who the user's reports are shared with inside the firm, what reports colleagues shared with them, and the approval status of any request to send a report outside the firm. " +
    "Read-only: it cannot share or send anything. Optionally pass report_id (RPTxxxxx).",
  parameters: { type: "object", properties: { report_id: { type: "string", description: "A report id such as RPT00012. Omit for all of the user's reports." } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const only = args.report_id ? String(args.report_id).toUpperCase() : null;
    if (only && !/^RPT\d{1,8}$/.test(only)) throw new Error("A report id looks like RPT00012.");
    const mine = (await listReports(ctx.principal.userId, 50)).filter((r) => !only || r.id === only);
    const rows: (string | number | null)[][] = [];
    const data: any[] = [];
    for (const r of mine) {
      const shares = await sharesOf(ctx.principal, r.id);
      const releases = await releasesOf(ctx.principal, r.id);
      data.push({ reportId: r.id, title: r.title, sharedWith: shares.map((s) => s.sharedWithName), outside: releases.map((x) => ({ recipient: x.recipientName, state: x.state, approvalId: x.approvalId })) });
      rows.push([r.id, r.title, shares.length ? shares.map((s) => s.sharedWithName).join(", ") : "nobody", releases.length ? releases.map((x) => `${x.recipientName}: ${STATE_TEXT[x.state]}`).join("; ") : "not requested"]);
    }
    const incoming = only ? [] : await sharedWithMe(ctx.principal);
    for (const r of incoming) rows.push([r.id, r.title, `shared with you by ${r.sharedByName ?? r.sharedBy}`, "n/a"]);
    if (only && !data.length) throw new Error(`${only} is not one of your reports. Open it from the Reports page to see who it is shared with.`);
    return {
      data: { reports: data, sharedWithYou: incoming.map((r) => ({ reportId: r.id, title: r.title, by: r.sharedByName })), outsideTheFirm: "Sending a report outside the firm needs a person to ask and Compliance to approve." },
      blocks: [{ type: "table", title: "Report sharing", columns: ["Report", "Title", "Shared inside the firm with", "Outside the firm"], rows, note: "Read-only. Share or request a release from the Reports page." }],
      sources: [SRC.calc],
    };
  },
  explain: (d) =>
    `${d.reports.length} of your reports ${d.reports.length === 1 ? "is" : "are"} listed` +
    (d.reports.some((r: any) => r.sharedWith.length) ? `; ${d.reports.filter((r: any) => r.sharedWith.length).length} shared with colleagues` : "; none shared with colleagues") +
    (d.reports.some((r: any) => r.outside.length) ? `, and ${d.reports.reduce((n: number, r: any) => n + r.outside.length, 0)} request(s) to send outside the firm, each with its Compliance status in the table` : "") +
    `. ${d.sharedWithYou.length ? `${d.sharedWithYou.length} report(s) were shared with you. ` : ""}I cannot share or send reports: ${d.outsideTheFirm}`,
};

export const TOOLS: ToolDef[] = [generateReportTool, draftClientUpdate, getReportSharing];

export const OFFLINE_ROUTES: OfflineRoute[] = [
  {
    // "Who did I share the report with?" / "Was the release approved?" / "reports shared with me"
    match: (s) => has(s, "report") && has(s, "shared", "share status", "who has", "release", "sent outside", "approved to send", "approval status", "shared with me"),
    plan: (s) => {
      const m = s.match(/\brpt\d{1,8}\b/i);
      return [{ name: "get_report_sharing", args: m ? { report_id: m[0] } : {} }];
    },
  },
  {
    // "Draft a note to the client about ..." / "Write a client update for INV003"
    match: (s) => has(s, "draft", "write", "compose", "prepare") && has(s, "client update", "update for", "note to the client", "email to", "message to", "update to the client", "letter to") && !has(s, "report"),
    plan: (s, sc) => [{ name: "draft_client_update", args: { ...(sc.investorId ? { investor_id: sc.investorId } : {}), topic: has(s, "performance", "return") ? "performance" : has(s, "mandate", "breach", "limit") ? "mandate" : "valuation" } }],
  },
  {
    // "Generate a portfolio review report for ..." (but not "show me the data-quality report")
    match: (s) => has(s, "generate", "prepare", "create", "produce", "build", "make", "give me", "write") && has(s, "report", "portfolio review", "review pack", "pdf") && !has(s, "export", "pan", "mobile"),
    plan: (s, sc) => {
      const type = reportTypeIn(s);
      const period = periodIn(s);
      return [
        {
          name: "generate_report",
          args: {
            type,
            ...(sc.scope_kind ? { scope_kind: sc.scope_kind, scope_id: sc.scope_id } : {}),
            ...(type === "INVESTOR_SUMMARY" && sc.investorId ? { investor_id: sc.investorId } : {}),
            ...(period ? { period } : {}),
          },
        },
      ];
    },
  },
];


