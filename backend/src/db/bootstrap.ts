// Container start-up: apply migrations, and load the reference data from data/*.csv if the database has none yet.
// Set AUTO_LOAD=0 to skip the load (the migrations always run). Re-load deliberately with `npm run load`.
import { closeDb, q } from "./client.js";
import { loadAll } from "./load.js";
import { migrate } from "./migrate.js";

async function main() {
  await migrate((s) => console.log(s));
  const [r] = await q<{ t: string | null }>("SELECT to_regclass('public.investor_master') AS t");
  if (r.t) {
    console.log("reference data present, not reloading");
  } else if (process.env.AUTO_LOAD === "0") {
    console.log("reference data missing and AUTO_LOAD=0: run `npm run load`");
  } else {
    console.log("reference data missing: loading data/*.csv");
    await loadAll(console.log);
  }
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
