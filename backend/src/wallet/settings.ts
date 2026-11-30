// Whole-wallet settings: how old a held-away value may be before it is called stale (DI-26), and the size of a "large" bank movement.
// Every number can be changed without a code change: WALLET_STALE_DAYS is JSON such as {"MUTUAL_FUND":30,"FD":60}.
import type { ProductCategory } from "../documents/types.js";

const DEFAULT_STALE_DAYS: Record<ProductCategory | "SIP", number> = {
  MUTUAL_FUND: 35, // a CAS is monthly
  SIP: 35,
  BOND: 120,
  NCD: 120,
  SGB: 120,
  FD: 90,
  INSURANCE: 400, // renewed once a year
};

export function staleAfterDays(): Record<ProductCategory | "SIP", number> {
  try {
    const o = process.env.WALLET_STALE_DAYS ? JSON.parse(process.env.WALLET_STALE_DAYS) : {};
    const out = { ...DEFAULT_STALE_DAYS };
    for (const [k, v] of Object.entries(o)) if (k in out && Number.isFinite(Number(v)) && Number(v) > 0) (out as any)[k] = Number(v);
    return out;
  } catch {
    return { ...DEFAULT_STALE_DAYS };
  }
}

/** A credit or debit of at least this much, that is not salary, EMI, dividend or an FD maturity, is kept as a large movement. */
export const largeMovementInr = () => {
  const n = Number(process.env.WALLET_LARGE_MOVEMENT_INR);
  return Number.isFinite(n) && n > 0 ? n : 500_000;
};
