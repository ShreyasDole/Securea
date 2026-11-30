// NBA scoring (NB-02) and the global control group (MS-02). Pure and deterministic (NF-02).
import { createHash } from "node:crypto";

/**
 * score = propensity x value_inr x uplift_factor x confidence - fatigue penalty.
 * Units: expected INR value of making the contact. uplift_factor comes from the UPLIFT_CONTACT segment (1 when unknown).
 * The fatigue penalty (CONTACT_FATIGUE value, 0..1) is applied as a share of the expected value, so a fully
 * fatigued client scores 0 rather than going negative.
 */
export function nbaScore(propensity: number, valueInr: number, uplift: number, confidence: number, fatigue: number): number {
  const p = clamp01(propensity);
  const c = clamp01(confidence);
  const f = clamp01(fatigue);
  const u = Number.isFinite(uplift) && uplift > 0 ? uplift : 1;
  const v = Number.isFinite(valueInr) && valueInr > 0 ? valueInr : 0;
  const expected = p * v * u * c;
  return Math.round((expected - expected * f) * 100) / 100;
}

/** Maps an UPLIFT_CONTACT prediction (treated minus control probability) to a multiplier around 1. */
export function upliftFactor(uplift: number | null | undefined): number {
  if (uplift == null || !Number.isFinite(uplift)) return 1;
  return Math.max(0.2, Math.min(2, 1 + uplift * 2));
}

/** Deterministic 5% global control group: hash of investor_id. Control clients are scored but never contacted. */
export function inControlGroup(investorId: string): boolean {
  const h = createHash("sha256").update(`securea-nba-control:${investorId}`).digest();
  return h.readUInt16BE(0) % 100 < 5;
}

export const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);
