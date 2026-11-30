// Versioned schema migrations for schema `app` (everything the product writes: documents, change sets, audit, monitor
// snapshots, reports, twin drafts, decisions). The business reference data in `public` is loaded from CSV by load.ts.
//
// Files in ./schema run in filename order, each exactly once, inside a transaction. What has run is recorded in
// app.schema_migrations together with a checksum; editing a file that has already run is an error, so schema changes
// are always a new numbered file (008_..., 009_...). A lock stops two processes migrating at the same time.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb } from "./client.js";

const SCHEMA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "schema");
const LOCK_KEY = 727_274_001;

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

export interface MigrationStatus { filename: string; appliedAt: string | null; checksum: string; edited: boolean }

const sum = (text: string) => crypto.createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
const files = () => fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith(".sql")).sort();

export async function migrate(log: (s: string) => void = () => {}) {
  const db = await getDb();
  await db.exec("CREATE SCHEMA IF NOT EXISTS app");
  await db.exec("CREATE TABLE IF NOT EXISTS app.schema_migrations (filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
  for (const f of files()) {
    const text = fs.readFileSync(path.join(SCHEMA_DIR, f), "utf8");
    const checksum = sum(text);
    const ran = await db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
      const { rows } = await tx.query<{ checksum: string }>("SELECT checksum FROM app.schema_migrations WHERE filename = $1", [f]);
      if (rows.length) {
        if (rows[0].checksum !== checksum) throw new Error(`Migration ${f} was changed after it was applied. Leave applied files alone and add a new numbered migration instead.`);
        return false;
      }
      await tx.query(text);
      await tx.query("INSERT INTO app.schema_migrations (filename, checksum) VALUES ($1, $2)", [f, checksum]);
      return true;
    });
    if (ran) log(`  migrated ${f}`);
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

let ensured: Promise<void> | null = null;
/** For modules that need their tables: runs the migrations once per process and returns. */
export function ensureSchema(): Promise<void> {
  ensured ??= migrate().catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

export async function migrationStatus(): Promise<MigrationStatus[]> {
  const db = await getDb();
  const done = new Map<string, { checksum: string; applied_at: string }>();
  try {
    for (const r of (await db.query<any>("SELECT filename, checksum, applied_at FROM app.schema_migrations")).rows) done.set(r.filename, r);
  } catch {
    /* not migrated yet */
  }
  return files().map((f) => {
    const checksum = sum(fs.readFileSync(path.join(SCHEMA_DIR, f), "utf8"));
    const d = done.get(f);
    return { filename: f, appliedAt: d ? String(d.applied_at) : null, checksum, edited: !!d && d.checksum !== checksum };
  });
}
