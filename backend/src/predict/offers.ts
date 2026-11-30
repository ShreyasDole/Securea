// DF-09 / DF-10: offers made to a client and their outcomes. An offer is a record that an RM put a proposal in front
// of a client (or deliberately did not, for holdout); nothing here contacts anyone. Every write is audited.
import { getDb } from "../db/client.js";
import { safeAudit } from "../audit/index.js";
import type { Principal } from "../auth/principal.js";
import type { OfferChannel, OfferInput, OfferStatus } from "./types.js";

const STATUSES: OfferStatus[] = ["DRAFTED", "SENT", "ACCEPTED", "DECLINED", "IGNORED", "EXPIRED"];
const CHANNELS: OfferChannel[] = ["RM", "EMAIL", "WHATSAPP", "PORTAL", "CALL", "BRANCH"];
const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });

export async function createOffer(p: Pick<Principal, "userId" | "role"> | null, o: OfferInput): Promise<{ offerId: string }> {
  if (!o?.investorId || !o.actionType) throw bad("investorId and actionType are required");
  if (o.channel && !CHANNELS.includes(o.channel)) throw bad(`Unknown channel ${o.channel}`);
  const db = await getDb();
  const offerId = await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ offer_id: string }>(
      `INSERT INTO app.offers (investor_id, product_id, action_type, nba_id, decision_id, campaign_id, channel, holdout, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING offer_id`,
      [o.investorId, o.productId ?? null, o.actionType, o.nbaId ?? null, o.decisionId ?? null, o.campaignId ?? null, o.channel ?? "RM", !!o.holdout, p?.userId ?? null],
    );
    await tx.query("INSERT INTO app.offer_outcomes (offer_id, status, actor) VALUES ($1, 'DRAFTED', $2)", [rows[0].offer_id, p?.userId ?? null]);
    return rows[0].offer_id;
  });
  await safeAudit(p, { action: "OFFER_CREATE", entityType: "OFFER", entityId: offerId, outcome: "ALLOWED", reason: `${o.actionType} for ${o.investorId}${o.holdout ? " (holdout)" : ""}` });
  return { offerId };
}

export async function recordOfferOutcome(offerId: string, status: OfferStatus, reason?: string, actor?: Pick<Principal, "userId" | "role"> | string | null): Promise<void> {
  if (!STATUSES.includes(status)) throw bad(`Unknown offer status ${status}`);
  const actorId = typeof actor === "string" ? actor : actor?.userId ?? null;
  const db = await getDb();
  await db.transaction(async (tx) => {
    const { affectedRows } = await tx.query("UPDATE app.offers SET status = $2, updated_at = now() WHERE offer_id = $1", [offerId, status]);
    if (!affectedRows) throw Object.assign(new Error(`Offer ${offerId} not found`), { statusCode: 404 });
    await tx.query("INSERT INTO app.offer_outcomes (offer_id, status, reason, actor) VALUES ($1,$2,$3,$4)", [offerId, status, reason ?? null, actorId]);
  });
  const ap = typeof actor === "object" && actor ? actor : actorId ? { userId: actorId, role: "UNKNOWN" } : null;
  await safeAudit(ap, { action: "OFFER_OUTCOME", entityType: "OFFER", entityId: offerId, outcome: "ALLOWED", reason: `${status}${reason ? `: ${reason}` : ""}` });
}
