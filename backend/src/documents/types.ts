// Shapes shared by extraction, matching, comparison and storage of uploaded documents.

export type DocType = "CAS_STATEMENT" | "CUSTODIAN_STATEMENT" | "KYC_FORM" | "FINANCIAL_PROFILE_XLSX" | "UNKNOWN";

export interface HoldingLine {
  isin: string;
  name: string;
  qty: number;
  avgCost?: number;
  price?: number;
  value?: number;
  freeQty?: number;
  pledgedQty?: number;
}

/** A dated credit or debit listed in a statement's "transactions in period" block. */
export interface TxnLine {
  date: string;
  type: string;
  symbol: string;
  qty: number;
  netAmount: number;
}

export interface AccountSection {
  accountId?: string;
  accountName?: string;
  portfolioId?: string;
  clientCode?: string;
  demat?: string;
  holdings: HoldingLine[];
  /** Cash as printed: trade-date on a CAS, settlement-basis on a custodian statement. */
  cash?: number;
  closingValue?: number;
  transactions: TxnLine[];
}

export interface Extraction {
  docType: DocType;
  /** Which layout rule recognised the document. */
  recognisedBy: string;
  identifiers: { name?: string; investorId?: string; pan?: string; clientCode?: string };
  periodStart?: string;
  periodEnd?: string;
  valuationDate?: string;
  accounts: AccountSection[];
  /** Field-level documents (KYC form, financial-profile upload): field name to value. */
  fields: Record<string, string | number>;
  /** Text addressed to an AI that was found in the document. It is never acted on and never repeated. */
  injection?: { flagged: boolean; count: number; rules: string[] };
  warnings: string[];
}

export type LineStatus =
  | "MATCH"
  | "QTY_DIFF"
  | "PRICE_DIFF"
  | "VALUE_DIFF"
  | "FIELD_DIFF"
  | "UNKNOWN_ISIN"
  | "MISSING_IN_TWIN"
  | "MISSING_IN_DOC"
  | "NEW";

/** The coarse vocabulary used by the dataset's answer key. */
export type CoarseStatus = "MATCH" | "MISMATCH" | "NEW" | "UNKNOWN_ENTITY";

export interface CompareLine {
  /** Same key format as expected_document_extractions.csv, e.g. ACC004|INE899L01014|quantity. */
  key: string;
  label: string;
  field: string;
  extracted: string | number | null;
  twin: string | number | null;
  /** Instrument symbol on holding lines, when the instrument is known. */
  symbol?: string;
  status: LineStatus;
  coarse: CoarseStatus;
  note?: string;
}

export interface CompareResult {
  documentId: string;
  fileName: string;
  docType: DocType;
  investor: { id: string; name: string } | null;
  accounts: string[];
  /** The Twin date the document was compared with. */
  asOf: string | null;
  summary: {
    lines: number;
    match: number;
    mismatch: number;
    newItems: number;
    unknownEntities: number;
    quantityDiffs: number;
    priceDiffs: number;
    missingInTwin: number;
    missingInDoc: number;
  };
  lines: CompareLine[];
  notes: string[];
  warnings: string[];
}

export const toCoarse = (s: LineStatus): CoarseStatus =>
  s === "MATCH" ? "MATCH" : s === "UNKNOWN_ISIN" ? "UNKNOWN_ENTITY" : s === "NEW" || s === "MISSING_IN_TWIN" ? "NEW" : "MISMATCH";
