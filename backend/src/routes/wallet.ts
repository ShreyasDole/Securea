// Whole wallet of one client (see wallet/view.ts).
//   GET /api/clients/:id/wallet-view                    everything they hold: in-house plus held away, duplicates removed, conflicts, freshness
//   GET /api/clients/:id/sips-view                      each SIP: instalment calendar, bounces, streak, mandate, next debit
//   GET /api/clients/:id/cashflows?months=&kind=   salary, bonus, EMI, large credits and debits, FD maturities, dividends
// Needs VIEW_PORTFOLIO_DATA and VIEW_INVESTOR_PII, and the investor must be in the caller's scope.
import type { FastifyInstance } from "fastify";
import { requireCap } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { safeAudit } from "../audit/index.js";
import { config } from "../config.js";
import { q } from "../db/client.js";
import { assertWalletAccess } from "../wallet/access.js";
import { buildCashflows, buildSips, buildWallet } from "../wallet/view.js";
import { intParam, textParam } from "./validate.js";

const KINDS = ["SALARY", "BONUS", "EMI", "FD_MATURITY", "DIVIDEND", "LARGE_CREDIT", "LARGE_DEBIT"];

export async function register(app: FastifyInstance) {
  app.get("/api/clients/:id/wallet-view", async (req, reply) => {
    const id = await assertWalletAccess(await principalOf(req), (req.params as any).id);
    return (await buildWallet(id)) ?? reply.code(404).send({ error: `No investor ${id}.` });
  });

  app.get("/api/clients/:id/sips-view", async (req) => {
    const id = await assertWalletAccess(await principalOf(req), (req.params as any).id);
    return buildSips(id);
  });

  // Hand-entered records of what a client holds elsewhere (a SIP in another fund, a bond, an FD ...). Same right as uploading a statement
  // (UPLOAD_DATA: relationship managers and operations). Stored as MANUAL with who entered them and audited; the wallet shows them as such.
  const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const money = (v: unknown, name: string, opt = false): number | null => {
    if (v == null || v === "") { if (opt) return null; throw bad(`${name} is required.`); }
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw bad(`${name} must be a positive number.`);
    if (n > 1_000_000_000_000) throw bad(`${name} looks too large. Please check it.`);
    return n;
  };
  const day = (v: unknown, name: string, opt = false): string | null => {
    if (v == null || v === "") { if (opt) return null; throw bad(`${name} is required.`); }
    if (!ISO.test(String(v)) || Number.isNaN(Date.parse(String(v)))) throw bad(`${name} must be a date like 2026-04-05.`);
    return String(v);
  };

  app.post("/api/clients/:id/outside/sip", async (req, reply) => {
    const p = await principalOf(req);
    const id = await assertWalletAccess(p, (req.params as any).id);
    requireCap(p, "UPLOAD_DATA");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const productId = String(b.productId ?? "");
    const [prod] = await q<any>("SELECT product_id, name FROM app.product_catalog WHERE product_id = $1 AND category = 'MF_SIP' AND active", [productId]);
    if (!prod) throw bad("Choose a SIP product from the list.");
    const amount = money(b.amountInr, "The monthly amount") as number;
    if (amount <= 0) throw bad("The monthly amount must be more than zero.");
    const debitDay = intParam(b.debitDay, "debitDay", { def: 5, min: 1, max: 28 });
    const start = day(b.startDate, "The start date") as string;
    if (start > config.today) throw bad("The start date cannot be in the future.");
    const scheme = (textParam(b.schemeName, "schemeName", 120) ?? "").trim() || prod.name;
    const [{ n }] = await q<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_registry WHERE investor_id = $1", [id]);
    const sipId = `SIP-${id}-M${n + 1}`;
    await q(
      `INSERT INTO app.sip_registry (sip_id, investor_id, product_id, scheme_name, amount_inr, frequency, debit_day, start_date, mandate_status, status, held_away, source_type, source_ref)
       VALUES ($1,$2,$3,$4,$5,'MONTHLY',$6,$7,'ACTIVE','ACTIVE',true,'MANUAL',$8)`,
      [sipId, id, productId, scheme, amount, debitDay, start, p.userId],
    );
    await safeAudit(p, { action: "WALLET:ADD_SIP", entityType: "INVESTOR", entityId: id, outcome: "ALLOWED", reason: `${sipId} ${scheme} ${amount}/month` });
    return reply.code(201).send({ sipId });
  });

  app.post("/api/clients/:id/outside/product", async (req, reply) => {
    const p = await principalOf(req);
    const id = await assertWalletAccess(p, (req.params as any).id);
    requireCap(p, "UPLOAD_DATA");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const productId = String(b.productId ?? "");
    const [prod] = await q<any>("SELECT product_id, name, category FROM app.product_catalog WHERE product_id = $1 AND active AND category IN ('MF_LUMPSUM','ETF','BOND','NCD','GSEC','SGB','FD','TERM_INSURANCE','HEALTH_INSURANCE','NPS')", [productId]);
    if (!prod) throw bad("Choose a product from the list.");
    const insurance = prod.category === "TERM_INSURANCE" || prod.category === "HEALTH_INSURANCE";
    const value = money(b.valueInr, insurance ? "The value" : "The current value", insurance) ;
    const sumAssured = insurance ? (money(b.sumAssuredInr, "The cover amount") as number) : null;
    const provider = (textParam(b.provider, "provider", 80) ?? "").trim();
    if (!provider) throw bad("Say where it is held (the bank, fund house or insurer).");
    const folio = (textParam(b.folio, "folio", 60) ?? "").trim() || `MANUAL-${id}-${Date.now().toString(36).toUpperCase()}`;
    const cost = money(b.costInr, "The amount invested", true);
    const maturity = day(b.maturityDate, "The maturity date", true);
    const rate = b.ratePct == null || b.ratePct === "" ? null : Number(b.ratePct);
    if (rate != null && (!Number.isFinite(rate) || rate < 0 || rate > 100)) throw bad("The interest rate must be between 0 and 100.");
    const premium = insurance ? money(b.premiumInr, "The yearly premium", true) : null;
    try {
      await q(
        `INSERT INTO app.client_products (investor_id, product_id, provider, folio_or_policy_no, held_away, value_inr, cost_inr, maturity_date, sum_assured_inr, premium_inr, rate_pct, nominee_status, status, source_type, source_ref, as_of)
         VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8,$9,$10,$11,'ACTIVE','MANUAL',$12,$13::date)`,
        [id, productId, provider, folio, value, cost, maturity, sumAssured, premium, rate, insurance ? (b.hasNominee === false ? "MISSING" : "REGISTERED") : "UNKNOWN", p.userId, config.today],
      );
    } catch (e: any) {
      if (e?.code === "23505") throw bad("This folio or policy is already recorded for the client today.");
      throw e;
    }
    await safeAudit(p, { action: "WALLET:ADD_PRODUCT", entityType: "INVESTOR", entityId: id, outcome: "ALLOWED", reason: `${prod.name} at ${provider}` });
    return reply.code(201).send({ ok: true });
  });

  app.get("/api/clients/:id/cashflows", async (req, reply) => {
    const p = await principalOf(req);
    const qs = req.query as Record<string, unknown>;
    const months = intParam(qs.months, "months", { def: 12, min: 1, max: 60 });
    const kind = qs.kind == null || qs.kind === "" ? undefined : String(qs.kind).toUpperCase();
    if (kind && !KINDS.includes(kind)) return reply.code(400).send({ error: `kind must be one of ${KINDS.join(", ")}.` });
    const id = await assertWalletAccess(p, (req.params as any).id);
    return buildCashflows(id, { months, kind });
  });
}
