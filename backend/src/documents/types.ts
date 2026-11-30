// Shapes shared by extraction, matching, comparison and storage of uploaded documents.

export type DocType =
  | "CAS_STATEMENT"
  | "CUSTODIAN_STATEMENT"
  | "KYC_FORM"
  | "FINANCIAL_PROFILE_XLSX"
  // held away (whole wallet): products the client owns at other firms, and their cash flows
  | "HELD_AWAY_CAS"
  | "BANK_STATEMENT"
  | "INSURANCE_POLICY"
  | "FD_RECEIPT"
  | "UNKNOWN";

export const WALLET_DOC_TYPES: DocType[] = ["HELD_AWAY_CAS", "BANK_STATEMENT", "INSURANCE_POLICY", "FD_RECEIPT"];
export const isWalletDoc = (t: DocType) => WALLET_DOC_TYPES.includes(t);

export type ProductCategory = "MUTUAL_FUND" | "BOND" | "NCD" | "SGB" | "FD" | "INSURANCE";
export type CashflowKind = "SALARY" | "BONUS" | "EMI" | "FD_MATURITY" | "DIVIDEND" | "LARGE_CREDIT" | "LARGE_DEBIT";

/** A product held at another firm (or in-house but outside the PMS), as a document describes it. */
export interface WalletProduct {
  category: ProductCategory;
  /** The product's own name: scheme, bond, policy plan, "Fixed deposit". */
  name: string;
  /** Who holds it for the client: AMC, bank, insurer. */
  heldAt: string;
  /** What identifies it at that firm: folio, ISIN (bonds), policy number, FD receipt number. */
  identifier: string;
  isin?: string;
  units?: number;
  valueInr?: number;
  investedInr?: number;
  ratePct?: number;
  startDate?: string;
  maturityDate?: string;
  sumAssuredInr?: number;
  premiumInr?: number;
  /** Policies and FDs: the nominee as printed, or null when the document says there is none. */
  nominee?: string | null;
  details?: Record<string, string | number>;
}

export interface WalletSip {
  folio: string;
  scheme: string;
  amountInr: number;
  frequency: string;
  debitDay: number;
  startDate: string;
  endDate?: string;
  mandateRef?: string;
  mandateExpiry?: string;
  status: string;
}

export interface WalletInstalment {
  folio: string;
  scheme: string;
  dueDate: string;
  amountInr: number;
  status: "SUCCESS" | "BOUNCED" | "PENDING";
  reason?: string;
  units?: number;
}

export interface WalletCashflow {
  date: string;
  kind: CashflowKind;
  direction: "CREDIT" | "DEBIT";
  amountInr: number;
  counterparty: string;
  narration: string;
}

export interface WalletExtraction {
  /** Who issued the document (registrar, bank, insurer). */
  source: string;
  products: WalletProduct[];
  sips: WalletSip[];
  instalments: WalletInstalment[];
  cashflows: WalletCashflow[];
  /** Bank statement lines that were read but are not stored (small or routine). */
  ignoredLines?: number;
}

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
  /** Held-away documents (held-away CAS, bank statement, insurance policy, FD receipt). */
  wallet?: WalletExtraction;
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
  | "NEW"
  /** A held-away record that is really the same holding as one already in the PMS: counted once, not added. */
  | "DUPLICATE";

/** The coarse vocabulary used by the dataset's answer key. */
export type CoarseStatus = "MATCH" | "MISMATCH" | "NEW" | "UNKNOWN_ENTITY" | "DUPLICATE";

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
  s === "MATCH" ? "MATCH" : s === "DUPLICATE" ? "DUPLICATE" : s === "UNKNOWN_ISIN" ? "UNKNOWN_ENTITY" : s === "NEW" || s === "MISSING_IN_TWIN" ? "NEW" : "MISMATCH";
