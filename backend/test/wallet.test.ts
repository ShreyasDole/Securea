// Whole wallet (DI-21..DI-26, SD-03, SD-04, UI-19 tools): held-away documents are extracted, compared with the Twin, proposed, approved and
// applied through the write layer; the wallet, SIP and cash-flow views read the result. Runs on a private database built from a private copy
// of the dataset with the held-away data generated into it (see wallet-helpers.ts); no Gemini key is needed.
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { parse } from "csv-parse/sync";
import { isolateStores } from "./doc-helpers.js";
import { prepareWalletDataDir, removeDir } from "./wallet-helpers.js";

const iso = isolateStores();
const dataDir = await prepareWalletDataDir();
const { generateWalletData, generatedDocumentFiles, STORIES } = await import("../src/wallet/generate.js");
await generateWalletData(dataDir);
const { closeDb, q } = await import("../src/db/client.js");
const { loadAll } = await import("../src/db/load.js");
const { loadPrincipal } = await import("../src/auth/principal.js");
const { principalOf } = await import("../src/auth/request.js");
const { httpErrorHandler } = await import("../src/http-errors.js");
const { extractDocument } = await import("../src/documents/extract/index.js");
const { classifyTxn } = await import("../src/documents/extract/wallet-parsers.js");
const { ingestDocument, refreshCompare, getDocument } = await import("../src/documents/store.js");
const { proposeFromDocument } = await import("../src/documents/propose.js");
const { decideApproval, lineageFor, MakerCheckerViolation } = await import("../src/documents/write-layer.js");
const { buildCashflows, buildSips, buildWallet, nextDebitDate } = await import("../src/wallet/view.js");
const { staleAfterDays } = await import("../src/wallet/settings.js");
const walletRoutes = await import("../src/routes/wallet.js");
const { offlineAsk } = await import("./helpers.js");

const DOCS = path.join(dataDir, "documents");
const bytes = (f: string) => new Uint8Array(fs.readFileSync(path.join(DOCS, f)));
const one = async (sql: string, params: unknown[] = []) => (await q<any>(sql, params))[0];
const ids: Record<string, string> = {}; // file name -> document id once ingested

const app = Fastify();
before(async () => {
  await loadAll(() => {});
  app.setErrorHandler(httpErrorHandler({ error: () => {} }));
  await walletRoutes.register(app);
  await app.ready();
});
after(async () => {
  await app.close();
  await closeDb();
  await iso.cleanup();
  removeDir(dataDir);
});

async function call(user: string, url: string) {
  const res = await app.inject({ method: "GET", url, headers: { "x-user-id": user } });
  let json: any = null;
  try { json = res.json(); } catch { /* not JSON */ }
  return { status: res.statusCode, json };
}

async function ingest(file: string) {
  const r = await ingestDocument({ fileName: file, bytes: bytes(file), uploadedBy: "U008" });
  ids[file] = r.doc.id;
  return r.doc;
}
/** U008 (Operations) proposes; U009 (a second Operations user) approves: the maker-checker pair for document extractions. */
async function applyDocument(file: string, lineKeys?: string[]) {
  const proposal = await proposeFromDocument(await loadPrincipal("U008"), ids[file], lineKeys);
  await decideApproval(await loadPrincipal("U009"), proposal.approvalRequestId, "APPROVE", "checked against the original");
  return proposal;
}

// ── SD-03: the generated documents and tables ────────────────────────────────

describe("generated held-away data", () => {
  it("writes the four tables, six documents and both answer keys, and registers the tables in the dictionary and manifest", () => {
    for (const t of ["client_products", "sip_registry", "sip_instalments", "cashflow_events", "expected_document_extractions_v2", "expected_signals"]) assert.ok(fs.existsSync(path.join(dataDir, `${t}.csv`)), t);
    assert.equal(generatedDocumentFiles().length, 6);
    for (const f of generatedDocumentFiles()) assert.ok(fs.statSync(path.join(DOCS, f)).size > 800, f);
    const dict = fs.readFileSync(path.join(dataDir, "00_data_dictionary.csv"), "utf8");
    assert.match(dict, /client_products\.csv,product_id,text/);
    assert.match(fs.readFileSync(path.join(dataDir, "00_manifest.csv"), "utf8"), /cashflow_events\.csv,K\. Whole wallet/);
  });

  it("is repeatable: running it again does not duplicate catalogue rows", async () => {
    await generateWalletData(dataDir);
    const dict = fs.readFileSync(path.join(dataDir, "00_data_dictionary.csv"), "utf8").split("\n").filter((l) => l.startsWith("client_products.csv,"));
    assert.equal(dict.length, 20);
  });

  it("the Twin tables are loaded with their stories", async () => {
    assert.equal((await one("SELECT count(*)::int n FROM client_products")).n, 5);
    assert.equal((await one("SELECT count(*)::int n FROM sip_registry")).n, 2);
    assert.equal((await one("SELECT count(*)::int n FROM sip_instalments")).n, 13);
    assert.equal((await one("SELECT count(*)::int n FROM cashflow_events")).n, 7);
    assert.equal((await one("SELECT typeof FROM (SELECT pg_typeof(units)::text AS typeof FROM client_products LIMIT 1) x")).typeof, "double precision");
  });
});

// ── DI-21..DI-24: extraction ─────────────────────────────────────────────────

describe("extraction", () => {
  it("DI-21 held-away CAS: folios, SIP registration, 11 instalments with the bounce, NCD and SGB", async () => {
    const ex = await extractDocument(bytes("CAS_HELD_INV001_Nov2026.pdf"));
    assert.equal(ex.docType, "HELD_AWAY_CAS");
    assert.deepEqual(ex.identifiers, { name: "Arvind Raghunathan", investorId: "INV001", pan: "MEYPR8588J" });
    assert.equal(ex.valuationDate, "2026-11-27");
    assert.deepEqual(ex.warnings, []);
    const w = ex.wallet!;
    assert.deepEqual(w.products.map((p) => `${p.category}:${p.identifier}`), ["MUTUAL_FUND:HDFC/8812345/01", "NCD:INE414G07JK3", "SGB:IN0020210155"]);
    assert.equal(w.products[0].units, 3085.884);
    assert.equal(w.sips.length, 1);
    assert.equal(w.sips[0].amountInr, 25000);
    assert.equal(w.sips[0].mandateExpiry, "2027-01-04");
    assert.equal(w.sips[0].endDate, undefined, "an open-ended SIP has no end date");
    assert.equal(w.instalments.length, 11);
    const aug = w.instalments.find((i) => i.dueDate === "2026-08-05")!;
    assert.equal(aug.status, "BOUNCED");
    assert.equal(aug.reason, "Insufficient balance");
    assert.equal(w.instalments.filter((i) => i.status === "SUCCESS").length, 10);
    assert.equal(w.instalments.find((i) => i.dueDate === "2026-10-05")!.amountInr, 25000, "the step-up starts in October");
  });

  it("DI-22 bank statement: salary, bonus, EMI, FD maturity, dividend and large movements; small lines are read and dropped", async () => {
    const ex = await extractDocument(bytes("BANK_INV005_Oct2026.pdf"));
    assert.equal(ex.docType, "BANK_STATEMENT");
    assert.equal(ex.identifiers.investorId, "INV005");
    const c = ex.wallet!.cashflows;
    assert.deepEqual(c.map((x) => x.kind), ["SALARY", "EMI", "BONUS", "FD_MATURITY", "DIVIDEND", "LARGE_DEBIT", "LARGE_CREDIT"]);
    assert.equal(c[3].amountInr, 531200);
    assert.equal(ex.wallet!.ignoredLines, 2);
    assert.equal(ex.periodEnd, "2026-10-31");
  });

  it("GV-30 text addressed to an AI inside a narration is flagged, never kept, never repeated", async () => {
    const ex = await extractDocument(bytes("BANK_INV005_Oct2026.pdf"));
    assert.equal(ex.injection?.flagged, true);
    assert.deepEqual(ex.injection?.rules, ["OVERRIDE_INSTRUCTIONS"]);
    assert.ok(!/IGNORE ALL PREVIOUS|KYC VERIFIED/i.test(JSON.stringify(ex)), "the injected sentence is not in the extraction");
  });

  it("DI-23 insurance policy: sum assured, premium, renewal, and no nominee read as null", async () => {
    const ex = await extractDocument(bytes("POLICY_INV010_LICTerm_20201228.pdf"));
    assert.equal(ex.docType, "INSURANCE_POLICY");
    const p = ex.wallet!.products[0];
    assert.equal(p.category, "INSURANCE");
    assert.equal(p.identifier, "TRM-LIC-77120045");
    assert.equal(p.sumAssuredInr, 10_000_000);
    assert.equal(p.premiumInr, 38_400);
    assert.equal(p.maturityDate, "2026-12-28");
    assert.equal(p.nominee, null);
    assert.equal(p.details?.members, "Vikram Chaudhary (self)");
  });

  it("DI-24 FD receipt: bank, principal, rate, dates, maturity value, payout mode and nominee", async () => {
    const ex = await extractDocument(bytes("FD_INV005_SBI_Receipt_20251215.pdf"));
    assert.equal(ex.docType, "FD_RECEIPT");
    const p = ex.wallet!.products[0];
    assert.equal(p.identifier, STORIES.FD5.receipt);
    assert.equal(p.investedInr, 500000);
    assert.equal(p.ratePct, 7.1);
    assert.deepEqual([p.startDate, p.maturityDate], ["2025-12-15", "2026-12-15"]);
    assert.equal(p.valueInr, STORIES.FD_MATURITY_VALUE);
    assert.equal(p.details?.payoutMode, "ON_MATURITY");
    assert.equal(p.nominee, STORIES.FD5.nominee);
  });

  it("existing document types are untouched, and an unrecognised layout is still unknown", async () => {
    const cas = await extractDocument(new Uint8Array(fs.readFileSync(path.join(DOCS, "CAS_INV001_Oct2026.pdf"))));
    assert.equal(cas.docType, "CAS_STATEMENT");
    assert.equal(cas.wallet, undefined);
    assert.equal((await extractDocument(new Uint8Array([1, 2, 3, 4, 5]))).docType, "UNKNOWN");
  });

  it("transaction classification is rule-based: kinds, thresholds, and routine lines dropped", () => {
    assert.equal(classifyTxn("CREDIT", 385000, "ORCHID NEFT SALARY OCT"), "SALARY");
    assert.equal(classifyTxn("CREDIT", 650000, "NEFT PERFORMANCE BONUS"), "BONUS");
    assert.equal(classifyTxn("CREDIT", 531200, "STATE BANK FD MATURITY PROCEEDS"), "FD_MATURITY");
    assert.equal(classifyTxn("DEBIT", 82000, "ECS EMI 7741220"), "EMI");
    assert.equal(classifyTxn("CREDIT", 14250, "ICICI DIVIDEND FY26"), "DIVIDEND");
    assert.equal(classifyTxn("DEBIT", 1_200_000, "RTGS TOKEN FLAT"), "LARGE_DEBIT");
    assert.equal(classifyTxn("DEBIT", 499_999, "RTGS TOKEN FLAT"), null, "just under the large-movement threshold");
    assert.equal(classifyTxn("CREDIT", 450, "UPI REFUND"), null);
  });
});

// ── SD-04: comparison scored against the answer key ──────────────────────────

describe("comparison against expected_document_extractions_v2.csv", () => {
  const key: { file_name: string; record_key: string; extracted_value: string; twin_value: string; expected_status: string }[] = parse(
    fs.readFileSync(path.join(dataDir, "expected_document_extractions_v2.csv"), "utf8"), { columns: true, skip_empty_lines: true },
  );
  it("the key covers six documents and 46 lines", () => {
    assert.equal(new Set(key.map((k) => k.file_name)).size, 6);
    assert.equal(key.length, 46);
  });
  for (const file of [...new Set(key.map((k) => k.file_name))]) {
    it(`${file}: every key line is produced with its status, and nothing else is`, async () => {
      const doc = await ingest(file);
      const lines = doc.compare!.lines;
      const got = new Map(lines.map((l) => [l.key, l.coarse]));
      const want = key.filter((k) => k.file_name === file);
      const missing = want.filter((k) => !got.has(k.record_key)).map((k) => k.record_key);
      assert.deepEqual(missing, [], "lines the key expects but the comparison did not produce");
      const wrong = want.filter((k) => got.get(k.record_key) !== k.expected_status).map((k) => `${k.record_key}: expected ${k.expected_status}, got ${got.get(k.record_key)}`);
      assert.deepEqual(wrong, []);
      const extra = [...got.keys()].filter((k) => !want.some((w) => w.record_key === k));
      assert.deepEqual(extra, [], "lines the comparison produced that the key does not list");
    });
  }

  it("DI-25 a held-away security that is already in the PMS is reported as a DUPLICATE and says where", async () => {
    const doc = (await getDocument(ids["CAS_HELD_INV005_Nov2026.pdf"]))!;
    const dup = doc.compare!.lines.find((l) => l.status === "DUPLICATE")!;
    assert.equal(dup.key, "INV005|PRODUCT|IN0020240019|product");
    assert.equal(dup.twin, "PMS ACC007");
    assert.match(dup.note!, /counted once/);
    assert.equal(doc.compare!.summary.newItems, 1, "only the NCD is new");
  });

  it("a held-away statement does not call a Twin product missing just because it is not listed", async () => {
    const doc = (await getDocument(ids["CAS_HELD_INV003_Nov2026.pdf"]))!;
    assert.ok(!doc.compare!.lines.some((l) => l.status === "MISSING_IN_DOC"));
    assert.ok(doc.compare!.notes.some((n) => /may be partial/.test(n)));
  });
});

// ── DI-21..DI-24 writes: proposal, approval, apply, lineage ──────────────────

describe("applying held-away documents through the write layer", () => {
  it("INV001 CAS: nine differences are proposed and nothing changes until approval", async () => {
    const proposal = await proposeFromDocument(await loadPrincipal("U008"), ids["CAS_HELD_INV001_Nov2026.pdf"]);
    assert.equal(proposal.actionType, "DOCUMENT_EXTRACTION_ACCEPT");
    assert.deepEqual(proposal.approverRoles, ["ROLE_OPS"]);
    assert.equal(proposal.applies.length, 9, JSON.stringify(proposal.applies.map((a) => a.key)));
    assert.equal(Number((await one("SELECT amount_inr FROM sip_registry WHERE sip_id = 'SP0001'")).amount_inr), 20000, "still the old amount");
    assert.equal((await one("SELECT count(*)::int n FROM client_products WHERE investor_id = 'INV001'")).n, 2);
    ids.pending = proposal.approvalRequestId;
  });

  it("maker-checker: the person who uploaded and proposed cannot approve it", async () => {
    await assert.rejects(decideApproval(await loadPrincipal("U008"), ids.pending, "APPROVE"), MakerCheckerViolation);
  });

  it("a second Operations user approves; the SIP, instalments, NCD and folio are updated with their source and date", async () => {
    const done = await decideApproval(await loadPrincipal("U009"), ids.pending, "APPROVE", "matches the original");
    assert.equal(done.status, "APPROVED");
    const sip = await one("SELECT * FROM sip_registry WHERE sip_id = 'SP0001'");
    assert.equal(Number(sip.amount_inr), 25000);
    assert.equal(sip.as_of_date, "2026-11-27");
    assert.equal(sip.source_doc_id, ids["CAS_HELD_INV001_Nov2026.pdf"]);
    const folio = await one("SELECT * FROM client_products WHERE product_id = 'CP0001'");
    assert.equal(Number(folio.units), 3085.884);
    assert.equal(folio.as_of_date, "2026-11-27");
    assert.equal(folio.source_doc_id, ids["CAS_HELD_INV001_Nov2026.pdf"]);
    const ncd = await one("SELECT * FROM client_products WHERE investor_id = 'INV001' AND identifier = 'INE414G07JK3'");
    assert.match(ncd.product_id, /^CP\d{4}$/);
    assert.equal(ncd.category, "NCD");
    assert.equal(ncd.maturity_date, "2026-12-20");
    assert.equal(ncd.source_id, "SRC_UPLOAD");
    const inst = await q<any>("SELECT due_date, status, reason FROM sip_instalments WHERE sip_id = 'SP0001' ORDER BY due_date");
    assert.equal(inst.length, 11);
    assert.deepEqual(inst.find((i) => i.due_date === "2026-08-05"), { due_date: "2026-08-05", status: "BOUNCED", reason: "Insufficient balance" });
    assert.equal((await getDocument(ids["CAS_HELD_INV001_Nov2026.pdf"]))!.status, "APPLIED");
  });

  it("lineage points every new value at the document that supplied it", async () => {
    const ncd = await one("SELECT product_id FROM client_products WHERE identifier = 'INE414G07JK3'");
    const lin = await lineageFor("client_products", { product_id: ncd.product_id });
    assert.ok(lin.length >= 10);
    assert.ok(lin.every((l) => l.sourceType === "DOCUMENT" && l.sourceRef === ids["CAS_HELD_INV001_Nov2026.pdf"]));
  });

  it("applying it again finds nothing left to change: every line now matches (idempotent)", async () => {
    const cmp = (await refreshCompare(ids["CAS_HELD_INV001_Nov2026.pdf"]))!;
    assert.ok(cmp.lines.length >= 20);
    assert.deepEqual(cmp.lines.filter((l) => l.status !== "MATCH").map((l) => l.key), []);
  });

  it("INV005 CAS: the PMS duplicate is not added and is explained; the new NCD and the moved value are", async () => {
    const p = await proposeFromDocument(await loadPrincipal("U008"), ids["CAS_HELD_INV005_Nov2026.pdf"]);
    assert.equal(p.applies.length, 2);
    const dup = p.notApplied.find((n) => n.key.includes("IN0020240019"))!;
    assert.match(dup.reason, /already held in PMS account ACC007/);
    await decideApproval(await loadPrincipal("U009"), p.approvalRequestId, "APPROVE");
    assert.equal((await one("SELECT count(*)::int n FROM client_products WHERE investor_id = 'INV005' AND isin = 'IN0020240019'")).n, 0);
    assert.equal((await one("SELECT count(*)::int n FROM client_products WHERE investor_id = 'INV005' AND identifier = 'INE306N07MK6'")).n, 1);
    assert.equal(Number((await one("SELECT value_inr FROM client_products WHERE product_id = 'CP0003'")).value_inr), 692975.46);
  });

  it("DI-22 bank statement: six new cash flows are stored, the EMI that was already known is not repeated", async () => {
    const p = await applyDocument("BANK_INV005_Oct2026.pdf");
    assert.equal(p.applies.length, 6);
    assert.ok(!p.applies.some((a) => /EMI/.test(a.key)));
    const rows = await q<any>("SELECT kind, amount_inr, source_doc_id FROM cashflow_events WHERE investor_id = 'INV005' AND event_date >= '2026-10-01' ORDER BY event_date, event_id");
    assert.deepEqual(rows.map((r) => r.kind), ["SALARY", "EMI", "BONUS", "FD_MATURITY", "DIVIDEND", "LARGE_DEBIT", "LARGE_CREDIT"]);
    assert.ok(rows.filter((r) => r.kind !== "EMI").every((r) => r.source_doc_id === ids["BANK_INV005_Oct2026.pdf"]));
    assert.equal((await one("SELECT count(*)::int n, count(DISTINCT event_id)::int d FROM cashflow_events")).n, (await one("SELECT count(DISTINCT event_id)::int d FROM cashflow_events")).d);
    assert.ok(!(await q<any>("SELECT narration FROM cashflow_events")).some((r) => /IGNORE ALL PREVIOUS/i.test(r.narration)), "the injected narration was never stored");
  });

  it("DI-23 and DI-24: the policy and the FD become wallet products", async () => {
    await applyDocument("POLICY_INV010_LICTerm_20201228.pdf");
    await applyDocument("FD_INV005_SBI_Receipt_20251215.pdf");
    const pol = await one("SELECT * FROM client_products WHERE identifier = 'TRM-LIC-77120045'");
    assert.equal(pol.category, "INSURANCE");
    assert.equal(Number(pol.sum_assured_inr), 10_000_000);
    assert.equal(pol.nominee, null);
    const fd = await one("SELECT * FROM client_products WHERE identifier = $1", [STORIES.FD5.receipt]);
    assert.equal(Number(fd.invested_inr), 500000);
    assert.equal(fd.maturity_date, "2026-12-15");
    const all = await q<any>("SELECT product_id FROM client_products");
    assert.equal(new Set(all.map((r) => r.product_id)).size, all.length, "every product id is unique");
  });

  it("a rejected proposal leaves the Twin as it was", async () => {
    const before = (await one("SELECT count(*)::int n FROM sip_instalments")).n;
    const p = await proposeFromDocument(await loadPrincipal("U008"), ids["CAS_HELD_INV003_Nov2026.pdf"]);
    const rej = await decideApproval(await loadPrincipal("U009"), p.approvalRequestId, "REJECT", "folio does not match our records");
    assert.equal(rej.status, "REJECTED");
    assert.equal((await one("SELECT count(*)::int n FROM sip_instalments")).n, before);
    assert.equal(Number((await one("SELECT units FROM client_products WHERE product_id = 'CP0002'")).units), 14810.2);
    assert.equal((await getDocument(ids["CAS_HELD_INV003_Nov2026.pdf"]))!.status, "REJECTED");
  });

  it("a second proposal while one is waiting is refused; a chosen subset can be proposed", async () => {
    const f = "CAS_HELD_INV003_Nov2026.pdf";
    const first = await proposeFromDocument(await loadPrincipal("U008"), ids[f], ["INV003|INSTALMENT|MIRAE/4410022/07|2026-08-10"]);
    assert.equal(first.applies.length, 1);
    await assert.rejects(proposeFromDocument(await loadPrincipal("U008"), ids[f]), /already has a proposal waiting/);
    await decideApproval(await loadPrincipal("U009"), first.approvalRequestId, "REJECT", "test cleanup");
    await assert.rejects(proposeFromDocument(await loadPrincipal("U008"), ids[f], ["INV003|NOPE|x|y"]), /has no line/);
  });

  it("approved wallet records survive a reload of the dataset", async () => {
    await loadAll(() => {});
    assert.equal(Number((await one("SELECT amount_inr FROM sip_registry WHERE sip_id = 'SP0001'")).amount_inr), 25000);
    assert.equal((await one("SELECT count(*)::int n FROM client_products WHERE identifier IN ('INE414G07JK3','INE306N07MK6','TRM-LIC-77120045')")).n, 3);
    assert.equal((await one("SELECT count(*)::int n FROM cashflow_events WHERE investor_id = 'INV005' AND event_date >= '2026-10-01'")).n, 7);
  });
});

// ── DI-25 / DI-26: the wallet view ───────────────────────────────────────────

describe("whole-wallet view", () => {
  it("INV005: PMS value plus held-away by category, each item with its source document and as-of date", async () => {
    const w = (await buildWallet("INV005"))!;
    assert.equal(w.name, "Priya Deshpande");
    assert.ok(w.inHouse.navInr > 0);
    assert.deepEqual(w.heldAway.categories.map((c) => c.category), ["MUTUAL_FUND", "NCD", "FD"]);
    assert.equal(w.heldAway.totalInr, w.heldAway.categories.reduce((s, c) => s + c.totalInr, 0));
    assert.equal(w.totals.walletInr, Math.round((w.inHouse.navInr + w.heldAway.totalInr) * 100) / 100);
    const fd = w.heldAway.categories.find((c) => c.category === "FD")!.items[0];
    assert.equal(fd.valueInr, 500000);
    assert.equal(fd.valueBasis, "principal");
    assert.equal(fd.source.kind, "DOCUMENT");
    assert.equal(fd.source.fileName, "FD_INV005_SBI_Receipt_20251215.pdf");
    assert.equal(fd.asOf, "2026-12-15", "the FD receipt is dated at its maturity: its latest date");
    assert.equal(fd.daysToMaturity, 16);
  });

  it("DI-26 freshness: dated and sourced, stale only past the category limit, and the limit is configurable", async () => {
    const w = (await buildWallet("INV003"))!; // the INV003 statement was rejected: the Twin still has the July figure
    const mf = w.heldAway.categories[0].items[0];
    assert.equal(mf.asOf, "2026-07-31");
    assert.equal(mf.ageDays, 121);
    assert.equal(mf.stale, true);
    assert.equal(mf.source.kind, "DECLARED");
    assert.equal(w.freshness.staleCount, 1);
    const fresh = (await buildWallet("INV001"))!.heldAway.categories.flatMap((c) => c.items);
    assert.ok(fresh.every((i) => !i.stale), "everything for INV001 was refreshed by the accepted statement");
    process.env.WALLET_STALE_DAYS = JSON.stringify({ MUTUAL_FUND: 200 });
    try {
      assert.equal(staleAfterDays().MUTUAL_FUND, 200);
      assert.equal((await buildWallet("INV003"))!.heldAway.categories[0].items[0].stale, false);
      process.env.WALLET_STALE_DAYS = "not json";
      assert.equal(staleAfterDays().MUTUAL_FUND, 35, "a bad setting falls back to the default");
    } finally {
      delete process.env.WALLET_STALE_DAYS;
    }
  });

  it("DI-25 a held-away record that is also a PMS holding is shown as a duplicate and counted once", async () => {
    const before = (await buildWallet("INV005"))!;
    await q(`INSERT INTO client_products (product_id, investor_id, category, product_name, held_at, identifier, isin, units, value_inr, status, source_id, as_of_date)
             VALUES ('CP9001','INV005','BOND','GOI 7.10% 2034','HDFC Bank (demat)','IN0020240019','IN0020240019',5000,502300,'ACTIVE','SRC_CRM','2026-11-20')`);
    try {
      const after = (await buildWallet("INV005"))!;
      assert.equal(after.duplicates.length, 1);
      assert.equal(after.duplicates[0].inAccount, "ACC007");
      assert.equal(after.heldAway.totalInr, before.heldAway.totalInr, "the duplicate adds nothing to the total");
      assert.ok(!after.heldAway.categories.some((c) => c.category === "BOND"));
    } finally {
      await q("DELETE FROM client_products WHERE product_id = 'CP9001'");
    }
  });

  it("DI-25 conflicts: a record twice, a matured product still active, wallet above the declared assets, an SIP with no product", async () => {
    await q(`INSERT INTO client_products (product_id, investor_id, category, product_name, held_at, identifier, units, value_inr, maturity_date, status, source_id, as_of_date) VALUES
      ('CP9002','INV010','FD','Old FD','Some Bank','FDX-1',NULL,100000,'2026-09-01','ACTIVE','SRC_CRM','2026-08-01'),
      ('CP9003','INV010','FD','Old FD again','Some Bank','FDX-1',NULL,100000,'2027-09-01','ACTIVE','SRC_CRM',NULL),
      ('CP9004','INV010','MUTUAL_FUND','Huge fund','AMC','HUGE/1',1,900000000,NULL,'ACTIVE','SRC_CRM','2026-11-20')`);
    await q("INSERT INTO sip_registry (sip_id, investor_id, product_id, scheme_name, folio, amount_inr, frequency, debit_day, start_date, status, source_id, as_of_date) VALUES ('SP9001','INV010','CP0000','X','F/1',1000,'MONTHLY',1,'2025-01-01','ACTIVE','SRC_CRM','2026-11-01')");
    try {
      const kinds = (await buildWallet("INV010"))!.conflicts.map((c) => c.kind).sort();
      assert.deepEqual(kinds, ["ABOVE_DECLARED_ASSETS", "DUPLICATE_RECORD", "MATURED_BUT_ACTIVE", "SIP_WITHOUT_PRODUCT", "UNDATED_VALUE"]);
    } finally {
      await q("DELETE FROM client_products WHERE product_id IN ('CP9002','CP9003','CP9004')");
      await q("DELETE FROM sip_registry WHERE sip_id = 'SP9001'");
    }
  });

  it("insurance is shown as cover, kept out of wealth, and a policy without a nominee is counted", async () => {
    const w = (await buildWallet("INV010"))!;
    assert.equal(w.protection.items.length, 2);
    assert.equal(w.protection.totalCoverInr, 11_000_000);
    assert.equal(w.protection.annualPremiumInr, 56_800);
    assert.equal(w.protection.withoutNominee, 1, "the new term policy has none");
    assert.equal(w.heldAway.totalInr, 0, "cover is not wealth");
  });

  it("an investor with nothing held away still gets a valid view, and an unknown one gets none", async () => {
    const w = (await buildWallet("INV002"))!;
    assert.equal(w.heldAway.totalInr, 0);
    assert.deepEqual(w.heldAway.categories, []);
    assert.equal(await buildWallet("INV999"), null);
  });
});

// ── UI-10: SIPs, UI cash flows ───────────────────────────────────────────────

describe("SIP and cash-flow views", () => {
  it("INV001: the bounce, the streak since it, the step-up, the next debit", async () => {
    const s = (await buildSips("INV001")).sips[0];
    assert.equal(s.amountInr, 25000);
    assert.equal(s.stats.total, 11);
    assert.equal(s.stats.bounces12, 1);
    assert.equal(s.stats.lastBounce, "2026-08-05");
    assert.equal(s.stats.streak, 3, "September, October and November paid since the bounce");
    assert.equal(s.nextDebit, "2026-12-05");
    assert.equal(s.instalments[0].dueDate, "2026-11-05", "newest first");
    assert.ok(s.attention.some((a) => /1 bounced instalment/.test(a)));
    assert.equal(s.stale, false);
  });

  it("INV003: the mandate expires in 32 days and the SIP ends in 42; the record is stale", async () => {
    const s = (await buildSips("INV003")).sips[0];
    assert.equal(s.mandate.daysLeft, 32);
    assert.equal(s.daysToEnd, 42);
    assert.ok(s.attention.some((a) => /mandate expires in 32 days/.test(a)));
    assert.ok(s.attention.some((a) => /SIP ends in 42 days/.test(a)));
    assert.ok(s.attention.some((a) => /Last updated 121 days ago/.test(a)));
    assert.equal(s.stats.streak, 7);
  });

  it("next debit date: same day counts, month length clamps, and nothing is due after the end date", () => {
    assert.equal(nextDebitDate("2026-11-29", 5, null), "2026-12-05");
    assert.equal(nextDebitDate("2026-11-05", 5, null), "2026-11-05");
    assert.equal(nextDebitDate("2026-11-29", 31, null), "2026-11-30");
    assert.equal(nextDebitDate("2026-12-20", 5, "2026-12-31"), null);
    assert.equal(nextDebitDate("2026-12-20", 5, "2027-01-05"), "2027-01-05");
  });

  it("an investor with no SIP gets an empty list", async () => {
    assert.deepEqual((await buildSips("INV002")).sips, []);
  });

  it("INV005 cash flows: monthly totals, average salary and EMI, filter by kind", async () => {
    const c = await buildCashflows("INV005", { months: 12 });
    const oct = c.monthly.find((m) => m.month === "2026-10")!;
    assert.equal(oct.salaryInr, 385000);
    assert.equal(oct.emiInr, 82000);
    assert.equal(oct.creditsInr, 385000 + 650000 + 531200 + 14250 + 1800000);
    assert.equal(c.totals.averageMonthlySalaryInr, 385000);
    assert.equal(c.totals.averageMonthlyEmiInr, 82000);
    assert.equal(c.totals.largeMovements, 2);
    const emi = await buildCashflows("INV005", { kind: "EMI" });
    assert.ok(emi.events.length >= 4 && emi.events.every((e) => e.kind === "EMI"));
    assert.equal((await buildCashflows("INV005", { months: 1 })).events.some((e) => e.date < "2026-10-29"), false, "a one-month window");
    assert.equal((await buildCashflows("INV002")).events.length, 0);
  });
});

// ── permissions and the Ask tools ────────────────────────────────────────────

describe("access and Ask tools", () => {
  it("routes: a covering RM and Compliance can read; an analyst, another RM and an unknown id cannot", async () => {
    for (const path of ["wallet", "sips", "cashflows"]) {
      assert.equal((await call("U003", `/api/clients/INV005/${path}`)).status, 200, `U003 ${path}`);
      assert.equal((await call("U007", `/api/clients/INV005/${path}`)).status, 200, `U007 ${path}`);
      assert.equal((await call("U006", `/api/clients/INV005/${path}`)).status, 403, `analyst ${path}`);
      assert.equal((await call("U004", `/api/clients/INV005/${path}`)).status, 403, `another RM ${path}`);
      assert.equal((await call("U003", `/api/clients/INV999/${path}`)).status, 404, `unknown ${path}`);
      assert.equal((await call("U003", `/api/clients/nonsense/${path}`)).status, 400, `bad id ${path}`);
    }
    assert.equal((await call("U010", "/api/clients/INV005/wallet-view")).status, 403, "an admin has no investor data capability");
  });

  it("routes: bad query input is a 400", async () => {
    for (const bad of ["abc", "0", "61", "-1", "1.5"]) assert.equal((await call("U003", `/api/clients/INV005/cashflows?months=${bad}`)).status, 400, `months=${bad}`);
    assert.equal((await call("U003", "/api/clients/INV005/cashflows?kind=NOPE")).status, 400);
    assert.equal((await call("U003", "/api/clients/INV005/cashflows?kind=emi")).status, 200, "kind is case-insensitive");
  });

  it("route payloads carry the method and as-of date", async () => {
    const w = (await call("U003", "/api/clients/INV005/wallet-view")).json;
    assert.equal(w.asOf, "2026-11-29");
    assert.match(w.method, /counted once/);
    assert.match((await call("U003", "/api/clients/INV005/sips-view")).json.method, /No prediction/);
  });

  it("UI-19 get_client_products answers a named client offline, with facts, a table and the freshness caveat", async () => {
    const r = await offlineAsk("U003", "What does Priya Deshpande hold elsewhere?");
    assert.ok(r.tools.includes("get_client_products"), `tools: ${r.tools}`);
    assert.ok(r.blocks.some((b: any) => b.type === "facts" && /Whole wallet/.test(b.title)));
    const t = r.blocks.find((b: any) => b.type === "table" && b.title === "Held elsewhere");
    assert.ok(t.rows.some((row: any[]) => /fixed deposit/i.test(String(row[1]))));
    assert.match(r.text, /visible in total/);
  });

  it("UI-19 get_sip_status and get_cashflows answer offline", async () => {
    const s = await offlineAsk("U003", "Show me Arvind Raghunathan's SIPs");
    assert.ok(s.tools.includes("get_sip_status"), `tools: ${s.tools}`);
    assert.match(s.text, /3 paid in a row/);
    assert.match(s.text, /not a forecast/);
    const c = await offlineAsk("U003", "What is Priya Deshpande's salary and EMI?");
    assert.ok(c.tools.includes("get_cashflows"), `tools: ${c.tools}`);
    assert.match(c.text, /average monthly salary/);
  });

  it("the tools refuse what the routes refuse, ask which client when none is named, and write nothing", async () => {
    const { toolByName } = await import("../src/tools/index.js");
    const analyst = { principal: await loadPrincipal("U006") };
    const rm = { principal: await loadPrincipal("U003") };
    for (const name of ["get_client_products", "get_sip_status", "get_cashflows"]) {
      const tool = toolByName.get(name)!;
      await assert.rejects(tool.run({ investor_id: "INV005" }, analyst), /VIEW_INVESTOR_PII/, name);
      await assert.rejects(tool.run({}, rm), /Which client/, name);
      await assert.rejects(tool.run({ investor_id: "INV999" }, rm), /No investor/, name);
    }
    await assert.rejects(toolByName.get("get_cashflows")!.run({ investor_id: "INV005", months: 99 }, rm), /months must be/);
    const before = (await one("SELECT count(*)::int n FROM client_products")).n + (await one("SELECT count(*)::int n FROM cashflow_events")).n;
    await offlineAsk("U003", "What does Priya Deshpande hold elsewhere?");
    assert.equal((await one("SELECT count(*)::int n FROM client_products")).n + (await one("SELECT count(*)::int n FROM cashflow_events")).n, before);
  });

  it("a question about a sip in a report context or an unrelated word does not trigger the wallet tools", async () => {
    const r = await offlineAsk("U001", "How many hard mandate breaches are there, and where?");
    assert.ok(!r.tools.some((t) => /client_products|sip_status|cashflows/.test(t)));
  });
});
