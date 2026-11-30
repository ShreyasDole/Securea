// PostgreSQL access. One connection pool for the whole process; every module goes through q() or getDb().
// Connection settings come from backend/.env: PG_HOST, PG_PORT, PG_USER, PG_PASSWORD, PG_DB_NAME.
// Dates stay ISO strings, bigint and numeric come back as numbers.
import pg from "pg";
import { pgConfig } from "../config.js";

pg.types.setTypeParser(1082, (v: string) => v); // DATE
pg.types.setTypeParser(20, (v: string) => Number(v)); // INT8
pg.types.setTypeParser(1700, (v: string) => Number(v)); // NUMERIC

export interface Tx {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows: number }>;
}
export interface Db extends Tx {
  /** Runs one or more statements with no parameters (DDL, scripts). */
  exec(sql: string): Promise<void>;
  /** Runs fn inside BEGIN/COMMIT on one connection; any throw rolls everything back. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

let pool: pg.Pool | null = null;
let current: Db | null = null;
let readyFor: string | null = null;

/** Test runs must never touch a real database: they run against a database whose name contains "test". */
function guard(database: string) {
  if (process.env.NODE_TEST_CONTEXT && !/test/i.test(database)) {
    throw new Error(`Refusing to run tests against database "${database}". Test databases must have "test" in their name (set PG_DB_NAME).`);
  }
}

/** Opens a short-lived connection to the maintenance database "postgres". */
async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ host: pgConfig.host, port: pgConfig.port, user: pgConfig.user, password: pgConfig.password, database: "postgres" });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Creates the database if it does not exist. Used for the dedicated test databases and by `npm run db:init`. */
export async function ensureDatabase(name: string = pgConfig.database): Promise<boolean> {
  return admin(async (c) => {
    const r = await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (r.rowCount) return false;
    await c.query(`CREATE DATABASE ${ident(name)}`);
    return true;
  });
}

/** Drops a database. Only databases with "test" in their name, so a real one can never be dropped by mistake. */
export async function dropTestDatabase(name: string) {
  if (!/test/i.test(name)) throw new Error(`Refusing to drop "${name}": only test databases can be dropped.`);
  await admin(async (c) => {
    await c.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [name]);
    await c.query(`DROP DATABASE IF EXISTS ${ident(name)}`);
  });
}

function build(p: pg.Pool): Db {
  const query = async <T = Record<string, any>>(sql: string, params?: unknown[]) => {
    const res = params && params.length ? await p.query(sql, params as any[]) : await p.query(sql);
    return { rows: res.rows as T[], affectedRows: res.rowCount ?? 0 };
  };
  return {
    query,
    async exec(sql) {
      await p.query(sql);
    },
    async transaction(fn) {
      const client = await p.connect();
      try {
        await client.query("BEGIN");
        const tx: Tx = {
          query: async <T = Record<string, any>>(sql: string, params?: unknown[]) => {
            const res = params && params.length ? await client.query(sql, params as any[]) : await client.query(sql);
            return { rows: res.rows as T[], affectedRows: res.rowCount ?? 0 };
          },
        };
        const out = await fn(tx);
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

export async function getDb(): Promise<Db> {
  const database = pgConfig.database;
  if (current && readyFor === database) return current;
  guard(database);
  if (pool) await closeDb();
  if (/test/i.test(database)) await ensureDatabase(database); // test databases create themselves; real ones must already exist
  // Hosted Postgres (Neon etc.): a single DATABASE_URL with SSL, and a small pool because serverless instances multiply.
  const url = process.env.DATABASE_URL;
  pool = url
    ? new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: process.env.VERCEL ? 3 : 10 })
    : new pg.Pool({ host: pgConfig.host, port: pgConfig.port, user: pgConfig.user, password: pgConfig.password, database, max: 10 });
  pool.on("error", (e) => console.error("postgres pool error:", e.message));
  try {
    await pool.query("SELECT 1");
  } catch (e: any) {
    await pool.end().catch(() => {});
    pool = null;
    throw new Error(`Cannot connect to PostgreSQL at ${pgConfig.host}:${pgConfig.port}/${database} as ${pgConfig.user}: ${e.message}. Check PG_* in backend/.env.`);
  }
  current = build(pool);
  readyFor = database;
  if (process.env.SECUREA_TEST_AUTOLOAD === "1" && /test/i.test(database)) await autoloadTestData(current);
  return current;
}

/** The shared test database fills itself from the CSVs the first time it is used, and again whenever the CSVs change. */
async function autoloadTestData(db: Db) {
  const { createHash } = await import("node:crypto");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { config } = await import("../config.js");
  const sig = createHash("sha1")
    .update(fs.readdirSync(config.dataDir).filter((f) => f.endsWith(".csv")).sort().map((f) => { const st = fs.statSync(path.join(config.dataDir, f)); return `${f}:${st.size}:${Math.round(st.mtimeMs)}`; }).join("|"))
    .digest("hex");
  let have: string | null = null;
  try {
    have = (await db.query<{ v: string }>("SELECT v FROM app.test_meta WHERE k = 'data_signature'")).rows[0]?.v ?? null;
  } catch {
    /* first use */
  }
  if (have === sig) return;
  process.env.SECUREA_TEST_AUTOLOAD = "0"; // loadAll calls getDb(): do not recurse
  try {
    const { loadAll } = await import("./load.js");
    await loadAll(() => {});
    await db.query("CREATE TABLE IF NOT EXISTS app.test_meta (k text PRIMARY KEY, v text NOT NULL)");
    await db.query("INSERT INTO app.test_meta (k, v) VALUES ('data_signature', $1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", [sig]);
  } finally {
    process.env.SECUREA_TEST_AUTOLOAD = "1";
  }
}

export async function q<T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const d = await getDb();
  return (await d.query<T>(sql, params)).rows;
}

export async function closeDb() {
  const p = pool;
  pool = null;
  current = null;
  readyFor = null;
  if (p) await p.end();
}
