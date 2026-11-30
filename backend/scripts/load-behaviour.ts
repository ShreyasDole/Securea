// CLI: npm run load:behaviour [-- --reload]. Run `python -I tools/datagen/gen_behaviour.py` first.
import { closeDb } from "../src/db/client.js";
import { loadBehaviour } from "../src/predict/behaviour-load.js";

try {
  const r = await loadBehaviour({ reload: process.argv.includes("--reload") });
  if (r.skipped) console.log("Behaviour data already loaded; pass --reload to replace it.");
  else { console.log("Loaded behaviour data (public footprint:", r.publicFootprint, ")"); console.table(r.counts); }
} finally {
  await closeDb();
}
