// ME-03 generic train-and-score pipeline used by every model spec (predict/models/*).
// Leakage guard: a spec's buildPanel(asOfDates) must compute x from data <= asOf and y from (asOf, asOf + horizon];
// the trainer only asks for as-of dates whose whole label window has matured by config.today, and rejects any panel
// row whose asOf is not one of the requested dates.
import { config } from "../../config.js";
import { bandOf, type Driver, type ModelCard, type ModelMetrics, type Prediction, type PredictionTarget, type SubjectType } from "../types.js";
import { fitLogistic } from "./logistic.js";
import { plattFit } from "./calibrate.js";
import { evaluate } from "./metrics.js";
import { addDays, monthEnds, timeSplit } from "./time.js";
import { assertNoProtected, rulesScore, topDrivers } from "./util.js";
import { registerModel } from "./registry.js";
import { writePredictions } from "./store.js";

export interface PanelRow {
  investorId: string;
  subjectId: string;
  asOf: string;
  x: number[];
  y?: 0 | 1;
  raw: Record<string, number | string | null>;
}

export interface TargetSpec {
  modelId: string;
  target: PredictionTarget;
  horizonDays: number;
  method: "logistic" | "hazard";
  featureNames: string[];
  featureLabels: (name: string, value: number) => string;
  buildPanel(asOfDates: string[]): Promise<PanelRow[]>;
  scoreRows(asOf: string): Promise<PanelRow[]>;
  subjectType: SubjectType;
  minPositives?: number;
  rulesFallback?(row: PanelRow): { probability: number; drivers: Driver[] };
  /** Optional post-model blend applied only to live scoring (never to the reported test metrics): may raise the probability and say which method produced it. */
  blend?(row: PanelRow, model: { probability: number; drivers: Driver[] }): { probability: number; drivers: Driver[]; method?: "rules" | "model" };
  value?(row: PanelRow, p: number): number | null;
  label?(row: PanelRow, p: number): string | null;
  /** Earliest date with data (default 2 years before config.today). */
  dataFrom?: string;
  purpose?: string;
  dataNote?: string;
  limitations?: string[];
}

export interface TrainReport {
  modelId: string;
  version: number;
  metrics: ModelMetrics;
  scored: number;
  method: "logistic" | "hazard" | "rules";
  trainedFrom: string | null;
  trainedTo: string | null;
  testFrom: string | null;
}

/** As-of dates whose label window (asOf, asOf + horizon] closes on or before `today`. */
export function trainingDates(from: string, today: string, horizonDays: number): string[] {
  return monthEnds(from, addDays(today, -horizonDays));
}

export async function trainAndScore(spec: TargetSpec): Promise<TrainReport> {
  assertNoProtected(spec.featureNames);
  const today = config.today;
  const dates = trainingDates(spec.dataFrom ?? addDays(today, -730), today, spec.horizonDays);
  const dateSet = new Set(dates);
  const panel = (await spec.buildPanel(dates)).filter((r) => r.y === 0 || r.y === 1);
  for (const r of panel) {
    if (!dateSet.has(r.asOf)) throw new Error(`${spec.modelId}: panel row as of ${r.asOf} is not a requested training date (label window would leak past today)`);
    if (r.x.length !== spec.featureNames.length) throw new Error(`${spec.modelId}: row has ${r.x.length} features, expected ${spec.featureNames.length}`);
  }
  const positives = panel.filter((r) => r.y === 1).length;
  const minPos = spec.minPositives ?? 15;
  const { train, test } = timeSplit(panel, 0.7); // cutoff = last training as-of; test rows are strictly later
  const testFrom = test.length ? test.reduce((m, r) => (r.asOf < m ? r.asOf : m), test[0].asOf) : null;
  const trainPos = train.filter((r) => r.y === 1).length;
  const useModel = positives >= minPos && trainPos > 0 && trainPos < train.length && test.length > 0;

  let predictP: (row: PanelRow) => { probability: number; drivers: Driver[] };
  let metrics: ModelMetrics;
  let params: Record<string, unknown>;
  let method: TrainReport["method"];

  if (useModel) {
    // Fit on the first part of the train window, calibrate on its last 20% (by date), refit nothing afterwards.
    const tSplit = timeSplit(train, 0.8);
    const fitRows = tSplit.test.length && tSplit.train.length ? tSplit.train : train;
    const calRows = tSplit.test.length && tSplit.train.length ? tSplit.test : train;
    const model = fitLogistic(fitRows.map((r) => r.x), fitRows.map((r) => r.y!), { l2: 0.01, classWeight: "balanced" });
    const cal = plattFit(model.predictMany(calRows.map((r) => r.x)), calRows.map((r) => r.y!));
    predictP = (row) => ({
      probability: cal.apply(model.predict(row.x)),
      drivers: topDrivers(model.contributions(row.x), spec.featureNames, spec.featureLabels, row.x, 3),
    });
    metrics = evaluate(test.map((r) => predictP(r).probability), test.map((r) => r.y!));
    params = { model: model.toJSON(), calibration: cal.toJSON() };
    method = spec.method;
  } else {
    if (!spec.rulesFallback) throw new Error(`${spec.modelId}: only ${positives} positives (< ${minPos}) and no rules fallback`);
    predictP = (row) => spec.rulesFallback!(row);
    metrics = test.length ? evaluate(test.map((r) => predictP(r).probability), test.map((r) => r.y!)) : { n: 0, positives: 0 };
    metrics.notes = `Rules fallback: ${positives} positive outcomes in history (< ${minPos} needed to train).`;
    params = { rules: true };
    method = "rules";
  }

  const trainDates = train.map((r) => r.asOf).sort();
  const trainedFrom = trainDates[0] ?? null;
  const trainedTo = trainDates[trainDates.length - 1] ?? null;
  const card: ModelCard = {
    purpose: spec.purpose ?? `Estimate ${spec.target} over ${spec.horizonDays} days`,
    target: spec.target,
    horizonDays: spec.horizonDays,
    data: spec.dataNote ?? `Monthly point-in-time panel ${dates[0] ?? "-"} to ${dates[dates.length - 1] ?? "-"}: ${panel.length} rows, ${positives} positives.`,
    features: spec.featureNames.map((n) => ({ name: n, label: n })),
    method: method === "rules" ? "Transparent points rules (too few outcomes to train)" : "Standardised L2 logistic regression, balanced class weights, Platt calibration, out-of-time 70/30 split",
    metrics,
    limitations: spec.limitations ?? ["Trained on synthetic demo behaviour data", "Estimates, not certainties; an RM decides every action"],
    fairness: "No protected attributes (gender, age, religion, caste, location, marital status, nationality) are used as features.",
    owner: "Securea predictive (Yash)",
  };
  const reg = await registerModel({
    modelId: spec.modelId, target: spec.target, method, horizonDays: spec.horizonDays, features: spec.featureNames, params,
    trainedFrom, trainedTo, testFrom, metrics, card, activate: true,
  });

  // M4: a new version that stayed DRAFT (worse than the live model) must not stamp predictions; the ACTIVE model's predictions stay in force.
  if (!reg.activated) return { modelId: spec.modelId, version: reg.version, metrics, scored: 0, method, trainedFrom, trainedTo, testFrom };
  const rows = await spec.scoreRows(today);
  const preds: Prediction[] = rows.map((row) => {
    const base = predictP(row);
    const bl = spec.blend && method !== "rules" ? spec.blend(row, base) : null;
    const { probability, drivers } = bl ?? base;
    return {
      investorId: row.investorId, subjectType: spec.subjectType, subjectId: row.subjectId, target: spec.target,
      modelId: spec.modelId, version: reg.version, asOf: today, horizonDays: spec.horizonDays, probability,
      value: spec.value ? spec.value(row, probability) : null, label: spec.label ? spec.label(row, probability) : null,
      band: bandOf(probability), drivers, method: bl?.method ?? (method === "rules" ? "rules" : "model"), controlGroup: false,
    };
  });
  const scored = await writePredictions(preds);
  return { modelId: spec.modelId, version: reg.version, metrics, scored, method, trainedFrom, trainedTo, testFrom };
}

export { rulesScore };
