// Rules fallback scorer (used when a target has too few positives to train): additive points on the log-odds scale.
// probability = sigmoid((intercept + sum points) / scale). The default intercept -2 gives ~12% with no points.
import type { Driver } from "../types.js";
import { sigmoid } from "./logistic.js";

export interface RulePoint { name: string; label: string; points: number; value: number | string }

export function rulesScore(points: RulePoint[], scale: number | { scale?: number; intercept?: number } = 1): { probability: number; drivers: Driver[] } {
  const s = typeof scale === "number" ? scale : scale.scale ?? 1;
  const intercept = typeof scale === "number" ? -2 : scale.intercept ?? -2;
  if (!(s > 0)) throw new Error("rulesScore: scale must be > 0");
  const total = points.reduce((a, p) => a + (Number.isFinite(p.points) ? p.points : 0), 0);
  const drivers = points
    .filter((p) => p.points !== 0)
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
    .slice(0, 3)
    .map((p) => ({ feature: p.name, label: p.label, value: p.value, contribution: p.points }));
  return { probability: sigmoid((intercept + total) / s), drivers };
}
