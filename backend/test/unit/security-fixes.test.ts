// Security fixes: pure-logic checks (no database needed).
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.AUTH_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { isFilePath, clientPathAllowed, requireStaff } = await import("../../src/auth/request.js");
const { assertNoProtected, protectedFeaturesIn } = await import("../../src/predict/ml/fairness.js");
const { parseKey } = await import("../../src/twin/access.js");
const { AccessDenied } = await import("../../src/auth/principal.js");
const { authMode } = await import("../../src/auth/jwt.js");

describe("download tokens (M10)", () => {
  it("only file routes qualify", () => {
    assert.ok(isFilePath("/api/documents/DOC-1/file"));
    assert.ok(isFilePath("/api/reports/RPT-1.pdf"));
    assert.ok(!isFilePath("/api/workbench/audit"));
    assert.ok(!isFilePath("/api/documents/DOC-1"));
  });
});

describe("client isolation (H4)", () => {
  it("client logins reach portal routes only", () => {
    assert.ok(clientPathAllowed("/api/me"));
    assert.ok(clientPathAllowed("/api/clients/INV001/wallet"));
    assert.ok(!clientPathAllowed("/api/workbench/summary"));
    assert.ok(!clientPathAllowed("/api/predictions/INV001"));
    assert.ok(!clientPathAllowed("/api/approvals"));
  });
  it("requireStaff rejects CLIENT", () => {
    assert.throws(() => requireStaff({ role: "CLIENT" } as any), AccessDenied);
    assert.doesNotThrow(() => requireStaff({ role: "ROLE_RM" } as any));
  });
});

describe("protected attributes (M5)", () => {
  it("catches proxies and whole-word age, not average", () => {
    assert.deepEqual(protectedFeaturesIn(["marital_status", "client_gender", "age_years", "family_event_180d_marital", "pincode_zone"]).length, 5);
    assert.deepEqual(protectedFeaturesIn(["average_balance", "account_age_months", "log_wallet", "n_goals"]), ["account_age_months"].filter(() => false));
    assert.throws(() => assertNoProtected(["religion_code"]));
  });
});

describe("twin keys (H3/L1)", () => {
  it("bad JSON is a 400", () => {
    try { parseKey("{nope"); assert.fail("should throw"); } catch (e: any) { assert.equal(e.statusCode, 400); }
  });
});

describe("auth mode (H2)", () => {
  it("defaults to demo outside production and jwt in production", () => {
    const prev = { m: process.env.AUTH_MODE, n: process.env.NODE_ENV };
    delete process.env.AUTH_MODE; process.env.NODE_ENV = "development";
    assert.equal(authMode(), "demo");
    process.env.NODE_ENV = "production";
    assert.equal(authMode(), "jwt");
    process.env.NODE_ENV = prev.n ?? "test"; if (prev.m) process.env.AUTH_MODE = prev.m;
  });
});