// Demo data: SIPs held away for the PMS clients (INV001..). The behaviour dataset only has SIPs for the synthetic retail cohort,
// so a PMS client's "whole wallet" showed no SIPs at all. Real clients also run SIPs in other funds, so this adds a realistic few.
// Idempotent (skips if already seeded), synthetic and labelled as such, never touches the retail rows, and never blocks start-up.
import { q } from "../db/client.js";

const REF = "pms-demo-sips";
const CATALOG: Record<string, string> = {
  "MF-SIP-FLEXI": "Flexi Cap Growth Fund",
  "MF-SIP-INDEX": "Nifty 50 Index Fund",
  "MF-SIP-ELSS": "Tax Saver ELSS Fund",
  "MF-SIP-HYBRID": "Balanced Advantage Fund",
};
const ORDER = Object.keys(CATALOG);
const AS_OF = "2026-11-29";

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The fund each demo SIP feeds: a held-away mutual-fund holding worth what has been invested plus a modest gain. */
async function seedSipFunds(): Promise<void> {
  const [have] = await q<{ n: number }>("SELECT count(*)::int AS n FROM app.client_products WHERE source_ref = $1", [REF]);
  if (have.n > 0) return;
  await q(
    `INSERT INTO app.client_products (investor_id, product_id, provider, folio_or_policy_no, held_away, value_inr, cost_inr, start_date, status, nominee_status, source_type, source_ref, as_of)
     SELECT s.investor_id, s.product_id, 'Other AMC (held away)', 'FOLIO-' || s.sip_id, true, ROUND(c.paid * 1.1, 2), c.paid, s.start_date, 'ACTIVE', 'REGISTERED', 'SYNTHETIC', $1, $2::date
     FROM app.sip_registry s
     JOIN LATERAL (SELECT COALESCE(SUM(i.amount_inr) FILTER (WHERE i.status = 'PAID'), 0) AS paid FROM app.sip_instalments i WHERE i.sip_id = s.sip_id) c ON c.paid > 0
     WHERE s.source_ref = $1 ON CONFLICT DO NOTHING`,
    [REF, AS_OF],
  );
}

export async function seedPmsClientSips(): Promise<number> {
  try {
    const [done] = await q<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_registry WHERE source_ref = $1", [REF]);
    if (done.n > 0) {
      await seedSipFunds();
      return 0;
    }
    const have = new Set((await q<{ product_id: string }>("SELECT product_id FROM app.product_catalog WHERE product_id = ANY($1::text[])", [ORDER])).map((r) => r.product_id));
    if (ORDER.some((p) => !have.has(p))) return 0; // catalog not loaded yet: try again on the next start
    const investors = (await q<{ investor_id: string }>("SELECT DISTINCT investor_id FROM app.client_products WHERE investor_id LIKE 'INV%' AND source_ref = 'behaviour-gen' ORDER BY 1")).map((r) => r.investor_id);

    let made = 0;
    for (const [idx, inv] of investors.entries()) {
      const n = Number(inv.replace(/\D/g, "")) || idx + 1;
      const picks = [ORDER[n % 4], ...(n % 2 === 0 ? [ORDER[(n + 2) % 4]] : [])];
      for (const [k, product] of picks.entries()) {
        const sipId = `SIP-${inv}-${k + 1}`;
        const amount = (5 + ((n * 3 + k * 7) % 8) * 2.5) * 1000; // 5,000 to 22,500
        const start = new Date(Date.UTC(2023 + (n % 3), (n * 5 + k * 3) % 12, 5));
        const stopped = n % 7 === 0 && k === 0; // the odd client who stopped one
        await q(
          `INSERT INTO app.sip_registry (sip_id, investor_id, product_id, scheme_name, amount_inr, frequency, debit_day, start_date, end_date, mandate_status, mandate_expiry, step_up_pct, status, stopped_on, held_away, source_type, source_ref)
           VALUES ($1,$2,$3,$4,$5,'MONTHLY',5,$6,NULL,$7,'2028-06-30',$8,$9,$10,true,'SYNTHETIC',$11) ON CONFLICT (sip_id) DO NOTHING`,
          [sipId, inv, product, CATALOG[product], amount, iso(start), stopped ? "CANCELLED" : "ACTIVE", k === 0 && n % 3 === 0 ? 10 : 0, stopped ? "STOPPED" : "ACTIVE", stopped ? "2026-08-05" : null, REF],
        );
        // monthly instalments from the start to the next due date; one recent bounce for every fifth client
        const end = stopped ? new Date(Date.UTC(2026, 7, 5)) : new Date(Date.UTC(2026, 11, 5));
        for (let d = new Date(start); d <= end; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 5))) {
          const due = iso(d);
          const pending = due > AS_OF;
          const bounced = n % 5 === 0 && k === 0 && due === "2026-10-05";
          await q(
            `INSERT INTO app.sip_instalments (sip_id, due_date, paid_date, amount_inr, status, bounce_reason) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
            [sipId, due, pending || bounced ? null : due, amount, pending ? "PENDING" : bounced ? "BOUNCED" : "PAID", bounced ? "INSUFFICIENT_FUNDS" : null],
          );
        }
        made++;
      }
    }
    await seedSipFunds();
    return made;
  } catch (e) {
    console.warn("[seed] could not add demo SIPs for PMS clients:", (e as Error).message);
    return 0;
  }
}
