// Database setup for PostgreSQL (connection from backend/.env):
//   npm run db:init      create the database if it is missing, apply pending migrations
//   npm run db:migrate   apply pending migrations only
//   npm run db:status    show which migrations have run and what the database holds
// The reference data in schema `public` is loaded separately with `npm run load`.
import { pgConfig } from "../config.js";
import { closeDb, ensureDatabase, q } from "./client.js";
import { migrate, migrationStatus } from "./migrate.js";

const args = new Set(process.argv.slice(2));

async function main() {
  console.log(`PostgreSQL ${pgConfig.host}:${pgConfig.port}/${pgConfig.database} as ${pgConfig.user}`);
  if (!args.has("--migrate-only") && !args.has("--status")) {
    console.log((await ensureDatabase()) ? `  created database ${pgConfig.database}` : `  database ${pgConfig.database} exists`);
  }
  if (!args.has("--status")) await migrate((s) => console.log(s));

  console.log("Migrations:");
  for (const m of await migrationStatus()) console.log(`  ${m.appliedAt ? "applied " : "PENDING "} ${m.filename}${m.edited ? "   EDITED AFTER IT WAS APPLIED" : ""}`);

  const rows = await q<{ schema: string; n: number }>("SELECT table_schema AS schema, count(*)::int AS n FROM information_schema.tables WHERE table_schema IN ('public','app') AND table_type = 'BASE TABLE' GROUP BY 1 ORDER BY 1");
  for (const r of rows) console.log(`  schema ${r.schema}: ${r.n} tables`);
  if (!rows.some((r) => r.schema === "public" && r.n > 0)) console.log("  schema public is empty: run `npm run load` to load the reference data from data/*.csv");
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
