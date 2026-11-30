import { q } from "../db/client.js";
import { config } from "../config.js";
import { maskPii, type Principal } from "../auth/principal.js";
import { latestDate } from "./scope.js";
import { dataConfidence, scopedFindings } from "./quality.js";

export interface InvestorProfile {
  investor: Record<string, any>;
  risk: Record<string, any> | null;
  riskHistory: Record<string, any>[];
  riskStale: boolean;
  financial: Record<string, any> | null;
  financialConflict: boolean;
  goals: Record<string, any>[];
  preferences: Record<string, any>[];
  relationships: Record<string, any>[];
  accounts: Record<string, any>[];
  flags: string[];
  /** 100 minus the weighted open findings that touch this investor's accounts. */
  dataConfidence: ReturnType<typeof dataConfidence>;
}

export async function investorProfile(p: Principal, investorId: string): Promise<InvestorProfile> {
  const [inv] = await q<any>("SELECT * FROM investor_master WHERE investor_id = $1", [investorId]);
  if (!inv) throw new Error(`No investor ${investorId}`);
  const risks = await q<any>("SELECT * FROM investor_risk_profile WHERE investor_id = $1 ORDER BY assessment_date DESC", [investorId]);
  const risk = risks.find((r) => r.is_current === "Y") ?? risks[0] ?? null;
  const fin = await q<any>(
    `SELECT * FROM investor_financial_profile WHERE investor_id = $1 ORDER BY as_of_date DESC,
       CASE source_id WHEN 'SRC_CRM' THEN 1 WHEN 'SRC_UPLOAD' THEN 2 ELSE 3 END`,
    [investorId],
  );
  const latestAsOf = fin[0]?.as_of_date;
  const sameDay = fin.filter((f) => f.as_of_date === latestAsOf);
  const goals = await q<any>("SELECT * FROM investor_goals WHERE investor_id = $1 ORDER BY priority", [investorId]);
  const prefs = await q<any>("SELECT * FROM investor_preferences WHERE investor_id = $1", [investorId]);
  const rels = await q<any>("SELECT * FROM investor_relationships WHERE investor_id = $1", [investorId]);
  const accounts = await q<any>(
    `SELECT DISTINCT a.account_id, a.account_type, a.account_name, a.portfolio_id, a.status, a.restriction_note, a.custodian_client_code, a.dp_id, a.demat_client_id, a.bank_account_masked
     FROM account_master a LEFT JOIN account_holders h ON h.account_id = a.account_id
     WHERE a.investor_id = $1 OR h.investor_id = $1 ORDER BY 1`,
    [investorId],
  );

  const flags: string[] = [];
  if (inv.kyc_status !== "VERIFIED") flags.push(`KYC ${inv.kyc_status.toLowerCase()} (last verified ${inv.kyc_verified_date})`);
  for (const a of accounts) if (a.status === "RESTRICTED") flags.push(`${a.account_id} restricted: ${a.restriction_note ?? "see account"}`);
  const riskStale = !!risk && risk.valid_until != null && risk.valid_until < config.today;
  if (riskStale) flags.push(`Risk assessment expired on ${risk!.valid_until}`);
  if (!risk) flags.push("No risk assessment on file");
  const dup = await q<any>("SELECT investor_id FROM investor_master WHERE pan = $1 AND investor_id <> $2", [inv.pan, investorId]);
  if (dup.length) flags.push(`Probable duplicate of ${dup.map((d) => d.investor_id).join(", ")} (same PAN)`);
  const conflict = sameDay.length > 1 && new Set(sameDay.map((f) => f.net_worth_inr)).size > 1;
  if (conflict) flags.push("Financial profile conflict between sources");
  if (inv.date_of_birth_or_incorporation == null) flags.push("Date of birth missing");
  if (goals.some((g) => g.target_date == null)) flags.push("A goal has no target date");

  const confidence = dataConfidence(await scopedFindings(accounts.map((a) => a.account_id), [investorId]));

  return {
    investor: maskPii(p, inv),
    risk,
    riskHistory: risks,
    riskStale,
    financial: sameDay[0] ?? null,
    financialConflict: conflict,
    goals,
    preferences: prefs,
    relationships: rels,
    accounts: accounts.map((a) => maskPii(p, a)),
    flags,
    dataConfidence: confidence,
  };
}

export interface GoalProgress {
  goalId: string;
  name: string;
  type: string;
  target: number;
  targetDate: string | null;
  yearsLeft: number | null;
  currentPmsValue: number;
  requiredCagrPct: number | null;
  note: string;
}

/** Indicative only: what return the PMS assets alone would need to reach each goal. */
export async function goalProgress(investorId: string, accountIds: string[]): Promise<GoalProgress[]> {
  const asOf = await latestDate();
  const [n] = await q<{ nav: number }>(
    "SELECT COALESCE(SUM(nav),0) AS nav FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])",
    [asOf, accountIds],
  );
  const goals = await q<any>("SELECT * FROM investor_goals WHERE investor_id = $1 AND status = 'ACTIVE' ORDER BY priority", [investorId]);
  return goals.map((g) => {
    if (!g.target_date) {
      return { goalId: g.goal_id, name: g.goal_name, type: g.goal_type, target: g.target_amount_inr, targetDate: null, yearsLeft: null, currentPmsValue: n.nav, requiredCagrPct: null, note: "No target date on file, so the horizon is unknown and progress cannot be judged." };
    }
    const years = (Date.parse(g.target_date) - Date.parse(config.today)) / (365.25 * 86_400_000);
    const req = years > 0 && g.target_amount_inr && n.nav > 0 ? (Math.pow(g.target_amount_inr / n.nav, 1 / years) - 1) * 100 : null;
    return {
      goalId: g.goal_id,
      name: g.goal_name,
      type: g.goal_type,
      target: g.target_amount_inr,
      targetDate: g.target_date,
      yearsLeft: Math.round(years * 10) / 10,
      currentPmsValue: n.nav,
      requiredCagrPct: req == null ? null : Math.round(req * 10) / 10,
      note: "Indicative: assumes the PMS portfolio alone funds this goal with no further contributions. Other assets and goal allocation are not modelled.",
    };
  });
}

export async function investorFit(investorId: string, accountIds: string[]) {
  const asOf = await latestDate();
  const [risk] = await q<any>("SELECT * FROM v_current_risk WHERE investor_id = $1", [investorId]);
  const hist = await q<any>("SELECT assessment_date, risk_category, max_equity_allocation_pct FROM investor_risk_profile WHERE investor_id = $1 ORDER BY assessment_date", [investorId]);
  const rows = await q<any>(
    `SELECT n.account_id, n.nav, COALESCE(SUM(h.total_value) FILTER (WHERE h.asset_class = 'EQUITY'), 0) AS equity
     FROM v_nav n LEFT JOIN v_holdings h ON h.account_id = n.account_id AND h.as_of_date = n.as_of_date
     WHERE n.as_of_date = $1 AND n.account_id = ANY($2::text[]) GROUP BY n.account_id, n.nav`,
    [asOf, accountIds],
  );
  const nav = rows.reduce((s: number, r: any) => s + r.nav, 0);
  const eq = rows.reduce((s: number, r: any) => s + r.equity, 0);
  const equityPct = nav ? (eq / nav) * 100 : 0;
  const prefs = await q<any>("SELECT * FROM investor_preferences WHERE investor_id = $1", [investorId]);
  return {
    asOf,
    equityPct,
    risk,
    history: hist,
    stale: !!risk && risk.valid_until < config.today,
    withinCap: risk?.max_equity_allocation_pct == null ? null : equityPct <= risk.max_equity_allocation_pct,
    gap: risk?.max_equity_allocation_pct == null ? null : equityPct - risk.max_equity_allocation_pct,
    preferences: prefs,
  };
}
