import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");

// Load backend/.env if present (Node 20.12+). Real environment variables win over the file.
try {
  process.loadEnvFile(path.join(ROOT, ".env"));
} catch {
  /* no .env file: fall back to the environment */
}

/** Postgres connection. Read lazily (getters) so a test can point PG_DB_NAME at its own database before the first query. */
export const pgConfig = {
  get host() { return process.env.PG_HOST ?? "127.0.0.1"; },
  get port() { return Number(process.env.PG_PORT ?? 5432); },
  get user() { return process.env.PG_USER ?? "postgres"; },
  get password() { return process.env.PG_PASSWORD ?? ""; },
  get database() { return process.env.PG_DB_NAME ?? "Securea"; },
};

export const config = {
  dataDir: process.env.SECUREA_DATA_DIR ?? path.join(ROOT, "data"),
  /** The "today" of the demo world. Every as-of default and staleness check uses this. */
  today: process.env.SECUREA_TODAY ?? "2026-11-29",
  port: Number(process.env.PORT ?? 4000),
  geminiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.5-flash",
};
