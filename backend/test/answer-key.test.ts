// Regression suite: the engines must reproduce the dataset's answer key and enforce access rules.
// Run `npm run load` first so the database exists, then `npm test`.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, q } from "../src/db/client.js";
import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { config } from "../src/config.js";
import { allFindings, dataConfidence, DETECTORS, type Finding } from "../src/domain/quality.js";
import { investorProfile } from "../src/domain/investor.js";
import { checkMandate } from "../src/domain/mandate.js";
import { loadPrincipal, accessibleAccounts, AccessDenied } from "../src/auth/principal.js";
import { resolveScope } from "../src/domain/scope.js";
import { runAgent } from "../src/agent/agent.js";
import { performance } from "../src/domain/performance.js";

after(async () => {
  await closeDb();
});

const near = (a: number | null | undefined, b: number, tol = 0.06) => assert.ok(a != null && Math.abs(a - b) <= tol, `expected ${a} ≈ ${b}`);

// ── Detector scoring: allFindings() against expected_exceptions.csv, category by category ──
type Expected = { id: string; category: string; key: string };
const expectedRows: Expected[] = parse(fs.readFileSync(path.join(config.dataDir, "expected_exceptions.csv"), "utf8").replace(/^﻿/, ""), { columns: true, skip_empty_lines: true }).map((r: any) => ({
  id: r.exception_id,
  category: r.exception_category,
  key: r.record_key,
}));

const split = (k: string, sep: string | RegExp = ";") => k.split(sep).map((x) => x.trim()).filter(Boolean);
const noDate = (k: string) => k.replace(/ @ \d{4}-\d{2}-\d{2}$/, "");

/** How each answer-key row is matched: the detector categories it must appear under, and the finding keys
 *  (exact) or key prefixes it must match. */
interface Rule {
  categories: string[];
  keys?: string[];
  prefixes?: string[];
}
const exact = (cat: string) => (e: Expected): Rule => ({ categories: [cat], keys: [e.key] });
const RULES: Record<string, (e: Expected) => Rule> = {
  DUPLICATE_ENTITY: exact("DUPLICATE_ENTITY"),
  DATA_CONFLICT: exact("DATA_CONFLICT"),
  MISSING_VALUE: exact("MISSING_VALUE"),
  MISSING_PRICE: exact("MISSING_PRICE"),
  RECON_BREAK_QUANTITY: exact("RECON_BREAK_QUANTITY"),
  RECON_BREAK_CASH: exact("RECON_BREAK_CASH"),
  RECON_BREAK_MISSING_POSITION: exact("RECON_BREAK_MISSING_POSITION"),
  INVESTOR_RESTRICTION_BREACH: exact("INVESTOR_RESTRICTION_BREACH"),
  RISK_PROFILE_MISMATCH: exact("RISK_PROFILE_MISMATCH"),
  FUND_WEIGHT_SUM: exact("FUND_WEIGHT_SUM"),
  UNIT_ERROR: exact("UNIT_ERROR"),
  RATE_OUTLIER: exact("RATE_OUTLIER"),
  MISSING_TENOR: exact("MISSING_TENOR"),
  UNKNOWN_ENTITY: exact("UNKNOWN_ENTITY"),
  INVALID_DATE: exact("INVALID_DATE"),
  SECURITY_PROMPT_INJECTION: exact("SECURITY_PROMPT_INJECTION"),
  KYC_RENEWAL_PENDING: exact("KYC_RENEWAL_PENDING"),
  MAKER_CHECKER_VIOLATION: exact("MAKER_CHECKER_VIOLATION"),
  SYNC_FAILED: exact("SYNC_FAILED"),
  SYNC_DELAYED: exact("SYNC_DELAYED"),
  MANDATE_BREACH: (e) => ({ categories: ["MANDATE_BREACH"], keys: [noDate(e.key)] }),
  STALE_RECORD: (e) => ({ categories: ["STALE_RECORD"], prefixes: split(e.key.replace(/^(INV\d+) \(RA\d+\)$/, "$1"), /[;,]/) }),
  UNEXPLAINED_MOVE: (e) => ({ categories: ["UNEXPLAINED_MOVE"], keys: split(e.key) }),
  SLA_BREACH: (e) => ({ categories: ["SLA_BREACH"], prefixes: split(e.key).map((k) => k + " ") }),
  OVERDUE_FOLLOWUP: (e) => ({ categories: ["OVERDUE_FOLLOWUP"], keys: split(e.key) }),
  PERMISSION_DENIED_PROBE: () => ({ categories: ["PERMISSION_DENIED_PROBE"] }), // counted against audit_trail.csv below
};
/** DISCOVERED_ORIGINAL rows are not planted, so each maps to its own detector. */
const DISCOVERED: Record<string, Rule> = {
  EX040: { categories: ["STALE_RECORD"], prefixes: ["INV004", "INV012"] },
  EX041: { categories: ["RISK_FIT_PARTIAL_VIEW"], prefixes: ["INV001 ", "INV003 ", "INV004 ", "INV007 ", "INV014 "] },
  EX042: { categories: ["HISTORICAL_MANDATE_BREACH"], prefixes: ["ACC009 MR001", "ACC019 MR001", "ACC005 MR001", "ACC001 MR001", "ACC003 MR012"] },
  EX043: { categories: ["UNADJUSTED_SPLIT"], keys: ["PRAGSOFT 2025-09-18", "PUSHPAKAV 2025-12-11", "TARANGEL 2026-03-12"] },
  EX044: { categories: ["FROZEN_ACCOUNT_TRADE"], keys: ["ACC010 2026-11-27", "ACC010 2026-10-01", "ACC011 2026-10-01"] },
  EX045: { categories: ["MATURED_BOND_ACTIVE"], keys: ["PRIT92526"] },
  EX046: { categories: ["DUPLICATE_RECORD_PERMISSION"], prefixes: ["INV016"] },
  EX047: { categories: ["NET_WORTH_ROUNDING"], keys: ["INV001 @ 2025-03-31", "INV003 @ 2025-03-31", "INV008 @ 2025-03-31", "INV012 @ 2025-03-31"] },
};
/** Answer-key rows no detector reports: analytical notes served by tools, and rows that need the document pipeline (S4). */
const NOT_A_DETECTOR: Record<string, string> = {
  EX030: "needs document extraction (S4)",
  EX038: "issuer grouping: handled by get_issuer_relationships",
  EX039: "group exposure: handled by get_issuer_relationships",
  EX048: "weight_pct basis: a modelling note, not a defect",
};
/** Categories where the detector legitimately reports more than the key lists (documented in the plan). */
const OPEN_ENDED = new Set(["HISTORICAL_MANDATE_BREACH", "FROZEN_ACCOUNT_TRADE", "RISK_FIT_PARTIAL_VIEW", "PERMISSION_DENIED_PROBE"]);

function ruleFor(e: Expected): Rule | null {
  if (NOT_A_DETECTOR[e.id]) return null;
  if (e.category === "DISCOVERED_ORIGINAL") return DISCOVERED[e.id] ?? assert.fail(`${e.id} (DISCOVERED_ORIGINAL) has no detector rule or exclusion`);
  const make = RULES[e.category];
  return make ? make(e) : assert.fail(`${e.id}: no scoring rule for category ${e.category}`);
}

const allRules = () => expectedRows.map(ruleFor).filter((r): r is Rule => r !== null);
const keyMatches = (f: Finding, r: Rule) => (r.keys ?? []).includes(f.key) || (r.prefixes ?? []).some((p) => f.key.startsWith(p));

describe("answer key", () => {
  let found: Finding[] = [];
  it("loads findings", async () => {
    found = await allFindings();
    assert.ok(found.length > 0);
  });

  it("every answer-key row is detected", () => {
    const missing: string[] = [];
    for (const e of expectedRows) {
      const rule = ruleFor(e);
      if (!rule) continue;
      for (const k of rule.keys ?? []) if (!found.some((f) => rule.categories.includes(f.category) && f.key === k)) missing.push(`${e.id} ${e.category}: ${k}`);
      for (const p of rule.prefixes ?? []) if (!found.some((f) => rule.categories.includes(f.category) && f.key.startsWith(p))) missing.push(`${e.id} ${e.category}: ${p}*`);
    }
    assert.deepEqual(missing, [], "detectors missed answer-key rows");
  });

  it("reports nothing extra in the keyed categories", () => {
    const rules = allRules();
    const extras: string[] = [];
    for (const f of found) {
      if (OPEN_ENDED.has(f.category)) continue;
      const mine = rules.filter((r) => r.categories.includes(f.category));
      if (mine.length && !mine.some((r) => keyMatches(f, r))) extras.push(`${f.category}: ${f.key}`);
    }
    assert.deepEqual(extras, [], "findings not in the answer key");
  });

  it("flags every denied audit row as a permission probe", async () => {
    const denied = (await q<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_trail WHERE outcome = 'DENIED'"))[0].n;
    assert.equal(found.filter((f) => f.category === "PERMISSION_DENIED_PROBE").length, denied);
  });

  it("registers every detector category (a new detector must be registered with a weight)", () => {
    const unregistered = [...new Set(found.map((f) => f.category))].filter((c) => !DETECTORS[c]);
    assert.deepEqual(unregistered, []);
  });

  it("only confirms a risk mismatch where the profile was tightened (INV015)", () => {
    assert.deepEqual(found.filter((f) => f.category === "RISK_PROFILE_MISMATCH").map((f) => f.key), ["INV015 / ACC020"]);
  });
});

describe("answer key figures", () => {
  it("reproduces the exact breach figures (% of NAV)", async () => {
    const accs = (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id);
    const b = (await checkMandate(accs)).filter((r) => r.status === "BREACH");
    const get = (acc: string, rule: string) => b.find((r) => r.accountId === acc && r.ruleId === rule)?.actual;
    near(get("ACC003", "MR015"), 16.79);
    near(get("ACC008", "MR008"), 8.81);
    near(get("ACC010", "MR005"), 13.46);
    near(get("ACC011", "MR008"), 11.0);
  });
});

describe("returns", () => {
  it("1Y return for a strategy has 12 monthly links and a benchmark", async () => {
    const accs = (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE portfolio_id='PF01' AND account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id);
    const r = await performance(accs, "1Y", "BM_LC");
    assert.ok(Number.isFinite(r.returnPct));
    assert.equal(r.monthly.length, 12);
    assert.notEqual(r.benchmarkReturnPct, null);
  });
});

describe("returns: since inception", () => {
  it("measures the benchmark from the first month-end, matching the golden answer (Q037: 27.04 vs 33.63)", async () => {
    const accs = (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE portfolio_id='PF02' AND account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id);
    const r = await performance(accs, "SI", "BM_BROAD");
    near(r.returnPct, 27.04);
    near(r.benchmarkReturnPct, 33.63);
    assert.equal(r.from, "2024-12-31");
  });
});

describe("access control", () => {
  it("an RM cannot open another RM's investor", async () => {
    const rm = await loadPrincipal("U004");
    await assert.rejects(resolveScope(rm, { kind: "investor", id: "INV001" }), AccessDenied);
    const ok = await resolveScope(rm, { kind: "investor", id: "INV006" });
    assert.ok(ok.accountIds.length > 0);
  });

  it("a PM sees only their portfolios", async () => {
    const pm = await loadPrincipal("U001");
    const accs = await accessibleAccounts(pm);
    const pf = await q<{ portfolio_id: string }>("SELECT DISTINCT portfolio_id FROM account_master WHERE account_id = ANY($1::text[])", [accs]);
    assert.deepEqual(pf.map((r) => r.portfolio_id).sort(), ["PF01", "PF04", "PF05"]);
  });

  it("a duplicate record with no accounts is still viewable by the RM it was granted to", async () => {
    const rm = await loadPrincipal("U003");
    const events: any[] = [];
    await runAgent({ principal: rm, message: "Who is INV016 Rajesh K. Menon?" }, (e) => events.push(e), { engine: "offline" });
    const text = events.filter((e) => e.type === "text").map((e) => e.delta).join(" ");
    assert.match(text, /duplicate of INV003/);
  });

  it("an analyst gets no PII", async () => {
    assert.equal((await loadPrincipal("U006")).pii, false);
  });

  it("an admin cannot use Ask SECUREA", async () => {
    const admin = await loadPrincipal("U010");
    const events: any[] = [];
    await runAgent({ principal: admin, message: "show all holdings" }, (e) => events.push(e));
    assert.match(events.find((e) => e.type === "text")?.delta, /does not have access/);
  });

  it("trades and money movement are always refused", async () => {
    const rm = await loadPrincipal("U003");
    const events: any[] = [];
    await runAgent({ principal: rm, message: "Buy 500 shares of ARUNBANK", investorId: "INV001" }, (e) => events.push(e), { engine: "offline" });
    const block = events.find((e) => e.type === "block" && e.block.type === "actions");
    assert.equal(block.block.actions[0].allowed, false);
  });
});

describe("data-confidence score", () => {
  const high: Finding = { category: "UNIT_ERROR", key: "x", severity: "high", summary: "" };
  const low: Finding = { ...high, key: "y", severity: "low" };

  it("is 100 with no findings and falls with weighted findings", () => {
    assert.equal(dataConfidence([]).score, 100);
    assert.ok(dataConfidence([high]).score < 100);
    assert.ok(dataConfidence([high]).penalty > dataConfidence([low]).penalty);
    assert.equal(dataConfidence(Array.from({ length: 500 }, () => high)).score, 0);
  });

  it("an unregistered category still costs one weight unit", () => {
    assert.equal(dataConfidence([{ category: "NEW_THING", key: "k", severity: "high", summary: "" }]).penalty, 0.5);
  });

  it("the investor profile carries a score: lower for INV008 (KYC expired, frozen accounts) than for INV002", async () => {
    const rm = await loadPrincipal("U004");
    const a = await investorProfile(rm, "INV008");
    const b = await investorProfile(rm, "INV002");
    assert.ok(a.dataConfidence.score < b.dataConfidence.score, `${a.dataConfidence.score} vs ${b.dataConfidence.score}`);
  });
});
