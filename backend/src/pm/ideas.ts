// "Ideas for your review": what a portfolio manager might look at in one portfolio, and why.
// Every idea and every number comes from rules over stored data (mandate engine, weights against the benchmark, cash). The language
// model is only asked to put the reasoning into plain words from those facts; it never picks a stock or adds a figure. If it is
// unavailable the rules write the reasoning themselves. Ideas are for a person to review: nothing here trades or advises a client.
import { q } from "../db/client.js";
import { checkMandate } from "../domain/mandate.js";
import { overview } from "../domain/portfolio.js";
import { generateOnce } from "../llm/gemini.js";

export type IdeaKind = "TRIM" | "REDUCE_SECTOR" | "ADD_SECTOR" | "CASH" | "WATCH";
export interface Idea {
  id: string;
  kind: IdeaKind;
  priority: "high" | "medium" | "low";
  title: string;
  /** The facts the idea rests on, each one traceable to stored data. */
  facts: string[];
  /** Instruments the firm could look at for an ADD idea: benchmark constituents the portfolio does not hold. */
  candidates?: { symbol: string; name: string; benchmarkWeightPct: number }[];
  /** True when the decision engine can draft this as a proposal (a trim that cures a mandate breach). */
  canDraft: boolean;
  reasoning: string;
}
export interface IdeaSet { portfolioId: string; portfolioName: string; asOf: string; reasoningBy: "ai" | "rules"; ideas: Idea[]; note: string }

const cr = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : `₹${(n / 1e5).toFixed(2)} L`);
const p1 = (n: number) => `${n.toFixed(1)}%`;
const RANK = { high: 0, medium: 1, low: 2 } as const;

const memo = new Map<string, { at: number; v: IdeaSet }>();

export async function portfolioIdeas(portfolioId: string, accountIds: string[]): Promise<IdeaSet> {
  const key = `${portfolioId}:${accountIds.join(",")}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.v;

  const [pf] = await q<any>("SELECT portfolio_name, asset_class_focus, benchmark_id FROM portfolio_master WHERE portfolio_id = $1", [portfolioId]);
  const [ov, rules] = await Promise.all([overview(accountIds), checkMandate(accountIds)]);
  const ideas: Idea[] = [];

  // 1. Breaches: trim to the limit. The only ideas the decision engine can draft today.
  const seen = new Set<string>();
  for (const r of rules.filter((x) => x.status === "BREACH")) {
    const k = `${r.ruleType}:${r.offender ?? r.scope}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const over = r.actual != null && r.limit != null ? r.actual - r.limit : null;
    ideas.push({
      id: `trim:${k}`, kind: "TRIM", priority: r.severity === "HARD" ? "high" : "medium",
      title: `Bring ${r.offender ?? r.ruleType.toLowerCase().replace(/_/g, " ")} back inside its limit`,
      facts: [
        `${r.offender ?? r.scope} is ${r.actual}% against a limit of ${r.operator} ${r.limit}% in account ${r.accountId} (${r.severity.toLowerCase()} rule).`,
        ...(over != null && over > 0 ? [`That is ${over.toFixed(1)} points over, roughly ${cr((over / 100) * ov.nav)} of the portfolio.`] : []),
      ],
      canDraft: true, reasoning: "",
    });
  }
  for (const r of rules.filter((x) => x.status === "NEAR").slice(0, 2)) {
    ideas.push({
      id: `watch:${r.ruleType}:${r.offender ?? r.scope}`, kind: "WATCH", priority: "low",
      title: `${r.offender ?? r.ruleType.toLowerCase().replace(/_/g, " ")} is close to its limit`,
      facts: [`${r.offender ?? r.scope} is ${r.actual}% against a limit of ${r.operator} ${r.limit}% in account ${r.accountId}, within 10% of the limit.`],
      canDraft: false, reasoning: "",
    });
  }

  // 2. Sector weights against the benchmark (equity portfolios only, where the comparison is like for like).
  if (pf?.asset_class_focus === "EQUITY" && pf.benchmark_id) {
    const bench = await q<any>(
      `SELECT im.sector, SUM(bc.weight_pct)::float AS w FROM benchmark_constituents bc JOIN instrument_master im ON im.isin = bc.isin
       WHERE bc.benchmark_id = $1 AND bc.as_of_date = (SELECT MAX(as_of_date) FROM benchmark_constituents WHERE benchmark_id = $1) AND im.sector IS NOT NULL GROUP BY 1`,
      [pf.benchmark_id],
    );
    const bTotal = bench.reduce((s: number, r: any) => s + r.w, 0) || 1;
    const bw = new Map<string, number>(bench.map((r: any) => [r.sector, (r.w / bTotal) * 100]));
    const eq = ov.bySector.filter((s) => s.name !== "Unclassified");
    const pTotal = eq.reduce((s, x) => s + x.value, 0) || 1;
    const pw = new Map<string, number>(eq.map((s) => [s.name, (s.value / pTotal) * 100]));

    const held = new Set<string>((await q<any>("SELECT DISTINCT isin FROM v_holdings WHERE account_id = ANY($1::text[]) AND as_of_date = $2", [accountIds, ov.asOf])).map((r: any) => r.isin));
    for (const [sector, b] of [...bw.entries()].sort((a, c) => c[1] - a[1])) {
      const p = pw.get(sector) ?? 0;
      if (b - p >= 4 && ideas.filter((i) => i.kind === "ADD_SECTOR").length < 2) {
        const cand = await q<any>(
          `SELECT bc.isin, bc.symbol, im.instrument_name, bc.weight_pct::float AS w FROM benchmark_constituents bc JOIN instrument_master im ON im.isin = bc.isin
           WHERE bc.benchmark_id = $1 AND bc.as_of_date = (SELECT MAX(as_of_date) FROM benchmark_constituents WHERE benchmark_id = $1) AND im.sector = $2 AND im.status = 'ACTIVE'
           ORDER BY bc.weight_pct DESC`,
          [pf.benchmark_id, sector],
        );
        const open = cand.filter((c: any) => !held.has(c.isin)).slice(0, 3);
        ideas.push({
          id: `add:${sector}`, kind: "ADD_SECTOR", priority: "medium", title: `${sector} is under-represented against the benchmark`,
          facts: [`${sector} is ${p1(p)} of the portfolio's equity against ${p1(b)} of the benchmark, ${(b - p).toFixed(1)} points lighter.`, ...(open.length ? [`Benchmark constituents in this sector that the portfolio does not hold: ${open.map((c: any) => `${c.symbol} (${p1(c.w)} of the benchmark)`).join(", ")}.`] : ["The portfolio already holds every benchmark constituent in this sector."])],
          candidates: open.map((c: any) => ({ symbol: c.symbol, name: c.instrument_name, benchmarkWeightPct: c.w })), canDraft: false, reasoning: "",
        });
      } else if (p - b >= 6 && ideas.filter((i) => i.kind === "REDUCE_SECTOR").length < 1) {
        ideas.push({
          id: `reduce:${sector}`, kind: "REDUCE_SECTOR", priority: "low", title: `${sector} is over-represented against the benchmark`,
          facts: [`${sector} is ${p1(p)} of the portfolio's equity against ${p1(b)} of the benchmark, ${(p - b).toFixed(1)} points heavier.`],
          canDraft: false, reasoning: "",
        });
      }
    }
  }

  // 3. Cash
  if (ov.cashPct > 5) {
    ideas.push({ id: "cash:high", kind: "CASH", priority: "low", title: "Cash is above 5% of the portfolio", facts: [`Cash is ${p1(ov.cashPct)} of NAV (${cr(ov.cash)}).`], canDraft: false, reasoning: "" });
  }

  ideas.sort((a, b) => RANK[a.priority] - RANK[b.priority]);
  const top = ideas.slice(0, 6);

  // Reasoning: rules write a safe default; the model may replace it with smoother wording from the same facts.
  for (const i of top) i.reasoning = ruleReasoning(i);
  let by: IdeaSet["reasoningBy"] = "rules";
  if (top.length) {
    const raw = await generateOnce({
      purpose: "pm_ideas", maxOutputTokens: 900, temperature: 0.2,
      system: "You help a portfolio manager at an Indian PMS firm review ideas. Use ONLY the facts given for each idea. Never add a number, a company, a forecast or a reason that is not in the facts. Do not tell anyone to buy or sell: say 'worth reviewing' or 'consider'. Write one or two plain sentences per idea.",
      prompt: `Portfolio: ${pf?.portfolio_name}. Write the reasoning for each idea. Reply with JSON only: an object mapping each idea id to its text.\n${JSON.stringify(top.map((i) => ({ id: i.id, title: i.title, facts: i.facts })))}`,
    }).catch(() => null);
    const parsed = parseJson(raw);
    if (parsed) {
      let used = 0;
      for (const i of top) {
        const t = parsed[i.id];
        if (typeof t === "string" && t.trim().length > 10 && t.length < 600 && numbersAllowed(t, i)) {
          i.reasoning = t.trim();
          used++;
        }
      }
      if (used) by = "ai";
    }
  }

  const out: IdeaSet = {
    portfolioId, portfolioName: pf?.portfolio_name ?? portfolioId, asOf: ov.asOf, reasoningBy: by, ideas: top,
    note: "Ideas for your review, drawn from stored data. They are not advice and nothing is traded; a proposal still goes through Compliance, the CIO and client consent.",
  };
  memo.set(key, { at: Date.now(), v: out });
  return out;
}

function ruleReasoning(i: Idea): string {
  switch (i.kind) {
    case "TRIM": return `${i.facts.join(" ")} A trim would bring it back inside the mandate; the proposal can be drafted from here and sent through review.`;
    case "WATCH": return `${i.facts[0]} Worth watching so it does not become a breach.`;
    case "ADD_SECTOR": return `${i.facts.join(" ")} Worth reviewing whether the lighter weight is a deliberate view.`;
    case "REDUCE_SECTOR": return `${i.facts[0]} Worth reviewing whether the heavier weight is a deliberate view.`;
    case "CASH": return `${i.facts[0]} Worth reviewing whether this cash is waiting for a purpose.`;
  }
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
    return o && typeof o === "object" ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Every number in the model's text must already appear in the idea's facts; otherwise the rules' wording is kept. */
function numbersAllowed(text: string, i: Idea): boolean {
  const factNums = new Set((i.facts.join(" ").match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n))));
  const out = (text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));
  return out.every((n) => factNums.has(n));
}
