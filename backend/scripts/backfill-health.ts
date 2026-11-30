// Backfills monthly RELATIONSHIP_HEALTH feature snapshots and predictions for the last 6 months so the 3-month trend works.
// Dates step back from config.today by whole months (same day-of-month, matching scoreHealth's snapshot lookup). Each as-of
// score uses only data dated <= that date (buildFeatures is point-in-time). Safe to re-run (upserts).
import { config } from "../src/config.js";
import { scoreHealth } from "../src/predict/models/retention.js";

const shift = (iso: string, months: number) => {
  const d = new Date(iso + "T00:00:00Z");
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
};
const months = Number(process.argv[2] ?? 6);
for (let k = months; k >= 1; k--) {
  const asOf = shift(config.today, k);
  console.log(asOf, "health rows:", await scoreHealth(asOf));
}
console.log(config.today, "health rows:", await scoreHealth(config.today));
process.exit(0);
