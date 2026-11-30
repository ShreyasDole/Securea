// Document tests write to the database (uploads, seeds), so they run on a private database that they build
// themselves from the CSVs (a copy of a live .pgdata could be torn if a server is writing to it). Call
// isolateStores() before anything imports the db client: the paths are read when it first loads, then run
// loadAll() from src/db/load.ts to fill it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";

export function isolateStores() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "securea-doctest-"));
  process.env.SECUREA_PG_DIR = path.join(dir, "pg");
  process.env.SECUREA_UPLOAD_DIR = path.join(dir, "uploads");
  return {
    dir,
    cleanup() {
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
