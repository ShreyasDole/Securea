// Customer-behaviour prediction tools (owner: Yash; UI-14..UI-17, UI-21). Read-only: they report stored predictions
// and next-best actions; they never create offers, proposals or client contact (that is the decisions workflow).
// Every number comes from app.predictions / app.nba_actions; the LLM only explains.
import type { OfflineRoute, ToolCtx, ToolDef } from "./types.js";
import type { Block, Source } from "../blocks.js";
import { accessibleInvestors, assertInvestor, requireCap } from "../auth/principal.js";
import { activeNba, clientSummary, displayValue, isTarget, latestPredictions, type PredictionRow } from "../predict/read.js";
import type { PredictionTarget } from "../predict/types.js";

const SOURCES: Source[] = [
  { label: "SECUREA prediction models", detail: "Stored predictions (app.predictions) with model version and drivers" },
  { label: "Model registry", detail: "Versioned models with metrics and model cards" },
];
const DISCLAIMER = "Estimates, not certainties. A human RM decides; nothing is sent to the client automatically.";

function badArg(msg: string): Error {
  return Object.assign(new Error(msg), { statusCode: 400 });
}

async function resolveInvestor(args: any, ctx: ToolCtx, required = true): Promise<string | undefined> {
  const id = (args?.investor_id as string | undefined) || ctx.defaultInvestorId;
  if (!id) {
    if (required) throw badArg("investor_id is required (use search_entities to find it by name).");
    return undefined;
  }
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw badArg("investor_id is not valid.");
  await assertInvestor(ctx.principal, id);
  return id;
}

/** Suggested next step for the RM (never an automatic action). */
function actionFor(r: PredictionRow): string | undefined {
  if ((r.band ?? "LOW") === "LOW") return undefined;
  switch (r.target) {
    case "ATTRITION_90D": case "TRANSFER_OUT_90D": return "Review the relationship and consider a retention conversation";
    case "COMPLAINT_90D": return "Check open service requests before the next contact";
    case "SIP_STOP_90D": return "Review the SIP with the client; consider a pause instead of a stop";
    case "SIP_BOUNCE_NEXT": return r.label ? `Consider proposing debit day ${r.label}` : "Check the debit date against salary credits";
    case "SIP_STEP_UP": return "Consider a step-up proposal through the decisions workflow";
    case "PRODUCT_PROPENSITY": case "PMS_UPGRADE_180D": case "LUMPSUM_90D": return "Check suitability and prepare a proposal for review";
    default: return undefined;
  }
}

function block(title: string, rows: PredictionRow[], investor?: string): Block {
  const asOf = rows.reduce<string | null>((m, r) => (!m || r.asOf > m ? r.asOf : m), null);
  const versions = [...new Set(rows.map((r) => r.modelVersion))];
  const methods = [...new Set(rows.map((r) => r.method))];
  return {
    type: "prediction",
    title,
    investor,
    items: rows.map((r) => ({
      target: r.target,
      label: r.subjectType === "INVESTOR" ? r.targetLabel : `${r.targetLabel} · ${r.subjectId}`,
      probability: r.probability,
      value: displayValue(r),
      band: r.band,
      reasons: r.reasons,
      action: actionFor(r),
    })),
    asOf,
    modelVersion: versions.length ? versions.slice(0, 4).join(", ") + (versions.length > 4 ? ", ..." : "") : "n/a",
    method: methods.join(" + ") || "n/a",
  };
}

const compact = (r: PredictionRow) => ({
  id: r.id, investorId: r.investorId, investorName: r.investorName, target: r.target, subject: r.subjectId,
  probability: r.probability, value: r.value, label: r.label, band: r.band, reasons: r.reasons,
  modelVersion: r.modelVersion, method: r.method, asOf: r.asOf,
});

const pctOf = (p: number | null) => (p == null ? "n/a" : `${Math.round(p * 100)}%`);
const listLine = (r: any) => `${r.targetLabel ?? r.target}${r.subject && r.subject !== r.investorId ? ` (${r.subject})` : ""}: ${r.probability != null ? pctOf(r.probability) : r.display ?? r.value ?? r.label} ${r.band ? `[${r.band}]` : ""}${r.reasons?.length ? ` because ${r.reasons.join("; ")}` : ""}`;

// UI-14 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const predictNextActions: ToolDef = {
  name: "predict_next_actions",
  label: (a) => `Predicting what ${a.investor_id ?? "the client"} is likely to do next`,
  description:
    "Stored behaviour predictions for one client (attrition, SIP continuation/stop/bounce/step-up, product propensity, lump sum, relationship health), each with probability, band, top-3 reasons and model version. Use for 'what will X do next?'. Estimates only.",
  parameters: { type: "object", properties: { investor_id: { type: "string", description: "INVxxx; defaults to the selected client" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const investorId = (await resolveInvestor(args, ctx))!;
    const s = await clientSummary(investorId);
    const rows = s.groups.flatMap((g) => g.items).filter((r) => r.probability != null || r.value != null)
      .sort((a, b) => (b.probability ?? 0) - (a.probability ?? 0)).slice(0, 8);
    const nba = await activeNba([investorId], 3);
    return {
      data: { investorId, investorName: s.investorName, asOf: s.asOf, headline: s.headline, predictions: rows.map((r) => ({ ...compact(r), targetLabel: r.targetLabel, display: displayValue(r) })), nextBestActions: nba, note: DISCLAIMER },
      blocks: [block(`What ${s.investorName} is likely to do next`, rows, s.investorName)],
      sources: SOURCES,
    };
  },
  explain(d) {
    if (!d.predictions.length) return `There are no stored predictions for ${d.investorName} yet, so I cannot estimate what they will do next. ${DISCLAIMER}`;
    const top = d.predictions.slice(0, 3).map(listLine).join(". ");
    const nba = d.nextBestActions?.[0] ? ` Top suggested action for the RM to review: ${d.nextBestActions[0].actionType}${d.nextBestActions[0].productName ? ` (${d.nextBestActions[0].productName})` : ""}.` : "";
    return `Estimates for ${d.investorName} as of ${d.asOf}: ${top}.${nba} ${DISCLAIMER}`;
  },
};

// UI-15 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const SIP_TARGETS: PredictionTarget[] = ["SIP_NEXT_INSTALMENT", "SIP_STOP_90D", "SIP_BOUNCE_NEXT", "SIP_STEP_UP", "SIP_RENEWAL"];
const sipOutlook: ToolDef = {
  name: "sip_outlook",
  label: (a) => `Checking the SIP outlook${a.investor_id ? ` for ${a.investor_id}` : ""}`,
  description:
    "SIP predictions: probability the next instalment clears, bounces, the SIP stops within 90 days, accepts a step-up, renews. Omit investor_id to list the riskiest SIPs across the user's book (e.g. 'which SIPs are likely to bounce?').",
  parameters: {
    type: "object",
    properties: {
      investor_id: { type: "string", description: "INVxxx; omit for the whole book" },
      sip_id: { type: "string", description: "One SIP" },
      focus: { type: "string", enum: ["bounce", "stop", "continue", "step_up"], description: "Which outcome to rank by" },
    },
  },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const investorId = args.investor_id || (args.focus ? undefined : ctx.defaultInvestorId) ? await resolveInvestor(args, ctx, false) : undefined;
    const investorIds = investorId ? [investorId] : await accessibleInvestors(ctx.principal);
    const focusMap: Record<string, PredictionTarget> = { bounce: "SIP_BOUNCE_NEXT", stop: "SIP_STOP_90D", continue: "SIP_NEXT_INSTALMENT", step_up: "SIP_STEP_UP" };
    if (args.focus && !focusMap[args.focus]) throw badArg("focus must be one of bounce, stop, continue, step_up.");
    const targets = args.focus ? [focusMap[args.focus]] : investorId ? SIP_TARGETS : ["SIP_BOUNCE_NEXT", "SIP_STOP_90D"] as PredictionTarget[];
    const rows = await latestPredictions({ investorIds, targets, subjectId: args.sip_id, limit: investorId ? 50 : 10 });
    return {
      data: { scope: investorId ?? "book", focus: args.focus ?? null, count: rows.length, sips: rows.map((r) => ({ ...compact(r), targetLabel: r.targetLabel, display: displayValue(r) })), note: DISCLAIMER },
      blocks: [block(investorId ? `SIP outlook · ${rows[0]?.investorName ?? investorId}` : "SIPs most at risk", rows, investorId ? rows[0]?.investorName : undefined)],
      sources: SOURCES,
    };
  },
  explain(d) {
    if (!d.sips.length) return `No SIP predictions are stored for ${d.scope === "book" ? "your book" : d.scope} yet. ${DISCLAIMER}`;
    return `SIP outlook (${d.count} estimate(s)): ${d.sips.slice(0, 5).map((r: any) => `${r.investorName}: ${listLine(r)}`).join(". ")}. ${DISCLAIMER}`;
  },
};

// UI-16 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const whoIsAtRisk: ToolDef = {
  name: "who_is_at_risk",
  label: () => "Finding clients most likely to leave",
  description:
    "Clients across the user's book ranked by predicted 90-day attrition probability, with money at risk and top reasons. Use for 'who is likely to leave?', 'which clients are at risk?'.",
  parameters: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50, description: "How many clients (default 10)" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const limit = args.limit === undefined ? 10 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw badArg("limit must be an integer between 1 and 50.");
    const investorIds = await accessibleInvestors(ctx.principal);
    const rows = await latestPredictions({ investorIds, targets: ["ATTRITION_90D"], limit });
    const mar = await latestPredictions({ investorIds: rows.map((r) => r.investorId), targets: ["MONEY_AT_RISK"], limit: 500 });
    const marBy = new Map(mar.map((m) => [m.investorId, m.value]));
    const clients = rows.map((r) => ({ ...compact(r), targetLabel: r.targetLabel, moneyAtRiskInr: marBy.get(r.investorId) ?? null }));
    return {
      data: { count: clients.length, clients, note: DISCLAIMER },
      blocks: [{
        ...block("Clients most likely to leave in 90 days", rows),
        items: rows.map((r) => ({
          target: r.target,
          label: r.investorName,
          probability: r.probability,
          value: marBy.get(r.investorId) != null ? displayValue({ target: "MONEY_AT_RISK", value: marBy.get(r.investorId)!, label: null }) + " at risk" : null,
          band: r.band,
          reasons: r.reasons,
          action: actionFor(r),
        })),
      } as Block],
      sources: SOURCES,
    };
  },
  explain(d) {
    if (!d.clients.length) return `No attrition predictions are stored for your clients yet. ${DISCLAIMER}`;
    return `Clients most likely to leave within 90 days: ${d.clients.slice(0, 5).map((c: any) => `${c.investorName} ${pctOf(c.probability)} [${c.band}]${c.reasons.length ? ` (${c.reasons.join("; ")})` : ""}`).join(". ")}. ${DISCLAIMER}`;
  },
};

// UI-17 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const nextBestProduct: ToolDef = {
  name: "next_best_product",
  label: (a) => `Finding the best-fit product for ${a.investor_id ?? "the client"}`,
  description:
    "Ranked product ideas for one client: next-best actions (with suitability gates) and product propensity predictions. For the RM to review; it does not create an offer or proposal.",
  parameters: { type: "object", properties: { investor_id: { type: "string" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const investorId = (await resolveInvestor(args, ctx))!;
    const nba = await activeNba([investorId], 5);
    const props = await latestPredictions({ investorIds: [investorId], targets: ["PRODUCT_PROPENSITY", "PMS_UPGRADE_180D", "LUMPSUM_90D"], limit: 5 });
    const name = props[0]?.investorName ?? investorId;
    return {
      data: {
        investorId, investorName: name,
        actions: nba.map((n) => ({ ...n, gatesPassed: n.gates.every((g) => g.passed), failedGates: n.gates.filter((g) => !g.passed).map((g) => `${g.name}: ${g.detail}`) })),
        propensities: props.map((r) => ({ ...compact(r), targetLabel: r.targetLabel })),
        note: `${DISCLAIMER} Any proposal goes through suitability, compliance and client consent.`,
      },
      blocks: [block(`Product ideas for ${name}`, props, name)],
      sources: SOURCES,
    };
  },
  explain(d) {
    const a = d.actions.filter((x: any) => x.gatesPassed);
    const parts: string[] = [];
    if (a.length) parts.push(`Top next-best action: ${a[0].actionType}${a[0].productName ? ` (${a[0].productName})` : ""}${a[0].reasons.length ? `, because ${a[0].reasons.slice(0, 3).join("; ")}` : ""}`);
    if (d.propensities.length) parts.push(`Highest propensities: ${d.propensities.slice(0, 3).map((r: any) => `${r.subject} ${pctOf(r.probability)} [${r.band}]`).join(", ")}`);
    if (!parts.length) return `No product predictions or next-best actions are stored for ${d.investorName} yet. ${d.note}`;
    return `For ${d.investorName}: ${parts.join(". ")}. ${d.note}`;
  },
};

// UI-21 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const explainPrediction: ToolDef = {
  name: "explain_prediction",
  label: (a) => `Explaining why ${a.investor_id ?? "the client"} is flagged`,
  description:
    "Why a client is flagged: the full driver breakdown (feature, value, contribution) of their latest prediction for a target (default ATTRITION_90D), plus model version, method and as-of date.",
  parameters: {
    type: "object",
    properties: { investor_id: { type: "string" }, target: { type: "string", description: "PredictionTarget, default ATTRITION_90D" } },
  },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const investorId = (await resolveInvestor(args, ctx))!;
    const target = (args.target ?? "ATTRITION_90D") as string;
    if (!isTarget(target)) throw badArg(`Unknown prediction target "${target}".`);
    const rows = await latestPredictions({ investorIds: [investorId], targets: [target], limit: 5 });
    const r = rows[0];
    return {
      data: r
        ? { investorId, investorName: r.investorName, target, targetLabel: r.targetLabel, probability: r.probability, value: r.value, band: r.band, modelVersion: r.modelVersion, method: r.method, asOf: r.asOf, drivers: r.drivers, reasons: r.reasons, note: DISCLAIMER }
        : { investorId, investorName: investorId, target, targetLabel: target, drivers: [], reasons: [], note: DISCLAIMER, missing: true },
      blocks: r
        ? [
            block(`Why: ${r.targetLabel}`, [r], r.investorName),
            { type: "table", title: "Drivers (contribution to the score)", columns: ["Driver", "Value", "Contribution"], rows: r.drivers.map((dr) => [dr.label || dr.feature, dr.value == null ? "n/a" : String(dr.value), Math.round(dr.contribution * 1000) / 1000]), note: `${r.modelVersion} · ${r.method} · as of ${r.asOf}` },
          ]
        : [],
      sources: SOURCES,
    };
  },
  explain(d) {
    if (d.missing) return `There is no stored ${d.target} prediction for ${d.investorId}, so there is nothing to explain yet.`;
    return `${d.investorName} is estimated at ${d.probability != null ? pctOf(d.probability) : d.value} for "${d.targetLabel}" [${d.band}] (model ${d.modelVersion}, ${d.method}, as of ${d.asOf}). Main reasons: ${d.reasons.join("; ") || "no drivers recorded"}. ${DISCLAIMER}`;
  },
};

export const TOOLS: ToolDef[] = [predictNextActions, sipOutlook, whoIsAtRisk, nextBestProduct, explainPrediction];

// Offline planner routes (checked before built-in rules). Order matters: most specific first.
export const OFFLINE_ROUTES: OfflineRoute[] = [
  {
    match: (s) => /\bwhy\b.*\b(flagged|at risk|risky|likely to (leave|stop|churn))|explain (the |this )?prediction/.test(s),
    plan: (s, sc) => [{
      name: "explain_prediction",
      args: { investor_id: sc.investorId, target: /\bsip\b.*stop|stop.*\bsip\b/.test(s) ? "SIP_STOP_90D" : /complain/.test(s) ? "COMPLAINT_90D" : "ATTRITION_90D" },
    }],
  },
  {
    match: (s) => /\bsips?\b.*\b(bounce|stop|continue|likely|outlook|step.?up|at risk)|\b(bounce|bouncing)\b/.test(s),
    plan: (s, sc) => [{
      name: "sip_outlook",
      args: {
        investor_id: sc.investorId,
        focus: /bounc/.test(s) ? "bounce" : /stop|pause|cancel/.test(s) ? "stop" : /step.?up/.test(s) ? "step_up" : /continue/.test(s) ? "continue" : undefined,
      },
    }],
  },
  {
    match: (s) => /\b(who|which clients?)\b.*\b(leave|leaving|churn|at risk|attrition|likely to go|redeem)|clients? at risk|at.risk clients?/.test(s),
    plan: (s) => [{ name: "who_is_at_risk", args: { limit: Number(/top (\d{1,2})/.exec(s)?.[1] ?? 10) } }],
  },
  {
    match: (s) => /what (should|can|could) (i|we) (offer|pitch|propose|recommend)|next best (product|offer|action)|cross.?sell|upsell/.test(s),
    plan: (_s, sc) => [{ name: "next_best_product", args: { investor_id: sc.investorId } }],
  },
  {
    match: (s) => /what will .* do next|(likely|going) to do next|predict(ion)?s? for|next move|likely to (leave|stop|continue|invest)/.test(s),
    plan: (_s, sc) => [{ name: "predict_next_actions", args: { investor_id: sc.investorId } }],
  },
];
