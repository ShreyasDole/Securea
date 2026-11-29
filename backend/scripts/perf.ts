import { performance } from "../src/domain/performance.js";
import { overview } from "../src/domain/portfolio.js";
import { q, closeDb } from "../src/db/client.js";
for (const pf of ["PF01", "PF02", "PF03", "PF04", "PF05"]) {
  const accs = (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE portfolio_id=$1 AND account_type='PMS_DISCRETIONARY'", [pf])).map((r) => r.account_id);
  const [b] = await q<{ benchmark_id: string }>("SELECT benchmark_id FROM portfolio_master WHERE portfolio_id=$1", [pf]);
  const o = await overview(accs);
  const row: any = { pf, accts: accs.length, nav_cr: (o.nav / 1e7).toFixed(2), cash_pct: o.cashPct.toFixed(1) };
  for (const per of ["1M", "3M", "6M", "YTD", "1Y", "SI"] as const) {
    const r = await performance(accs, per, b.benchmark_id);
    row[per] = `${r.returnPct.toFixed(1)} / ${r.benchmarkReturnPct?.toFixed(1)}`;
  }
  console.log(row);
}
const f = await q("SELECT txn_type, MIN(net_amount) mn, MAX(net_amount) mx FROM transactions WHERE txn_type LIKE 'CAPITAL%' GROUP BY 1");
console.log(f);
await closeDb();
