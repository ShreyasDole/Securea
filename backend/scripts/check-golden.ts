import { performance } from "../src/domain/performance.js";
import { q, closeDb } from "../src/db/client.js";
const accs = async (sql: string, p: any[]) => (await q<{ account_id: string }>(sql, p)).map((r) => r.account_id);
const cases = [
  { id: "Q036 PF03 1M (4.96)", a: await accs("SELECT account_id FROM account_master WHERE portfolio_id='PF03' AND account_type='PMS_DISCRETIONARY'", []), per: "1M", bm: "BM_MIDSMALL", want: 4.96 },
  { id: "Q037 PF02 SI (27.04 vs 33.63)", a: await accs("SELECT account_id FROM account_master WHERE portfolio_id='PF02' AND account_type='PMS_DISCRETIONARY'", []), per: "SI", bm: "BM_BROAD", want: 27.04, wantBm: 33.63 },
  { id: "Q038 ACC020 YTD (51.43)", a: ["ACC020"], per: "YTD", bm: null, want: 51.43 },
  { id: "Q039 INV001 6M (22.36)", a: await accs("SELECT DISTINCT a.account_id FROM account_master a LEFT JOIN account_holders h ON h.account_id=a.account_id WHERE a.account_type='PMS_DISCRETIONARY' AND (a.investor_id='INV001' OR h.investor_id='INV001')", []), per: "6M", bm: null, want: 22.36 },
] as const;
for (const c of cases) {
  const r = await performance([...c.a], c.per as any, c.bm);
  const ok = Math.abs(r.returnPct - c.want) < 0.06 && (!("wantBm" in c) || Math.abs((r.benchmarkReturnPct ?? 0) - (c as any).wantBm) < 0.06);
  console.log(ok ? "MATCH " : "DIFF  ", c.id, "->", r.returnPct.toFixed(2), r.benchmarkReturnPct?.toFixed(2) ?? "");
}
await closeDb();
