// Creates and updates schema `app` (mutable Twin state). load.ts rebuilds `public` from CSVs
// and never touches `app`. Every file in ./schema runs on every call, in filename order,
// so each file must be idempotent (CREATE ... IF NOT EXISTS, guarded seeds).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb } from "./client.js";

const SCHEMA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "schema");

/** True when the CSV-backed table exists in `public` (useful for seeds). */
export async function publicTableExists(name: string): Promise<boolean> {
  const db = await getDb();
  const r = await db.query<{ ok: string | null }>("SELECT to_regclass($1) AS ok", [`public.${name}`]);
  return r.rows[0]?.ok != null;
}

type Seeder = { name: string; run: () => Promise<void> };
const seeders: Seeder[] = [];

/** Modules register TypeScript seeds (e.g. copy CSV rows into app tables). They run after the SQL files. */
export function registerSeeder(name: string, run: () => Promise<void>) {
  if (!seeders.some((s) => s.name === name)) seeders.push({ name, run });
}

export async function migrate(log: (s: string) => void = () => {}) {
  const db = await getDb();
  await db.exec("CREATE SCHEMA IF NOT EXISTS app;");
  const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    await db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), "utf8"));
    log(`  migrated ${f}`);
  }
  // Modules register their seeds by being imported from seed-registry.ts (dynamic import avoids a cycle).
  await import("./seed-registry.js");
  for (const s of seeders) {
    try {
      await s.run();
    } catch (e: any) {
      log(`  seed ${s.name} skipped: ${e.message}`);
    }
  }
}
