// Live Financial Twin of a person (owner: Shreyas).
//   GET  /api/clients                 the people the caller can see, each with health, value, goals and open concerns (weakest first)
//   GET  /api/clients/:id/twin        the full twin: what happened, trends, strengths, weaknesses, goals, actions, change log, market intel
//   GET  /api/clients/:id/events      change events from the monitor
//   POST /api/clients/:id/refresh     re-evaluate now (?market=1 also re-reads the market for their strategies; needs RUN_ANALYSIS)
//   GET  /api/monitor/status          monitor loop state
// A caller who can see every PMS account of the person gets the monitored twin (stored snapshots and events). A caller who
// sees only some of them (for example a PM with one strategy) gets a live view over just those accounts, with no stored history.
import type { FastifyInstance } from "fastify";
import { intParam } from "./validate.js";
import { AccessDenied, accessibleAccounts, accessibleInvestors, can, requireCap, type Principal } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { allFindings, type Finding } from "../domain/quality.js";
import { buildBrief } from "../monitor/brief.js";
import { MARKET_REFRESH_MS } from "../monitor/market.js";
import { monitorStatus, runOne, startMonitor } from "../monitor/run.js";
import { computeInvestorState, investorAccounts, monitoredInvestors } from "../monitor/state.js";
import { latestSnapshot, listEvents, listIntelFor, migrateMonitor, refreshStatusFor, snapshotHistory } from "../monitor/store.js";
import type { InvestorState } from "../monitor/types.js";

let findingsMemo: { at: number; v: Promise<Finding[]> } | null = null;
const cachedFindings = () => {
  if (!findingsMemo || Date.now() - findingsMemo.at > 30_000) findingsMemo = { at: Date.now(), v: allFindings() };
  return findingsMemo.v;
};

async function access(p: Principal, investorId: string) {
  const visible = new Set(await accessibleAccounts(p));
  const all = await investorAccounts(investorId);
  if (!all.length) return null;
  const mine = all.filter((a) => visible.has(a.accountId));
  if (!mine.length) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${investorId}.`);
  return { all, mine, full: mine.length === all.length };
}

/** Names follow the rest of the product (not treated as masked PII); the twin carries no PAN, contact or bank fields at all. */
const shown = (_p: Principal, s: InvestorState) => s;

const summary = (_p: Principal, s: InvestorState, extra: Record<string, unknown> = {}) => ({
  investorId: s.investorId, name: s.name, classification: s.classification, kycStatus: s.kycStatus, rmName: s.rmName, asOf: s.asOf, nav: s.nav,
  netWorthInr: s.netWorth.netWorthInr, strategies: [...new Set(s.accounts.map((a) => a.strategy))], accounts: s.accounts.length,
  health: s.health.score, healthLabel: s.health.label,
  returns: Object.fromEntries(s.returns.map((r) => [r.period, { returnPct: r.returnPct, excessPct: r.excessPct }])),
  mandate: { breach: s.mandate.breach, near: s.mandate.near, pass: s.mandate.pass },
  goals: s.goals.map((g) => ({ name: g.name, status: g.status })),
  concern: s.health.components[0] ?? null, ...extra,
});

export async function register(app: FastifyInstance) {
  await migrateMonitor();
  startMonitor((m) => app.log.info(m));

  app.get("/api/clients", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    requireCap(p, "VIEW_INVESTOR_PII"); // named clients: roles without investor data work at portfolio level
    const allowed = new Set(await accessibleInvestors(p));
    const out: any[] = [];
    for (const id of await monitoredInvestors()) {
      if (!allowed.has(id)) continue;
      const a = await access(p, id).catch(() => null);
      if (!a) continue;
      if (a.full) {
        const snap = await latestSnapshot(id);
        if (snap) {
          const [ev] = await listEvents(id, 1);
          out.push(summary(p, snap.state, { scope: "full", lastChecked: snap.lastChecked, latestEvent: ev ?? null }));
        } else {
          // No stored snapshot yet (the monitor is still on its first pass): compute the twin live so the card is never blank.
          const c = await computeInvestorState(id, await cachedFindings());
          if (c) out.push(summary(p, c.state, { scope: "full", lastChecked: null, latestEvent: null, live: true }));
          else out.push({ investorId: id, name: id, scope: "full", pending: true });
        }
      } else {
        const c = await computeInvestorState(id, await cachedFindings(), a.mine.map((x) => x.accountId));
        if (c) out.push(summary(p, c.state, { scope: "partial", accountsVisible: a.mine.length, accountsTotal: a.all.length }));
      }
    }
    return out.sort((x, y) => (x.health ?? 101) - (y.health ?? 101));
  });

  app.get("/api/clients/:id/twin", async (req, reply) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    requireCap(p, "VIEW_INVESTOR_PII");
    const id = String((req.params as any).id).toUpperCase();
    const a = await access(p, id);
    if (!a) return reply.code(404).send({ error: `No monitored twin for ${id}.` });
    const strategies = [...new Set(a.all.map((x) => x.portfolioId))];
    const intel = await listIntelFor(strategies);
    const mk = await refreshStatusFor(strategies);
    const market = { ...mk, refreshEveryMs: MARKET_REFRESH_MS, source: "Gemini with Google Search grounding", strategies: a.all.map((x) => x.strategy).filter((v, i, arr) => arr.indexOf(v) === i) };

    if (!a.full) {
      const c = await computeInvestorState(id, await cachedFindings(), a.mine.map((x) => x.accountId));
      if (!c) return reply.code(404).send({ error: `No monitored twin for ${id}.` });
      const brief = await buildBrief(c.state, c.series, intel, { narrate: false });
      return { scope: "partial", note: `Live view over your ${a.mine.length} of ${a.all.length} accounts for this person. Change history covers the whole person and needs access to all their accounts.`, state: shown(p, c.state), series: c.series, brief, events: [], intel: [], market: null, monitor: null };
    }

    let snap = await latestSnapshot(id);
    if (!snap) {
      await runOne(id, false);
      snap = await latestSnapshot(id);
    }
    if (!snap) return reply.code(503).send({ error: "The monitor has no snapshot for this person yet; try again shortly." });
    return {
      scope: "full",
      state: shown(p, snap.state),
      series: snap.series,
      brief: snap.brief,
      events: await listEvents(id, 25),
      intel,
      market,
      monitor: { snapshotAt: snap.createdAt, lastChecked: snap.lastChecked, intervalMs: monitorStatus.intervalMs, healthHistory: await snapshotHistory(id) },
    };
  });

  app.get("/api/clients/:id/events", async (req, reply) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    requireCap(p, "VIEW_INVESTOR_PII");
    const id = String((req.params as any).id).toUpperCase();
    if (!(await accessibleInvestors(p)).includes(id)) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${id}.`);
    const a = await access(p, id);
    if (!a) return reply.code(404).send({ error: `No monitored twin for ${id}.` });
    if (!a.full) return [];
    return listEvents(id, intParam((req.query as any)?.limit, "limit", { def: 50, min: 1, max: 200 }));
  });

  app.post("/api/clients/:id/refresh", async (req, reply) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    requireCap(p, "VIEW_INVESTOR_PII");
    const id = String((req.params as any).id).toUpperCase();
    if (!(await accessibleInvestors(p)).includes(id)) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${id}.`);
    const a = await access(p, id);
    if (!a) return reply.code(404).send({ error: `No monitored twin for ${id}.` });
    if (!a.full) throw new AccessDenied("Refreshing needs access to every account of this person.");
    const market = String((req.query as any)?.market ?? "") === "1";
    if (market && !can(p, "RUN_ANALYSIS")) throw new AccessDenied(`${p.roleName} does not have the RUN_ANALYSIS capability.`);
    return runOne(id, market);
  });

  app.get("/api/monitor/status", async (req) => {
    await principalOf(req);
    return monitorStatus;
  });
}
