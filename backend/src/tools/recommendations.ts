// Ask tool: get_recommendations (owner: Shreyas). What to do next on a portfolio or a client, from the same engine the pages use.
// Read-only: it never drafts a decision. A portfolio manager starts one from the portfolio page (or the recommendation card), and
// every decision still goes through Compliance, the CIO where required, client consent and reconciliation.
import { AccessDenied, requireCap } from "../auth/principal.js";
import { q } from "../db/client.js";
import { clientRecommendations, portfolioRecommendations, type Recommendation } from "../recommendations/engine.js";
import { SRC } from "./core.js";
import type { OfflineRoute, ToolCtx, ToolDef, ToolResult } from "./types.js";

const PRIORITY = { high: "Act now", medium: "Soon", low: "Keep an eye" } as const;

const nextStep = (r: Recommendation) => {
  const open = r.decisions.find((d) => d.open);
  if (open) return `${open.id} is open (${open.stageLabel.toLowerCase()})`;
  if (r.action?.kind === "DECISION") return `${r.action.label}: a portfolio manager starts it`;
  if (r.action?.kind === "REVIEW") return r.action.label;
  return "n/a";
};

/** No portfolio or client named: everything the user can act on, across the portfolios they can see (most urgent first). */
async function acrossPortfolios(ctx: ToolCtx): Promise<ToolResult> {
  const ids = (await q<any>("SELECT portfolio_id FROM portfolio_master ORDER BY 1")).map((r) => r.portfolio_id as string);
  const items: Recommendation[] = [];
  let asOf = "";
  let canAct = false;
  for (const id of ids) {
    try {
      const set = await portfolioRecommendations(ctx.principal, id);
      items.push(...set.items);
      asOf = asOf || set.asOf;
      canAct = set.canAct;
    } catch (e) {
      if (e instanceof AccessDenied) continue; // not a portfolio this user can see
      throw e;
    }
  }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  items.sort((a, b) => rank[a.priority] - rank[b.priority]);
  return {
    data: {
      scope: "the portfolios you can see", asOf, count: items.length, youCanDraft: canAct, method: "Rule-based checks of the live mandate and rebalance engine, portfolio by portfolio. No model score is involved.",
      items: items.map((r) => ({ id: r.id, priority: r.priority, title: r.title, why: r.why, evidence: r.evidence, canStartDecision: r.action?.kind === "DECISION" ? r.action.type : null, openDecision: r.decisions.find((d) => d.open)?.id ?? null })),
    },
    blocks: [{
      type: "table", title: "Recommendations · your portfolios", columns: ["Priority", "Recommendation", "Why", "Next step"],
      rows: items.map((r) => [PRIORITY[r.priority], r.title, r.why, nextStep(r)]),
      note: `As of ${asOf}. Nothing here has been sent or executed.`,
    }],
    sources: [SRC.mandate, SRC.twin, SRC.calc],
  };
}

const getRecommendations: ToolDef = {
  name: "get_recommendations",
  label: (a) => `Working out what to do next for ${a.scope_id ?? "this scope"}`,
  description:
    "What needs doing next on ONE portfolio (scope_kind portfolio, scope_id PFxx) or ONE client (scope_kind investor, scope_id INVxxx; or the investor selected in the UI). " +
    "Rule-based and deterministic: hard mandate breaches (trim or exception), soft and near-limit rules, KYC, restricted accounts, equity above the risk cap, stale risk profile, goals at risk, high-severity data findings. " +
    "Read-only: it does not draft or send anything. Items that can start a decision say so; a portfolio manager starts it and it goes through the normal approvals.",
  parameters: {
    type: "object",
    properties: {
      scope_kind: { type: "string", enum: ["portfolio", "investor"], description: "portfolio or investor. Omit to use the investor selected in the UI." },
      scope_id: { type: "string", description: "PFxx or INVxxx." },
    },
  },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    let kind = String(args.scope_kind ?? "").toLowerCase();
    let id = String(args.scope_id ?? "").toUpperCase();
    if (!kind) {
      if (!ctx.defaultInvestorId) return acrossPortfolios(ctx);
      kind = "investor";
      id = ctx.defaultInvestorId.toUpperCase();
    }
    if (kind !== "portfolio" && kind !== "investor") throw new Error("Recommendations are for one portfolio or one client. Ask which.");
    if (!/^[A-Z0-9_-]{2,20}$/.test(id)) throw new Error("A portfolio id looks like PF01 and a client id like INV001.");

    let set;
    if (kind === "portfolio") set = await portfolioRecommendations(ctx.principal, id);
    else {
      requireCap(ctx.principal, "VIEW_INVESTOR_PII"); // client recommendations name the client
      const got = await clientRecommendations(ctx.principal, id);
      if (!got) throw new Error(`No monitored client ${id}.`);
      set = got;
    }
    const items = set.items.map((r) => ({
      id: r.id, priority: r.priority, title: r.title, why: r.why, evidence: r.evidence,
      canStartDecision: r.action?.kind === "DECISION" ? r.action.type : null, openDecision: r.decisions.find((d) => d.open)?.id ?? null,
    }));
    return {
      data: { scope: `${kind} ${id}`, asOf: set.asOf, count: items.length, items, youCanDraft: set.canAct, method: "Rule-based checks of the live mandate, rebalance engine, client twin and KYC. No model score is involved." },
      blocks: [{
        type: "table",
        title: `Recommendations · ${id}`,
        columns: ["Priority", "Recommendation", "Why", "Next step"],
        rows: set.items.map((r) => [PRIORITY[r.priority], r.title, r.why, nextStep(r)]),
        note: `As of ${set.asOf}. Nothing here has been sent or executed.`,
      }],
      sources: [SRC.mandate, SRC.twin, SRC.calc],
    };
  },
  explain: (d) =>
    d.count === 0
      ? `Nothing needs acting on for ${d.scope} as of ${d.asOf}.`
      : `For ${d.scope} as of ${d.asOf} there ${d.count === 1 ? "is 1 recommendation" : `are ${d.count} recommendations`}, most urgent first: ` +
        d.items.slice(0, 3).map((i: any) => `${i.title}${i.openDecision ? ` (${i.openDecision} already open)` : ""}`).join("; ") + ". " +
        `These come from rule-based checks, not a model. ${d.youCanDraft ? "You can draft the decision ones from the portfolio page." : "A portfolio manager can turn the decision ones into a proposal."} Nothing has been drafted or sent.`,
};

const has = (s: string, ...w: string[]) => w.some((x) => s.includes(x));

export const TOOLS: ToolDef[] = [getRecommendations];

export const OFFLINE_ROUTES: OfflineRoute[] = [
  {
    // "What should we do about PF04?" / "recommendations for INV002" / "what needs attention for this client"
    match: (s) => has(s, "recommend", "what should we do", "what should i do", "what to do about", "next steps for", "next step for", "what needs attention", "action needed", "what needs doing") && !has(s, "report", "draft ", "email"),
    plan: (_s, sc) => {
      if (sc.scope_kind === "portfolio" && sc.scope_id) return [{ name: "get_recommendations", args: { scope_kind: "portfolio", scope_id: sc.scope_id } }];
      const inv = sc.investorId ?? (sc.scope_kind === "investor" ? sc.scope_id : undefined);
      return [{ name: "get_recommendations", args: inv ? { scope_kind: "investor", scope_id: inv } : {} }];
    },
  },
];
