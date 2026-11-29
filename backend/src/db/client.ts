import { PGlite, types } from "@electric-sql/pglite";
import { config } from "../config.js";

let db: PGlite | null = null;

/** Embedded Postgres. Dates stay ISO strings, bigint and numeric come back as numbers. */
export async function getDb(): Promise<PGlite> {
  if (!db) {
    db = new PGlite(config.pgDir, {
      parsers: {
        [types.DATE]: (v: string) => v,
        [types.INT8]: (v: string) => Number(v),
        [types.NUMERIC]: (v: string) => Number(v),
      },
    });
    await db.waitReady;
  }
  return db;
}

export async function q<T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const d = await getDb();
  const res = await d.query<T>(sql, params as any[]);
  return res.rows;
}

export async function closeDb() {
  if (db) await db.close();
  db = null;
}
