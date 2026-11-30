// Prints the demo facts straight from the DB and exits non-zero if a demo invariant fails. Usage: npm run demo:check
import { q } from "../src/db/client.js";
import { config } from "../src/config.js";
import { buildFeatures, scoreAttrition } from "../src/predict/models/retention.js";

const today = config.today;
const fails: string[] = [];
const check = (ok: boolean, msg: string) => { if (!ok) fails.push(msg); console.log(`  [${ok ? "PASS" : "FAIL"}] ${msg}`); };
const pct = (p: any) => (p == null ? "-" : `${Math.round(Number(p) * 100)}%`);
const H = (s: string) => console.log(`\n== ${s} ==`);

const LATEST = `SELECT DISTINCT ON (target, subject_id) * FROM app.predictions WHERE as_of <= $1 ORDER BY target, subject_id, as_of DESC, version DESC`;

async function sipView(sip: string) {
  const rows = await q<any>(`SELECT * FROM (${LATEST}) x WHERE subject_id = $2 AND subject_type = 'SIP' ORDER BY target`, [today, sip]);
  for (const r of rows) {
    const d = (r.drivers ?? []).map((x: any) => x.label).join("; ");
    console.log(`  ${r.target.padEnd(20)} ${pct(r.probability).padStart(4)} ${String(r.band).padEnd(6)} [${r.method}]${r.label ? ` label=${r.label}` : ""}${r.value ? ` value=${r.value}` : ""}  ${d}`);
  }
  return rows;
}
async function nbaView(inv: string) {
  const rows = await q<any>(
    `SELECT action_type, subject_id, score, propensity, value_inr, gates, reasons FROM app.nba_actions WHERE investor_id = $1 AND status = 'ACTIVE' ORDER BY score DESC, nba_id LIMIT 4`, [inv]);
  for (const r of rows) {
    const g = r.gates as { name: string; passed: boolean }[];
    console.log(`  ${r.action_type.padEnd(18)} ${String(r.subject_id ?? "").padEnd(14)} score=${Math.round(r.score)} p=${pct(r.propensity)} value=Rs ${Math.round(r.value_inr)}  gates ${g.filter((x) => x.passed).length}/${g.length} passed`);
    console.log(`      ${(r.reasons as string[]).slice(0, 2).join(" | ")}`);
  }
  return rows;
}
async function health(inv: string) {
  const rows = await q<any>(`SELECT as_of::text, value, label FROM app.predictions WHERE target = 'RELATIONSHIP_HEALTH' AND subject_id = $1 AND as_of <= $2 ORDER BY as_of, version`, [inv, today]);
  console.log("  " + rows.map((r) => `${r.as_of.slice(0, 7)}:${r.value}`).join("  ") + `   trend now: ${rows[rows.length - 1]?.label}`);
  return rows[rows.length - 1]?.label as string | undefined;
}

H("Ravi Kumar (RET0001) SIP-RET0001-1");
const rv = await sipView("SIP-RET0001-1");
const rn = await nbaView("RET0001");
console.log("  health:"); await health("RET0001");
check(rv.find((r) => r.target === "SIP_STEP_UP")?.band === "HIGH", "Ravi SIP step-up band is HIGH");
check(rn[0]?.action_type === "SIP_STEP_UP", `Ravi top NBA is SIP_STEP_UP (got ${rn[0]?.action_type})`);
check(!!rn[0] && (rn[0].gates as any[]).length === 8 && (rn[0].gates as any[]).every((g) => g.passed), "Ravi top NBA records all 8 gates, all passed");

H("Meera Nair (RET0002) SIP-RET0002-1");
const mv = await sipView("SIP-RET0002-1");
const mn = await nbaView("RET0002");
console.log("  health:"); const trend = await health("RET0002");
const top2 = mn.slice(0, 3).map((r) => r.action_type);
check(top2[0] === "SIP_DATE_CHANGE" || top2[0] === "RETENTION_CALL", `Meera top NBA is date change or retention call (got ${top2[0]})`);
check(top2.includes("SIP_DATE_CHANGE") && top2.includes("RETENTION_CALL"), `Meera top 3 contain SIP_DATE_CHANGE and RETENTION_CALL (got ${top2.join(", ")})`);
check(trend === "DOWN", `Meera relationship-health trend is DOWN (got ${trend})`);
check(["MEDIUM", "HIGH"].includes(mv.find((r) => r.target === "SIP_STOP_90D")?.band), "Meera SIP stop-risk is at least MEDIUM");
check(mv.find((r) => r.target === "SIP_BOUNCE_NEXT")?.label === "8", "Meera recommended debit day is 8");

H("Top 5 money-at-risk clients");
for (const r of await q<any>(`SELECT subject_id, value, probability FROM (${LATEST}) x WHERE target = 'MONEY_AT_RISK' ORDER BY value DESC NULLS LAST LIMIT 5`, [today]))
  console.log(`  ${r.subject_id.padEnd(9)} Rs ${Math.round(r.value).toLocaleString("en-IN")} (attrition ${pct(r.probability)})`);

H("Top 5 NBAs by value (active, non-control)");
for (const r of await q<any>(`SELECT investor_id, action_type, value_inr, score FROM app.nba_actions WHERE status = 'ACTIVE' AND NOT control_group ORDER BY value_inr DESC LIMIT 5`))
  console.log(`  ${r.investor_id.padEnd(9)} ${r.action_type.padEnd(18)} value Rs ${Math.round(r.value_inr).toLocaleString("en-IN")} score ${Math.round(r.score)}`);

H("Top 3 SIPs by bounce risk");
for (const r of await q<any>(`SELECT subject_id, probability, band, label FROM (${LATEST}) x WHERE target = 'SIP_BOUNCE_NEXT' ORDER BY probability DESC LIMIT 3`, [today]))
  console.log(`  ${r.subject_id.padEnd(14)} ${pct(r.probability)} ${r.band} recommended debit day ${r.label}`);

H("Retention backtest (point-in-time, transparent rules scorer scoreAttrition)");
const BT = "2026-09-30";
const redeemers = ["RET0054", "RET0055", "RET0056"];
const feats = await buildFeatures(BT);
const ranked = feats.map((f) => ({ id: f.investorId, p: scoreAttrition(f).probability })).sort((a, b) => b.p - a.p || a.id.localeCompare(b.id));
const ranks = redeemers.map((id) => ranked.findIndex((x) => x.id === id) + 1);
console.log(`  as of ${BT} the attrition scorer ranked the 3 planted redeemers ${ranks.join(",")} of ${ranked.length}`);

H("Model metrics");
for (const r of await q<any>(`SELECT model_id, target, method, version, metrics FROM app.model_registry WHERE status = 'ACTIVE' ORDER BY model_id`)) {
  const m = r.metrics ?? {};
  console.log(`  ${r.model_id.padEnd(6)} ${String(r.target).padEnd(22)} ${String(r.method).padEnd(9)} AUC ${m.auc ?? "-"}  Brier ${m.brier ?? "-"}  P@5 ${m.precisionAt5 ?? "-"}  v${r.version}`);
}

H("Result");
if (fails.length) { console.log(`${fails.length} invariant(s) FAILED:\n - ${fails.join("\n - ")}`); process.exit(1); }
console.log("All demo invariants hold.");
process.exit(0);
