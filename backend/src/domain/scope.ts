import { q } from "../db/client.js";
import { AccessDenied, accessibleAccounts, accessibleInvestors, assertInvestor, type Principal } from "../auth/principal.js";

export type ScopeKind = "investor" | "account" | "portfolio" | "all";
export interface Scope {
  kind: ScopeKind;
  id?: string;
}

export interface ResolvedScope {
  label: string;
  kind: ScopeKind;
  id?: string;
  accountIds: string[];
  portfolioIds: string[];
  investorIds: string[];
}

export async function latestDate(): Promise<string> {
  const [r] = await q<{ d: string }>("SELECT MAX(as_of_date) AS d FROM holdings_pms");
  return r.d;
}

export async function monthEnds(): Promise<string[]> {
  return (await q<{ d: string }>("SELECT DISTINCT as_of_date AS d FROM holdings_pms ORDER BY 1")).map((r) => r.d);
}

/** Turns "investor INV001" / "portfolio PF02" / "account ACC010" into the accounts the principal may actually see. */
export async function resolveScope(p: Principal, s: Scope): Promise<ResolvedScope> {
  const allowed = await accessibleAccounts(p);
  let ids: string[] = [];
  let label = "";

  if (s.kind === "all") {
    ids = allowed;
    label = "All accessible accounts";
  } else if (s.kind === "investor") {
    await assertInvestor(p, s.id!);
    const rows = await q<{ account_id: string; name: string }>(
      `SELECT DISTINCT a.account_id, i.investor_name AS name FROM account_master a
       JOIN investor_master i ON i.investor_id = $1
       LEFT JOIN account_holders h ON h.account_id = a.account_id
       WHERE a.account_type = 'PMS_DISCRETIONARY' AND (a.investor_id = $1 OR h.investor_id = $1)`,
      [s.id],
    );
    ids = rows.map((r) => r.account_id).filter((a) => allowed.includes(a));
    const [inv] = await q<{ investor_name: string }>("SELECT investor_name FROM investor_master WHERE investor_id = $1", [s.id]);
    label = inv?.investor_name ?? s.id!;
  } else if (s.kind === "portfolio") {
    const [pf] = await q<{ portfolio_name: string }>("SELECT portfolio_name FROM portfolio_master WHERE portfolio_id = $1", [s.id]);
    if (!pf) throw new Error(`No portfolio ${s.id}`);
    const rows = await q<{ account_id: string }>(
      "SELECT account_id FROM account_master WHERE portfolio_id = $1 AND account_type = 'PMS_DISCRETIONARY'",
      [s.id],
    );
    ids = rows.map((r) => r.account_id).filter((a) => allowed.includes(a));
    if (ids.length === 0) throw new AccessDenied(`${p.name} (${p.roleName}) has no access to portfolio ${s.id}.`);
    label = `${pf.portfolio_name} (${s.id})`;
  } else {
    const [a] = await q<{ account_id: string; account_name: string }>(
      "SELECT account_id, account_name FROM account_master WHERE account_id = $1",
      [s.id],
    );
    if (!a) throw new Error(`No account ${s.id}`);
    if (!allowed.includes(s.id!)) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access account ${s.id}.`);
    ids = [s.id!];
    label = `${a.account_name} (${s.id})`;
  }

  if (ids.length === 0) throw new AccessDenied(`${p.name} (${p.roleName}) has no accessible accounts in that scope.`);
  const meta = await q<{ portfolio_id: string; investor_id: string }>(
    "SELECT DISTINCT portfolio_id, investor_id FROM account_master WHERE account_id = ANY($1::text[])",
    [ids],
  );
  return {
    label,
    kind: s.kind,
    id: s.id,
    accountIds: ids,
    portfolioIds: [...new Set(meta.map((m) => m.portfolio_id).filter(Boolean))],
    investorIds: [...new Set(meta.map((m) => m.investor_id))],
  };
}

export async function visibleInvestors(p: Principal) {
  return accessibleInvestors(p);
}
