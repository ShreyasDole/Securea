// Types for /api/clients/:id/wallet-view, /sips-view and /cashflows. Mirrors backend/src/wallet/view.ts.
export type Category = "MUTUAL_FUND" | "BOND" | "NCD" | "SGB" | "FD" | "INSURANCE";
export interface WalletSource { kind: "DOCUMENT" | "DECLARED" | "UPLOAD" | "OTHER"; label: string; docId: string | null; fileName: string | null }
export interface WalletItem {
  productId: string; category: Category; name: string; heldAt: string; identifier: string; isin: string | null; units: number | null; valueInr: number | null;
  valueBasis: string; interestRatePct: number | null; maturityDate: string | null; daysToMaturity: number | null; sumAssuredInr: number | null; premiumInr: number | null;
  nominee: string | null; status: string; source: WalletSource; asOf: string | null; ageDays: number | null; stale: boolean; staleAfterDays: number;
}
export interface WalletView {
  investorId: string; name: string; asOf: string;
  inHouse: { navInr: number; accounts: string[] };
  heldAway: { totalInr: number; categories: { category: Category; label: string; totalInr: number; count: number; items: WalletItem[] }[] };
  protection: { items: WalletItem[]; totalCoverInr: number; annualPremiumInr: number; withoutNominee: number };
  duplicates: (WalletItem & { inAccount: string })[];
  conflicts: { kind: string; detail: string; ref: string }[];
  totals: { walletInr: number; inHouseSharePct: number | null };
  freshness: { staleCount: number; oldestAsOf: string | null; thresholds: Record<string, number> };
  method: string;
}
export interface SipView {
  sipId: string; scheme: string; folio: string; amountInr: number; frequency: string; debitDay: number; startDate: string; endDate: string | null; status: string;
  mandate: { ref: string | null; expiry: string | null; daysLeft: number | null }; nextDebit: string | null; daysToEnd: number | null;
  instalments: { dueDate: string; amountInr: number; status: string; reason: string | null; units: number | null }[];
  stats: { total: number; successes: number; bounces12: number; streak: number; lastBounce: string | null; sinceStartMonths: number };
  attention: string[]; source: WalletSource; asOf: string | null; ageDays: number | null; stale: boolean;
}
export interface SipsResponse { investorId: string; asOf: string; sips: SipView[]; method: string }
