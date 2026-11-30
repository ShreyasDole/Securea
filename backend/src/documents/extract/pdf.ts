// PDF text with positions. Tables in statements wrap, so plain text order is unreliable; rows are rebuilt from
// the vertical position of each text item instead.
import { getDocumentProxy } from "unpdf";

/** Rows of text, top to bottom, page by page. Items on the same baseline are joined left to right. */
export async function pdfRows(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const out: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const items = (content.items as any[])
      .filter((i) => typeof i.str === "string" && i.str.trim())
      .map((i) => ({ s: String(i.str).trim(), x: i.transform[4] as number, y: i.transform[5] as number }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    let row: typeof items = [];
    const flush = () => {
      if (row.length) out.push(row.sort((a, b) => a.x - b.x).map((i) => i.s).join(" "));
      row = [];
    };
    for (const it of items) {
      if (row.length && Math.abs(row[0].y - it.y) > 2) flush();
      row.push(it);
    }
    flush();
  }
  return out;
}
