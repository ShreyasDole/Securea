// Prediction tools (UI-14..UI-17, UI-21): offline routing, pure helpers, explain() output and input validation.
// No database: run() paths that need the DB are covered by validation that throws before any query.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OFFLINE_ROUTES, TOOLS } from "../../src/tools/prediction.js";
import { displayValue, isTarget, topReasons } from "../../src/predict/read.js";

const route = (msg: string, investorId?: string) => {
  const s = msg.toLowerCase();
  const r = OFFLINE_ROUTES.find((x) => x.match(s));
  return r ? r.plan(s, { investorId }) : null;
};
const tool = (n: string) => TOOLS.find((t) => t.name === n)!;

test("five prediction tools are registered with explain()", () => {
  assert.deepEqual(TOOLS.map((t) => t.name).sort(), ["explain_prediction", "next_best_product", "predict_next_actions", "sip_outlook", "who_is_at_risk"]);
  for (const t of TOOLS) assert.equal(typeof t.explain, "function");
});

test("offline routing maps prediction phrasings to the right tool", () => {
  assert.equal(route("What will Ravi do next?", "INV001")?.[0].name, "predict_next_actions");
  assert.equal(route("Which SIPs are likely to bounce next week?")?.[0].name, "sip_outlook");
  assert.equal(route("Which SIPs are likely to bounce next week?")?.[0].args.focus, "bounce");
  assert.equal(route("Is her SIP likely to stop?", "INV002")?.[0].args.focus, "stop");
  assert.equal(route("Who is likely to leave this quarter, and why?")?.[0].name, "who_is_at_risk");
  assert.equal(route("show clients at risk")?.[0].name, "who_is_at_risk");
  assert.equal(route("What should I offer Meera?", "INV003")?.[0].name, "next_best_product");
  const why = route("Why is Meera flagged as at risk?", "INV003");
  assert.equal(why?.[0].name, "explain_prediction");
  assert.equal(why?.[0].args.target, "ATTRITION_90D");
  assert.equal(route("show me the holdings of INV001"), null);
});

test("helpers: top-3 reasons by absolute contribution, value display, target validation", () => {
  const r = topReasons([
    { feature: "a", label: "A", value: 1, contribution: 0.1 },
    { feature: "b", label: "B", value: 1, contribution: -0.9 },
    { feature: "c", label: "C", value: 1, contribution: 0.5 },
    { feature: "d", label: "D", value: 1, contribution: 0.05 },
  ]);
  assert.deepEqual(r, ["B", "C", "A"]);
  assert.match(displayValue({ target: "MONEY_AT_RISK", value: 2_500_000, label: null })!, /L|Lakh|lakh/);
  assert.equal(displayValue({ target: "BEST_CHANNEL", value: null, label: "EMAIL" }), "EMAIL");
  assert.equal(isTarget("ATTRITION_90D"), true);
  assert.equal(isTarget("DROP TABLE"), false);
});

test("explain() states estimates, reasons and model version and never claims certainty", () => {
  const text = tool("explain_prediction").explain!(
    { investorName: "Meera", target: "ATTRITION_90D", targetLabel: "Leaves or redeems within 90 days", probability: 0.72, band: "HIGH", modelVersion: "ML-06 v1", method: "model", asOf: "2026-11-29", reasons: ["3 redemptions in 60 days"], drivers: [] },
    {} as any,
  );
  assert.match(text, /72%/);
  assert.match(text, /ML-06 v1/);
  assert.match(text, /3 redemptions/);
  assert.match(text, /Estimates, not certainties/);
  const empty = tool("who_is_at_risk").explain!({ clients: [] }, {} as any);
  assert.match(empty, /No attrition predictions/);
});

test("bad input is rejected with statusCode 400 before any query", async () => {
  const principal = { caps: new Set(["VIEW_PORTFOLIO_DATA"]), grants: [], name: "T", roleName: "RM", pii: false } as any;
  await assert.rejects(tool("who_is_at_risk").run({ limit: 999 }, { principal }), (e: any) => e.statusCode === 400);
  await assert.rejects(tool("predict_next_actions").run({}, { principal }), (e: any) => e.statusCode === 400);
  await assert.rejects(tool("explain_prediction").run({ investor_id: "bad id;--" }, { principal }), (e: any) => e.statusCode === 400);
});

test("missing capability is denied", async () => {
  const principal = { caps: new Set<string>(), grants: [], name: "T", roleName: "Guest", pii: false } as any;
  await assert.rejects(tool("who_is_at_risk").run({}, { principal }), /capability/);
});
