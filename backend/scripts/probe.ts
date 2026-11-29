import { allFindings } from "../src/domain/quality.js";
import { q, closeDb } from "../src/db/client.js";

const f = await allFindings();
const expected = await q<any>("SELECT exception_id, exception_category, record_key FROM expected_exceptions ORDER BY 1");
const byCat = new Map<string, number>();
for (const x of f) byCat.set(x.category, (byCat.get(x.category) ?? 0) + 1);
const expCat = new Map<string, number>();
for (const e of expected) expCat.set(e.exception_category, (expCat.get(e.exception_category) ?? 0) + 1);
console.log("category".padEnd(34), "found", "expected");
for (const c of new Set([...byCat.keys(), ...expCat.keys()])) console.log(c.padEnd(34), String(byCat.get(c) ?? 0).padStart(5), String(expCat.get(c) ?? 0).padStart(8));
console.log("\n--- findings");
for (const x of f) console.log(`[${x.category}] ${x.key} :: ${x.summary}`);
await closeDb();
