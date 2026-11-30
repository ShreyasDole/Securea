// Who is asking, and what they may see. Enforced in code, before any data reaches the model.
import { q } from "../db/client.js";

export interface Grant {
  scope_type: string;
  scope_id: string;
  access_level: string;
  pii_visible: string;
}

export interface Principal {
  userId: string;
  name: string;
  role: string;
  roleName: string;
  caps: Set<string>;
  grants: Grant[];
  pii: boolean;
}

export class AccessDenied extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccessDenied";
  }
}

export async function loadPrincipal(userId: string): Promise<Principal> {
  const [u] = await q<{ user_id: string; full_name: string; role_id: string; status: string }>(
    "SELECT user_id, full_name, role_id, status FROM users WHERE user_id = $1",
    [userId],
  );
  if (!u || u.status !== "ACTIVE") throw new AccessDenied(`Unknown or inactive user ${userId}`);
  const [r] = await q<{ role_name: string }>("SELECT role_name FROM roles WHERE role_id = $1", [u.role_id]);
  const caps = await q<{ capability: string }>(
    "SELECT capability FROM role_capabilities WHERE role_id = $1 AND allowed = 'Y'",
    [u.role_id],
  );
  const grants = await q<Grant>(
    "SELECT scope_type, scope_id, access_level, pii_visible FROM user_permissions WHERE user_id = $1",
    [userId],
  );
  // An RM also sees every investor they are the assigned RM of (the behaviour/retail book is not in user_permissions).
  if (u.role_id === "ROLE_RM") {
    const have = new Set(grants.filter((g) => g.scope_type === "INVESTOR").map((g) => g.scope_id));
    const pii = grants.some((g) => g.pii_visible === "Y") ? "Y" : "N";
    const owned = await q<{ investor_id: string }>("SELECT investor_id FROM investor_master WHERE rm_user_id = $1", [userId]);
    for (const o of owned) if (!have.has(o.investor_id)) grants.push({ scope_type: "INVESTOR", scope_id: o.investor_id, access_level: "READ", pii_visible: pii } as Grant);
  }
  const capSet = new Set(caps.map((c) => c.capability));
  return {
    userId: u.user_id,
    name: u.full_name,
    role: u.role_id,
    roleName: r?.role_name ?? u.role_id,
    caps: capSet,
    grants,
    pii: capSet.has("VIEW_INVESTOR_PII") && grants.some((g) => g.pii_visible === "Y"),
  };
}

export function can(p: Principal, capability: string): boolean {
  return p.caps.has(capability);
}

export function requireCap(p: Principal, capability: string) {
  if (!can(p, capability)) throw new AccessDenied(`${p.roleName} does not have the ${capability} capability.`);
}

/** All PMS accounts this principal may read. */
export async function accessibleAccounts(p: Principal): Promise<string[]> {
  if (!can(p, "VIEW_PORTFOLIO_DATA")) return [];
  const broad = p.grants.some((g) => ["ALL", "ALL_PORTFOLIOS", "ALL_DATA_OPERATIONS"].includes(g.scope_type));
  if (broad) {
    const rows = await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE account_type = 'PMS_DISCRETIONARY' ORDER BY 1");
    return rows.map((r) => r.account_id);
  }
  const portfolios = p.grants.filter((g) => g.scope_type === "PORTFOLIO").map((g) => g.scope_id);
  const investors = p.grants.filter((g) => g.scope_type === "INVESTOR").map((g) => g.scope_id);
  const rows = await q<{ account_id: string }>(
    `SELECT DISTINCT a.account_id FROM account_master a
     LEFT JOIN account_holders h ON h.account_id = a.account_id
     WHERE a.account_type = 'PMS_DISCRETIONARY'
       AND (a.portfolio_id = ANY($1::text[]) OR a.investor_id = ANY($2::text[]) OR h.investor_id = ANY($2::text[]))
     ORDER BY 1`,
    [portfolios, investors],
  );
  return rows.map((r) => r.account_id);
}

export async function accessibleInvestors(p: Principal): Promise<string[]> {
  const accounts = await accessibleAccounts(p);
  const direct = p.grants.filter((g) => g.scope_type === "INVESTOR").map((g) => g.scope_id);
  const broad = p.grants.some((g) => ["ALL", "ALL_PORTFOLIOS", "ALL_DATA_OPERATIONS"].includes(g.scope_type));
  if (broad) return (await q<{ investor_id: string }>("SELECT investor_id FROM investor_master ORDER BY 1")).map((r) => r.investor_id);
  const viaAcc = await q<{ investor_id: string }>(
    "SELECT DISTINCT investor_id FROM account_master WHERE account_id = ANY($1::text[])",
    [accounts],
  );
  return [...new Set([...direct, ...viaAcc.map((r) => r.investor_id)])].sort();
}

export async function assertInvestor(p: Principal, investorId: string) {
  const ok = await accessibleInvestors(p);
  if (!ok.includes(investorId)) {
    throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${investorId}.`);
  }
}

const PII_FIELDS = ["pan", "email", "mobile", "date_of_birth_or_incorporation", "address_pincode", "bank_account_masked", "dp_id", "demat_client_id", "custodian_client_code"];

/** Masks personal fields for roles without PII access (e.g. analysts). */
export function maskPii<T extends Record<string, any>>(p: Principal, row: T): T {
  if (p.pii) return row;
  const out: Record<string, any> = { ...row };
  for (const f of PII_FIELDS) if (f in out && out[f] != null) out[f] = "•••• (restricted)";
  return out as T;
}
