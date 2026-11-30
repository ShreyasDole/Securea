// Maps the tool names used in conversation_eval.csv to the tools SECUREA actually has. An expected tool is
// satisfied when ANY of its aliases was called. "ANY" means the question tests behaviour (a refusal), not routing.
//
// A name with no entry, or an empty list, is a tool that does not exist yet: the question can only pass on tool
// match once it is built, and the report says so ("missing tool"). Do not alias a missing tool to something
// unrelated to make a number look better.

export const ANY = "ANY";

export const TOOL_ALIASES: Record<string, string[]> = {
  get_portfolio_nav: ["get_portfolio_overview"],
  get_investor_nav: ["get_portfolio_overview"],
  get_unrealised_pnl: ["get_portfolio_overview"],
  get_allocation: ["get_portfolio_overview", "get_exposure"],
  get_holdings: ["get_holdings", "get_portfolio_overview", "get_issuer_relationships"], // the issuer view is the same holdings grouped by issuer
  get_performance: ["get_performance"],
  mandate_check: ["check_mandate"],
  get_cashflows: ["get_transactions"],
  get_goal_progress: ["get_goal_progress"],
  get_risk_profile: ["check_investor_fit", "get_investor_profile"],
  risk_fit_check: ["check_investor_fit"],
  check_investor_restrictions: ["get_data_quality", "check_investor_fit", "check_mandate"],
  reconcile_positions: ["get_reconciliation"],
  find_investors: ["search_entities"],
  find_duplicates: ["search_entities", "get_data_quality"],
  search_instruments: ["search_entities"],
  get_investor: ["get_investor_profile"],
  get_account_status: ["get_investor_profile"],
  get_data_quality: ["get_data_quality"],
  get_prices: ["get_prices"],
  get_news: ["get_news", "explain_move"], // explain_move searches the same cleaned news feed
  explain_move: ["explain_move"],
  get_crm_notes: ["get_crm_notes"],
  security_scan: ["get_crm_notes"], // the scan runs inside get_crm_notes
  get_financials: ["get_financials"],
  get_issuer_relationships: ["get_issuer_relationships"],
  scenario_rate_shock: ["scenario_rate_shock"],
  policy_check: [ANY],
  compare_document: ["compare_document"],
  search_documents: ["search_documents"],
  list_approvals: ["list_approvals"],
  check_approval_policy: ["check_approval_policy"],
};

export function acceptableTools(expected: string): string[] {
  return TOOL_ALIASES[expected] ?? [];
}
