// XLSX export: a Summary sheet (title, scope, as-of, sources, method) and one sheet per table in the report.
import ExcelJS from "exceljs";
import { blocksToTables } from "./tables.js";
import type { ReportSpec, Table } from "./types.js";

const sheetName = (raw: string, used: Set<string>) => {
  const base = (raw.replace(/[\\/*?:[\]]/g, " ").replace(/\s+/g, " ").trim() || "Sheet").slice(0, 28);
  let n = base;
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 26)} ${i}`;
  used.add(n.toLowerCase());
  return n;
};

// A string beginning = + @ is treated as a formula by spreadsheet apps: store it as text with a visible quote.
const safe = (v: string | number | null) => (typeof v === "string" && /^[=+@]/.test(v) ? "'" + v : v);

function addTable(wb: ExcelJS.Workbook, used: Set<string>, t: Table) {
  const ws = wb.addWorksheet(sheetName(t.name, used));
  ws.addRow(t.columns).font = { bold: true };
  for (const r of t.rows) ws.addRow(r.map(safe));
  t.columns.forEach((c, i) => {
    const w = Math.max(c.length, ...t.rows.slice(0, 200).map((r) => String(r[i] ?? "").length));
    ws.getColumn(i + 1).width = Math.min(60, Math.max(10, w + 2));
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];
}

async function toBuffer(wb: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function reportXlsx(spec: ReportSpec): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "SECUREA";
  wb.created = new Date(spec.generatedAt);
  const used = new Set<string>(["summary"]);
  const ws = wb.addWorksheet("Summary");
  ws.getColumn(1).width = 22;
  ws.getColumn(2).width = 100;
  const meta: [string, string][] = [
    ["Report", spec.title],
    ["Type", spec.type.replace(/_/g, " ").toLowerCase()],
    ["Scope", spec.scopeLabel],
    ["As of", spec.asOf ?? "n/a"],
    ["Period", spec.period ?? "n/a"],
    ["Generated", `${spec.generatedAt.slice(0, 19).replace("T", " ")} UTC by ${spec.generatedBy.name} (${spec.generatedBy.role})`],
  ];
  for (const [k, v] of meta) ws.addRow([k, v]).getCell(1).font = { bold: true };
  ws.addRow([]);
  ws.addRow(["Sources"]).font = { bold: true };
  for (const s of spec.sources) ws.addRow([s.label, s.detail]);
  if (spec.methodNotes.length) {
    ws.addRow([]);
    ws.addRow(["Method"]).font = { bold: true };
    for (const n of spec.methodNotes) ws.addRow(["", n]);
  }
  ws.addRow([]);
  ws.addRow(["Commentary"]).font = { bold: true };
  for (const s of spec.sections) ws.addRow([s.title, s.error ? `Not available: ${s.error}` : s.commentary]);

  for (const s of spec.sections) for (const t of blocksToTables(s.blocks, s.title)) addTable(wb, used, { ...t, name: `${s.title}: ${t.name}` });
  return toBuffer(wb);
}

/** Any table(s) as a workbook, for /api/export. */
export async function tablesXlsx(tables: Table[], meta: { title: string; asOf?: string | null; by: string; sources: { label: string; detail: string }[] }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "SECUREA";
  const used = new Set<string>(["about"]);
  const about = wb.addWorksheet("About");
  about.getColumn(1).width = 22;
  about.getColumn(2).width = 100;
  for (const [k, v] of [["Export", meta.title], ["As of", meta.asOf ?? "n/a"], ["Exported by", meta.by], ["Exported", new Date().toISOString().slice(0, 19).replace("T", " ") + " UTC"]] as [string, string][]) about.addRow([k, v]).getCell(1).font = { bold: true };
  about.addRow([]);
  about.addRow(["Sources"]).font = { bold: true };
  for (const s of meta.sources) about.addRow([s.label, s.detail]);
  for (const t of tables) addTable(wb, used, t);
  return toBuffer(wb);
}
