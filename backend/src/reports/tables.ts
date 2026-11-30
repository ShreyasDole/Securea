// Flattens UI blocks (and a tool's raw rows) into plain tables, for XLSX sheets and CSV.
import type { Block } from "../blocks.js";
import type { Table } from "./types.js";

type Cell = string | number | null;

export function blockToTable(b: Block, fallback: string): Table | null {
  switch (b.type) {
    case "facts":
      return { name: b.title ?? fallback, columns: ["Metric", "Value"], rows: b.items.map((i) => [i.label, i.value]) };
    case "allocation":
      return { name: b.title, columns: ["Name", "Value (INR)", "Weight (% of NAV)"], rows: b.data.map((d) => [d.name, d.value, d.weight]) };
    case "performance":
      return { name: b.title, columns: ["Month", "Portfolio (%)", `${b.benchmark ?? "Benchmark"} (%)`], rows: b.data.map((d) => [d.month, d.portfolio, d.benchmark]) };
    case "holdings":
      return { name: b.title, columns: ["Name", "Class / account", "Value", "Weight (%)", "Gain (%)"], rows: b.rows.map((r) => [r.name, r.cls, r.value, r.weight, r.pnl]) };
    case "concentration":
      return { name: b.title, columns: ["Name", "Weight (%)", "Limit (%)"], rows: b.rows.map((r) => [r.name, r.weight, r.limit]) };
    case "mandate":
      return { name: b.title, columns: ["Account", "Rule", "Limit", "Actual", "Status", "Severity", "Detail"], rows: b.rules.map((r) => [r.account, r.rule, r.limit, r.actual, r.status, r.severity, r.detail]) };
    case "findings":
      return { name: b.title, columns: ["Category", "Key", "Severity", "Summary"], rows: b.items.map((i) => [i.category, i.key, i.severity, i.summary]) };
    case "prices":
      return { name: b.title, columns: ["Date", "Price (adjusted)", "Price (raw)"], rows: b.data.map((d) => [d.date, d.price, d.raw]) };
    case "news":
      return { name: b.title, columns: ["Date", "Kind", "Headline", "Symbol"], rows: b.items.map((i) => [i.date, i.kind, i.headline, i.symbol ?? null]) };
    case "table":
      return { name: b.title, columns: b.columns, rows: b.rows };
    case "investor":
      return {
        name: fallback,
        columns: ["Field", "Value"],
        rows: [["Investor", `${b.name} (${b.code})`], ["Classification", b.kind], ["KYC", b.kyc], ["Risk", b.risk], ["Net worth", b.netWorth], ["Relationship manager", b.rm], ["Goals", b.goals.join("; ") || null], ["Flags", b.flags.join("; ") || null]],
      };
    case "proposal":
      return { name: b.title, columns: ["Change", "From", "To"], rows: b.changes.map((c) => [c.label, c.from, c.to]) };
    default:
      return null;
  }
}

export const blocksToTables = (blocks: Block[], fallback = "Table"): Table[] =>
  blocks.map((b, i) => blockToTable(b, `${fallback} ${i + 1}`)).filter((t): t is Table => !!t && t.rows.length > 0);

/** The tool's own row list, in full (the UI block shows only the first few rows). */
export function dataRowsTable(data: any, name: string): Table | null {
  const key = ["rows", "recent", "findings", "bonds"].find((k) => Array.isArray(data?.[k]) && data[k].length > 0);
  const rows = key ? data[key] : undefined;
  if (!Array.isArray(rows) || rows.length === 0 || typeof rows[0] !== "object" || rows[0] === null) return null;
  const columns = Object.keys(rows[0]).filter((k) => rows.every((r: any) => r[k] == null || typeof r[k] !== "object"));
  return { name, columns, rows: rows.map((r: any) => columns.map((c) => (r[c] ?? null) as Cell)) };
}

const csvCell = (v: Cell) => {
  const s = v == null ? "" : String(v);
  // a leading = + @ (or a non-numeric -) would run as a formula when the file is opened in a spreadsheet
  const safe = /^[=+@]/.test(s) || (/^-/.test(s) && Number.isNaN(Number(s))) ? "'" + s : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCsv(t: Table): string {
  return [t.columns, ...t.rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
