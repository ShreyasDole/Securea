// Builds the Financial Twin store from the CSV drop: one table per file, column types taken from
// the data dictionary, then the resolved views. Re-runnable: it rebuilds from scratch.
import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { config } from "../config.js";
import { getDb, closeDb } from "./client.js";
import { migrateDocuments } from "../documents/store.js";
import { migrateWriteLayer, replayAppliedChanges as replayLocalChanges } from "../documents/write-layer.js";

type Col = { orig: string; name: string; type: "text" | "double precision" | "date" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const snake = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)/g, (m) => "_" + m.slice(1, -1))
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

function readCsv(file: string): Record<string, string>[] {
  const raw = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  return parse(raw, { columns: true, skip_empty_lines: true, relax_column_count: true });
}

function dictionary(): Map<string, string> {
  const f = path.join(config.dataDir, "00_data_dictionary.csv");
  const m = new Map<string, string>();
  if (fs.existsSync(f)) for (const r of readCsv(f)) m.set(`${r.file}::${r.column}`, r.type);
  return m;
}

function inferColumns(file: string, rows: Record<string, string>[], dict: Map<string, string>): Col[] {
  const base = path.basename(file);
  return Object.keys(rows[0] ?? {}).map((orig) => {
    const vals = rows.map((r) => r[orig]).filter((v) => v !== undefined && v !== "");
    const declared = dict.get(`${base}::${orig}`);
    const allNum = vals.length > 0 && vals.every((v) => /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(v));
    const allDate = vals.length > 0 && vals.every((v) => ISO.test(v));
    // Identifier-like columns (leading zeros, codes, phone numbers) stay text even if all digits.
    const idLike =
      /(^|_)(id|code|pincode|mobile|pan|ifsc|isin|cin|lei|dp|masked)(_|$)/i.test(orig) || vals.some((v) => /^0\d+/.test(v));
    let type: Col["type"] = "text";
    if (declared === "date" && allDate) type = "date";
    else if (declared === "number" && allNum && !idLike) type = "double precision";
    else if (!declared && allDate) type = "date";
    else if (!declared && allNum && !idLike) type = "double precision";
    return { orig, name: snake(orig), type };
  });
}

function val(v: string | undefined, t: Col["type"]) {
  if (v === undefined || v === "") return null;
  return t === "double precision" ? Number(v) : v;
}

export async function loadAll(log: (s: string) => void = console.log) {
  const root = await getDb();
  const dict = dictionary();
  const files = fs
    .readdirSync(config.dataDir)
    .filter((f) => f.endsWith(".csv") && !f.startsWith("00_"))
    .sort();
  const summary: Record<string, number> = {};

  // The whole rebuild of the CSV-backed tables is one transaction: if anything fails, the previous data is still there.
  await root.transaction(async (db) => {
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");

  for (const f of files) {
    const rows = readCsv(path.join(config.dataDir, f));
    if (rows.length === 0) continue;
    const table = snake(f.replace(/\.csv$/, ""));
    const cols = inferColumns(f, rows, dict);
    await db.query(`CREATE TABLE ${table} (${cols.map((c) => `"${c.name}" ${c.type}`).join(", ")});`);
    const per = Math.max(1, Math.floor(30000 / cols.length));
    for (let i = 0; i < rows.length; i += per) {
      const chunk = rows.slice(i, i + per);
      const params: unknown[] = [];
      const tuples = chunk.map((r) => {
        const ph = cols.map((c) => {
          params.push(val(r[c.orig], c.type));
          return `$${params.length}`;
        });
        return `(${ph.join(",")})`;
      });
      await db.query(
        `INSERT INTO ${table} (${cols.map((c) => `"${c.name}"`).join(",")}) VALUES ${tuples.join(",")}`,
        params as any[],
      );
    }
    summary[table] = rows.length;
    log(`  ${table.padEnd(32)} ${String(rows.length).padStart(6)} rows`);
  }

  const idx = [
    "CREATE INDEX ON holdings_pms (account_id, as_of_date)",
    "CREATE INDEX ON holdings_pms (as_of_date)",
    "CREATE INDEX ON market_prices (isin, price_date)",
    "CREATE INDEX ON transactions (account_id, trade_date)",
    "CREATE INDEX ON cash_balances (account_id, as_of_date)",
    "CREATE INDEX ON custodian_holdings_raw (client_code, valuation_date)",
    "CREATE INDEX ON benchmark_levels (benchmark_id, level_date)",
  ];
  for (const s of idx) await db.query(s);

  await db.query(fs.readFileSync(new URL("./views.sql", import.meta.url), "utf8"));
  log("  views created");
  });
  // Schema `app` (mutable Twin state) survives the rebuild; re-apply approved Twin edits on top of the fresh CSV data.
  const { migrate } = await import("./migrate.js");
  await migrate(log);
  const { replayAppliedChanges } = await import("../twin/changes.js");
  const r = await replayAppliedChanges(log);
  log(`  replayed ${r.applied} approved Twin change(s)${r.skipped ? `, ${r.skipped} skipped` : ""}`);

  // uploaded documents live in the app schema, which a reload does not touch; this adds the seeded eight if missing
  await migrateDocuments();
  log("  documents ready");
  // document-driven edits (local write layer) are put back on top of the freshly loaded tables
  await migrateWriteLayer();
  const replayed = await replayLocalChanges();
  log(`  ${replayed} applied change set(s) replayed`);
  return summary;
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("db/load.ts")) {
  console.log(`Loading ${config.dataDir}`);
  loadAll()
    .then(() => closeDb())
    .then(() => console.log("done"));
}
