// Loaded before every test file (node --import ./test/bootstrap.ts). Tests never run against the real database:
// they use "<PG_DB_NAME>_test", which creates itself and fills itself from the CSVs on first use.
// Tests that write data pick their own throwaway database instead (see doc-helpers.ts).
import "../src/config.js"; // reads backend/.env

const base = process.env.PG_DB_NAME ?? "Securea";
if (!/test/i.test(base)) process.env.PG_DB_NAME = `${base}_test`;
process.env.SECUREA_TEST_AUTOLOAD = "1";
