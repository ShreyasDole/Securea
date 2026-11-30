// Persistence for the live twin (schema app): per-investor snapshots and change events, and market intel
// (fetched once per strategy and shared by every investor who holds it).
import { createHash } from "node:crypto";
import { q } from "../db/client.js";
import type { Brief, InvestorState, MarketIntelItem, SeriesPoint, TwinEvent } from "./types.js";

let ready: Promise<void> | null = null;

export function migrateMonitor(): Promise<void> {
  ready ??= (async () => {
    await q("CREATE SCHEMA IF NOT EXISTS app");
    // Superseded by the per-investor tables below (the first cut of the twin was keyed by strategy).
    await q("DROP TABLE IF EXISTS app.twin_snapshots");
    await q("DROP TABLE IF EXISTS app.twin_events");
    await q(`CREATE TABLE IF NOT EXISTS app.client_snapshots (
      snapshot_id bigserial PRIMARY KEY, investor_id text NOT NULL, state_hash text NOT NULL,
      state jsonb NOT NULL, series jsonb NOT NULL DEFAULT '[]'::jsonb, brief jsonb,
      health int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), last_checked timestamptz NOT NULL DEFAULT now())`);
    await q("CREATE INDEX IF NOT EXISTS client_snapshots_inv ON app.client_snapshots (investor_id, snapshot_id DESC)");
    await q(`CREATE TABLE IF NOT EXISTS app.client_events (
      event_id bigserial PRIMARY KEY, investor_id text NOT NULL, kind text NOT NULL, severity text NOT NULL,
      title text NOT NULL, detail text NOT NULL, evidence jsonb, created_at timestamptz NOT NULL DEFAULT now())`);
    await q("CREATE INDEX IF NOT EXISTS client_events_inv ON app.client_events (investor_id, event_id DESC)");
    await q(`CREATE TABLE IF NOT EXISTS app.market_intel (
      intel_id bigserial PRIMARY KEY, portfolio_id text, headline text NOT NULL, summary text NOT NULL,
      sentiment text NOT NULL, impact text NOT NULL, affects jsonb NOT NULL DEFAULT '[]'::jsonb, source text,
      sources jsonb NOT NULL DEFAULT '[]'::jsonb, source_match text, dedupe_key text NOT NULL, fetched_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (dedupe_key))`);
    await q("ALTER TABLE app.market_intel ADD COLUMN IF NOT EXISTS source_match text");
    await q(`CREATE TABLE IF NOT EXISTS app.market_refresh (
      portfolio_id text PRIMARY KEY, last_attempt timestamptz NOT NULL DEFAULT now(), last_ok timestamptz, status text, detail text)`);
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

export interface StoredSnapshot {
  id: number;
  state: InvestorState;
  series: SeriesPoint[];
  brief: Brief | null;
  hash: string;
  createdAt: string;
  lastChecked: string;
}

const iso = (v: any) => new Date(v).toISOString();
const rowToSnap = (r: any): StoredSnapshot => ({ id: Number(r.snapshot_id), state: r.state, series: r.series, brief: r.brief, hash: r.state_hash, createdAt: iso(r.created_at), lastChecked: iso(r.last_checked) });

export const hashState = (s: InvestorState) => createHash("sha1").update(JSON.stringify(s)).digest("hex");

export async function latestSnapshot(investorId: string): Promise<StoredSnapshot | null> {
  await migrateMonitor();
  const [r] = await q("SELECT * FROM app.client_snapshots WHERE investor_id = $1 ORDER BY snapshot_id DESC LIMIT 1", [investorId]);
  return r ? rowToSnap(r) : null;
}

export async function snapshotHistory(investorId: string, limit = 60) {
  await migrateMonitor();
  const rows = await q<any>("SELECT snapshot_id, created_at, health, state->>'nav' AS nav FROM app.client_snapshots WHERE investor_id = $1 ORDER BY snapshot_id DESC LIMIT $2", [investorId, limit]);
  return rows.map((r) => ({ id: Number(r.snapshot_id), at: iso(r.created_at), health: Number(r.health), nav: Number(r.nav) })).reverse();
}

export async function touchSnapshot(id: number) {
  await q("UPDATE app.client_snapshots SET last_checked = now() WHERE snapshot_id = $1", [id]);
}

export async function insertSnapshot(state: InvestorState, series: SeriesPoint[], brief: Brief): Promise<number> {
  await migrateMonitor();
  const [r] = await q<{ snapshot_id: number }>(
    "INSERT INTO app.client_snapshots (investor_id, state_hash, state, series, brief, health) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6) RETURNING snapshot_id",
    [state.investorId, hashState(state), JSON.stringify(state), JSON.stringify(series), JSON.stringify(brief), state.health.score],
  );
  return Number(r.snapshot_id);
}

export async function updateBrief(id: number, brief: Brief) {
  await q("UPDATE app.client_snapshots SET brief = $2::jsonb WHERE snapshot_id = $1", [id, JSON.stringify(brief)]);
}

export async function addEvents(events: TwinEvent[]) {
  await migrateMonitor();
  for (const e of events) {
    await q("INSERT INTO app.client_events (investor_id, kind, severity, title, detail, evidence) VALUES ($1,$2,$3,$4,$5,$6::jsonb)", [e.investorId, e.kind, e.severity, e.title, e.detail, JSON.stringify(e.evidence ?? {})]);
  }
}

export async function listEvents(investorId: string | null, limit = 30): Promise<TwinEvent[]> {
  await migrateMonitor();
  const rows = await q<any>("SELECT * FROM app.client_events WHERE ($1::text IS NULL OR investor_id = $1) ORDER BY event_id DESC LIMIT $2", [investorId, limit]);
  return rows.map((r) => ({ id: String(r.event_id), investorId: r.investor_id, kind: r.kind, severity: r.severity, title: r.title, detail: r.detail, evidence: r.evidence, createdAt: iso(r.created_at) }));
}

const dedupe = (i: MarketIntelItem) => createHash("sha1").update(`${i.portfolioId ?? "MKT"}|${i.headline.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`).digest("hex");

/** Returns the items that were new. */
export async function saveIntel(items: MarketIntelItem[]): Promise<MarketIntelItem[]> {
  await migrateMonitor();
  const fresh: MarketIntelItem[] = [];
  for (const i of items) {
    const rows = await q(
      `INSERT INTO app.market_intel (portfolio_id, headline, summary, sentiment, impact, affects, source, sources, source_match, dedupe_key)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10) ON CONFLICT (dedupe_key) DO NOTHING RETURNING intel_id`,
      [i.portfolioId, i.headline, i.summary, i.sentiment, i.impact, JSON.stringify(i.affects), i.source, JSON.stringify(i.sources), i.sourceMatch ?? null, dedupe(i)],
    );
    if (rows.length) fresh.push(i);
  }
  return fresh;
}

/** Intel for the strategies a person holds, most important first, newest first within an impact level. */
export async function listIntelFor(portfolioIds: string[], limit = 12): Promise<MarketIntelItem[]> {
  await migrateMonitor();
  const rows = await q<any>(
    `SELECT i.*, p.portfolio_name FROM app.market_intel i LEFT JOIN portfolio_master p ON p.portfolio_id = i.portfolio_id
     WHERE i.portfolio_id = ANY($1::text[]) OR i.portfolio_id IS NULL
     ORDER BY CASE i.impact WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, i.fetched_at DESC LIMIT $2`,
    [portfolioIds, limit],
  );
  return rows.map((r) => ({ id: String(r.intel_id), portfolioId: r.portfolio_id, strategy: r.portfolio_name ?? undefined, headline: r.headline, summary: r.summary, sentiment: r.sentiment, impact: r.impact, affects: r.affects, source: r.source, sources: r.sources, sourceMatch: r.source_match ?? undefined, fetchedAt: iso(r.fetched_at) }));
}

export async function refreshStatus(portfolioId: string) {
  await migrateMonitor();
  const [r] = await q<any>("SELECT * FROM app.market_refresh WHERE portfolio_id = $1", [portfolioId]);
  return r ? { lastAttempt: iso(r.last_attempt), lastOk: r.last_ok ? iso(r.last_ok) : null, status: r.status as string | null, detail: r.detail as string | null } : null;
}

/** Latest market read across the given strategies. */
export async function refreshStatusFor(portfolioIds: string[]) {
  await migrateMonitor();
  const [r] = await q<any>("SELECT MAX(last_ok) AS last_ok, MAX(last_attempt) AS last_attempt FROM app.market_refresh WHERE portfolio_id = ANY($1::text[])", [portfolioIds]);
  return { lastOk: r?.last_ok ? iso(r.last_ok) : null, lastAttempt: r?.last_attempt ? iso(r.last_attempt) : null };
}

export async function setRefreshStatus(portfolioId: string, ok: boolean, status: string, detail: string | null) {
  await migrateMonitor();
  await q(
    `INSERT INTO app.market_refresh (portfolio_id, last_attempt, last_ok, status, detail) VALUES ($1, now(), CASE WHEN $2 THEN now() END, $3, $4)
     ON CONFLICT (portfolio_id) DO UPDATE SET last_attempt = now(), last_ok = CASE WHEN $2 THEN now() ELSE app.market_refresh.last_ok END, status = $3, detail = $4`,
    [portfolioId, ok, status, detail],
  );
}
