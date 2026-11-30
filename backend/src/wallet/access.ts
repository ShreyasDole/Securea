// One access rule for every way of reading a client's wallet (routes and Ask tools): the caller needs portfolio-data and
// investor-data capabilities, and the investor must be one they may see. An unknown investor is a 404, an unauthorised one a 403.
import { AccessDenied, accessibleInvestors, requireCap, type Principal } from "../auth/principal.js";
import { q } from "../db/client.js";

export class NoSuchInvestor extends Error {
  statusCode = 404;
  constructor(id: string) {
    super(`No investor ${id}.`);
    this.name = "NoSuchInvestor";
  }
}

export const INVESTOR_ID = /^INV\d{1,6}$/;

export async function assertWalletAccess(p: Principal, rawId: string): Promise<string> {
  const id = String(rawId ?? "").trim().toUpperCase();
  const bad = new Error("An investor id looks like INV001.") as Error & { statusCode: number };
  bad.statusCode = 400;
  if (!INVESTOR_ID.test(id)) throw bad;
  requireCap(p, "VIEW_PORTFOLIO_DATA");
  requireCap(p, "VIEW_INVESTOR_PII");
  const [exists] = await q("SELECT 1 FROM investor_master WHERE investor_id = $1", [id]);
  if (!exists) throw new NoSuchInvestor(id);
  if (!(await accessibleInvestors(p)).includes(id)) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${id}.`);
  return id;
}
