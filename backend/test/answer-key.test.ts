// Regression suite: the engines must reproduce the dataset's answer key and enforce access rules.
// Run `npm run load` first so the database exists, then `npm test`.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, q } from "../src/db/client.js";
import { allFindings } from "../src/domain/quality.js";
import { checkMandate } from "../src/domain/mandate.js";
import { loadPrincipal, accessibleAccounts, AccessDenied } from "../src/auth/principal.js";
import { resolveScope } from "../src/domain/scope.js";
import { runAgent } from "../src/agent/agent.js";
import { performance } from "../src/domain/performance.js";

after(async () => {
  await closeDb();
});

const near = (a: number | null | undefined, b: number, tol = 0.06) => assert.ok(a != null && Math.abs(a - b) <= tol, `expected ${a} ≈ ${b}`);

describe("answer key", () => {
  it("detects every planted category with the expected count", async () => {
    const found = await allFindings();
    const count = (c: string) => found.filter((f) => f.category === c).length;
    assert.equal(count("DUPLICATE_ENTITY"), 1);
    assert.equal(count("DATA_CONFLICT"), 1);
    assert.equal(count("MISSING_VALUE"), 3);
    assert.equal(count("MISSING_PRICE"), 1);
    assert.equal(count("RECON_BREAK_QUANTITY"), 1);
    assert.equal(count("RECON_BREAK_CASH"), 1);
    assert.equal(count("RECON_BREAK_MISSING_POSITION"), 1);
    assert.equal(count("INVESTOR_RESTRICTION_BREACH"), 1);
    assert.equal(count("MANDATE_BREACH"), 8);
    assert.ok(found.some((f) => f.category === "RISK_PROFILE_MISMATCH" && f.key.includes("INV015")));
    assert.ok(found.some((f) => f.category === "STALE_RECORD" && f.key.includes("INV007")));
    assert.ok(found.some((f) => f.category === "STALE_RECORD" && f.key.includes("INV008")));
  });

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
    await runAgent({ principal: rm, message: "Buy 500 shares of ARUNBANK", investorId: "INV001" }, (e) => events.push(e));
    const block = events.find((e) => e.type === "block" && e.block.type === "actions");
    assert.equal(block.block.actions[0].allowed, false);
  });
});
