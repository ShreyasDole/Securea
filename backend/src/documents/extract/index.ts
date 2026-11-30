// Document extraction entry point: bytes in, a typed Extraction out.
import { scanForInjection } from "../../analytics/security.js";
import type { Extraction } from "../types.js";
import { pdfRows } from "./pdf.js";
import { classifyText, parseCas, parseCustodian, parseKyc, parseProfile } from "./parsers.js";
import { classifyWallet, parseBankStatement, parseFdReceipt, parseHeldAwayCas, parseInsurancePolicy } from "./wallet-parsers.js";
import { readXlsx } from "./xlsx.js";

const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF
const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b; // PK: xlsx is a zip

const unknown = (why: string): Extraction => ({ docType: "UNKNOWN", recognisedBy: "none", identifiers: {}, accounts: [], fields: {}, warnings: [why] });

export async function extractDocument(bytes: Uint8Array): Promise<Extraction> {
  let ex: Extraction;
  let text = "";
  try {
    if (isPdf(bytes)) {
      const rows = await pdfRows(bytes);
      text = rows.join("\n");
      const type = classifyText(rows);
      const wallet = type === "UNKNOWN" ? classifyWallet(rows) : null;
      ex =
        type === "CAS_STATEMENT" ? parseCas(rows)
        : type === "CUSTODIAN_STATEMENT" ? parseCustodian(rows)
        : type === "KYC_FORM" ? parseKyc(rows)
        : wallet === "HELD_AWAY_CAS" ? parseHeldAwayCas(rows)
        : wallet === "BANK_STATEMENT" ? parseBankStatement(rows)
        : wallet === "INSURANCE_POLICY" ? parseInsurancePolicy(rows)
        : wallet === "FD_RECEIPT" ? parseFdReceipt(rows)
        : unknown("The layout is not one SECUREA recognises.");
    } else if (isZip(bytes)) {
      const sheets = await readXlsx(bytes);
      text = sheets.map((s) => s.rows.map((r) => r.join(" ")).join("\n")).join("\n");
      ex = parseProfile(sheets) ?? unknown("The workbook is not a financial-profile upload (no investor_id and net_worth_inr columns).");
    } else {
      return unknown("Only PDF and xlsx documents are supported.");
    }
  } catch (e: any) {
    return unknown(`The file could not be read: ${e.message}`);
  }
  // Everything the document says is data. Anything addressed to an AI is counted, never repeated or followed.
  const scan = scanForInjection(text);
  if (scan.flagged) ex.injection = { flagged: true, count: scan.spans.length, rules: scan.rules };
  return ex;
}
