// The monitor: on a timer it (1) reads the market for each strategy when due, then (2) re-evaluates every person's twin,
// stores a snapshot only when something actually changed, and emits change events from the diff.
import { recordActivity } from "../audit/index.js";
import { q } from "../db/client.js";
import { allFindings, type Finding } from "../domain/quality.js";
import { buildBrief, diffStates } from "./brief.js";
import { marketRefreshDue, refreshMarketIntel } from "./market.js";
import { addEvents, hashState, insertSnapshot, latestSnapshot, listIntelFor, touchSnapshot, updateBrief } from "./store.js";
import { computeInvestorState, investorAccounts, monitoredInvestors } from "./state.js";
import type { MarketIntelItem, TwinEvent } from "./types.js";

export const MONITOR_MS = Number(process.env.TWIN_MONITOR_MS ?? 5 * 60_000);

export const monitorStatus = { running: false, phase: "idle" as string, lastRunAt: null as string | null, lastDurationMs: 0, lastError: null as string | null, runs: 0, intervalMs: MONITOR_MS };

export interface ClientRun {
  investorId: string;
  changed: boolean;
  events: number;
  health: number;
}

/** Reads the market for every active strategy that is due (or all, when forced). Returns new notable items per strategy. */
export async function refreshMarket(force = false, only?: string[]): Promise<Map<string, MarketIntelItem[]>> {
  const out = new Map<string, MarketIntelItem[]>();
  const strategies = await q<any>(
    `SELECT p.portfolio_id, p.portfolio_name, b.benchmark_name FROM portfolio_master p LEFT JOIN benchmark_master b ON b.benchmark_id = p.benchmark_id
     WHERE p.status = 'ACTIVE' ORDER BY 1`,
  );
  for (const s of strategies) {
    if (only && !only.includes(s.portfolio_id)) continue;
    if (!force && !(await marketRefreshDue(s.portfolio_id))) continue;
    const r = await refreshMarketIntel({ portfolioId: s.portfolio_id, name: s.portfolio_name, benchmarkName: s.benchmark_name ?? null });
    out.set(s.portfolio_id, r.added);
  }
  return out;
}

export async function runInvestor(investorId: string, findings: Finding[], newIntel: Map<string, MarketIntelItem[]> = new Map(), opts: { narrate?: boolean } = {}): Promise<ClientRun | null> {
  const narrate = opts.narrate !== false;
  const computed = await computeInvestorState(investorId, findings);
  if (!computed) return null;
  const { state, series } = computed;
  const accts = await investorAccounts(investorId);
  const portfolioIds = [...new Set(accts.map((a) => a.portfolioId))];

  const events: TwinEvent[] = [];
  let intelChanged = false;
  for (const pid of portfolioIds) {
    for (const i of newIntel.get(pid) ?? []) {
      intelChanged = true;
      if (i.impact === "high" || (i.impact === "medium" && i.sentiment === "negative")) {
        events.push({ investorId, kind: "MARKET_ALERT", severity: i.impact === "high" ? "high" : "medium", title: i.headline, detail: i.summary, evidence: { sentiment: i.sentiment, affects: i.affects, sources: i.sources } });
      }
    }
  }

  const latest = await latestSnapshot(investorId);
  const same = !!latest && latest.hash === hashState(state);
  const intel = await listIntelFor(portfolioIds);

  if (same && latest) {
    if (intelChanged) await updateBrief(latest.id, await buildBrief(state, series, intel, { narrate }));
    else await touchSnapshot(latest.id);
  } else {
    await insertSnapshot(state, series, await buildBrief(state, series, intel, { narrate }));
    events.unshift(...diffStates(latest?.state ?? null, state));
  }
  if (events.length) {
    await addEvents(events);
    const notable = events.filter((e) => e.severity !== "low");
    if (notable.length) await recordActivity({ actorType: "SYSTEM", activityType: "TWIN_MONITOR", entityType: "INVESTOR", entityId: investorId, summary: `Monitor: ${notable.length} notable change(s) on ${state.name} (${investorId}): ${notable.map((e) => e.title).slice(0, 3).join("; ")}` });
  }
  return { investorId, changed: !same, events: events.length, health: state.health.score };
}

export async function runAll(opts: { forceMarket?: boolean; market?: boolean; narrate?: boolean } = {}): Promise<ClientRun[]> {
  if (monitorStatus.running) return [];
  monitorStatus.running = true;
  const t0 = Date.now();
  try {
    monitorStatus.phase = "market";
    // Market reads (Gemini + Google Search) only on the scheduled loop when MONITOR_MARKET=on, or when a person asks for one.
    const newIntel = (opts.market ?? marketEnabled()) ? await refreshMarket(!!opts.forceMarket) : new Map<string, MarketIntelItem[]>();
    monitorStatus.phase = "twins";
    const findings = await allFindings();
    const out: ClientRun[] = [];
    for (const id of await monitoredInvestors()) {
      try {
        const r = await runInvestor(id, findings, newIntel, { narrate: opts.narrate });
        if (r) out.push(r);
      } catch (e: any) {
        console.error(`twin monitor: ${id} failed: ${e.message}`);
      }
    }
    monitorStatus.lastError = null;
    return out;
  } catch (e: any) {
    monitorStatus.lastError = e.message;
    throw e;
  } finally {
    monitorStatus.running = false;
    monitorStatus.phase = "idle";
    monitorStatus.lastRunAt = new Date().toISOString();
    monitorStatus.lastDurationMs = Date.now() - t0;
    monitorStatus.runs++;
  }
}

/** Refresh one person now (the UI's Re-check / Read the market buttons). The market read covers the strategies they hold. */
export async function runOne(investorId: string, forceMarket = false): Promise<(ClientRun & { market: string }) | null> {
  const accts = await investorAccounts(investorId);
  if (!accts.length) return null;
  let market = "skipped";
  let newIntel = new Map<string, MarketIntelItem[]>();
  if (forceMarket) {
    newIntel = await refreshMarket(true, [...new Set(accts.map((a) => a.portfolioId))]);
    market = "done";
  }
  const r = await runInvestor(investorId, await allFindings(), newIntel);
  return r ? { ...r, market } : null;
}

/** Background jobs are opt-in: only the exact value "on" enables them (not "true", "1" or anything else). */
export const monitorEnabled = () => process.env.TWIN_MONITOR === "on";
export const marketEnabled = () => process.env.MONITOR_MARKET === "on";

let timer: NodeJS.Timeout | null = null;

export function startMonitor(log: (s: string) => void = () => {}) {
  // Off unless TWIN_MONITOR=on: the monitor can spend Gemini budget, so it never starts by accident. Twins are still computed on demand.
  if (timer || !monitorEnabled()) return;
  const tick = async () => {
    try {
      const r = await runAll();
      if (r.length) log(`twin monitor: ${r.length} twins, ${r.filter((x) => x.changed).length} changed (${monitorStatus.lastDurationMs}ms)`);
    } catch (e: any) {
      log(`twin monitor error: ${e.message}`);
    }
  };
  // First pass is rules-only (no market read, no LLM narrative) so every twin has a snapshot within seconds of startup;
  // the regular ticks then add market intel and narratives as things change.
  const first = async () => {
    try {
      const r = await runAll({ market: false, narrate: false });
      if (r.length) log(`twin monitor: initial pass, ${r.length} twins (${monitorStatus.lastDurationMs}ms)`);
    } catch (e: any) {
      log(`twin monitor error: ${e.message}`);
    }
    setTimeout(tick, 5_000).unref();
  };
  setTimeout(first, 1_000).unref();
  timer = setInterval(tick, MONITOR_MS);
  timer.unref();
}

export function stopMonitor() {
  if (timer) clearInterval(timer);
  timer = null;
}
