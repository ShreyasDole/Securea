// ML-06/08/09 trained retention models on a throwaway database with a synthetic book:
// 3 planted redeemers (currently underperforming + negative notes), 7 historical redeemers, 1 transfer-out case, 50 healthy.
process.env.PG_DB_NAME = `securea_test_ret_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.SECUREA_TODAY = "2026-11-29";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const { q, closeDb, getDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const ml = await import("../../src/predict/ml/index.js");
const ret = await import("../../src/predict/models/retention.js");

const monthEnd = (i: number) => new Date(Date.UTC(2024, 10 + i, 0)).toISOString().slice(0, 10); // i=0 -> 2024-10-31
const mid = (i: number, day: number) => new Date(Date.UTC(2024, 9 + i, day)).toISOString().slice(0, 10);
const N = 25; // month-ends 2024-10 .. 2026-10
const PLANTED = ["R0", "R1", "R2"];
const HIST = ["R3", "R4", "R5", "R6", "R7", "R8", "R9"];
const HEALTHY = Array.from({ length: 50 }, (_, i) => `H${i}`);
const ALL = [...PLANTED, ...HIST, "T1", ...HEALTHY];
// Stress months (nav lags benchmark, negative notes, complaints) then an outflow the following month.
const stressWindows: Record<string, number[]> = Object.fromEntries([
  ...PLANTED.map((id) => [id, [24]]),
  ...HIST.map((id, i) => [id, [6 + (i % 2), 13 + (i % 3), 19]]),
]);
const stressed = (id: string, m: number) => (stressWindows[id] ?? []).some((w) => m >= w - 3 && m <= w);

before(async () => {
  await migrate();
  const db = await getDb();
  await db.exec(`
    CREATE TABLE public.investor_master (investor_id text, investor_name text);
    CREATE TABLE public.portfolio_master (portfolio_id text, benchmark_id text);
    CREATE TABLE public.benchmark_levels (level_date date, benchmark_id text, index_level float8);
    CREATE TABLE public.v_nav (as_of_date date, account_id text, portfolio_id text, investor_id text, nav float8);
    CREATE TABLE public.transactions (txn_id text, account_id text, investor_id text, trade_date date, txn_type text, net_amount float8);
    INSERT INTO public.portfolio_master VALUES ('PF1', 'BM1');`);
  const bm: string[] = [], nav: string[] = [], tx: string[] = [], it_: string[] = [];
  for (let m = 0; m < N; m++) bm.push(`('${monthEnd(m)}', 'BM1', ${100 * 1.015 ** m})`);
  await db.exec(`INSERT INTO public.benchmark_levels VALUES ${bm.join(",")}`);
  await db.exec(`INSERT INTO public.investor_master VALUES ${ALL.map((id) => `('${id}', 'Investor ${id}')`).join(",")}`);
  let tid = 0;
  const inter = (id: string, d: string, kind: string, sent: number, resolved: boolean | null) =>
    it_.push(`('${id}', '${d} 10:00+00', 'CALL', 'INBOUND', '${kind}', 'note', ${sent}, ${resolved === null ? "NULL" : resolved})`);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const id of ALL) {
    let v = 2_000_000 + Math.floor(rnd() * 3_000_000);
    for (let m = 0; m < N; m++) {
      const s = stressed(id, m) || (id === "T1" && m >= 23);
      v *= s ? 0.99 : 1.015;
      nav.push(`('${monthEnd(m)}', 'A_${id}', 'PF1', '${id}', ${v})`);
      inter(id, mid(m, 5), "CONTACT", s ? -0.6 : 0.3, null);
      if (!s) inter(id, mid(m, 20), "LOGIN", 0.1, null);
      if (s && m > 0 && (stressWindows[id]?.includes(m) || stressWindows[id]?.includes(m + 1))) inter(id, mid(m, 12), "COMPLAINT", -0.7, false);
      if (id === "T1" && m >= 23) { inter(id, mid(m, 8), "TRANSFER_REQUEST", -0.2, false); inter(id, mid(m, 9), "STATEMENT_REQUEST", 0, true); }
      // outflow the month after each stress window ends; a transfer request + statement request in the window month
      if ((stressWindows[id] ?? []).includes(m - 1)) tx.push(`('T${tid++}', 'A_${id}', '${id}', '${mid(m, 10)}', ${tid % 2 ? "'CAPITAL_OUTFLOW'" : "'REDEMPTION'"}, ${-400000})`);
      if ((stressWindows[id] ?? []).includes(m) && ["R3", "R4", "R5", "R6"].includes(id) && m !== 6) {
        inter(id, mid(m, 14), "TRANSFER_REQUEST", -0.4, false); inter(id, mid(m, 15), "STATEMENT_REQUEST", 0, true);
      }
    }
  }
  tx.push(`('T${tid++}', 'A_H0', 'H0', '2025-03-10', 'CAPITAL_INFLOW', 100000)`);
  for (let i = 0; i < nav.length; i += 400) await db.exec(`INSERT INTO public.v_nav VALUES ${nav.slice(i, i + 400).join(",")}`);
  await db.exec(`INSERT INTO public.transactions VALUES ${tx.join(",")}`);
  for (let i = 0; i < it_.length; i += 400)
    await db.exec(`INSERT INTO app.interactions (investor_id, ts, channel, direction, kind, summary, sentiment, resolved) VALUES ${it_.slice(i, i + 400).join(",")}`);
});

after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("trained retention models", () => {
  it("trains ATTRITION_90D with AUC > 0.65 and ranks the planted redeemers on top", async () => {
    // Planted redeemers are stressed through 2026-10.
    ret.clearRetentionPanelCache();
    const spec = ret.RETENTION_TARGET_SPECS.find((s) => s.target === "ATTRITION_90D")!;
    const rep = await ml.trainAndScore(spec);
    assert.equal(rep.method, "logistic", rep.metrics.notes);
    assert.ok((rep.metrics.auc ?? 0) > 0.65, `AUC ${rep.metrics.auc}`);
    const rows = await q<any>(`SELECT subject_id, probability, drivers FROM app.predictions WHERE target = 'ATTRITION_90D' AND version = $1 ORDER BY probability DESC`, [rep.version]);
    const feats = await ret.buildFeatures("2026-11-29");
    const aumPositive = new Set(feats.filter((f) => f.aumInr > 0).map((f) => f.investorId));
    assert.ok(rows.length > 0 && rows.every((r: any) => aumPositive.has(r.subject_id)));
    // The rows scored at today use the data; the planted ones are currently stressed, so they must lead.
    const top = rows.slice(0, 6).map((r: any) => r.subject_id);
    assert.ok(PLANTED.every((id) => top.includes(id)), `top: ${top.join(",")}`);
    assert.ok(rows[0].drivers.length > 0 && typeof rows[0].drivers[0].label === "string");
  });

  it("panel rows never carry an as-of after the last mature training date", async () => {
    const spec = ret.RETENTION_TARGET_SPECS[0];
    const dates = ml.trainingDates("2024-11-29", "2026-11-29", 90);
    const panel = await spec.buildPanel(dates);
    assert.ok(panel.length > 0);
    assert.ok(panel.every((r) => dates.includes(r.asOf) && r.y !== undefined));
  });

  it("runs the full scoreRetention including money at risk and health", async () => {
    const r = await ret.scoreRetention("2026-11-29");
    assert.ok(r.written > 0);
    const mar = await q<any>("SELECT value, subject_id FROM app.predictions WHERE target = 'MONEY_AT_RISK' ORDER BY value DESC LIMIT 3");
    assert.ok(mar.length === 3 && mar[0].value > 0);
    const reg = await q<any>("SELECT method FROM app.model_registry WHERE model_id IN ('ML-07','ML-10') AND status = 'ACTIVE' ORDER BY model_id");
    assert.deepEqual(reg.map((x: any) => x.method), ["formula", "composite"]);
    const h = await q<any>("SELECT COUNT(*)::int AS n FROM app.predictions WHERE target = 'RELATIONSHIP_HEALTH'");
    assert.ok(h[0].n > 0);
  });

  it("features use only data on or before asOf (no leakage) and count months behind the benchmark", async () => {
    const asOf = "2026-09-30";
    const a = await ret.buildFeatures(asOf);
    await q("DELETE FROM public.transactions WHERE trade_date > $1::date", [asOf]);
    await q("UPDATE app.interactions SET sentiment = 0.9, kind = 'CONTACT' WHERE ts > $1::date + 1", [asOf]);
    await q("DELETE FROM public.v_nav WHERE as_of_date > $1::date", [asOf]);
    const b = await ret.buildFeatures(asOf);
    assert.deepEqual(b, a);
    const r0 = a.find((f) => f.investorId === "R0")!;
    const h0 = a.find((f) => f.investorId === "H0")!;
    assert.ok(r0.belowBenchmarkMonths6 >= 3, `R0 behind benchmark ${r0.belowBenchmarkMonths6}`);
    assert.equal(h0.belowBenchmarkMonths6, 0);
  });

});
