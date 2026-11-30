// Ask tools for the whole wallet (UI-19): get_client_products, get_sip_status, get_cashflows. Read-only, deterministic, same access
// rule as the routes. They explain what the Twin holds and how fresh it is; they never contact anyone or change anything.
import { inr, longDate } from "../format.js";
import { assertWalletAccess } from "../wallet/access.js";
import { buildCashflows, buildSips, buildWallet } from "../wallet/view.js";
import { SRC } from "./core.js";
import type { OfflineRoute, ToolCtx, ToolDef } from "./types.js";

const investorOf = (args: any, ctx: ToolCtx): string => {
  const id = String(args.investor_id ?? ctx.defaultInvestorId ?? "").trim();
  if (!id) throw new Error("Which client is this about? Ask the user for a name or an INVxxx id.");
  return id;
};
const SOURCES = [SRC.twin, SRC.crm, { label: "Held-away documents", detail: "CAS, bank statements, policies and FD receipts the firm has accepted" }];

const getClientProducts: ToolDef = {
  name: "get_client_products",
  label: (a) => `Reading everything ${a.investor_id ?? "the client"} holds, here and elsewhere`,
  description:
    "The whole wallet of ONE client: their PMS value plus every product they hold at other firms (mutual funds, bonds, NCDs, sovereign gold bonds, fixed deposits) and their insurance cover, each with its source document and as-of date, " +
    "a flag when a value is stale, holdings counted once when they appear in both places, and conflicts between records. Use for 'what does X hold elsewhere', 'whole wallet', 'insurance cover', 'fixed deposits'.",
  parameters: { type: "object", properties: { investor_id: { type: "string", description: "INVxxx. Use search_entities first if you only have a name." } } },
  async run(args, ctx) {
    const id = await assertWalletAccess(ctx.principal, investorOf(args, ctx));
    const w = (await buildWallet(id))!;
    const rows: (string | number | null)[][] = [];
    for (const c of w.heldAway.categories) for (const i of c.items) rows.push([c.label, i.name, i.heldAt, inr(i.valueInr), i.maturityDate ? longDate(i.maturityDate) : "-", i.asOf ? `${longDate(i.asOf)}${i.stale ? " (stale)" : ""}` : "undated", i.source.fileName ?? i.source.label]);
    for (const i of w.protection.items) rows.push(["Insurance", i.name, i.heldAt, `cover ${inr(i.sumAssuredInr)}`, i.maturityDate ? longDate(i.maturityDate) : "-", i.asOf ? `${longDate(i.asOf)}${i.stale ? " (stale)" : ""}` : "undated", i.source.fileName ?? i.source.label]);
    return {
      data: {
        investor: { id: w.investorId, name: w.name }, asOf: w.asOf, inHouseInr: w.inHouse.navInr, heldAwayInr: w.heldAway.totalInr, walletInr: w.totals.walletInr, inHouseSharePct: w.totals.inHouseSharePct,
        categories: w.heldAway.categories.map((c) => ({ category: c.label, totalInr: c.totalInr, count: c.count })),
        protection: { coverInr: w.protection.totalCoverInr, annualPremiumInr: w.protection.annualPremiumInr, policiesWithoutNominee: w.protection.withoutNominee },
        duplicatesCountedOnce: w.duplicates.map((d) => ({ name: d.name, inPmsAccount: d.inAccount })), conflicts: w.conflicts.map((c) => c.detail), staleRecords: w.freshness.staleCount, method: w.method,
      },
      blocks: [
        {
          type: "facts", title: `Whole wallet · ${w.name}`,
          items: [
            { label: "With us (PMS)", value: inr(w.inHouse.navInr) }, { label: "Held elsewhere", value: inr(w.heldAway.totalInr) }, { label: "Total visible", value: inr(w.totals.walletInr) },
            { label: "Insurance cover", value: inr(w.protection.totalCoverInr) }, { label: "Stale records", value: String(w.freshness.staleCount), tone: w.freshness.staleCount ? "warn" : "flat" },
          ],
        },
        { type: "table", title: "Held elsewhere", columns: ["Category", "Product", "Held at", "Value", "Maturity", "As of", "Source"], rows, note: `As of ${longDate(w.asOf)}. ${w.duplicates.length ? `${w.duplicates.length} record(s) that are also in the PMS are counted once. ` : ""}${w.conflicts.length ? `${w.conflicts.length} conflict(s) to resolve.` : ""}`.trim() },
      ],
      sources: SOURCES,
    };
  },
  explain: (d) =>
    `${d.investor.name} has ${inr(d.walletInr)} visible in total as of ${longDate(d.asOf)}: ${inr(d.inHouseInr)} with us and ${inr(d.heldAwayInr)} held elsewhere` +
    (d.categories.length ? ` (${d.categories.map((c: any) => `${c.category.toLowerCase()} ${inr(c.totalInr)}`).join(", ")})` : "") +
    `. Insurance cover is ${inr(d.protection.coverInr)}${d.protection.policiesWithoutNominee ? `, and ${d.protection.policiesWithoutNominee} polic${d.protection.policiesWithoutNominee === 1 ? "y has" : "ies have"} no nominee` : ""}. ` +
    `${d.staleRecords ? `${d.staleRecords} held-away record(s) are stale and should be refreshed from a new statement. ` : "Every held-away record is fresh. "}` +
    `${d.duplicatesCountedOnce.length ? `${d.duplicatesCountedOnce.length} holding(s) appear both here and elsewhere and are counted once. ` : ""}${d.conflicts.length ? `Conflicts: ${d.conflicts.slice(0, 2).join(" ")} ` : ""}` +
    "Each value comes from a source document or the client's declared records, shown in the table.",
};

const getSipStatus: ToolDef = {
  name: "get_sip_status",
  label: (a) => `Checking ${a.investor_id ?? "the client"}'s SIPs`,
  description:
    "The SIPs of ONE client: scheme, amount, debit day, next debit, the last instalments (success or bounced), the current success streak, bounces in the last 12, and the auto-debit mandate expiry. " +
    "Reports what is recorded; it does not predict whether the client will continue.",
  parameters: { type: "object", properties: { investor_id: { type: "string" } } },
  async run(args, ctx) {
    const id = await assertWalletAccess(ctx.principal, investorOf(args, ctx));
    const s = await buildSips(id);
    return {
      data: { investorId: id, asOf: s.asOf, sips: s.sips.map((x) => ({ sipId: x.sipId, scheme: x.scheme, amountInr: x.amountInr, status: x.status, debitDay: x.debitDay, nextDebit: x.nextDebit, endDate: x.endDate, mandateExpiry: x.mandate.expiry, streak: x.stats.streak, bounces12: x.stats.bounces12, lastBounce: x.stats.lastBounce, attention: x.attention, asOfRecord: x.asOf, stale: x.stale })), method: s.method },
      blocks: [{
        type: "table", title: `SIPs · ${id}`, columns: ["Scheme", "Amount", "Status", "Next debit", "Streak", "Bounces (12)", "Mandate expires", "Needs attention"],
        rows: s.sips.map((x) => [x.scheme, inr(x.amountInr), x.status, x.nextDebit ? longDate(x.nextDebit) : "-", x.stats.streak, x.stats.bounces12, x.mandate.expiry ? longDate(x.mandate.expiry) : "-", x.attention.join(" ") || "-"]),
        note: `As of ${longDate(s.asOf)}. Recorded facts only; no prediction.`,
      }],
      sources: SOURCES,
    };
  },
  explain: (d) =>
    d.sips.length === 0
      ? "No SIP is recorded for this client."
      : `${d.sips.length} SIP${d.sips.length === 1 ? "" : "s"} recorded as of ${longDate(d.asOf)}: ` +
        d.sips.map((x: any) => `${x.scheme} at ${inr(x.amountInr)} a month (${x.status.toLowerCase()}, ${x.streak} paid in a row${x.bounces12 ? `, ${x.bounces12} bounced in the last 12` : ""}${x.nextDebit ? `, next debit ${longDate(x.nextDebit)}` : ""})`).join("; ") +
        `. ${d.sips.flatMap((x: any) => x.attention).slice(0, 3).join(" ")} These are recorded facts, not a forecast.`,
};

const getCashflows: ToolDef = {
  name: "get_cashflows",
  label: (a) => `Reading ${a.investor_id ?? "the client"}'s cash flows`,
  description:
    "Salary, bonus, EMI, large credits and debits, FD maturity proceeds and dividends seen in a client's bank statements, month by month, with average monthly salary and EMI. Optional: months (default 12), kind.",
  parameters: { type: "object", properties: { investor_id: { type: "string" }, months: { type: "number" }, kind: { type: "string", enum: ["SALARY", "BONUS", "EMI", "FD_MATURITY", "DIVIDEND", "LARGE_CREDIT", "LARGE_DEBIT"] } } },
  async run(args, ctx) {
    const id = await assertWalletAccess(ctx.principal, investorOf(args, ctx));
    const months = args.months == null ? 12 : Number(args.months);
    if (!Number.isInteger(months) || months < 1 || months > 60) throw new Error("months must be a whole number from 1 to 60.");
    const c = await buildCashflows(id, { months, kind: args.kind ? String(args.kind).toUpperCase() : undefined });
    return {
      data: { investorId: id, from: c.from, to: c.to, count: c.events.length, totals: c.totals, monthly: c.monthly, method: c.method },
      blocks: [{
        type: "table", title: `Cash flows · ${id}`, columns: ["Date", "Kind", "Direction", "Amount", "Counterparty"],
        rows: c.events.slice(0, 40).map((e) => [longDate(e.date), e.kind.toLowerCase().replace("_", " "), e.direction.toLowerCase(), inr(e.amountInr), e.counterparty]),
        note: `${c.events.length} event(s) from ${longDate(c.from)} to ${longDate(c.to)}. ${c.method}`,
      }],
      sources: SOURCES,
    };
  },
  explain: (d) =>
    d.count === 0
      ? `No salary, EMI or large cash movement is recorded for this client between ${longDate(d.from)} and ${longDate(d.to)}.`
      : `${d.count} cash-flow event(s) between ${longDate(d.from)} and ${longDate(d.to)}: credits ${inr(d.totals.creditsInr)}, debits ${inr(d.totals.debitsInr)}` +
        `${d.totals.averageMonthlySalaryInr != null ? `, average monthly salary ${inr(d.totals.averageMonthlySalaryInr)}` : ""}${d.totals.averageMonthlyEmiInr != null ? `, average EMI ${inr(d.totals.averageMonthlyEmiInr)}` : ""}` +
        `${d.totals.largeMovements ? `, ${d.totals.largeMovements} large movement(s)` : ""}. They come from bank statements the firm accepted; small routine lines are not kept.`,
};

const has = (s: string, ...w: string[]) => w.some((x) => s.includes(x));
const inv = (sc: { investorId?: string }) => (sc.investorId ? { investor_id: sc.investorId } : {});

export const TOOLS: ToolDef[] = [getClientProducts, getSipStatus, getCashflows];

export const OFFLINE_ROUTES: OfflineRoute[] = [
  { match: (s) => /\bsips?\b/.test(s) && !has(s, "report"), plan: (_s, sc) => [{ name: "get_sip_status", args: inv(sc) }] },
  {
    match: (s) => has(s, "cash flow", "cashflow", "salary", "income and expenses") || /\bemis?\b/.test(s),
    plan: (s, sc) => {
      // filter by kind only when exactly one is asked about ("salary and EMI" wants both)
      const emi = /\bemis?\b/.test(s);
      const salary = has(s, "salary");
      return [{ name: "get_cashflows", args: { ...inv(sc), ...(emi && !salary ? { kind: "EMI" } : salary && !emi ? { kind: "SALARY" } : {}) } }];
    },
  },
  {
    match: (s) => has(s, "whole wallet", "entire wallet", "held away", "held elsewhere", "hold elsewhere", "other firms", "outside the pms", "insurance cover", "fixed deposits", "other holdings", "everything does", "everything do they hold"),
    plan: (_s, sc) => [{ name: "get_client_products", args: inv(sc) }],
  },
];
