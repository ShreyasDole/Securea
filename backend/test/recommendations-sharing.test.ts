// Recommendations (portfolio and client pages, and the get_recommendations Ask tool) and report sharing
// (internal shares, release outside the firm with Compliance approval, and the read-only get_report_sharing tool).
// Runs on a private database built from the CSVs (see doc-helpers.ts). The tools run through the offline planner, so no Gemini key is needed.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { isolateStores } from "./doc-helpers.js";

const iso = isolateStores();
const { closeDb, q } = await import("../src/db/client.js");
const { loadAll } = await import("../src/db/load.js");
const { httpErrorHandler } = await import("../src/http-errors.js");
const { principalOf } = await import("../src/auth/request.js");
const { registerApprovalRoutes } = await import("../src/routes/local-approvals.js");
const { registerReportRoutes } = await import("../src/routes/reports.js");
const decisionRoutes = await import("../src/routes/decisions.js");
const recRoutes = await import("../src/routes/recommendations.js");
const sharingRoutes = await import("../src/routes/report-sharing.js");
const { offlineAsk } = await import("./helpers.js");

const app = Fastify();
before(async () => {
  await loadAll(() => {});
  app.setErrorHandler(httpErrorHandler({ error: () => {} }));
  registerApprovalRoutes(app, principalOf);
  await registerReportRoutes(app, principalOf);
  await decisionRoutes.register(app);
  await recRoutes.register(app);
  await sharingRoutes.register(app);
  await app.ready();
});
after(async () => {
  await app.close();
  await closeDb();
  await iso.cleanup();
});

async function call(user: string, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
  const res = await app.inject({ method, url, headers: { "x-user-id": user }, payload: body as any });
  let json: any = null;
  try { json = res.json(); } catch { /* not JSON */ }
  return { status: res.statusCode, json };
}
const one = async (sql: string, params: unknown[] = []) => (await q<any>(sql, params))[0];

// ── recommendations ──────────────────────────────────────────────────────────

describe("portfolio recommendations", () => {
  it("a breach in PF04 gives a high-priority rebalance recommendation that a PM can draft and Compliance only sees", async () => {
    const pm = await call("U001", "GET", "/api/portfolios/PF04/recommendations");
    assert.equal(pm.status, 200, JSON.stringify(pm.json));
    const rebal = pm.json.items.find((i: any) => i.id === "REBAL:PF04");
    assert.ok(rebal, "a rebalance recommendation");
    assert.equal(rebal.priority, "high");
    assert.equal(rebal.action.kind, "DECISION");
    assert.equal(rebal.action.type, "REBALANCE");
    assert.equal(pm.json.canAct, true);
    assert.ok(rebal.evidence.length > 0, "it shows the rule and the numbers behind it");
    assert.equal(pm.json.items[0].priority, "high", "most urgent first");
    const co = await call("U007", "GET", "/api/portfolios/PF04/recommendations");
    assert.equal(co.status, 200);
    assert.equal(co.json.canAct, false, "Compliance cannot prepare proposals");
  });

  it("a portfolio the caller is not authorised for is a 403, and an unknown one a 404", async () => {
    assert.equal((await call("U002", "GET", "/api/portfolios/PF04/recommendations")).status, 403);
    assert.equal((await call("U001", "GET", "/api/portfolios/PF99/recommendations")).status, 404);
  });

  it("drafting from a recommendation records the link, blocks a duplicate, and frees it once withdrawn", async () => {
    const d = await call("U001", "POST", "/api/decisions", { type: "REBALANCE", portfolioId: "PF04", recommendationId: "REBAL:PF04" });
    assert.equal(d.status, 200, JSON.stringify(d.json));
    assert.equal(d.json.recommendationId, "REBAL:PF04");
    const dup = await call("U001", "POST", "/api/decisions", { type: "REBALANCE", portfolioId: "PF04", recommendationId: "REBAL:PF04" });
    assert.equal(dup.status, 409);
    assert.match(dup.json.error, new RegExp(`${d.json.id} is already open`));
    const after = (await call("U001", "GET", "/api/portfolios/PF04/recommendations")).json.items.find((i: any) => i.id === "REBAL:PF04");
    assert.equal(after.decisions[0].id, d.json.id);
    assert.equal(after.decisions[0].open, true);
    assert.equal((await call("U001", "POST", `/api/decisions/${d.json.id}/actions`, { action: "WITHDRAW", note: "test" })).json.stage, "WITHDRAWN");
    const freed = (await call("U001", "GET", "/api/portfolios/PF04/recommendations")).json.items.find((i: any) => i.id === "REBAL:PF04");
    assert.equal(freed.decisions[0].open, false);
    assert.equal((await call("U001", "POST", "/api/decisions", { type: "REBALANCE", portfolioId: "PF04", recommendationId: "REBAL:PF04" })).status, 200, "can be drafted again");
  });

  it("for every portfolio, a decision recommendation exists exactly when the mandate engine finds a hard breach (and a near-limit rule never starts one)", async () => {
    const { checkMandate } = await import("../src/domain/mandate.js");
    const pfs = (await q<any>("SELECT portfolio_id FROM portfolio_master ORDER BY 1")).map((r) => r.portfolio_id);
    assert.ok(pfs.length >= 4);
    let sawHard = false;
    for (const pf of pfs) {
      const accs = (await q<any>("SELECT account_id FROM account_master WHERE portfolio_id = $1 AND account_type = 'PMS_DISCRETIONARY'", [pf])).map((r) => r.account_id);
      if (!accs.length) continue;
      const rules = await checkMandate(accs);
      const hard = rules.some((r) => r.status === "BREACH" && r.severity === "HARD");
      const near = rules.some((r) => r.status === "NEAR");
      const res = await call("U007", "GET", `/api/portfolios/${pf}/recommendations`); // Compliance sees every account
      assert.equal(res.status, 200, `${pf}: ${JSON.stringify(res.json)}`);
      const decisionItems = res.json.items.filter((i: any) => i.action?.kind === "DECISION");
      assert.equal(decisionItems.length > 0, hard, `${pf}: decision recommendations should exist iff there is a hard breach`);
      assert.equal(res.json.items.some((i: any) => i.id === `NEAR:${pf}`), near, `${pf}: near-limit item iff a rule is near`);
      assert.ok(res.json.items.filter((i: any) => i.id.startsWith("NEAR:")).every((i: any) => i.action?.kind !== "DECISION"));
      if (hard) sawHard = true;
    }
    assert.ok(sawHard, "the dataset has at least one portfolio with a hard breach");
  });
});

describe("client recommendations", () => {
  it("carry the portfolio breach, and add client-level items; never for a role without investor data", async () => {
    const inv = (await one("SELECT investor_id FROM account_master WHERE portfolio_id = 'PF04' LIMIT 1")).investor_id;
    const r = await call("U001", "GET", `/api/clients/${inv}/recommendations`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.items.some((i: any) => i.id === "REBAL:PF04"), "the same id as on the portfolio page, so one decision serves both");
    assert.ok(r.json.items.every((i: any) => ["high", "medium", "low"].includes(i.priority)));
    assert.equal((await call("U006", "GET", `/api/clients/${inv}/recommendations`)).status, 403, "an analyst has no named-client access");
    assert.equal((await call("U001", "GET", "/api/clients/INV999/recommendations")).status, 404);
  });

  it("a client outside the caller's scope is a 403", async () => {
    const own = new Set((await q<any>("SELECT investor_id FROM account_master WHERE portfolio_id = 'PF04'")).map((r) => r.investor_id));
    const other = (await q<any>("SELECT DISTINCT investor_id FROM account_master WHERE account_type = 'PMS_DISCRETIONARY' ORDER BY 1")).map((r) => r.investor_id).find((i) => !own.has(i));
    assert.ok(other);
    // U002 covers other strategies only; a client who sits wholly in PF04 is outside their scope
    const inPf04 = [...own][0];
    assert.equal((await call("U002", "GET", `/api/clients/${inPf04}/recommendations`)).status, 403);
  });
});

describe("get_recommendations (Ask)", () => {
  it("answers 'what should we do about PF04' offline with a table, the method, and a statement that nothing was drafted", async () => {
    const r = await offlineAsk("U001", "What should we do about PF04?");
    assert.ok(r.tools.includes("get_recommendations"), `tools: ${r.tools}`);
    const t = r.blocks.find((b: any) => b.type === "table" && /Recommendations/.test(b.title));
    assert.ok(t, "a recommendations table");
    assert.ok(t.rows.length >= 1);
    assert.match(r.text, /rule-based|not a model/i);
    assert.match(r.text, /nothing has been drafted|Nothing has been drafted/i);
  });

  it("with no portfolio or client named, it covers every portfolio the user can see (and only those)", async () => {
    const { toolByName } = await import("../src/tools/index.js");
    const { loadPrincipal } = await import("../src/auth/principal.js");
    const tool = toolByName.get("get_recommendations")!;
    const pm = await tool.run({}, { principal: await loadPrincipal("U001") });
    assert.ok((pm.data as any).items.some((i: any) => i.id === "REBAL:PF04"), "U001 covers PF04");
    assert.ok(!(pm.data as any).items.some((i: any) => /:PF02$/.test(i.id)), "but PF02 belongs to another PM");
    const co = await tool.run({}, { principal: await loadPrincipal("U007") });
    assert.ok((co.data as any).count >= (pm.data as any).count, "Compliance sees at least as much");
    assert.equal((co.data as any).youCanDraft, false);
  });

  it("never creates a decision", async () => {
    const before = (await one("SELECT count(*)::int n FROM app.decisions")).n;
    await offlineAsk("U001", "Recommendations for PF04");
    assert.equal((await one("SELECT count(*)::int n FROM app.decisions")).n, before);
  });

  it("refuses a scope it cannot serve and a role that may not see the client", async () => {
    const { toolByName } = await import("../src/tools/index.js");
    const { loadPrincipal } = await import("../src/auth/principal.js");
    const tool = toolByName.get("get_recommendations")!;
    const pm = { principal: await loadPrincipal("U001") };
    await assert.rejects(tool.run({ scope_kind: "account", scope_id: "ACC001" }, pm), /one portfolio or one client/);
    await assert.rejects(tool.run({ scope_kind: "portfolio", scope_id: "bad id!" }, pm), /portfolio id looks like/);
    const analyst = { principal: await loadPrincipal("U006") };
    await assert.rejects(tool.run({ scope_kind: "investor", scope_id: "INV001" }, analyst), /VIEW_INVESTOR_PII/);
    assert.ok((await tool.run({ scope_kind: "portfolio", scope_id: "PF04" }, analyst)).blocks!.length, "an analyst can see portfolio-level recommendations (no client names)");
  });
});

// ── report sharing ───────────────────────────────────────────────────────────

describe("sharing a report inside the firm", () => {
  let rpt = "";
  before(async () => {
    const r = await call("U001", "POST", "/api/reports", { type: "PORTFOLIO_REVIEW", scope_kind: "portfolio", scope_id: "PF04" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    rpt = r.json.reportId;
  });

  it("shares only with people who can already see what it covers, and says why it skipped the rest", async () => {
    const r = await call("U001", "POST", `/api/reports/${rpt}/share`, { userIds: ["U002", "U006", "U007", "U001", "U999", "U006"], note: "For Monday" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.shared.map((s: any) => s.sharedWith).sort(), ["U006", "U007"], "U006 twice is one share");
    const why = Object.fromEntries(r.json.skipped.map((s: any) => [s.userId, s.reason]));
    assert.match(why.U002, /cannot see what this report covers/);
    assert.match(why.U001, /That is you/);
    assert.match(why.U999, /No such active user/);
  });

  it("recipients see it under 'shared with me'; others do not", async () => {
    const inbox = (await call("U007", "GET", "/api/report-shares")).json;
    assert.equal(inbox[0].id, rpt);
    assert.equal(inbox[0].note, "For Monday");
    assert.deepEqual((await call("U002", "GET", "/api/report-shares")).json, []);
    assert.equal((await call("U006", "GET", `/api/reports/${rpt}`)).status, 200, "a recipient can open it");
  });

  it("validates the request", async () => {
    assert.equal((await call("U001", "POST", `/api/reports/${rpt}/share`, { userIds: [] })).status, 400);
    assert.equal((await call("U001", "POST", `/api/reports/${rpt}/share`, {})).status, 400);
    assert.equal((await call("U001", "POST", "/api/reports/RPT99999/share", { userIds: ["U007"] })).status, 404);
  });

  it("only the owner, the sharer or the recipient can remove a share", async () => {
    assert.equal((await call("U006", "DELETE", `/api/reports/${rpt}/shares/U007`)).status, 403, "another recipient cannot");
    assert.equal((await call("U006", "DELETE", `/api/reports/${rpt}/shares/U006`)).status, 200, "the recipient can leave");
    assert.equal((await call("U001", "DELETE", `/api/reports/${rpt}/shares/U007`)).status, 200, "the owner can remove");
    assert.equal((await call("U001", "DELETE", `/api/reports/${rpt}/shares/U007`)).status, 404, "already gone");
  });
});

describe("sending a report outside the firm", () => {
  let rpt = "";
  let rel: any;
  const ask = (user: string, body: any) => call(user, "POST", `/api/reports/${rpt}/releases`, body);
  const valid = { recipientName: "Asha Verma", recipientOrg: "Verma Family Office", recipientEmail: "asha@vfo.example", formats: ["pdf"], message: "Quarterly review" };
  before(async () => {
    rpt = (await call("U001", "POST", "/api/reports", { type: "PORTFOLIO_REVIEW", scope_kind: "portfolio", scope_id: "PF04" })).json.reportId;
  });

  it("policy: only a PM or RM can ask; the input must be sound", async () => {
    await call("U001", "POST", `/api/reports/${rpt}/share`, { userIds: ["U006"] });
    assert.equal((await ask("U006", valid)).status, 403, "an analyst can open it but may not ask to send it out");
    assert.equal((await ask("U001", { ...valid, recipientName: "" })).status, 409);
    assert.equal((await ask("U001", { ...valid, recipientEmail: "nope" })).status, 409);
    assert.equal((await ask("U001", { ...valid, formats: ["exe"] })).status, 409);
  });

  it("a request goes to Compliance; a duplicate for the same recipient is refused while it waits", async () => {
    const r = await ask("U001", valid);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    rel = r.json;
    assert.equal(rel.state, "PENDING");
    assert.equal(rel.recipientEmail, "asha@vfo.example");
    const dup = await ask("U001", { ...valid, recipientEmail: "ASHA@vfo.example" });
    assert.equal(dup.status, 409);
    assert.match(dup.json.error, /already waiting for approval/);
    const policy = await one("SELECT approver_roles FROM app.local_approvals WHERE id = $1", [rel.approvalId]);
    assert.equal(policy.approver_roles, "ROLE_COMPLIANCE");
  });

  it("it cannot be recorded as sent before it is approved", async () => {
    const r = await call("U001", "POST", `/api/reports/${rpt}/releases/${rel.id}/sent`, {});
    assert.equal(r.status, 409);
    assert.match(r.json.error, /not been approved/);
  });

  it("the requester, a PM and an RM cannot approve it; Compliance can", async () => {
    for (const u of ["U001", "U002", "U003"]) assert.equal((await call(u, "POST", `/api/approvals/${rel.approvalId}/decision`, { decision: "APPROVE" })).status, 403, u);
    const inbox = (await call("U007", "GET", "/api/report-releases")).json;
    const mine = inbox.find((x: any) => x.id === rel.id);
    assert.equal(mine.canDecide, true);
    assert.equal(mine.containsClientData, false);
    assert.equal((await call("U001", "GET", "/api/report-releases")).json.find((x: any) => x.id === rel.id).canDecide, false);
    const ok = await call("U007", "POST", `/api/approvals/${rel.approvalId}/decision`, { decision: "APPROVE", note: "Fine to send" });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
  });

  it("then only the requester can record it as sent, and only once", async () => {
    assert.equal((await call("U007", "POST", `/api/reports/${rpt}/releases/${rel.id}/sent`, {})).status, 403);
    const done = await call("U001", "POST", `/api/reports/${rpt}/releases/${rel.id}/sent`, { note: "Emailed" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.json.state, "SENT");
    assert.equal(done.json.decidedByName, "Pooja Sharma");
    assert.equal(done.json.decisionNote, "Fine to send");
    assert.equal((await call("U001", "POST", `/api/reports/${rpt}/releases/${rel.id}/sent`, {})).status, 409);
    const audit = await q<any>("SELECT outcome FROM app.audit_events WHERE action = 'REPORT_SEND_EXTERNAL' AND entity_id = $1", [rpt]);
    assert.ok(audit.some((a) => a.outcome === "ALLOWED"), "sending leaves an audit row");
  });

  it("a rejected release can never be recorded as sent, and the rejection reason is kept", async () => {
    const r = await ask("U001", { ...valid, recipientEmail: "other@vfo.example", recipientName: "Other Person" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const rej = await call("U007", "POST", `/api/approvals/${r.json.approvalId}/decision`, { decision: "REJECT", note: "Not a client" });
    assert.equal(rej.json.status, "REJECTED");
    const sent = await call("U001", "POST", `/api/reports/${rpt}/releases/${r.json.id}/sent`, {});
    assert.equal(sent.status, 409);
    assert.match(sent.json.error, /rejected this release/);
    const list = (await call("U001", "GET", `/api/reports/${rpt}/releases`)).json;
    const row = list.find((x: any) => x.id === r.json.id);
    assert.equal(row.state, "REJECTED");
    assert.equal(row.decisionNote, "Not a client");
    // and the blocked attempt is on the audit trail
    const blocked = await q<any>("SELECT 1 FROM app.audit_events WHERE action = 'REPORT_SEND_EXTERNAL' AND outcome = 'BLOCKED' AND entity_id = $1", [rpt]);
    assert.ok(blocked.length >= 1);
  });

  it("an investor summary is flagged as containing client data", async () => {
    const inv = (await one("SELECT investor_id FROM account_master WHERE portfolio_id = 'PF04' LIMIT 1")).investor_id;
    const gen = await call("U001", "POST", "/api/reports", { type: "INVESTOR_SUMMARY", scope_kind: "investor", scope_id: inv, investor_id: inv });
    assert.equal(gen.status, 201, JSON.stringify(gen.json));
    const r = await call("U001", "POST", `/api/reports/${gen.json.reportId}/releases`, { ...valid, recipientEmail: "client@example.org", recipientName: "The Client" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.containsClientData, true);
  });
});

describe("get_report_sharing (Ask)", () => {
  it("shows who a report is shared with and the release status, and cannot share or send", async () => {
    const r = await offlineAsk("U001", "Who did I share my reports with, and were any approved to send outside?");
    assert.ok(r.tools.includes("get_report_sharing"), `tools: ${r.tools}`);
    const t = r.blocks.find((b: any) => b.type === "table" && b.title === "Report sharing");
    assert.ok(t && t.rows.length >= 1);
    assert.ok(t.rows.some((row: any[]) => /Asha Verma: sent/.test(String(row[3]))), "the sent release is shown with its state");
    assert.match(r.text, /cannot share or send/i);
  });

  it("is read-only: it writes nothing, and a bad report id is refused", async () => {
    const shares = (await one("SELECT count(*)::int n FROM app.report_shares")).n;
    const rel = (await one("SELECT count(*)::int n FROM app.report_releases")).n;
    await offlineAsk("U001", "What is the sharing status of my reports?");
    assert.equal((await one("SELECT count(*)::int n FROM app.report_shares")).n, shares);
    assert.equal((await one("SELECT count(*)::int n FROM app.report_releases")).n, rel);
    const { toolByName } = await import("../src/tools/index.js");
    const { loadPrincipal } = await import("../src/auth/principal.js");
    const tool = toolByName.get("get_report_sharing")!;
    await assert.rejects(tool.run({ report_id: "nope" }, { principal: await loadPrincipal("U001") }), /report id looks like/);
    await assert.rejects(tool.run({ report_id: "RPT99999" }, { principal: await loadPrincipal("U001") }), /not one of your reports/);
  });
});
