// Access checks for reading provenance of a Twin record identified by its key.
import { AccessDenied, accessibleAccounts, accessibleInvestors, can, type Principal } from "../auth/principal.js";

const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });

export function parseKey(raw: string | Record<string, string>): Record<string, string> {
  let k: any;
  try {
    k = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    throw bad("key must be valid JSON");
  }
  if (!k || typeof k !== "object" || Array.isArray(k)) throw bad("key must be a JSON object, e.g. {\"investor_id\":\"INV001\"}");
  return Object.fromEntries(Object.entries(k).map(([a, b]) => [a, String(b)]));
}

/** Investor- or account-keyed records need access to that investor/account; anything else needs portfolio or audit rights. */
export async function assertTwinRecordAccess(p: Principal, key: Record<string, string>) {
  if (!can(p, "VIEW_PORTFOLIO_DATA") && !can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied(`${p.roleName} cannot view Twin provenance.`);
  if (!can(p, "VIEW_AUDIT_TRAIL") && !(key.investor_id || key.account_id)) throw bad("key must include a non-empty investor_id or account_id");
  if (key.investor_id && !(await accessibleInvestors(p)).includes(key.investor_id)) {
    throw new AccessDenied(`Not authorised to access investor ${key.investor_id}.`);
  }
  if (key.account_id && !can(p, "VIEW_AUDIT_TRAIL") && !(await accessibleAccounts(p)).includes(key.account_id)) {
    throw new AccessDenied(`Not authorised to access account ${key.account_id}.`);
  }
}

const PII_COLUMNS = new Set(["pan", "mobile", "email", "date_of_birth_or_incorporation", "bank_account_masked", "dp_id", "demat_client_id", "custodian_client_code", "address_pincode"]);
const MASK = "[hidden]";

async function scoper(p: Principal) {
  const audit = can(p, "VIEW_AUDIT_TRAIL");
  const inv = new Set(await accessibleInvestors(p));
  const acc = new Set(await accessibleAccounts(p));
  const inScope = (k: Record<string, string> | null) => audit || (!!k && ((!!k.investor_id && inv.has(k.investor_id)) || (!!k.account_id && acc.has(k.account_id))));
  return { inScope, hide: (field: string | null) => !p.pii && !!field && PII_COLUMNS.has(field) };
}

/** Drops lineage rows outside the caller's scope and masks PII values. */
export async function scopeLineage<T extends { key: Record<string, string>; field: string; value: unknown }>(p: Principal, rows: T[]): Promise<T[]> {
  const s = await scoper(p);
  return rows.filter((r) => s.inScope(r.key)).map((r) => (s.hide(r.field) ? { ...r, value: MASK } : r));
}

/** History entries come back already key-filtered per change; this masks PII old/new values. */
export async function maskHistory<T extends { changes: { field: string | null; oldValue: unknown; newValue: unknown }[] }>(p: Principal, entries: T[]): Promise<T[]> {
  const s = await scoper(p);
  return entries.map((e) => ({ ...e, changes: e.changes.map((c) => (s.hide(c.field) ? { ...c, oldValue: MASK, newValue: MASK } : c)) }));
}
