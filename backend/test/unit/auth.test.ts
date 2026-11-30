// PF-04/05: password login, lockout, token verification, demo header rules and CLIENT isolation.
// Runs on its own throwaway database with minimal fixture tables.
process.env.PG_DB_NAME = `securea_test_auth_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.AUTH_SECRET = "test-secret-0123456789abcdef";
delete process.env.AUTH_MODE;

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import Fastify from "fastify";

const { getDb, closeDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const { AccessDenied, accessibleInvestors } = await import("../../src/auth/principal.js");
const { principalOf } = await import("../../src/auth/request.js");
const authRoutes = await import("../../src/routes/auth.js");

const app = Fastify();
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof AccessDenied) return reply.code(403).send({ error: err.message });
  if (typeof err.statusCode === "number" && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
  reply.code(500).send({ error: err.message });
});
app.get("/whoami", async (req) => (await principalOf(req)).userId);
app.get("/api/documents/:id/file", async (req) => (await principalOf(req)).userId);

before(async () => {
  const db = await getDb();
  await db.exec(`
    CREATE TABLE public.users (user_id text, full_name text, role_id text, status text, email text);
    CREATE TABLE public.roles (role_id text, role_name text);
    CREATE TABLE public.role_capabilities (role_id text, capability text, allowed text);
    CREATE TABLE public.user_permissions (user_id text, scope_type text, scope_id text, access_level text, pii_visible text);
    CREATE TABLE public.investor_master (investor_id text, investor_name text, rm_user_id text);
    CREATE TABLE public.account_master (account_id text, investor_id text, portfolio_id text, account_type text);
    CREATE TABLE public.account_holders (account_id text, investor_id text);
    INSERT INTO users VALUES ('U001','Asha RM','ROLE_RM','ACTIVE','asha@securea.demo'), ('U009','Old','ROLE_RM','INACTIVE',null);
    INSERT INTO roles VALUES ('ROLE_RM','Relationship Manager');
    INSERT INTO role_capabilities VALUES ('ROLE_RM','VIEW_PORTFOLIO_DATA','Y');
    INSERT INTO user_permissions VALUES ('U001','ALL','ALL','READ','Y');
    INSERT INTO investor_master VALUES ('INV001','One'),('INV002','Two'),('INV003','Three'),('INV004','Four');
    INSERT INTO account_master VALUES ('A1','INV001','P1','PMS_DISCRETIONARY'),('A2','INV002','P1','PMS_DISCRETIONARY');
  `);
  await migrate();
  await authRoutes.register(app);
});

after(async () => {
  await app.close();
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

const login = (body: any) => app.inject({ method: "POST", url: "/api/auth/login", payload: body });

describe("auth", () => {
  it("seeds demo credentials for active users only and logs in by id or email", async () => {
    const r = await login({ userId: "U001", password: "demo@123" });
    assert.equal(r.statusCode, 200);
    const tok = r.json().token;
    assert.equal((await app.inject({ url: "/whoami", headers: { authorization: `Bearer ${tok}` } })).body, "U001");
    assert.equal((await login({ email: "asha@securea.demo", password: "demo@123" })).statusCode, 200);
    assert.equal((await login({ userId: "U009", password: "demo@123" })).statusCode, 401);
  });

  it("rejects bad input with 400 and a bad password with 401", async () => {
    assert.equal((await login({ password: "x" })).statusCode, 400);
    assert.equal((await login({ userId: "U001" })).statusCode, 400);
    assert.equal((await login({ userId: "U001", password: "nope" })).statusCode, 401);
  });

  it("locks after 5 failures", async () => {
    const db = await getDb();
    await db.query("UPDATE app.user_credentials SET failed_attempts = 0, locked_until = NULL WHERE user_id = 'CL-INV003'");
    for (let i = 0; i < 5; i++) await login({ userId: "CL-INV003", password: "wrong" });
    assert.equal((await login({ userId: "CL-INV003", password: "demo@123" })).statusCode, 423);
  });

  it("refuses missing, tampered and expired tokens", async () => {
    assert.equal((await app.inject({ url: "/whoami" })).statusCode, 401);
    const tok = (await login({ userId: "U001", password: "demo@123" })).json().token as string;
    const [h, b, s] = tok.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, "base64url").toString()), sub: "U999" })).toString("base64url");
    assert.equal((await app.inject({ url: "/whoami", headers: { authorization: `Bearer ${h}.${forged}.${s}` } })).statusCode, 401);
    const body = Buffer.from(JSON.stringify({ sub: "U001", exp: 1 })).toString("base64url");
    const sig = crypto.createHmac("sha256", process.env.AUTH_SECRET!).update(`${h}.${body}`).digest("base64url");
    assert.equal((await app.inject({ url: "/whoami", headers: { authorization: `Bearer ${h}.${body}.${sig}` } })).statusCode, 401);
  });

  it("accepts the demo header only in demo mode", async () => {
    assert.equal((await app.inject({ url: "/whoami", headers: { "x-user-id": "U001" } })).statusCode, 200);
    process.env.AUTH_MODE = "jwt";
    try {
      assert.equal((await app.inject({ url: "/whoami", headers: { "x-user-id": "U001" } })).statusCode, 401);
    } finally {
      delete process.env.AUTH_MODE;
    }
    assert.equal((await app.inject({ url: "/whoami?user=U001" })).statusCode, 401);
  });

  it("download tokens work only for their path", async () => {
    const tok = (await login({ userId: "U001", password: "demo@123" })).json().token;
    const dl = (await app.inject({ url: "/api/auth/download-token?path=/api/documents/D1/file", headers: { authorization: `Bearer ${tok}` } })).json().token;
    assert.equal((await app.inject({ url: `/api/documents/D1/file?dl=${dl}` })).body, "U001");
    assert.equal((await app.inject({ url: `/api/documents/D2/file?dl=${dl}` })).statusCode, 401);
    assert.equal((await app.inject({ url: `/whoami`, headers: { authorization: `Bearer ${dl}` } })).statusCode, 401);
  });

  it("a CLIENT sees exactly their own investor", async () => {
    const r = await login({ userId: "CL-INV001", password: "demo@123" });
    assert.equal(r.statusCode, 200);
    const me = (await app.inject({ url: "/api/auth/me", headers: { authorization: `Bearer ${r.json().token}` } })).json();
    assert.equal(me.role, "CLIENT");
    assert.deepEqual(me.investors, ["INV001"]);
    const p = await principalOf({ headers: { authorization: `Bearer ${r.json().token}` } });
    assert.deepEqual(await accessibleInvestors(p), ["INV001"]);
  });
});
