// Renders a stored report spec to PDF with pdfkit. Charts are drawn as vector bars and lines from the block data.
// Every page footer carries the as-of date and the sources, so a printed page is never separated from them.
import PDFDocument from "pdfkit";
import type { Block } from "../blocks.js";
import { blockToTable } from "./tables.js";
import type { ReportSpec } from "./types.js";

const M = 48;
const INK = "#1d2433";
const MUTED = "#667085";
const ACCENT = "#2f5bea";
const GRID = "#d8dde6";
const WARN = "#c2410c";

// The built-in PDF fonts are Latin-1 only: map the few symbols the app uses and replace anything else.
const MAP: Record<string, string> = { "₹": "Rs ", "−": "-", "→": "to", "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "≥": ">=", "≤": "<=", "…": "...", "•": "-" };
export const pdfText = (s: unknown): string =>
  String(s ?? "")
    .replace(/[₹−→–—‘’“”≥≤…•]/g, (c) => MAP[c])
    .replace(/[^\x09\x0a\x20-\x7e\xa0-\xff]/g, "?");

export interface RenderedPdf {
  buffer: Buffer;
  pages: number;
}

export function renderPdf(spec: ReportSpec): Promise<RenderedPdf> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margins: { top: M, left: M, right: M, bottom: M + 26 }, bufferPages: true, info: { Title: pdfText(spec.title), Author: "SECUREA", Subject: pdfText(`${spec.type} as of ${spec.asOf ?? "n/a"}`) } });
    const chunks: Buffer[] = [];
    let pageCount = 0;
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("error", reject);
    doc.on("end", () => resolve({ buffer: Buffer.concat(chunks), pages: pageCount }));

    const W = doc.page.width - 2 * M;
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    const need = (h: number) => {
      if (doc.y + h > bottom()) doc.addPage();
    };
    const text = (s: string, o: { size?: number; color?: string; bold?: boolean; gap?: number; width?: number; x?: number } = {}) => {
      doc.font(o.bold ? "Helvetica-Bold" : "Helvetica").fontSize(o.size ?? 10).fillColor(o.color ?? INK);
      doc.text(pdfText(s), o.x ?? M, doc.y, { width: o.width ?? W });
      if (o.gap) doc.moveDown(o.gap);
    };

    // ── title ──
    text(spec.title, { size: 20, bold: true, gap: 0.2 });
    text(`${spec.type.replace(/_/g, " ").toLowerCase()} · ${spec.scopeLabel}`, { size: 10, color: MUTED });
    text(`As of ${spec.asOf ?? "n/a"}${spec.period ? ` · period ${spec.period}` : ""} · generated ${spec.generatedAt.slice(0, 10)} for ${spec.generatedBy.name} (${spec.generatedBy.role})`, { size: 9, color: MUTED, gap: 0.8 });
    doc.moveTo(M, doc.y).lineTo(M + W, doc.y).strokeColor(GRID).lineWidth(1).stroke();
    doc.moveDown(0.8);

    // ── sections ──
    for (const s of spec.sections) {
      need(60);
      text(s.title, { size: 13, bold: true, gap: 0.3 });
      if (s.error) {
        text(`Not available: ${s.error}`, { size: 9.5, color: WARN, gap: 0.8 });
        continue;
      }
      if (s.commentary) text(s.commentary, { size: 10, gap: 0.5 });
      for (const b of s.blocks) drawBlock(b, s.title);
      doc.moveDown(0.6);
    }

    // ── method and sources ──
    need(80);
    text("Method and sources", { size: 13, bold: true, gap: 0.3 });
    for (const n of spec.methodNotes) text(`- ${n}`, { size: 9, color: MUTED });
    for (const x of spec.sources) text(`- ${x.label}: ${x.detail}`, { size: 9, color: MUTED });

    // ── footers ──
    const range = doc.bufferedPageRange();
    pageCount = range.count;
    const srcLine = spec.sources.map((x) => x.label).join("; ");
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      // the footer sits inside the bottom margin; zero it so pdfkit does not open a new page for the text
      doc.page.margins.bottom = 0;
      const y = doc.page.height - M - 14;
      doc.moveTo(M, y - 4).lineTo(M + W, y - 4).strokeColor(GRID).lineWidth(0.5).stroke();
      doc.font("Helvetica").fontSize(7.5).fillColor(MUTED);
      doc.text(pdfText(`As of ${spec.asOf ?? "n/a"} · Sources: ${srcLine}`), M, y, { width: W - 70, height: 22, ellipsis: true, lineBreak: true });
      doc.text(`Page ${i + 1} of ${range.count}`, M + W - 70, y, { width: 70, align: "right", lineBreak: false });
    }
    doc.end();

    function drawBlock(b: Block, section: string) {
      switch (b.type) {
        case "facts":
          return facts(b.title, b.items.map((i) => [i.label, i.value] as [string, string]));
        case "allocation":
          return bars(b.title, b.data.map((d) => ({ label: d.name, value: d.weight })), b.note);
        case "concentration":
          return bars(b.title, b.rows.map((r) => ({ label: r.name, value: r.weight, limit: r.limit })), b.note);
        case "performance":
          return lineChart(b.title, b.data, b.benchmark, b.method);
        default: {
          const t = blockToTable(b, section);
          if (t) table(t.name, t.columns, t.rows, "note" in b ? (b as any).note : undefined);
        }
      }
    }

    function facts(title: string | undefined, items: [string, string][]) {
      if (title) {
        need(40);
        text(title, { size: 10, bold: true, color: MUTED, gap: 0.2 });
      }
      for (const [k, v] of items) {
        need(16);
        const y = doc.y;
        doc.font("Helvetica").fontSize(9.5).fillColor(MUTED).text(pdfText(k), M, y, { width: W * 0.45 });
        const h1 = doc.y - y;
        doc.font("Helvetica-Bold").fontSize(9.5).fillColor(INK).text(pdfText(v), M + W * 0.47, y, { width: W * 0.53 });
        doc.y = Math.max(doc.y, y + h1) + 2;
      }
      doc.moveDown(0.3);
    }

    function bars(title: string, rows: { label: string; value: number; limit?: number }[], note?: string) {
      need(40);
      text(title, { size: 10, bold: true, color: MUTED, gap: 0.2 });
      const max = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.value), r.limit ?? 0]));
      const labelW = 150;
      const barW = W - labelW - 70;
      for (const r of rows) {
        need(16);
        const y = doc.y;
        doc.font("Helvetica").fontSize(9).fillColor(INK).text(pdfText(r.label), M, y, { width: labelW - 6, height: 12, ellipsis: true, lineBreak: false });
        const w = Math.max(1, (Math.abs(r.value) / max) * barW);
        const over = r.limit != null && r.value > r.limit;
        doc.rect(M + labelW, y + 1, w, 8).fillColor(over ? WARN : ACCENT).fill();
        if (r.limit != null) doc.moveTo(M + labelW + (r.limit / max) * barW, y - 1).lineTo(M + labelW + (r.limit / max) * barW, y + 11).strokeColor(INK).lineWidth(1).stroke();
        doc.font("Helvetica").fontSize(9).fillColor(INK).text(pdfText(`${r.value.toFixed(1)}%${r.limit != null ? ` / ${r.limit}%` : ""}`), M + labelW + barW + 6, y, { width: 64, lineBreak: false });
        doc.y = y + 14;
      }
      if (note) text(note, { size: 8.5, color: MUTED });
      doc.moveDown(0.3);
    }

    function lineChart(title: string, data: { month: string; portfolio: number; benchmark: number | null }[], benchmark: string | null, method: string) {
      const h = 130;
      need(h + 60);
      text(title, { size: 10, bold: true, color: MUTED, gap: 0.2 });
      if (data.length < 2) {
        text("Not enough history to chart.", { size: 9, color: MUTED });
        return;
      }
      const x0 = M + 36;
      const y0 = doc.y + 4;
      const cw = W - 40;
      const vals = data.flatMap((d) => [d.portfolio, ...(d.benchmark == null ? [] : [d.benchmark])]);
      const lo = Math.min(0, ...vals);
      const hi = Math.max(0, ...vals);
      const span = hi - lo || 1;
      const X = (i: number) => x0 + (i / (data.length - 1)) * cw;
      const Y = (v: number) => y0 + h - ((v - lo) / span) * h;
      for (const v of [lo, (lo + hi) / 2, hi]) {
        doc.moveTo(x0, Y(v)).lineTo(x0 + cw, Y(v)).strokeColor(GRID).lineWidth(0.5).stroke();
        doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(`${v.toFixed(1)}%`, M, Y(v) - 4, { width: 32, align: "right", lineBreak: false });
      }
      const line = (key: "portfolio" | "benchmark", color: string) => {
        let started = false;
        data.forEach((d, i) => {
          const v = d[key];
          if (v == null) return;
          if (!started) doc.moveTo(X(i), Y(v));
          else doc.lineTo(X(i), Y(v));
          started = true;
        });
        if (started) doc.strokeColor(color).lineWidth(1.5).stroke();
      };
      if (data.some((d) => d.benchmark != null)) line("benchmark", "#98a2b3");
      line("portfolio", ACCENT);
      doc.font("Helvetica").fontSize(7.5).fillColor(MUTED);
      doc.text(pdfText(data[0].month), x0, y0 + h + 4, { width: 80, lineBreak: false });
      doc.text(pdfText(data[data.length - 1].month), x0 + cw - 80, y0 + h + 4, { width: 80, align: "right", lineBreak: false });
      doc.y = y0 + h + 18;
      text(`Blue: portfolio${benchmark ? `. Grey: ${benchmark}` : ""}. Cumulative return, %. ${method}`, { size: 8.5, color: MUTED });
      doc.moveDown(0.3);
    }

    function table(title: string, columns: string[], rows: (string | number | null)[][], note?: string) {
      need(50);
      text(title, { size: 10, bold: true, color: MUTED, gap: 0.2 });
      const cw = W / columns.length;
      const head = () => {
        const y = doc.y;
        doc.rect(M, y - 1, W, 15).fillColor("#eef1f6").fill();
        columns.forEach((c, i) => doc.font("Helvetica-Bold").fontSize(8.5).fillColor(INK).text(pdfText(c), M + i * cw + 3, y + 2, { width: cw - 6, height: 11, ellipsis: true, lineBreak: false }));
        doc.y = y + 16;
      };
      head();
      for (const r of rows.slice(0, 40)) {
        if (doc.y + 14 > bottom()) {
          doc.addPage();
          head();
        }
        const y = doc.y;
        r.forEach((c, i) => doc.font("Helvetica").fontSize(8.5).fillColor(INK).text(pdfText(c ?? ""), M + i * cw + 3, y, { width: cw - 6, height: 11, ellipsis: true, lineBreak: false }));
        doc.moveTo(M, y + 12).lineTo(M + W, y + 12).strokeColor(GRID).lineWidth(0.3).stroke();
        doc.y = y + 14;
      }
      if (rows.length > 40) text(`${rows.length - 40} more rows are in the XLSX export.`, { size: 8.5, color: MUTED });
      if (note) text(note, { size: 8.5, color: MUTED });
      doc.moveDown(0.3);
    }
  });
}
