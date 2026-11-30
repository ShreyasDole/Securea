// Spreadsheet uploads. Every sheet is read as rows of text; the parser decides what they mean.
import ExcelJS from "exceljs";

export interface Sheet {
  name: string;
  rows: (string | number | null)[][];
}

export async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as any);
  return wb.worksheets.map((ws) => {
    const rows: Sheet["rows"] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: Sheet["rows"][number] = [];
      row.eachCell({ includeEmpty: true }, (c, i) => {
        const v: any = c.value;
        cells[i - 1] = v == null ? null : typeof v === "object" ? String(v.text ?? v.result ?? "") : (v as string | number);
      });
      rows.push(cells);
    });
    return { name: ws.name, rows };
  });
}
