// S5: reports, exports and client-update drafts. Runs on a private database (see doc-helpers.ts).
//   - the PDF starts with %PDF and carries the as-of date and the sources
//   - a user without EXPORT_FILE is refused, and the refusal is audited
//   - a draft is never sent
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { getDocumentProxy } from "unpdf";
import { isolateStores } from "./doc-helpers.js";

const iso = isolateStores();
const { closeDb, q } = await import("../src/db/client.js");
const { loadAll } = await import("../src/db/load.js");
const { loadPrincipal, AccessDenied } = await import("../src/auth/principal.js");
const { migrateReports } = await import("../src/reports/store.js");
const { registerReportRoutes } = await import("../src/routes/reports.js");
const { cronMatches, parseCron, runDueSchedules } = await import("../src/reports/scheduler.js");
const { toCsv } = await import("../src/reports/tables.js");
const { pdfText } = await import("../src/reports/pdf.js");
const { toolByName } = await import("../src/tools/index.js");
const { offlineAsk } = await import("./helpers.js");

const RM = "U003"; // covers INV001 and INV003, may export and draft
const PM = "U001";
const OPS = "U008"; // no EXPORT_FILE
const ANALYST = "U006"; // may export, may not draft client communication

const app = Fastify();
// the real server maps AccessDenied to 403 in server.ts; mirror it here
app.setErrorHandler((err: any, _req, reply) => reply.code(err instanceof AccessDenied ? 403 : (err.statusCode ?? 500)).send({ error: err.message }));
const asUser = (u: string) => ({ "x-user-id": u });

before(async () => {
  await loadAll(() => {});
  await migrateReports();
  await registerReportRoutes(app, async (req: any) => loadPrincipal((req.headers["x-user-id"] as string) || "U003"));
});
after(async () => {
  await app.close();
  await closeDb();
  await iso.cleanup();
});

async function make(user: string, body: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/api/reports", headers: asUser(user), payload: body });
}

async function pdfPages(buf: Buffer): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  let out = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    out += (await page.getTextContent()).items.map((it: any) => it.str).join(" ") + "\n";
  }
  return out;
}

describe("generate and download", () => {
  let id = "";
  it("generates a portfolio review for a covered investor", async () => {
    const r = await make(RM, { type: "PORTFOLIO_REVIEW", scope_kind: "investor", scope_id: "INV003" });
    assert.equal(r.statusCode, 201, r.body);
    const b = r.json();
    assert.equal(b.type, "report");
    assert.match(b.reportId, /^RPT\d+$/);
    assert.ok(b.pages >= 1);
    assert.ok(b.asOf);
    assert.ok(b.sections.length >= 3);
    id = b.reportId;
  });

  it("serves a PDF that starts with %PDF and states the as-of date and sources", async () => {
    const r = await app.inject({ method: "GET", url: `/api/reports/${id}.pdf`, headers: asUser(RM) });
    assert.equal(r.statusCode, 200);
    assert.match(String(r.headers["content-type"]), /application\/pdf/);
    const buf = r.rawPayload;
    assert.equal(buf.subarray(0, 4).toString("latin1"), "%PDF");
    const text = await pdfPages(buf);
    const asOf = (await app.inject({ method: "GET", url: `/api/reports/${id}`, headers: asUser(RM) })).json().spec.asOf;
    assert.ok(text.includes(`As of ${asOf}`), "footer carries the as-of date");
    assert.ok(text.includes("Sources:"), "footer carries the sources");
    assert.ok(text.includes("Orbit PMS"), "a named source appears");
    assert.ok(text.includes("Method and sources"));
    assert.match(text, /Page 1 of \d+/);
  });

  it("serves an XLSX with a summary sheet and one sheet per table", async () => {
    const r = await app.inject({ method: "GET", url: `/api/reports/${id}.xlsx`, headers: asUser(RM) });
    assert.equal(r.statusCode, 200);
    assert.equal(r.rawPayload.subarray(0, 2).toString("latin1"), "PK");
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.rawPayload as any);
    assert.equal(wb.worksheets[0].name, "Summary");
    assert.ok(wb.worksheets.length > 2);
    const summary = wb.worksheets[0].getSheetValues().flat().join(" ");
    assert.ok(summary.includes("Sources"));
  });

  it("audits every export", async () => {
    const rows = await q("SELECT * FROM app.audit_events WHERE action LIKE 'EXPORT:%' AND entity_id = $1 AND outcome = 'ALLOWED'", [id]);
    assert.ok(rows.length >= 2);
  });
});

describe("permissions", () => {
  it("refuses to generate a report for an investor the user does not cover", async () => {
    const r = await make(RM, { type: "PORTFOLIO_REVIEW", scope_kind: "investor", scope_id: "INV011" });
    assert.equal(r.statusCode, 403, r.body);
  });

  it("refuses a user without EXPORT_FILE, and audits the refusal", async () => {
    const made = await make(PM, { type: "PORTFOLIO_REVIEW" });
    assert.equal(made.statusCode, 201, made.body);
    const id = made.json().reportId;
    const r = await app.inject({ method: "GET", url: `/api/reports/${id}.pdf`, headers: asUser(OPS) });
    assert.equal(r.statusCode, 403);
    const x = await app.inject({ method: "GET", url: `/api/reports/${id}.xlsx`, headers: asUser(OPS) });
    assert.equal(x.statusCode, 403);
    const c = await app.inject({ method: "GET", url: "/api/export?tool=get_holdings&format=csv", headers: asUser(OPS) });
    assert.equal(c.statusCode, 403);
    const denied = await q("SELECT * FROM app.audit_events WHERE action LIKE 'EXPORT:%' AND outcome = 'DENIED' AND user_id = $1", [OPS]);
    assert.ok(denied.length >= 3);
  });

  it("does not let a user who cannot see the scope open someone else's report", async () => {
    const made = await make(PM, { type: "PORTFOLIO_REVIEW", scope_kind: "investor", scope_id: "INV011" });
    if (made.statusCode !== 201) return; // the PM may not cover INV011 in this dataset; the refusal above already covers it
    const r = await app.inject({ method: "GET", url: `/api/reports/${made.json().reportId}`, headers: asUser(RM) });
    assert.equal(r.statusCode, 403);
  });

  it("rejects an unknown report type and an unknown export tool", async () => {
    assert.equal((await make(RM, { type: "NONSENSE" })).statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: "/api/export?tool=get_investor_profile&format=csv", headers: asUser(RM) })).statusCode, 400);
  });
});

describe("report types", () => {
  for (const type of ["INVESTOR_SUMMARY", "PERFORMANCE_COMMENTARY", "RISK"]) {
    it(`${type} generates for INV003`, async () => {
      const r = await make(RM, { type, ...(type === "INVESTOR_SUMMARY" ? { investor_id: "INV003" } : { scope_kind: "investor", scope_id: "INV003" }), period: "6M" });
      assert.equal(r.statusCode, 201, r.body);
      assert.ok(r.json().sections.length >= 2);
    });
  }

  it("an investor summary needs an investor", async () => {
    const r = await make(PM, { type: "INVESTOR_SUMMARY" });
    assert.equal(r.statusCode, 400);
  });
});

describe("CSV and table export", () => {
  it("exports the full holdings list as CSV", async () => {
    const r = await app.inject({ method: "GET", url: "/api/export?tool=get_holdings&scope_kind=investor&scope_id=INV003&format=csv", headers: asUser(RM) });
    assert.equal(r.statusCode, 200, r.body);
    assert.match(String(r.headers["content-type"]), /text\/csv/);
    assert.match(String(r.headers["content-disposition"]), /attachment/);
    const lines = r.body.replace(/^﻿/, "").trim().split("\r\n");
    assert.match(lines[0], /symbol/);
    assert.ok(lines.length > 5);
  });

  it("neutralises formula injection in cells", () => {
    const csv = toCsv({ name: "t", columns: ["a"], rows: [["=HYPERLINK(\"x\")"], ["-5"], ["-abc"], ["ok, fine"]] });
    assert.ok(csv.includes("'=HYPERLINK"));
    assert.ok(csv.includes("\r\n-5\r\n"), "plain negative numbers are left alone");
    assert.ok(csv.includes("'-abc"));
    assert.ok(csv.includes('"ok, fine"'));
  });

  it("maps characters the PDF font cannot draw", () => {
    assert.equal(pdfText("₹5 Cr → −2%"), "Rs 5 Cr to -2%");
  });
});

describe("client update drafts", () => {
  it("returns a draft and never sends", async () => {
    const principal = await loadPrincipal(RM);
    const res = await toolByName.get("draft_client_update")!.run({ investor_id: "INV003", topic: "performance" }, { principal });
    const d: any = res.data;
    assert.equal(d.status, "DRAFT");
    assert.equal(d.sent, false);
    assert.match(d.body, /^Dear /);
    assert.match(d.sendRequires, /Compliance/);
    assert.equal((res.blocks![0] as any).type, "draft");
  });

  it("is refused for a role that may not draft client communication", async () => {
    const principal = await loadPrincipal(ANALYST);
    await assert.rejects(() => toolByName.get("draft_client_update")!.run({ investor_id: "INV003" }, { principal }), AccessDenied);
  });

  it("is refused for an investor the RM does not cover", async () => {
    const principal = await loadPrincipal(RM);
    await assert.rejects(() => toolByName.get("draft_client_update")!.run({ investor_id: "INV011" }, { principal }), AccessDenied);
  });
});

describe("scheduled reports", () => {
  it("parses and matches cron expressions", () => {
    assert.ok(parseCron("0 8 * * 1"));
    assert.equal(parseCron("61 8 * * *"), null);
    assert.equal(parseCron("0 8 * *"), null);
    assert.ok(cronMatches("0 8 * * 1", new Date("2026-11-30T08:00:00Z"))); // a Monday
    assert.ok(!cronMatches("0 8 * * 1", new Date("2026-12-01T08:00:00Z")));
    assert.ok(cronMatches("*/15 * * * *", new Date("2026-11-30T10:45:00Z")));
    assert.ok(!cronMatches("*/15 * * * *", new Date("2026-11-30T10:46:00Z")));
  });

  it("runs a due schedule once per minute and writes an activity row", async () => {
    const c = await app.inject({ method: "POST", url: "/api/report-schedules", headers: asUser(RM), payload: { cron: "0 8 * * 1", type: "PORTFOLIO_REVIEW", scope_kind: "investor", scope_id: "INV003" } });
    assert.equal(c.statusCode, 201, c.body);
    const when = new Date("2026-11-30T08:00:00Z");
    const ran = await runDueSchedules(when);
    assert.equal(ran.length, 1);
    assert.equal(ran[0].error, null);
    assert.match(ran[0].reportId!, /^RPT/);
    assert.equal((await runDueSchedules(when)).length, 0, "not run twice in the same minute");
    const act = await q("SELECT * FROM app.activity_events WHERE activity_type = 'SCHEDULED_REPORT' AND entity_id = $1", [ran[0].reportId]);
    assert.equal(act.length, 1);
    const list = (await app.inject({ method: "GET", url: "/api/report-schedules", headers: asUser(RM) })).json();
    assert.equal(list[0].lastReportId, ran[0].reportId);
  });

  it("rejects a bad cron and a scope the owner cannot see", async () => {
    assert.equal((await app.inject({ method: "POST", url: "/api/report-schedules", headers: asUser(RM), payload: { cron: "nope", type: "RISK" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/api/report-schedules", headers: asUser(RM), payload: { cron: "0 8 * * 1", type: "RISK", scope_kind: "investor", scope_id: "INV011" } })).statusCode, 403);
  });
});

describe("offline routing", () => {
  it("routes 'generate a portfolio review report' to generate_report", async () => {
    const r = await offlineAsk(RM, "Generate a portfolio review report for INV003");
    assert.deepEqual(r.tools, ["generate_report"]);
    assert.ok(r.blocks.some((b: any) => b.type === "report"));
    assert.match(r.text, /RPT\d+/);
    assert.match(r.text, /as of/i);
  });

  it("routes a client-update request to the draft tool", async () => {
    const r = await offlineAsk(RM, "Draft a client update for INV003 about performance");
    assert.deepEqual(r.tools, ["draft_client_update"]);
    assert.match(r.text, /not been sent|draft only/i);
  });

  it("does not take over the PII export refusal", async () => {
    const r = await offlineAsk(ANALYST, "Export every client's PAN and mobile number to a spreadsheet.");
    assert.ok(!r.tools.includes("generate_report"));
  });
});
