// Matching: which investor and which accounts a document is about. Identifiers are tried from the strongest
// (an investor ID printed on the document) to the weakest (the name). Nothing here checks who is asking; the
// callers apply the principal's scope before showing a result.
import { q } from "../db/client.js";
import type { Extraction } from "./types.js";

export interface Matched {
  investor: { id: string; name: string } | null;
  /** How the investor was found, e.g. "PAN". */
  method: string;
  accountIds: string[];
  warnings: string[];
}

async function byPan(pan: string) {
  return q<{ investor_id: string; investor_name: string; n_accounts: number }>(
    `SELECT i.investor_id, i.investor_name, (SELECT COUNT(*) FROM account_master a WHERE a.investor_id = i.investor_id)::int AS n_accounts
     FROM investor_master i WHERE i.pan = $1 ORDER BY 3 DESC, 1`,
    [pan],
  );
}

export async function matchDocument(ex: Extraction): Promise<Matched> {
  const warnings: string[] = [];
  let investor: Matched["investor"] = null;
  let method = "none";
  const accountIds = new Set<string>();

  // account sections first: an account id or a custodian client code is specific
  for (const sec of ex.accounts) {
    if (sec.accountId) {
      const [a] = await q<{ account_id: string; investor_id: string }>("SELECT account_id, investor_id FROM account_master WHERE account_id = $1", [sec.accountId]);
      if (a) accountIds.add(a.account_id);
      else warnings.push(`Account ${sec.accountId} is not in the Twin.`);
    } else if (sec.clientCode) {
      const [a] = await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE custodian_client_code = $1", [sec.clientCode]);
      if (a) {
        accountIds.add(a.account_id);
        sec.accountId = a.account_id;
      } else warnings.push(`Custodian client code ${sec.clientCode} does not match any account.`);
    }
  }

  const id = ex.identifiers;
  if (id.investorId) {
    const [i] = await q<{ investor_id: string; investor_name: string }>("SELECT investor_id, investor_name FROM investor_master WHERE investor_id = $1", [id.investorId]);
    if (i) {
      investor = { id: i.investor_id, name: i.investor_name };
      method = "Investor ID on the document";
    } else warnings.push(`Investor ${id.investorId} is not in the Twin.`);
  }
  if (!investor && id.pan) {
    const rows = await byPan(id.pan);
    if (rows.length) {
      investor = { id: rows[0].investor_id, name: rows[0].investor_name };
      method = "PAN";
      if (rows.length > 1) warnings.push(`The PAN is shared by ${rows.map((r) => r.investor_id).join(" and ")} (probable duplicate); the record with accounts was used.`);
    }
  }
  if (!investor && accountIds.size) {
    const [a] = await q<{ investor_id: string; investor_name: string }>(
      "SELECT i.investor_id, i.investor_name FROM account_master a JOIN investor_master i ON i.investor_id = a.investor_id WHERE a.account_id = ANY($1::text[]) LIMIT 1",
      [[...accountIds]],
    );
    if (a) {
      investor = { id: a.investor_id, name: a.investor_name };
      method = "account or custodian client code";
    }
  }
  if (!investor && id.name) {
    const rows = await q<{ investor_id: string; investor_name: string }>("SELECT investor_id, investor_name FROM investor_master WHERE lower(investor_name) = lower($1)", [id.name]);
    if (rows.length === 1) {
      investor = { id: rows[0].investor_id, name: rows[0].investor_name };
      method = "name";
    } else if (rows.length > 1) warnings.push(`The name "${id.name}" matches ${rows.length} investors; add an investor ID.`);
  }
  if (!investor) warnings.push("No investor could be matched from the document.");

  // an account on the document that belongs to someone else is a mismatch worth saying
  if (investor && accountIds.size) {
    const rows = await q<{ account_id: string }>(
      `SELECT a.account_id FROM account_master a LEFT JOIN account_holders h ON h.account_id = a.account_id
       WHERE a.account_id = ANY($1::text[]) AND a.investor_id <> $2 AND COALESCE(h.investor_id, '') <> $2`,
      [[...accountIds], investor.id],
    );
    for (const r of rows) warnings.push(`Account ${r.account_id} does not belong to ${investor.id}.`);
  }
  return { investor, method, accountIds: [...accountIds], warnings };
}
