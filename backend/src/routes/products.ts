// Product catalog and whole-wallet read routes (owner: Yash, catalog + behaviour data).
// GET /api/products, GET /api/clients/:id/wallet, GET /api/clients/:id/sips. All permission-checked and scoped.
import type { FastifyInstance } from "fastify";
import { q } from "../db/client.js";
import { assertInvestor, requireCap } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { config } from "../config.js";

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });

function investorParam(req: any): string {
  const id = String(req.params?.id ?? "");
  if (!ID.test(id)) throw bad("Invalid investor id");
  return id;
}

export async function register(app: FastifyInstance) {
  app.get("/api/products", async (req: any) => {
    await principalOf(req); // any authenticated user may browse the shelf
    const cat = req.query?.category ? String(req.query.category) : null;
    if (cat && !/^[A-Z_]{2,20}$/.test(cat)) throw bad("Invalid category");
    const rows = await q<any>(
      `SELECT product_id, name, category, risk_class, min_ticket_inr, lock_in_days, fee_note, annual_fee_pct, licence, partner, suitability, description
         FROM app.product_catalog WHERE active AND ($1::text IS NULL OR category = $1) ORDER BY category, product_id`,
      [cat],
    );
    return { asOf: config.today, products: rows.map((r) => ({ productId: r.product_id, name: r.name, category: r.category, riskClass: r.risk_class, minTicketInr: r.min_ticket_inr, lockInDays: r.lock_in_days, feeNote: r.fee_note, annualFeePct: r.annual_fee_pct, licence: r.licence, partner: r.partner, suitability: r.suitability, description: r.description, active: true })) };
  });

  app.get("/api/clients/:id/wallet", async (req: any) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const id = investorParam(req);
    await assertInvestor(p, id);
    const rows = await q<any>(
      `SELECT cp.id, cp.product_id, pc.name, pc.category, cp.provider, cp.folio_or_policy_no, cp.held_away, cp.units, cp.value_inr, cp.cost_inr,
              cp.start_date, cp.maturity_date, cp.sum_assured_inr, cp.premium_inr, cp.rate_pct, cp.nominee_status, cp.status, cp.source_type, cp.source_ref, cp.as_of
         FROM app.client_products cp JOIN app.product_catalog pc ON pc.product_id = cp.product_id
        WHERE cp.investor_id = $1 ORDER BY pc.category, cp.held_away, cp.product_id`,
      [id],
    );
    const byCategory: Record<string, { inHouseInr: number; heldAwayInr: number; count: number }> = {};
    for (const r of rows) {
      const c = (byCategory[r.category] ??= { inHouseInr: 0, heldAwayInr: 0, count: 0 });
      c.count++;
      if (r.status === "ACTIVE") r.held_away ? (c.heldAwayInr += r.value_inr ?? 0) : (c.inHouseInr += r.value_inr ?? 0);
    }
    const active = rows.filter((r) => r.status === "ACTIVE");
    return {
      investorId: id,
      asOf: rows.reduce((m: string, r: any) => (r.as_of > m ? r.as_of : m), "") || config.today,
      method: "Sum of active app.client_products values; held-away values are as last reported by their source.",
      totals: { inHouseInr: active.filter((r) => !r.held_away).reduce((s, r) => s + (r.value_inr ?? 0), 0), heldAwayInr: active.filter((r) => r.held_away).reduce((s, r) => s + (r.value_inr ?? 0), 0) },
      byCategory,
      products: rows.map((r) => ({ id: r.id, productId: r.product_id, name: r.name, category: r.category, provider: r.provider, folioOrPolicyNo: p.pii ? r.folio_or_policy_no : r.folio_or_policy_no ? "•••• (restricted)" : null, heldAway: r.held_away, units: r.units, valueInr: r.value_inr, costInr: r.cost_inr, startDate: r.start_date, maturityDate: r.maturity_date, sumAssuredInr: r.sum_assured_inr, premiumInr: r.premium_inr, ratePct: r.rate_pct, nomineeStatus: r.nominee_status, status: r.status, source: { type: r.source_type, ref: r.source_ref }, asOf: r.as_of })),
    };
  });

  app.get("/api/clients/:id/sips", async (req: any) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const id = investorParam(req);
    await assertInvestor(p, id);
    const sips = await q<any>("SELECT * FROM app.sip_registry WHERE investor_id = $1 ORDER BY status, start_date", [id]);
    const inst = sips.length
      ? await q<any>("SELECT sip_id, due_date, paid_date, amount_inr, status, bounce_reason FROM app.sip_instalments WHERE sip_id = ANY($1::text[]) ORDER BY sip_id, due_date", [sips.map((s) => s.sip_id)])
      : [];
    return {
      investorId: id,
      asOf: config.today,
      sips: sips.map((s) => {
        const mine = inst.filter((i) => i.sip_id === s.sip_id);
        return {
          sipId: s.sip_id, productId: s.product_id, schemeName: s.scheme_name, amountInr: s.amount_inr, frequency: s.frequency, debitDay: s.debit_day,
          startDate: s.start_date, endDate: s.end_date, mandateStatus: s.mandate_status, mandateExpiry: s.mandate_expiry, stepUpPct: s.step_up_pct,
          status: s.status, stoppedOn: s.stopped_on, heldAway: s.held_away, source: { type: s.source_type, ref: s.source_ref },
          summary: { paid: mine.filter((i) => i.status === "PAID").length, bounced: mine.filter((i) => i.status === "BOUNCED").length, total: mine.length },
          instalments: mine.map((i) => ({ dueDate: i.due_date, paidDate: i.paid_date, amountInr: i.amount_inr, status: i.status, bounceReason: i.bounce_reason })),
        };
      }),
    };
  });
}
