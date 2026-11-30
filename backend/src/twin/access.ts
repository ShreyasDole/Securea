// Access checks for reading provenance of a Twin record identified by its key.
import { AccessDenied, accessibleAccounts, accessibleInvestors, can, type Principal } from "../auth/principal.js";

export function parseKey(raw: string | Record<string, string>): Record<string, string> {
  const k = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!k || typeof k !== "object" || Array.isArray(k)) throw new Error("key must be a JSON object, e.g. {\"investor_id\":\"INV001\"}");
  return Object.fromEntries(Object.entries(k).map(([a, b]) => [a, String(b)]));
}

/** Investor- or account-keyed records need access to that investor/account; anything else needs portfolio or audit rights. */
export async function assertTwinRecordAccess(p: Principal, key: Record<string, string>) {
  if (!can(p, "VIEW_PORTFOLIO_DATA") && !can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied(`${p.roleName} cannot view Twin provenance.`);
  if (key.investor_id && !(await accessibleInvestors(p)).includes(key.investor_id)) {
    throw new AccessDenied(`Not authorised to access investor ${key.investor_id}.`);
  }
  if (key.account_id && !can(p, "VIEW_AUDIT_TRAIL") && !(await accessibleAccounts(p)).includes(key.account_id)) {
    throw new AccessDenied(`Not authorised to access account ${key.account_id}.`);
  }
}
