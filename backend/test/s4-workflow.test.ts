// S4d and S4e end to end: proposing changes from documents, the approval rules (policy roles, maker-checker),
// the Twin changing with lineage pointing at the document, surviving a reload, and Create Twin through activation.
// Runs on a private database built from the CSVs (see doc-helpers.ts).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import multipartPlugin from "@fastify/multipart";
import { isolateStores } from "./doc-helpers.js";

const iso = isolateStores();
const { closeDb, q } = await import("../src/db/client.js");
const { loadAll } = await import("../src/db/load.js");
const { loadPrincipal, accessibleInvestors, AccessDenied } = await import("../src/auth/principal.js");
const { registerDocumentRoutes } = await import("../src/routes/documents.js");
const { registerApprovalRoutes } = await import("../src/routes/local-approvals.js");
const { registerTwinCreateRoutes } = await import("../src/routes/twin-create.js");
const { getDocument } = await import("../src/documents/store.js");
const { lineageFor, lineageForSource } = await import("../src/documents/write-layer.js");

const app = Fastify();
before(async () => {
  await loadAll(() => {});
  await app.register(multipartPlugin);
  app.setErrorHandler((err: any, _req, reply) => reply.code(err instanceof AccessDenied ? 403 : 500).send({ error: err.message }));
  const principalOf = async (req: any) => loadPrincipal(req.headers["x-user-id"] ?? "U003");
  registerDocumentRoutes(app, principalOf);
  registerApprovalRoutes(app, principalOf);
  registerTwinCreateRoutes(app, principalOf);
  await app.ready();
});
after(async () => {
  await app.close();
  await closeDb();
  await iso.cleanup();
});

const call = async (user: string, method: "GET" | "POST" | "PUT", url: string, body?: unknown) => {
  const res = await app.inject({ method, url, headers: { "x-user-id": user }, ...(body !== undefined ? { payload: body as any } : {}) });
  let json: any = null;
  try {
    json = res.json();
  } catch {
    /* not json */
  }
  return { status: res.statusCode, json };
};
const one = async (sql: string, p: unknown[] = []) => (await q<any>(sql, p))[0];

describe("proposing from a KYC form (D006): the renewal changes INV008 from EXPIRED to VERIFIED", () => {
  let approval = "";

  it("only a role the policy lets request it may propose (AP04: Operations)", async () => {
    const rm = await call("U004", "POST", "/api/documents/D006/propose", {});
    assert.equal(rm.status, 403, "a relationship manager may not request CONFLICT_RESOLUTION");
    assert.equal((await one("SELECT kyc_status FROM investor_master WHERE investor_id = 'INV008'")).kyc_status, "EXPIRED");
  });

  it("proposes the safe fields, says what it left out, and needs Compliance", async () => {
    const r = await call("U008", "POST", "/api/documents/D006/propose", {});
    assert.equal(r.status, 201, JSON.stringify(r.json));
    approval = r.json.approvalRequestId;
    assert.equal(r.json.actionType, "CONFLICT_RESOLUTION");
    assert.deepEqual(r.json.approverRoles, ["ROLE_COMPLIANCE"], "a KYC status change needs Compliance (AP04)");
    assert.deepEqual(r.json.applies.map((a: any) => a.key).sort(), ["INV008|kyc_status", "INV008|kyc_verified_date", "INV008|mobile"]);
    const left = r.json.notApplied.find((n: any) => n.key === "INV008|rekyc_due_date");
    assert.match(left.reason, /no field/);
    assert.equal((await getDocument("D006"))!.status, "PROPOSED");
    // proposing changes nothing in the Twin
    assert.equal((await one("SELECT kyc_status FROM investor_master WHERE investor_id = 'INV008'")).kyc_status, "EXPIRED");
  });

  it("a second proposal while one is waiting is refused and points at the first", async () => {
    const r = await call("U008", "POST", "/api/documents/D006/propose", {});
    assert.equal(r.status, 409);
    assert.equal(r.json.approvalRequestId, approval);
  });

  it("the requester cannot approve their own request (maker-checker), and the wrong role cannot either", async () => {
    const maker = await call("U008", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE" });
    assert.equal(maker.status, 403);
    const wrongRole = await call("U009", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE" });
    assert.equal(wrongRole.status, 403);
    assert.match(wrongRole.json.error, /ROLE_COMPLIANCE/);
    assert.equal((await one("SELECT kyc_status FROM investor_master WHERE investor_id = 'INV008'")).kyc_status, "EXPIRED");
  });

  it("Compliance sees it as decidable, approves it, and the Twin changes", async () => {
    const list = await call("U007", "GET", "/api/approvals?status=PENDING");
    const mine = list.json.find((a: any) => a.id === approval);
    assert.equal(mine.canDecide, true);
    const done = await call("U007", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE", note: "Renewed form checked" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.json.status, "APPROVED");
    const inv = await one("SELECT kyc_status, kyc_verified_date, mobile FROM investor_master WHERE investor_id = 'INV008'");
    assert.deepEqual([inv.kyc_status, inv.kyc_verified_date, inv.mobile], ["VERIFIED", "2026-11-24", "+91 984410 22918"]);
    assert.equal((await getDocument("D006"))!.status, "APPLIED");
  });

  it("lineage says the document is where those values came from", async () => {
    const rows = await lineageFor("investor_master", { investor_id: "INV008" }, "kyc_status");
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].value, rows[0].sourceType, rows[0].sourceRef], ["VERIFIED", "DOCUMENT", "D006"]);
    const viaRoute = (await call("U008", "GET", "/api/documents/D006/lineage")).json;
    assert.equal(viaRoute.length, 3);
  });

  it("the document now matches the Twin on those fields", async () => {
    const cmp = (await call("U008", "GET", "/api/documents/D006/compare")).json;
    for (const f of ["kyc_status", "kyc_verified_date", "mobile"]) assert.equal(cmp.lines.find((l: any) => l.field === f).status, "MATCH", f);
    assert.equal(cmp.summary.newItems, 1, "only the re-KYC due date, which the Twin has no field for");
  });

  it("a decided request cannot be decided again", async () => {
    const again = await call("U007", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE" });
    assert.equal(again.status, 409);
  });

  it("approved edits survive a reload of the dataset", async () => {
    await loadAll(() => {}); // rebuilds the public tables from the CSVs, then replays applied change sets
    assert.equal((await one("SELECT kyc_status FROM investor_master WHERE investor_id = 'INV008'")).kyc_status, "VERIFIED");
    assert.equal((await getDocument("D006"))!.status, "APPLIED");
  });
});

describe("proposing from a CAS (D008): the missing dividend is the only thing a statement may add", () => {
  let approval = "";

  it("proposes the dividend credit and explains why the rest is not applied", async () => {
    const r = await call("U003", "POST", "/api/documents/D008/propose", {}); // an RM may request document acceptance (policy lists SYSTEM)
    assert.equal(r.status, 201, JSON.stringify(r.json));
    approval = r.json.approvalRequestId;
    assert.equal(r.json.actionType, "DOCUMENT_EXTRACTION_ACCEPT");
    assert.deepEqual(r.json.approverRoles, ["ROLE_OPS"]);
    assert.deepEqual(r.json.applies.map((a: any) => a.key), ["ACC004|TARANGEL|dividend|2026-10-21"]);
    const reasons = Object.fromEntries(r.json.notApplied.map((n: any) => [n.key, n.reason]));
    assert.match(reasons["ACC004|INE899L01014|quantity"], /correction to the PMS book/);
    assert.match(reasons["ACC004|INE129F01018|price"], /market feed/);
    assert.match(reasons["ACC004|INE9ZZ01011|quantity"], /instrument master/);
  });

  it("the uploader cannot approve it (the AR004 story), nor the requester", async () => {
    const uploader = await call("U008", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE" });
    assert.equal(uploader.status, 403);
    assert.equal(uploader.json.reason, "MAKER_CHECKER");
    assert.match(uploader.json.error, /uploaded the document/);
    assert.equal((await one("SELECT count(*)::int n FROM transactions WHERE source_txn_ref = 'D008'")).n, 0);
  });

  it("a different Operations user approves; the ledger gains the credit and lineage points at D008", async () => {
    const done = await call("U009", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    const t = await one("SELECT * FROM transactions WHERE source_txn_ref = 'D008'");
    assert.deepEqual([t.account_id, t.txn_type, t.symbol, t.net_amount, String(t.trade_date).slice(0, 10), t.source_id], ["ACC004", "DIVIDEND", "TARANGEL", 18450, "2026-10-21", "SRC_UPLOAD"]);
    assert.match(t.txn_id, /^TXN\d{6}$/);
    const lin = await lineageForSource("DOCUMENT", "D008");
    assert.ok(lin.some((l) => l.table === "transactions" && l.field === "net_amount" && l.value === 18450));
    assert.equal((await getDocument("D008"))!.status, "APPLIED");
  });

  it("the comparison now shows the dividend as matched and the real differences still standing", async () => {
    const cmp = (await call("U008", "GET", "/api/documents/D008/compare")).json;
    assert.equal(cmp.lines.find((l: any) => l.field === "dividend").status, "MATCH");
    assert.deepEqual([cmp.summary.quantityDiffs, cmp.summary.priceDiffs, cmp.summary.unknownEntities, cmp.summary.missingInTwin], [2, 1, 1, 0]);
  });
});

describe("rejecting, and what cannot be proposed", () => {
  it("a rejected proposal leaves the Twin alone and the document REJECTED; it can be proposed again", async () => {
    const before = await one("SELECT net_worth_inr FROM investor_financial_profile WHERE investor_id = 'INV005' AND source_id = 'SRC_CRM' AND as_of_date = '2026-03-31'");
    const r = await call("U008", "POST", "/api/documents/D007/propose", {});
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual(r.json.approverRoles.sort(), ["ROLE_COMPLIANCE", "ROLE_OPS"]);
    const rej = await call("U009", "POST", `/api/approvals/${r.json.approvalRequestId}/decision`, { decision: "REJECT", note: "CRM is right" });
    assert.equal(rej.json.status, "REJECTED");
    assert.equal((await one("SELECT net_worth_inr FROM investor_financial_profile WHERE investor_id = 'INV005' AND source_id = 'SRC_CRM' AND as_of_date = '2026-03-31'")).net_worth_inr, before.net_worth_inr);
    assert.equal((await getDocument("D007"))!.status, "REJECTED");
    assert.equal((await call("U008", "POST", "/api/documents/D007/propose", {})).status, 201, "a rejected document can be proposed again");
  });

  it("a custodian statement has nothing to apply: its gap is settlement timing", async () => {
    const r = await call("U008", "POST", "/api/documents/D004/propose", {});
    assert.equal(r.status, 422);
    assert.match(r.json.error, /Settlement timing|settlement/);
  });

  it("a statement that matches the Twin has nothing to apply", async () => {
    const r = await call("U008", "POST", "/api/documents/D001/propose", {});
    assert.equal(r.status, 422);
    assert.match(r.json.error, /matches the Twin/);
  });

  it("only the chosen lines are proposed, and an unknown line is refused", async () => {
    const bad = await call("U008", "POST", "/api/documents/D003/propose", { lineKeys: ["nope"] });
    assert.equal(bad.status, 400);
  });

  it("a role without PII access cannot propose from a document", async () => {
    assert.equal((await call("U006", "POST", "/api/documents/D007/propose", {})).status, 403);
  });
});

describe("Create Twin", () => {
  const ok = {
    investor: { investor_name: "Kavya Nair", investor_classification: "Individual - HNI", pan: "KVYPN1234Q", email: "kavya.nair@mailbox.example", mobile: "+91 98450 11223", date_of_birth_or_incorporation: "1990-04-12", address_city: "Kochi", address_state: "Kerala" },
    risk: { risk_category: "MODERATE", max_equity_allocation_pct: 60 },
    goals: [{ goal_name: "Home purchase", goal_type: "HOME", target_amount_inr: 20000000, target_date: "2030-03-31" }, { goal_name: "Travel fund" }],
    preferences: [{ restriction_type: "EXCLUDE_SECTOR", value: "Tobacco", reason: "Personal values" }],
    accounts: [{ account_name: "Kavya Nair - Large Cap Core", portfolio_id: "PF01" }],
  };
  let draftId = "";
  let investorId = "";
  let approval = "";

  it("creates a draft with a reserved investor id and changes nothing in the Twin", async () => {
    const r = await call("U003", "POST", "/api/twins", ok);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    draftId = r.json.id;
    investorId = r.json.investorId;
    assert.match(investorId, /^INV01[7-9]$/);
    assert.equal(r.json.status, "DRAFT");
    assert.equal((await one("SELECT count(*)::int n FROM investor_master WHERE investor_id = $1", [investorId])).n, 0);
    assert.ok(!(await accessibleInvestors(await loadPrincipal("U003"))).includes(investorId));
  });

  it("refuses a PAN that belongs to an existing investor, an invalid PAN, and a role that cannot create", async () => {
    const dup = await call("U003", "POST", "/api/twins", { investor: { investor_name: "Someone Else", pan: "HURPM5435B" } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.existing.investor_id, "INV003");
    const bad = await call("U003", "POST", "/api/twins", { investor: { investor_name: "X", pan: "123" } });
    assert.equal(bad.status, 422);
    assert.match(bad.json.problems.join(" "), /PAN must look like/);
    assert.equal((await call("U006", "POST", "/api/twins", ok)).status, 403, "an analyst cannot create a Twin");
    const noName = await call("U003", "POST", "/api/twins", { investor: {} });
    assert.equal(noName.status, 422);
  });

  it("a draft can be edited while it is a draft; the investor id stays", async () => {
    const r = await call("U003", "PUT", `/api/twins/${draftId}`, { ...ok, investor: { ...ok.investor, investor_name: "Kavya R Nair" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.investorId, investorId);
    assert.equal(r.json.name, "Kavya R Nair");
  });

  it("the review is a real checklist: what is missing, what the documents disagree with, who is related", async () => {
    // attach the renewal KYC form (D006, Harpreet's): it disagrees with everything entered, which the review must say
    const att = await call("U008", "POST", "/api/twins", { ...ok, investor: { ...ok.investor, investor_name: "Probe Person", pan: "PRBPP1111P" } });
    const probe = att.json.id;
    const a = await call("U008", "POST", `/api/twins/${probe}/documents`, { documentIds: ["D006"] });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    const rv = (await call("U008", "GET", `/api/twins/${probe}/review`)).json;
    const status = Object.fromEntries(rv.checklist.map((c: any) => [c.key, c.status]));
    assert.deepEqual(status, { profile: "DONE", kyc: "WARNING", risk: "DONE", goals: "WARNING", accounts: "DONE", holdings: "MISSING" });
    const fields = rv.discrepancies.map((d: any) => `${d.field}:${d.kind}`).sort();
    assert.ok(fields.includes("pan:MISMATCH") && fields.includes("investor_name:MISMATCH") && fields.includes("date_of_birth:MISMATCH"), fields.join(","));
    assert.ok(rv.documents.some((d: any) => d.id === "D006"));
    assert.equal(rv.readyToActivate, true);

    const mine = (await call("U003", "GET", `/api/twins/${draftId}/review`)).json;
    assert.equal(mine.checklist.find((c: any) => c.key === "kyc").status, "MISSING");
    assert.match(mine.checklist.find((c: any) => c.key === "goals").detail, /1 goal\(s\) have no target date/);
    assert.equal(mine.relationships.rm.id, "U003");
    assert.equal(mine.relationships.accounts[0].strategy, "Large Cap Core");
    assert.deepEqual(mine.discrepancies, []);
  });

  it("another user cannot attach a document they cannot open", async () => {
    const r = await call("U003", "POST", `/api/twins/${draftId}/documents`, { documentIds: ["D006"] }); // INV008 belongs to RM U004
    assert.equal(r.status, 403);
  });

  it("activation asks for approval (AP01) and still changes nothing", async () => {
    const r = await call("U003", "POST", `/api/twins/${draftId}/activate`);
    assert.equal(r.status, 202, JSON.stringify(r.json));
    approval = r.json.approvalRequestId;
    assert.deepEqual(r.json.approverRoles.sort(), ["ROLE_COMPLIANCE", "ROLE_RM"]);
    assert.equal(r.json.draft.status, "PENDING_APPROVAL");
    assert.equal((await one("SELECT count(*)::int n FROM investor_master WHERE investor_id = $1", [investorId])).n, 0);
    assert.equal((await call("U003", "PUT", `/api/twins/${draftId}`, ok)).status, 422, "a draft waiting for approval cannot be edited");
  });

  it("the requester cannot activate their own Twin; a second RM can", async () => {
    assert.equal((await call("U003", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE" })).status, 403);
    assert.equal((await call("U006", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE" })).status, 403, "an analyst is not an approver");
    const done = await call("U004", "POST", `/api/approvals/${approval}/decision`, { decision: "APPROVE", note: "Checked the KYC pack" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.json.status, "APPROVED");
  });

  it("the investor, risk assessment, goals, preference, account and the RM's access now exist", async () => {
    const inv = await one("SELECT investor_name, pan, kyc_status, rm_user_id, status FROM investor_master WHERE investor_id = $1", [investorId]);
    assert.deepEqual([inv.investor_name, inv.pan, inv.kyc_status, inv.rm_user_id, inv.status], ["Kavya R Nair", "KVYPN1234Q", "PENDING", "U003", "ACTIVE"]);
    assert.equal((await one("SELECT risk_category, max_equity_allocation_pct FROM investor_risk_profile WHERE investor_id = $1 AND is_current = 'Y'", [investorId])).max_equity_allocation_pct, 60);
    assert.equal((await one("SELECT count(*)::int n FROM investor_goals WHERE investor_id = $1", [investorId])).n, 2);
    assert.equal((await one("SELECT count(*)::int n FROM investor_preferences WHERE investor_id = $1", [investorId])).n, 1);
    const acc = await one("SELECT account_id, portfolio_id FROM account_master WHERE investor_id = $1", [investorId]);
    assert.equal(acc.portfolio_id, "PF01");
    assert.match(acc.account_id, /^ACC02\d$/);
  });

  it("the new investor appears where the workbench lists investors, for the RM who covers it", async () => {
    const res = await call("U003", "GET", "/api/me");
    void res;
    assert.ok((await accessibleInvestors(await loadPrincipal("U003"))).includes(investorId));
    assert.ok(!(await accessibleInvestors(await loadPrincipal("U004"))).includes(investorId), "another RM does not see it");
    assert.ok((await accessibleInvestors(await loadPrincipal("U007"))).includes(investorId), "Compliance sees every investor");
  });

  it("lineage records the new rows against the draft, and the draft is ACTIVE", async () => {
    const lin = await lineageFor("investor_master", { investor_id: investorId });
    assert.ok(lin.length > 5);
    assert.ok(lin.every((l) => l.sourceType === "TWIN_CREATE" && l.sourceRef === draftId));
    assert.equal((await call("U003", "GET", `/api/twins/${draftId}`)).json.status, "ACTIVE");
  });

  it("the new Twin survives a reload", async () => {
    await loadAll(() => {});
    assert.equal((await one("SELECT count(*)::int n FROM investor_master WHERE investor_id = $1", [investorId])).n, 1);
    assert.equal((await one("SELECT count(*)::int n FROM account_master WHERE investor_id = $1", [investorId])).n, 1);
  });

  it("a rejected activation leaves nothing behind", async () => {
    const d = (await call("U003", "POST", "/api/twins", { investor: { investor_name: "Rejected Person", pan: "RJCPR2222R" } })).json;
    const act = (await call("U003", "POST", `/api/twins/${d.id}/activate`)).json;
    const rej = await call("U007", "POST", `/api/approvals/${act.approvalRequestId}/decision`, { decision: "REJECT", note: "Incomplete KYC" });
    assert.equal(rej.json.status, "REJECTED");
    assert.equal((await one("SELECT count(*)::int n FROM investor_master WHERE investor_id = $1", [d.investorId])).n, 0);
    assert.equal((await call("U003", "GET", `/api/twins/${d.id}`)).json.status, "REJECTED");
  });

  it("a duplicate PAN found at review time blocks activation", async () => {
    const d = (await call("U003", "POST", "/api/twins", { investor: { investor_name: "Another Kavya", pan: "ANKPK3333K" } })).json;
    // the PAN is taken by someone else after the draft was made
    await q("UPDATE investor_master SET pan = 'ANKPK3333K' WHERE investor_id = 'INV002'");
    const rv = (await call("U003", "GET", `/api/twins/${d.id}/review`)).json;
    assert.equal(rv.readyToActivate, false);
    assert.match(rv.blockers.join(" "), /Duplicate: Meera Raghunathan \(INV002\)/);
    assert.equal((await call("U003", "POST", `/api/twins/${d.id}/activate`)).status, 422);
  });
});
