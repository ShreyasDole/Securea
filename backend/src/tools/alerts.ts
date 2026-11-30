// Proactive alert and daily-briefing tools (owner: Yash). Export the tools and their offline routes; index.ts collects them.
import type { OfflineRoute, ToolDef } from "./types.js";
import { requireCap } from "../auth/principal.js";
import { inr } from "../format.js";
import { listAlertsFor, SEVERITIES } from "../alerts/engine.js";
import { buildBriefing, type Briefing } from "../alerts/briefing.js";

const getDailyBriefing: ToolDef = {
  name: "get_daily_briefing",
  label: () => "Preparing your daily briefing",
  description:
    "The signed-in user's daily briefing: open HIGH alerts, top next-best-action opportunities, money moving in the next/last 7 days (large credits, debits, maturities) and overdue client follow-ups. Use for 'brief me', 'what's new today'.",
  parameters: { type: "object", properties: {} },
  async run(_args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const b = await buildBriefing(ctx.principal);
    return {
      data: b,
      blocks: [
        {
          type: "facts",
          title: `Daily briefing · as of ${b.asOf}`,
          items: [
            { label: "Open HIGH alerts", value: String(b.openAlertCounts.HIGH), tone: b.openAlertCounts.HIGH ? "warn" : "flat" },
            { label: "Open MEDIUM alerts", value: String(b.openAlertCounts.MEDIUM) },
            { label: "Opportunities", value: String(b.topOpportunities.length) },
            { label: "Money moving (±7 days)", value: String(b.moneyMoving.length) },
            { label: "Overdue follow-ups", value: String(b.overdueFollowUps.length), tone: b.overdueFollowUps.length ? "warn" : "flat" },
          ],
        },
        ...(b.newHighAlerts.length ? [{ type: "table" as const, title: "HIGH alerts", columns: ["Alert", "Rule", "Detail"], rows: b.newHighAlerts.map((a) => [a.title, a.rule, a.detail]) }] : []),
        ...(b.topOpportunities.length
          ? [{ type: "table" as const, title: "Top opportunities", columns: ["Client", "Action", "Value", "Why"], rows: b.topOpportunities.map((o) => [o.investorId, o.actionType, o.valueInr == null ? null : inr(o.valueInr), o.reason]) }]
          : []),
        ...(b.moneyMoving.length ? [{ type: "table" as const, title: "Money moving", columns: ["Client", "Date", "What"], rows: b.moneyMoving.map((m) => [m.investorId, m.date, m.label]) }] : []),
      ],
      sources: [],
    };
  },
  explain: (b: Briefing) => {
    const parts = [`Briefing as of ${b.asOf}: ${b.openAlertCounts.HIGH} HIGH and ${b.openAlertCounts.MEDIUM} MEDIUM open alerts.`];
    if (b.newHighAlerts.length) parts.push(`Most urgent: ${b.newHighAlerts.slice(0, 3).map((a) => a.title).join("; ")}.`);
    if (b.topOpportunities.length) parts.push(`Top opportunity: ${b.topOpportunities[0].actionType.replace(/_/g, " ").toLowerCase()} for ${b.topOpportunities[0].investorId}.`);
    if (b.moneyMoving.length) parts.push(`${b.moneyMoving.length} money movement(s) within 7 days.`);
    if (b.overdueFollowUps.length) parts.push(`${b.overdueFollowUps.length} client request(s) unresolved for over 7 days.`);
    return parts.join(" ");
  },
};

const listAlerts: ToolDef = {
  name: "list_alerts",
  label: () => "Checking alerts",
  description: "Alerts raised by deterministic rules (prediction band jumps, predicted SIP bounces, maturities, money at risk, KYC/risk expiry, complaints) for clients in scope. Optional severity HIGH|MEDIUM|LOW and status (default OPEN).",
  parameters: {
    type: "object",
    properties: { severity: { type: "string", enum: ["HIGH", "MEDIUM", "LOW"] }, status: { type: "string", enum: ["OPEN", "ACK", "DISMISSED", "RESOLVED"] }, limit: { type: "number" } },
  },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const severity = args?.severity && (SEVERITIES as readonly string[]).includes(String(args.severity).toUpperCase()) ? String(args.severity).toUpperCase() : undefined;
    const status = ["OPEN", "ACK", "DISMISSED", "RESOLVED"].includes(String(args?.status ?? "").toUpperCase()) ? String(args.status).toUpperCase() : "OPEN";
    const limit = Math.min(Math.max(Number(args?.limit) || 20, 1), 100);
    const alerts = await listAlertsFor(ctx.principal, { severity, status, limit });
    return {
      data: { alerts, status, severity: severity ?? null },
      blocks: [{ type: "table", title: `${status} alerts`, columns: ["Severity", "Alert", "Detail", "Raised"], rows: alerts.map((a) => [a.severity, a.title, a.detail, a.createdAt.slice(0, 10)]) }],
      sources: [],
    };
  },
  explain: (d: { alerts: { severity: string; title: string }[]; status: string }) =>
    d.alerts.length ? `${d.alerts.length} ${d.status.toLowerCase()} alert(s). ${d.alerts.slice(0, 3).map((a) => `[${a.severity}] ${a.title}`).join("; ")}.` : `No ${d.status.toLowerCase()} alerts for your clients.`,
};

export const TOOLS: ToolDef[] = [getDailyBriefing, listAlerts];

export const OFFLINE_ROUTES: OfflineRoute[] = [
  { match: (m) => /\bbrief me\b|what'?s new today|daily brief/.test(m), plan: () => [{ name: "get_daily_briefing", args: {} }] },
  {
    match: (m) => /\b(any|open|show|list)( \w+)? alerts?\b|^alerts?\b/.test(m),
    plan: (m) => [{ name: "list_alerts", args: /\bhigh\b/.test(m) ? { severity: "HIGH" } : {} }],
  },
];
