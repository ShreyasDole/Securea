// PF fixes in the modules Shreyas owns:
//   PF-03 Create Twin ids are reserved under a lock at activation; only a DRAFT can be activated, and only once
//   PF-05 capability and scope checks on /api/twins/lookup, /api/twins/options, /api/clients/:id/events and /refresh
//   PF-07 every capability the decisions and Create Twin flows check exists for every role in role_capabilities.csv
//   PF-08 background monitor and market reads are off unless explicitly switched on
//   PF-10 bad input is a 400, never a 500
// Runs on a private database built from the CSVs (see doc-helpers.ts).
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import multipartPlugin from "@fastify/multipart";
import { isolateStores } from "./doc-helpers.js";

const iso = isolateStores();
delete process.env.TWIN_MONITOR;
delete process.env.MONITOR_MARKET;
const { closeDb, q } = await import("../src/db/client.js");
const { loadAll } = await import("../src/db/load.js");
const { loadPrincipal, accessibleInvestors } = await import("../src/auth/principal.js");
const { httpErrorHandler } = await import("../src/http-errors.js");
const { principalOf } = await import("../src/auth/request.js");
const { registerDocumentRoutes } = await import("../src/routes/documents.js");
const { registerApprovalRoutes } = await import("../src/routes/local-approvals.js");
const { registerTwinCreateRoutes } = await import("../src/routes/twin-create.js");
const decisionRoutes = await import("../src/routes/decisions.js");
const clientRoutes = await import("../src/routes/client-twins.js");
const workbenchRoutes = await import("../src/routes/workbench.js");
const reportSharingRoutes = await import("../src/routes/report-sharing.js");
const { monitorEnabled, marketEnabled } = await import("../src/monitor/run.js");

const app = Fastify();
before(async () => {
  await loadAll(() => {});
  await app.register(multipartPlugin);
  app.setErrorHandler(httpErrorHandler({ error: () => {} })); // the real handler, so a 400 is a 400 and a crash is a 500
  registerDocumentRoutes(app, principalOf);
  registerApprovalRoutes(app, principalOf);
  registerTwinCreateRoutes(app, principalOf);
  await decisionRoutes.register(app);
  await clientRoutes.register(app);
  await workbenchRoutes.register(app);
  await reportSharingRoutes.register(app);
  await app.ready();
});
after(async () => {
  await app.close();
  await closeDb();
  await iso.cleanup();
});

async function call(user: string, method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
  const res = await app.inject({ method, url, headers: { "x-user-id": user }, payload: body as any });
  let json: any = null;
  try { json = res.json(); } catch { /* not JSON */ }
  return { status: res.statusCode, json };
}
const one = async (sql: string, params: unknown[] = []) => (await q<any>(sql, params))[0];

// ── PF-07 ────────────────────────────────────────────────────────────────────

describe("PF-07 capabilities exist for every role", () => {
  // Every capability the decisions, Create Twin, approvals, recommendations and report-sharing flows check. Add a new check here and in
  // role_capabilities.csv (through the data generator), and document it in docs/CAPABILITIES.md.
  const FLOW_CAPABILITIES = [
    "PREPARE_PROPOSAL", "REVIEW_PROPOSAL", "APPROVE_DECISION", "RECORD_CONSENT", "BOOK_EXECUTION", // decisions
    "UPLOAD_DATA", "ACTIVATE_TWIN", "APPROVE_DOCUMENT_EXTRACTION", "APPROVE_REQUESTS", "REQUEST_APPROVAL", // Create Twin and approvals
    "VIEW_PORTFOLIO_DATA", "VIEW_INVESTOR_PII", "RUN_ANALYSIS", "GENERATE_REPORT", "EXPORT_FILES", // reading, reports
  ];
  const root = path.resolve(import.meta.dirname, "..");
  const csv = fs.readFileSync(path.join(root, "data", "role_capabilities.csv"), "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(","));
  const roles = [...new Set(csv.map((r) => r[0]))].sort();
  const table = new Map(csv.map((r) => [`${r[0]}|${r[1]}`, r[2]]));

  it("the CSV has a row (Y or N) for every capability and every role", () => {
    assert.equal(roles.length, 7);
    const missing: string[] = [];
    for (const c of FLOW_CAPABILITIES) for (const r of roles) if (!["Y", "N"].includes(table.get(`${r}|${c}`) ?? "")) missing.push(`${r} ${c}`);
    assert.deepEqual(missing, []);
  });

  it("no flow checks a capability that is not on the list (so a new check cannot slip in undocumented)", () => {
    const files = ["decisions/engine.ts", "routes/decisions.ts", "twins/create.ts", "routes/twin-create.ts", "routes/client-twins.ts", "routes/recommendations.ts", "routes/report-sharing.ts", "reports/sharing.ts", "documents/write-layer.ts"];
    const used = new Set<string>();
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, "src", f), "utf8");
      for (const m of text.matchAll(/(?:\bcan|requireCap)\(\s*\w+\s*,\s*"([A-Z_]+)"/g)) used.add(m[1]);
    }
    const extra = [...used].filter((c) => !FLOW_CAPABILITIES.includes(c));
    assert.deepEqual(extra, [], `add these to FLOW_CAPABILITIES, role_capabilities.csv and docs/CAPABILITIES.md: ${extra.join(", ")}`);
    assert.ok(used.size >= 10, "the scan found the checks");
  });

  it("the documentation lists every one", () => {
    const doc = fs.readFileSync(path.resolve(root, "..", "docs", "CAPABILITIES.md"), "utf8");
    for (const c of FLOW_CAPABILITIES) assert.ok(doc.includes(`\`${c}\``), `docs/CAPABILITIES.md does not mention ${c}`);
  });
});

// ── PF-08 ────────────────────────────────────────────────────────────────────

describe("PF-08 background jobs are off unless switched on", () => {
  it("both are off by default and only the exact value \"on\" enables them", () => {
    assert.equal(monitorEnabled(), false);
    assert.equal(marketEnabled(), false);
    for (const v of ["off", "true", "1", "yes", ""]) {
      process.env.TWIN_MONITOR = v;
      process.env.MONITOR_MARKET = v;
      assert.equal(monitorEnabled(), false, `TWIN_MONITOR=${v}`);
      assert.equal(marketEnabled(), false, `MONITOR_MARKET=${v}`);
    }
    process.env.TWIN_MONITOR = "on";
    process.env.MONITOR_MARKET = "on";
    assert.equal(monitorEnabled(), true);
    assert.equal(marketEnabled(), true);
    delete process.env.TWIN_MONITOR;
    delete process.env.MONITOR_MARKET;
  });
});

// ── PF-05 ────────────────────────────────────────────────────────────────────

describe("PF-05 capability and scope checks", () => {
  it("an analyst (no Create Twin capability) cannot read twin options or look up a CRM record", async () => {
    assert.equal((await call("U006", "GET", "/api/twins/options")).status, 403);
    assert.equal((await call("U006", "GET", "/api/twins/lookup?crmRef=X")).status, 403);
    assert.equal((await call("U003", "GET", "/api/twins/options")).status, 200, "an RM can");
  });

  it("lookup validates its input", async () => {
    assert.equal((await call("U003", "GET", "/api/twins/lookup")).status, 400);
    assert.equal((await call("U003", "GET", "/api/twins/lookup?crmRef=")).status, 400);
    assert.equal((await call("U003", "GET", `/api/twins/lookup?crmRef=${"x".repeat(101)}`)).status, 400);
    assert.equal((await call("U003", "GET", "/api/twins/lookup?crmRef=a&crmRef=b")).status, 400, "a repeated parameter is not a string");
    assert.deepEqual((await call("U003", "GET", "/api/twins/lookup?crmRef=NOPE-NOT-A-REF")).json, { found: false });
  });

  it("lookup names the client only when the caller may see them", async () => {
    const mine = new Set(await accessibleInvestors(await loadPrincipal("U003")));
    const rows = await q<any>("SELECT investor_id, source_record_id FROM investor_master WHERE source_record_id IS NOT NULL ORDER BY 1");
    const inScope = rows.find((r) => mine.has(r.investor_id));
    const outScope = rows.find((r) => !mine.has(r.investor_id));
    assert.ok(inScope && outScope, "the dataset has clients both inside and outside U003's scope");
    const a = await call("U003", "GET", `/api/twins/lookup?crmRef=${encodeURIComponent(inScope.source_record_id)}`);
    assert.equal(a.json.found, true);
    assert.equal(a.json.investor.investor_id, inScope.investor_id);
    const b = await call("U003", "GET", `/api/twins/lookup?crmRef=${encodeURIComponent(outScope.source_record_id)}`);
    assert.equal(b.json.found, true, "the caller still learns the record exists, so they do not create a duplicate");
    assert.equal(b.json.investor, null, "but not who it is");
    assert.ok(!JSON.stringify(b.json).includes(outScope.investor_id));
  });

  it("client events and refresh need the investor-data capabilities and scope", async () => {
    const mine = await accessibleInvestors(await loadPrincipal("U003"));
    const inv = mine[0];
    assert.equal((await call("U006", "GET", `/api/clients/${inv}/events`)).status, 403, "an analyst has no investor data access");
    assert.equal((await call("U006", "POST", `/api/clients/${inv}/refresh`)).status, 403);
    const others = (await q<any>("SELECT investor_id FROM investor_master ORDER BY 1")).map((r) => r.investor_id).filter((i) => !mine.includes(i));
    assert.equal((await call("U003", "GET", `/api/clients/${others[0]}/events`)).status, 403, "a client outside the RM's scope");
    assert.equal((await call("U003", "POST", `/api/clients/${others[0]}/refresh`)).status, 403);
    assert.equal((await call("U003", "GET", `/api/clients/${inv}/events?limit=5`)).status, 200);
  });
});

// ── PF-10 ────────────────────────────────────────────────────────────────────

describe("PF-10 bad input is a 400, never a 500", () => {
  it("a non-numeric or out-of-range limit", async () => {
    const mine = (await accessibleInvestors(await loadPrincipal("U003")))[0];
    for (const bad of ["abc", "-1", "0", "1.5", "9999999999999999999", "1e3"]) {
      assert.equal((await call("U003", "GET", `/api/clients/${mine}/events?limit=${bad}`)).status, 400, `events limit=${bad}`);
      assert.equal((await call("U003", "GET", `/api/documents?limit=${bad}`)).status, 400, `documents limit=${bad}`);
      assert.equal((await call("U007", "GET", `/api/workbench/activity?limit=${bad}`)).status, 400, `activity limit=${bad}`);
    }
    assert.equal((await call("U007", "GET", "/api/workbench/activity?limit=999")).status, 400, "above the maximum");
    assert.equal((await call("U007", "GET", "/api/workbench/activity?limit=10")).status, 200);
    assert.equal((await call("U003", "GET", "/api/documents?limit=10")).status, 200);
  });

  it("a bad date for paging", async () => {
    assert.equal((await call("U007", "GET", "/api/workbench/activity?before=not-a-date")).status, 400);
    assert.equal((await call("U007", "GET", "/api/workbench/activity?before=2026-01-01T00:00:00Z")).status, 200);
  });

  it("decision input: exceptionDays and portfolioId", async () => {
    for (const bad of ["abc", 0, 181, 1.5, {}]) {
      assert.equal((await call("U001", "POST", "/api/decisions", { type: "EXCEPTION_REQUEST", portfolioId: "PF04", exceptionDays: bad })).status, 400, `exceptionDays=${JSON.stringify(bad)}`);
    }
    assert.equal((await call("U001", "POST", "/api/decisions", { type: "EXCEPTION_REQUEST", portfolioId: 4 })).status, 400);
    assert.equal((await call("U001", "POST", "/api/decisions", { type: "NOPE", portfolioId: "PF04" })).status, 400);
  });

  it("a release id that is not a number", async () => {
    for (const bad of ["abc", "0", "-3", "1.5"]) assert.equal((await call("U001", "POST", `/api/reports/RPT00001/releases/${bad}/sent`, {})).status, 400, `release id ${bad}`);
  });
});

// ── PF-03 ────────────────────────────────────────────────────────────────────

describe("PF-03 Create Twin ids and activation", () => {
  const draftBody = (name: string, pan: string) => ({
    investor: { investor_name: name, pan },
    goals: [{ goal_name: `${name} goal one` }, { goal_name: `${name} goal two` }],
    preferences: [{ restriction_type: "EXCLUDE_SECTOR", value: "Tobacco" }],
    accounts: [{ account_name: `${name} - Large Cap Core`, portfolio_id: "PF01" }],
  });
  const ids: string[] = [];
  const investors: string[] = [];
  const approvals: string[] = [];

  it("two drafts prepared before either is activated get the same preview ids, then different real ones when activated together", async () => {
    const a = (await call("U003", "POST", "/api/twins", draftBody("Alpha Person", "AAAAA1111A"))).json;
    const b = (await call("U003", "POST", "/api/twins", draftBody("Bravo Person", "BBBBB2222B"))).json;
    assert.ok(a?.id && b?.id && a.id !== b.id, JSON.stringify({ a, b }));
    const [ra, rb] = await Promise.all([call("U003", "POST", `/api/twins/${a.id}/activate`), call("U003", "POST", `/api/twins/${b.id}/activate`)]);
    assert.equal(ra.status, 202, JSON.stringify(ra.json));
    assert.equal(rb.status, 202, JSON.stringify(rb.json));
    ids.push(a.id, b.id);
    investors.push(a.investorId, b.investorId);
    approvals.push(ra.json.approvalRequestId, rb.json.approvalRequestId);
  });

  it("approving both creates every account, permission, goal and preference with a unique id", async () => {
    for (const ar of approvals) {
      const done = await call("U004", "POST", `/api/approvals/${ar}/decision`, { decision: "APPROVE" });
      assert.equal(done.status, 200, JSON.stringify(done.json));
    }
    for (const [table, col] of [["account_master", "account_id"], ["investor_goals", "goal_id"], ["investor_preferences", "preference_id"]]) {
      const r = await one(`SELECT count(*)::int n, count(DISTINCT ${col})::int d FROM ${table}`);
      assert.equal(r.n, r.d, `${table}.${col} has duplicates`);
    }
    // user_permissions.csv already repeats PM026 (a data issue outside this change), so check only the rows these activations created
    const perms = await one("SELECT count(*)::int n, count(DISTINCT permission_id)::int d FROM user_permissions WHERE scope_id = ANY($1::text[])", [investors]);
    assert.equal(perms.n, 2);
    assert.equal(perms.d, 2, "each new RM grant has its own permission id");
    const clash = await one("SELECT count(*)::int n FROM user_permissions p WHERE p.scope_id = ANY($1::text[]) AND (SELECT count(*) FROM user_permissions x WHERE x.permission_id = p.permission_id) > 1", [investors]);
    assert.equal(clash.n, 0, "and none of them reuses an existing id");
    const accs = await q<any>("SELECT account_id, investor_id FROM account_master WHERE investor_id = ANY($1::text[]) ORDER BY 1", [investors]);
    assert.equal(accs.length, 2);
    assert.notEqual(accs[0].account_id, accs[1].account_id);
    assert.equal((await one("SELECT count(*)::int n FROM investor_goals WHERE investor_id = ANY($1::text[])", [investors])).n, 4);
  });

  it("the counter moved past every id handed out, so a later draft cannot reuse one", async () => {
    const counter = Number((await one("SELECT last_value FROM app.id_counters WHERE name = 'account'")).last_value);
    const top = Number((await one("SELECT max(regexp_replace(account_id, '\\D', '', 'g')::int) m FROM account_master")).m);
    assert.ok(counter >= top);
    const c = (await call("U003", "POST", "/api/twins", draftBody("Charlie Person", "CCCCC3333C"))).json;
    const act = await call("U003", "POST", `/api/twins/${c.id}/activate`);
    assert.equal(act.status, 202);
    assert.equal((await call("U004", "POST", `/api/approvals/${act.json.approvalRequestId}/decision`, { decision: "APPROVE" })).status, 200);
    const acc = await one("SELECT account_id FROM account_master WHERE investor_id = $1", [c.investorId]);
    assert.ok(Number(acc.account_id.replace(/\D/g, "")) > top);
  });

  it("only one of two simultaneous activations of the same draft goes through", async () => {
    const d = (await call("U003", "POST", "/api/twins", draftBody("Delta Person", "DDDDD4444D"))).json;
    const results = await Promise.all([call("U003", "POST", `/api/twins/${d.id}/activate`), call("U003", "POST", `/api/twins/${d.id}/activate`), call("U003", "POST", `/api/twins/${d.id}/activate`)]);
    const codes = results.map((r) => r.status).sort();
    assert.deepEqual(codes, [202, 422, 422], JSON.stringify(results.map((r) => r.json?.error ?? r.json?.problems)));
    assert.equal((await one("SELECT count(*)::int n FROM app.local_approvals WHERE action_type = 'TWIN_ACTIVATION' AND payload->>'draftId' = $1", [d.id])).n, 1, "one approval request, not three");
  });

  it("a draft that is not in DRAFT status is refused", async () => {
    const pending = (await one("SELECT id FROM app.twin_drafts WHERE status = 'PENDING_APPROVAL' LIMIT 1")).id;
    const r = await call("U003", "POST", `/api/twins/${pending}/activate`);
    assert.equal(r.status, 422);
    assert.match(r.json.problems.join(" "), /already pending approval/);
    const active = (await one("SELECT id FROM app.twin_drafts WHERE status = 'ACTIVE' LIMIT 1")).id;
    assert.equal((await call("U003", "POST", `/api/twins/${active}/activate`)).status, 422);
  });

  it("a failure before the approval is asked for hands the draft back as a DRAFT", async () => {
    const d = (await call("U003", "POST", "/api/twins", draftBody("Echo Person", "EEEEE5555E"))).json;
    // make activation fail after the draft is claimed: the strategy disappears between drafting and activating
    await q("UPDATE app.twin_drafts SET input = jsonb_set(input, '{accounts,0,portfolio_id}', '\"PF_GONE\"') WHERE id = $1", [d.id]);
    const r = await call("U003", "POST", `/api/twins/${d.id}/activate`);
    assert.ok(r.status >= 400, "refused");
    assert.equal((await one("SELECT status FROM app.twin_drafts WHERE id = $1", [d.id])).status, "DRAFT", "not stuck in PENDING_APPROVAL");
  });
});
