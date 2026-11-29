// Mock conversational engine. It stands in for the backend:
// intent -> Twin retrieval -> deterministic calculation -> Gemini-written explanation.
// Every reply carries its sources and as-of date, as the spec requires (CV-28, FT-51).
import {
  AS_OF, allocation, getInvestor, getPortfolio, lookThroughSectors, performanceSeries, totals, type Investor,
} from "./twin-data";
import { inr, pct } from "./utils";

export type Block =
  | { type: "facts"; items: { label: string; value: string; tone?: "up" | "down" | "flat" }[] }
  | { type: "allocation"; data: { name: string; value: number; weight: number }[]; note: string }
  | { type: "performance"; data: { month: string; portfolio: number; benchmark: number }[]; benchmark: string }
  | { type: "holdings"; rows: { name: string; cls: string; value: string; weight: number; pnl: number }[] }
  | { type: "concentration"; rows: { name: string; weight: number; limit: number }[] }
  | { type: "document"; file: string; docType: string; period: string; matched: string; fields: { label: string; value: string; status: "match" | "mismatch" | "new" }[] }
  | { type: "approval"; title: string; changes: { from: string; to: string; label: string }[]; checks: { label: string; ok: boolean }[] }
  | { type: "report"; title: string; pages: number; sections: string[] };

export interface Source { label: string; detail: string }

export interface Reply {
  steps: string[];
  text: string;
  blocks: Block[];
  sources: Source[];
  followUps: string[];
  asOf: string;
}

export interface AskContext { investorId: string }

const src = {
  twin: (i: Investor): Source => ({ label: "Financial Twin", detail: `${i.name} · portfolio snapshot` }),
  pms: { label: "Wealthspectrum PMS", detail: "Holdings, synced 12 min ago" },
  nse: { label: "NSE / BSE prices", detail: AS_OF },
  calc: { label: "Calculation engine v1.4", detail: "Deterministic · inputs & method logged" },
  factsheet: { label: "AMC factsheets", detail: "Look-through sector data, Oct 2026 (estimate)" },
  mandate: { label: "Mandate & constraints", detail: "Portfolio investment restrictions" },
};

const has = (q: string, ...words: string[]) => words.some((w) => q.includes(w));

export function suggestionsFor(i: Investor) {
  return [
    `Analyse ${i.id === "inv-1" ? "my" : "this"} portfolio`,
    "Why did my returns decline?",
    "Check my concentration in banking stocks",
    "Generate a portfolio review report",
  ];
}

export function respond(raw: string, ctx: AskContext, attachment?: string): Reply {
  const q = raw.toLowerCase();
  const inv = getInvestor(ctx.investorId);
  const pf = getPortfolio(inv.portfolioId);
  const t = totals(pf);
  const alloc = allocation(pf);
  const sorted = [...pf.holdings].sort((a, b) => b.currentValue - a.currentValue);
  const asOf = AS_OF;

  if (attachment) {
    return {
      steps: ["Identified document type", "Extracted financial fields", "Matched investor, account and period", "Compared with the Financial Twin"],
      text: `This is a **consolidated account statement** for ${inv.name}, covering Sep 2026. I matched it to the investor and one account. 4 values agree with the Twin, 1 differs and 1 is new. Nothing is written to the Twin until you approve it.`,
      blocks: [
        {
          type: "document", file: attachment, docType: "CAMS consolidated statement", period: "01 Sep – 30 Sep 2026",
          matched: `${inv.name} · Folio HFC-4820001`,
          fields: [
            { label: "HDFC Flexi Cap · units", value: "4,820.0", status: "match" },
            { label: "Mirae Large Cap · units", value: "2,140.0", status: "match" },
            { label: "SBI Infrastructure · units", value: "8,400.0", status: "match" },
            { label: "Closing balance", value: inr(t.value), status: "match" },
            { label: "Nippon Mid Cap · units", value: "1,842.0 (Twin: 1,860.0)", status: "mismatch" },
            { label: "New SIP mandate", value: "₹15,000 / month · HDFC Flexi Cap", status: "new" },
          ],
        },
      ],
      sources: [{ label: attachment, detail: "Uploaded statement" }, src.twin(inv), src.calc],
      followUps: ["Why is Nippon Mid Cap different?", "Approve and update the Twin", "Show the change history"],
      asOf,
    };
  }

  if (has(q, "rebalanc")) {
    return {
      steps: ["Loaded holdings and mandate", "Compared allocation with targets", "Checked constraints", "Prepared proposal for review"],
      text: `Equity is **${alloc.find((a) => a.name === "Equity")?.weight.toFixed(0)}%** against a 60–85% mandate band, and Financials look through at **31.4%** against the 25% sector cap. I prepared a proposal that fixes the sector breach. It is only a proposal: a portfolio manager has to approve it before anything is sent for execution.`,
      blocks: [
        {
          type: "approval", title: "Rebalance proposal · " + pf.name,
          changes: [
            { label: "ICICI Banking & Financial Svcs", from: "8.3%", to: "3.0%" },
            { label: "HDFC Short Duration Fund", from: "10.6%", to: "14.0%" },
            { label: "Liquid / cash buffer", from: "0.0%", to: "5.0%" },
          ],
          checks: [
            { label: "Financials sector ≤ 25% after trade (24.1%)", ok: true },
            { label: "Equity within 60–85% band (71.2%)", ok: true },
            { label: "Minimum 5% liquidity restored", ok: true },
            { label: "Estimated transaction cost ₹0.12 L, no tax lot flagged", ok: true },
          ],
        },
      ],
      sources: [src.twin(inv), src.mandate, src.calc],
      followUps: ["Show tax impact", "Why 3% in banking?", "Generate a client update"],
      asOf,
    };
  }

  if (has(q, "report", "review", "summary", "commentary")) {
    return {
      steps: ["Gathered portfolio snapshot", "Calculated returns and exposures", "Drafted commentary", "Attached evidence for every figure"],
      text: `I put together a portfolio review for ${pf.name}. Each figure links back to its source, and the commentary separates facts from estimates. You can open it, ask about any section, or regenerate it with a different period or benchmark.`,
      blocks: [
        {
          type: "report", title: `${pf.name} · Q3 review`, pages: 8,
          sections: ["Summary and key figures", "Performance vs " + pf.benchmark, "Allocation and exposures", "Top holdings", "Risks and mandate checks", "Evidence and methodology"],
        },
      ],
      sources: [src.twin(inv), src.nse, src.calc, src.mandate],
      followUps: ["Regenerate for the last 6 months", "Draft a client update", "Schedule this monthly"],
      asOf,
    };
  }

  if (has(q, "return", "perform", "declin", "benchmark", "nifty", "attribution", "contribut")) {
    const series = performanceSeries();
    const last = series[series.length - 1];
    const detractors = sorted.filter((h) => h.dayChange < 0 || h.pnlPct < 0);
    return {
      steps: ["Retrieved portfolio snapshots", "Computed time-weighted return", "Compared with " + pf.benchmark, "Attributed return to securities"],
      text: `Over 12 months ${pf.name} returned **${pct(last.portfolio)}** against **${pct(last.benchmark)}** for ${pf.benchmark}, a lead of ${(last.portfolio - last.benchmark).toFixed(1)} points. The recent softness comes mostly from **${detractors[0]?.instrument ?? "banking holdings"}**, which is ${pct(detractors[0]?.pnlPct ?? -3.9)} since purchase. Returns are time-weighted (TWR).`,
      blocks: [
        { type: "performance", data: series, benchmark: pf.benchmark },
        {
          type: "facts",
          items: [
            { label: "12M return (TWR)", value: pct(last.portfolio), tone: "up" },
            { label: pf.benchmark, value: pct(last.benchmark), tone: "flat" },
            { label: "Best contributor", value: "SBI Infrastructure", tone: "up" },
            { label: "Largest detractor", value: "ICICI Banking & Fin.", tone: "down" },
          ],
        },
      ],
      sources: [src.twin(inv), src.nse, src.calc],
      followUps: ["Which securities contributed most?", "Compare with Portfolio B", "Generate performance commentary"],
      asOf,
    };
  }

  if (has(q, "concentrat", "bank", "sector", "risk", "exposure")) {
    const rows = lookThroughSectors();
    const top = rows[0];
    return {
      steps: ["Looked through fund holdings", "Aggregated by sector", "Checked mandate limits", "Flagged breaches"],
      text: `**${top.name}** is the largest exposure at **${top.weight}%** on a look-through basis. That is above the ${top.limit}% single-sector limit in the mandate. Infrastructure is at 22.8%, close to the limit. Look-through weights are **estimates** built from AMC factsheets, so treat them as indicative until holdings files are loaded.`,
      blocks: [{ type: "concentration", rows }],
      sources: [src.twin(inv), src.factsheet, src.mandate],
      followUps: ["Prepare a rebalance proposal", "Which funds drive Financials?", "Set an alert at 24%"],
      asOf,
    };
  }

  if (has(q, "holding", "largest", "top ", "biggest")) {
    return {
      steps: ["Loaded current holdings", "Ranked by market value"],
      text: `Your largest holding is **${sorted[0].instrument}** at ${sorted[0].allocPct}% of the portfolio. The top three together are **${(sorted[0].allocPct + sorted[1].allocPct + sorted[2].allocPct).toFixed(1)}%**.`,
      blocks: [
        {
          type: "holdings",
          rows: sorted.slice(0, 6).map((h) => ({ name: h.instrument, cls: h.category, value: inr(h.currentValue), weight: h.allocPct, pnl: h.pnlPct })),
        },
      ],
      sources: [src.twin(inv), src.pms, src.nse],
      followUps: ["Analyse my top ten holdings", "Which have low liquidity?", "Show where these numbers came from"],
      asOf,
    };
  }

  if (has(q, "where", "source", "came from", "provenance")) {
    return {
      steps: ["Traced value to source records"],
      text: `The portfolio value of **${inr(t.value)}** is the sum of ${pf.holdings.length} positions. Units come from the Wealthspectrum PMS (cross-checked with the custodian), prices from NSE/BSE closing data on ${AS_OF}. One unit count differs by 1.4 units between PMS and custodian and sits in the reconciliation queue.`,
      blocks: [],
      sources: [src.pms, { label: "HDFC Securities Custody", detail: "Position cross-check" }, src.nse, src.calc],
      followUps: ["Open the reconciliation queue", "Show data confidence"],
      asOf,
    };
  }

  // default: portfolio analysis
  const eq = alloc.find((a) => a.name === "Equity");
  return {
    steps: ["Identified investor and portfolio", "Retrieved Financial Twin data", "Calculated valuation and allocation", "Validated results"],
    text: `${inv.name}'s **${pf.name}** is worth **${inr(t.value)}**, up **${pct(t.pnlPct)}** on ${inr(t.invested)} invested. Equity is ${eq?.weight.toFixed(0)}% of the portfolio, which suits an ${inv.risk.toLowerCase()} risk profile with a ${inv.horizon} horizon. Two things deserve attention: **Financials look through above the 25% sector limit**, and cash is below the 5% minimum.`,
    blocks: [
      {
        type: "facts",
        items: [
          { label: "Market value", value: inr(t.value) },
          { label: "Unrealised gain", value: inr(t.pnl), tone: "up" },
          { label: "Return on cost", value: pct(t.pnlPct), tone: "up" },
          { label: "Holdings", value: String(pf.holdings.length) },
        ],
      },
      { type: "allocation", data: alloc, note: `Mandate: ${pf.mandate}` },
    ],
    sources: [src.twin(inv), src.pms, src.nse, src.calc],
    followUps: ["Why did my returns decline?", "Check my concentration in banking stocks", "Generate a portfolio review report"],
    asOf,
  };
}
