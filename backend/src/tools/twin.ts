// Twin provenance tools (owner: Yash): where did a value come from, and how has a record changed.
import type { OfflineRoute, ToolDef } from "./types.js";
import { assertTwinRecordAccess, maskHistory, parseKey, scopeLineage } from "../twin/access.js";
import { historyFor, lineageFor } from "../twin/changes.js";

/** The source system a table is loaded from when no Twin edit has touched the value. */
const TABLE_SOURCE: Record<string, string> = {
  holdings_pms: "Orbit PMS (positions, trade-date basis)",
  transactions: "Orbit PMS (transaction ledger)",
  cash_balances: "Orbit PMS (trade-date cash) and Trident Custodial Services (settled cash), by source_id",
  custodian_holdings_raw: "Trident Custodial Services (settled positions, book of record)",
  market_prices: "MarketFeed Data Services (closing prices and NAVs)",
  benchmark_levels: "Index provider (benchmark levels)",
  investor_master: "Client360 CRM (investor master)",
  investor_risk_profile: "Client360 CRM (risk assessments)",
  investor_financial_profile: "Client360 CRM, with uploaded documents where source_id says so",
  investor_goals: "Client360 CRM (goals)",
  investor_preferences: "Client360 CRM (preferences and restrictions)",
  account_master: "Orbit PMS (account registry)",
  instrument_master: "MarketFeed Data Services (instrument master)",
  portfolio_mandate_rules: "PMS agreement schedules (mandate rules)",
};

const explainSource: ToolDef = {
  name: "explain_source",
  label: (a) => `Tracing where ${a.field ?? "this value"} came from`,
  description:
    "Where a Twin value came from: the source system it was loaded from, and every approved change (document, manual edit, sync) that has updated it since, newest first. Use for questions like 'where did this figure come from?'. key identifies the record, e.g. {\"investor_id\":\"INV008\"}.",
  parameters: {
    type: "object",
    properties: {
      table: { type: "string", description: "Twin table, e.g. investor_master, holdings_pms, account_master" },
      key: { type: "object", description: "Columns identifying the row, e.g. {\"investor_id\":\"INV008\"}" },
      field: { type: "string", description: "Column, e.g. kyc_status" },
    },
    required: ["table", "key"],
  },
  async run(args, ctx) {
    const key = parseKey(args.key ?? {});
    await assertTwinRecordAccess(ctx.principal, key);
    const lineage = await scopeLineage(ctx.principal, await lineageFor(String(args.table), key, args.field));
    const history = await maskHistory(ctx.principal, await historyFor(String(args.table), key));
    const loadedFrom = TABLE_SOURCE[String(args.table)] ?? "Initial data load";
    const latest = lineage[0];
    return {
      data: {
        table: args.table,
        key,
        field: args.field ?? null,
        loadedFrom,
        currentValueSource: latest ? `${latest.source_type}${latest.source_ref ? ` ${latest.source_ref}` : ""} (change set ${latest.change_set_id}, ${latest.recorded_at})` : `Unchanged since load from ${loadedFrom}`,
        lineage,
        history: history.slice(0, 10),
      },
      blocks: [
        {
          type: "facts",
          title: `Source of ${args.field ?? "record"} · ${Object.values(key).join(" / ")}`,
          items: [
            { label: "Loaded from", value: loadedFrom },
            { label: "Last updated by", value: latest ? `${latest.source_type}${latest.source_ref ? ` · ${latest.source_ref}` : ""}` : "No changes since load", tone: latest ? "up" : "flat" },
            { label: "Approved changes", value: String(history.filter((h) => h.status === "APPLIED").length) },
          ],
        },
      ],
      sources: [{ label: "Financial Twin lineage", detail: "Change sets and field lineage recorded by the Twin write layer" }],
    };
  },
  explain(d) {
    return `${d.field ?? "This record"} for ${Object.values(d.key).join(" / ")}: ${d.currentValueSource}. It was originally loaded from ${d.loadedFrom}${d.history.length ? `, and has ${d.history.length} recorded change set(s)` : ""}.`;
  },
};

export const TOOLS: ToolDef[] = [explainSource];

export const OFFLINE_ROUTES: OfflineRoute[] = [
  {
    match: (s) => /where did .* come from|source of |which source|came from|lineage|provenance/.test(s),
    plan: (s, sc) => {
      const field = /kyc/.test(s) ? "kyc_status" : /risk/.test(s) ? "risk_category" : /net worth/.test(s) ? "net_worth_inr" : undefined;
      if (sc.investorId) return [{ name: "explain_source", args: { table: field === "risk_category" ? "investor_risk_profile" : field === "net_worth_inr" ? "investor_financial_profile" : "investor_master", key: { investor_id: sc.investorId }, field } }];
      if (sc.scope_kind === "account") return [{ name: "explain_source", args: { table: "account_master", key: { account_id: sc.scope_id } } }];
      return [{ name: "explain_source", args: { table: "investor_master", key: { investor_id: "" } } }];
    },
  },
];
