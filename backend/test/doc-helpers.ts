// Document tests write to the database (uploads, seeds), so each file runs on its own throwaway Postgres database
// (securea_test_xxxx) that it fills itself from the CSVs. Call isolateStores() before anything imports the db client,
// then loadAll() from src/db/load.ts to fill it, and `await iso.cleanup()` after closeDb().
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";

export function isolateStores() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "securea-doctest-"));
  const database = `securea_test_${Math.random().toString(16).slice(2, 10)}`;
  process.env.PG_DB_NAME = database; // a throwaway Postgres database, created on first use and dropped by cleanup()
  process.env.SECUREA_TEST_AUTOLOAD = "0"; // the test loads the data itself
  process.env.SECUREA_UPLOAD_DIR = path.join(dir, "uploads");
  return {
    dir,
    database,
    /** Call after closeDb(): drops the throwaway database and removes the temp directory. */
    async cleanup() {
      try {
        const { dropTestDatabase } = await import("../src/db/client.js");
        await dropTestDatabase(database);
      } catch {
        /* best effort: the database name says test and it holds no real data */
      }
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* a temp directory: the OS clears it */
      }
    },
  };
}

/** A financial-profile workbook like the seeded one, with whatever values and notes the test wants. */
export async function profileXlsx(inv: string, asOf: string, values: Record<string, number>, notes: [string, string][] = []): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("FinancialProfile");
  const cols = ["investor_id", "as_of_date", "annual_income_inr", "total_assets_inr", "total_liabilities_inr", "net_worth_inr", "liquid_assets_inr", "real_estate_inr"];
  ws.addRow(cols);
  ws.addRow([inv, asOf, ...cols.slice(2).map((c) => values[c] ?? 0)]);
  const n = wb.addWorksheet("Notes");
  for (const r of notes) n.addRow(r);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** Builds a multipart/form-data body by hand so route tests need no extra package. */
export function multipart(files: { name: string; bytes: Uint8Array; type?: string }[]) {
  const boundary = "----securea" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const f of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f.name}"\r\nContent-Type: ${f.type ?? "application/octet-stream"}\r\n\r\n`), Buffer.from(f.bytes), Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}
