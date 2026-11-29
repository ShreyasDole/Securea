// Prototype data for the Financial Twin. Amounts are in lakhs (see utils.inr).
import { hni001Holdings, hni002Holdings, type Holding } from "./mock-portfolio";

export const AS_OF = "28 Nov 2026, market close";

export interface Investor {
  id: string;
  name: string;
  code: string;
  kind: string;
  risk: "Conservative" | "Moderate" | "Aggressive";
  horizon: string;
  goals: string[];
  rm: string;
  portfolioId: string;
}

export interface Portfolio {
  id: string;
  name: string;
  investorId: string;
  benchmark: string;
  mandate: string;
  holdings: Holding[];
}

export const investors: Investor[] = [
  {
    id: "inv-1", name: "Rajesh Kumar Mehta", code: "HNI-001", kind: "HNI investor", risk: "Aggressive",
    horizon: "10+ years", goals: ["Retirement corpus ₹12 Cr by 2038", "Children's education"], rm: "Ananya Rao", portfolioId: "pf-a",
  },
  {
    id: "inv-2", name: "Sunita Agarwal", code: "HNI-002", kind: "HNI investor", risk: "Moderate",
    horizon: "5–7 years", goals: ["Capital preservation", "Regular income"], rm: "Vikram Shah", portfolioId: "pf-b",
  },
];

export const portfolios: Portfolio[] = [
  {
    id: "pf-a", name: "Growth Equity Portfolio A", investorId: "inv-1", benchmark: "Nifty 50 TRI",
    mandate: "Max 25% single sector · Min 5% liquidity · Equity 60–85%", holdings: hni001Holdings,
  },
  {
    id: "pf-b", name: "Balanced Income Portfolio B", investorId: "inv-2", benchmark: "CRISIL Hybrid 50+50",
    mandate: "Max 15% single issuer · Equity 30–55% · Min 10% liquidity", holdings: hni002Holdings,
  },
];

export const getInvestor = (id: string) => investors.find((i) => i.id === id) ?? investors[0];
export const getPortfolio = (id: string) => portfolios.find((p) => p.id === id) ?? portfolios[0];
export const portfolioOf = (investorId: string) => portfolios.find((p) => p.investorId === investorId) ?? portfolios[0];

export function totals(p: Portfolio) {
  const invested = p.holdings.reduce((s, h) => s + h.investedAmt, 0);
  const value = p.holdings.reduce((s, h) => s + h.currentValue, 0);
  return { invested, value, pnl: value - invested, pnlPct: ((value - invested) / invested) * 100 };
}

export const ASSET_LABEL: Record<string, string> = {
  equity: "Equity", debt: "Debt", gold: "Gold", liquid: "Liquid", alternate: "Alternates", international: "International",
};

export function allocation(p: Portfolio) {
  const { value } = totals(p);
  const map = new Map<string, number>();
  p.holdings.forEach((h) => map.set(h.assetClass, (map.get(h.assetClass) ?? 0) + h.currentValue));
  return [...map.entries()]
    .map(([k, v]) => ({ name: ASSET_LABEL[k] ?? k, value: v, weight: (v / value) * 100 }))
    .sort((a, b) => b.weight - a.weight);
}

const MONTHS = ["Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov"];
const PF_RET = [0, 1.8, 3.1, 2.2, 4.9, 6.3, 5.8, 8.2, 9.6, 8.9, 10.4, 11.9];
const BM_RET = [0, 1.2, 2.4, 1.1, 3.8, 5.2, 5.5, 6.9, 8.1, 7.4, 8.8, 9.4];

export function performanceSeries() {
  return MONTHS.map((m, i) => ({ month: m, portfolio: PF_RET[i], benchmark: BM_RET[i] }));
}

export function lookThroughSectors() {
  return [
    { name: "Financials", weight: 31.4, limit: 25 },
    { name: "Infrastructure", weight: 22.8, limit: 25 },
    { name: "IT", weight: 9.6, limit: 25 },
    { name: "Consumer", weight: 8.1, limit: 25 },
    { name: "Energy", weight: 6.4, limit: 25 },
    { name: "Others", weight: 21.7, limit: 25 },
  ];
}

// ─── Workbench data ─────────────────────────────────────────────

export const connections = [
  { id: "c1", name: "Wealthspectrum PMS", type: "PMS", status: "healthy", last: "12 min ago", records: "1,284 positions", code: "DI-01" },
  { id: "c2", name: "HDFC Securities Custody", type: "Custodian", status: "healthy", last: "1 h ago", records: "412 accounts", code: "DI-02" },
  { id: "c3", name: "NSE / BSE Market Data", type: "Market data", status: "healthy", last: "2 min ago", records: "5,930 prices", code: "DI-03" },
  { id: "c4", name: "Salesforce CRM", type: "CRM", status: "delayed", last: "6 h ago", records: "318 clients", code: "DI-05" },
  { id: "c5", name: "SharePoint · Statements", type: "Documents", status: "failed", last: "Yesterday", records: "2,104 files", code: "DI-06" },
] as const;

export const dataQuality = [
  { label: "Completeness", value: 94 },
  { label: "Freshness", value: 88 },
  { label: "Source agreement", value: 91 },
  { label: "Mapped fields", value: 97 },
];

export const reconQueue = [
  { id: "r1", item: "HDFC Flexi Cap · units", a: "4,820.0 (PMS)", b: "4,818.6 (Custodian)", diff: "1.4 units", age: "2 d" },
  { id: "r2", item: "SGB 2024 Series III · price", a: "₹7,180 (NSE)", b: "₹7,142 (Vendor)", diff: "₹38", age: "1 d" },
  { id: "r3", item: "Rajesh K. Mehta · PAN", a: "ABCPM1234K (CRM)", b: "ABCPM1234X (KYC doc)", diff: "1 character", age: "5 h" },
];

export const fieldMap = [
  { src: "scheme_nm", dst: "Instrument.name", conf: 99 },
  { src: "isin_cd", dst: "Instrument.isin", conf: 100 },
  { src: "unit_bal", dst: "Holding.units", conf: 98 },
  { src: "nav_dt", dst: "Price.asOf", conf: 92 },
  { src: "folio", dst: "Account.folioNo", conf: 88 },
];

export const activity = [
  { id: "a1", when: "Today, 09:41", who: "Ananya Rao", what: "Approved extracted data from CAMS statement", kind: "Approval", ref: "Rajesh K. Mehta" },
  { id: "a2", when: "Today, 09:12", who: "SECUREA", what: "Detected conflicting price for SGB 2024 Series III", kind: "Exception", ref: "Instrument Twin" },
  { id: "a3", when: "Today, 08:55", who: "System", what: "Scheduled sync completed · Wealthspectrum PMS", kind: "Sync", ref: "1,284 positions" },
  { id: "a4", when: "Yesterday, 17:20", who: "Vikram Shah", what: "Asked: “Which sectors drive performance?”", kind: "Conversation", ref: "Balanced Income Portfolio B" },
  { id: "a5", when: "Yesterday, 16:03", who: "Ananya Rao", what: "Rejected rebalance proposal (equity +6%)", kind: "Approval", ref: "Growth Equity Portfolio A" },
  { id: "a6", when: "Yesterday, 11:30", who: "SECUREA", what: "SharePoint sync failed: token expired", kind: "Exception", ref: "SharePoint · Statements" },
  { id: "a7", when: "2 days ago", who: "System", what: "Twin snapshot saved for 14 portfolios", kind: "Snapshot", ref: "All portfolios" },
];

export const history = [
  { id: "h1", title: "Analyse my portfolio", when: "Today", investor: "Rajesh K. Mehta" },
  { id: "h2", title: "Why did my returns decline?", when: "Today", investor: "Rajesh K. Mehta" },
  { id: "h3", title: "Banking concentration check", when: "Yesterday", investor: "Sunita Agarwal" },
  { id: "h4", title: "CAMS statement upload", when: "Yesterday", investor: "Rajesh K. Mehta" },
  { id: "h5", title: "Q3 portfolio review report", when: "Last week", investor: "Sunita Agarwal" },
];

export const graphNodes = [
  { id: "inv", label: "Rajesh K. Mehta", kind: "Investor", x: 50, y: 12 },
  { id: "acc1", label: "Folio HFC-4820001", kind: "Account", x: 16, y: 40 },
  { id: "acc2", label: "Demat HDFC-77120", kind: "Account", x: 84, y: 40 },
  { id: "pf", label: "Growth Equity A", kind: "Portfolio", x: 50, y: 48 },
  { id: "i1", label: "HDFC Flexi Cap", kind: "Instrument", x: 16, y: 82 },
  { id: "i2", label: "SBI Infra Fund", kind: "Instrument", x: 40, y: 88 },
  { id: "i3", label: "SGB 2024 III", kind: "Instrument", x: 64, y: 88 },
  { id: "co", label: "HDFC Bank Ltd", kind: "Issuer", x: 88, y: 78 },
] as const;

export const graphEdges: [string, string][] = [
  ["inv", "acc1"], ["inv", "acc2"], ["inv", "pf"], ["acc1", "pf"], ["acc2", "pf"],
  ["pf", "i1"], ["pf", "i2"], ["pf", "i3"], ["i1", "co"], ["i2", "co"],
];
