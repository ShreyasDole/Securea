// Investment decisions: the full cycle from a proposal to a reconciled trade.
//
//   DRAFT (PM) -> COMPLIANCE_REVIEW -> [CIO_APPROVAL when above the delegated limit] -> CLIENT_CONSENT (each client's RM)
//              -> EXECUTION (Ops books it) -> RECONCILIATION (a second Ops user confirms) -> CLOSED
//
// Rules the engine enforces, whatever the UI does:
//   - Every step is gated by a capability from role_capabilities (PREPARE_PROPOSAL, REVIEW_PROPOSAL, APPROVE_DECISION, RECORD_CONSENT, BOOK_EXECUTION).
//   - Maker-checker: nobody reviews, approves or reconciles their own work; the CIO cannot be the Compliance reviewer; the booker cannot reconcile.
//   - Visibility follows the same row scoping as everything else (a user sees a decision only if it touches accounts or investors they can see).
//   - SECUREA never trades. "Execution" is a human recording what the desk did, and reconciliation is a second human confirming it.
//   - Every step writes an event (the decision's own trail), an audit row and an activity row.
import { ensureSchema } from "../db/migrate.js";
import type { Principal } from "../auth/principal.js";
import { AccessDenied, accessibleAccounts, accessibleInvestors, can } from "../auth/principal.js";
import { recordActivity } from "../audit/index.js";
import { q } from "../db/client.js";
import { recordAudit } from "../documents/write-layer.js";
import { checkMandate } from "../domain/mandate.js";
import { overview } from "../domain/portfolio.js";
import { prepareRebalance } from "../domain/rebalance.js";

export type DecisionType = "REBALANCE" | "EXCEPTION_REQUEST";
export type Stage = "DRAFT" | "COMPLIANCE_REVIEW" | "CIO_APPROVAL" | "CLIENT_CONSENT" | "EXECUTION" | "RECONCILIATION" | "CLOSED" | "REJECTED" | "WITHDRAWN";
export type CheckStatus = "pass" | "warn" | "fail";

/** What the CIO must approve. Shown to everyone so the rule is never a surprise. */
export const THRESHOLDS = { cioNotionalInr: 10_000_000, cioPctOfAum: 2 };

export interface Trade {
  id: string;
  accountId: string;
  investorId: string;
  investorName: string;
  symbol: string;
  isin: string;
  side: "SELL";
  qty: number;
  price: number;
  value: number;
  ruleId: string;
  limit: number | null;
  fromPct: number;
  toPct: number;
}
export interface Check { id: string; label: string; status: CheckStatus; detail: string }
export interface Consent { by: string; byName: string; at: string; mode: string; note: string | null }
export interface DecisionEvent { id: number; at: string; actorId: string | null; actorName: string; actorRole: string | null; action: string; fromStage: string | null; toStage: string | null; note: string | null }

export interface Decision {
  id: string;
  type: DecisionType;
  title: string;
  portfolioId: string;
  portfolioName: string;
  stage: Stage;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  rationale: string;
  trades: Trade[];
  exceptionDays: number | null;
  breaches: { ruleId: string; accountId: string; ruleType: string; offender: string | null; actual: number | null; limit: number | null; severity: string }[];
  investorIds: string[];
  accountIds: string[];
  consents: Record<string, Consent>;
  notionalInr: number;
  aumInr: number;
  needsCio: boolean;
  cioReasons: string[];
  checks: Check[];
  outcome: string | null;
  /** The recommendation this was drafted from (kept in body jsonb), so the pages can show "decision in flight" against it. */
  recommendationId: string | null;
}

const OPEN: Stage[] = ["DRAFT", "COMPLIANCE_REVIEW", "CIO_APPROVAL", "CLIENT_CONSENT", "EXECUTION", "RECONCILIATION"];
export const isOpen = (s: Stage) => OPEN.includes(s);

export const STAGE_LABEL: Record<Stage, string> = {
  DRAFT: "Draft", COMPLIANCE_REVIEW: "Compliance review", CIO_APPROVAL: "CIO approval", CLIENT_CONSENT: "Client consent",
  EXECUTION: "Execution", RECONCILIATION: "Reconciliation", CLOSED: "Closed", REJECTED: "Rejected", WITHDRAWN: "Withdrawn",
};
const STAGE_ROLE: Partial<Record<Stage, { role: string; label: string }>> = {
  DRAFT: { role: "ROLE_PM", label: "Portfolio manager" },
  COMPLIANCE_REVIEW: { role: "ROLE_COMPLIANCE", label: "Compliance" },
  CIO_APPROVAL: { role: "ROLE_CIO", label: "Chief Investment Officer" },
  CLIENT_CONSENT: { role: "ROLE_RM", label: "Relationship manager" },
  EXECUTION: { role: "ROLE_OPS", label: "Operations" },
  RECONCILIATION: { role: "ROLE_OPS", label: "Operations (a second person)" },
};

let ready: Promise<void> | null = null;
export function migrateDecisions(): Promise<void> {
  ready ??= (async () => {
    await ensureSchema(); // tables come from src/db/schema/007_decisions.sql
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

const now = () => new Date().toISOString();
const r2 = (n: number) => Math.round(n * 100) / 100;
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

// ── persistence ──────────────────────────────────────────────────────────────

const userName = async (id: string | null) => (id ? ((await q<any>("SELECT full_name FROM users WHERE user_id = $1", [id]))[0]?.full_name ?? id) : "System");

async function hydrate(row: any): Promise<Decision> {
  const b = row.body;
  return {
    id: row.id, type: row.type, title: row.title, portfolioId: row.portfolio_id, portfolioName: b.portfolioName, stage: row.stage, createdBy: row.created_by,
    createdByName: await userName(row.created_by), createdAt: row.created_at, updatedAt: row.updated_at, rationale: row.rationale, trades: b.trades ?? [],
    exceptionDays: b.exceptionDays ?? null, breaches: b.breaches ?? [], investorIds: b.investorIds ?? [], accountIds: b.accountIds ?? [], consents: row.consents ?? {},
    notionalInr: b.notionalInr ?? 0, aumInr: b.aumInr ?? 0, needsCio: !!b.needsCio, cioReasons: b.cioReasons ?? [], checks: b.checks ?? [], outcome: row.outcome,
    recommendationId: b.recommendationId ?? null,
  };
}
const bodyOf = (d: Decision) => ({
  portfolioName: d.portfolioName, trades: d.trades, exceptionDays: d.exceptionDays, breaches: d.breaches, investorIds: d.investorIds, accountIds: d.accountIds,
  notionalInr: d.notionalInr, aumInr: d.aumInr, needsCio: d.needsCio, cioReasons: d.cioReasons, checks: d.checks, recommendationId: d.recommendationId,
});

async function save(d: Decision) {
  d.updatedAt = now();
  await q("UPDATE app.decisions SET title=$2, stage=$3, updated_at=$4, rationale=$5, body=$6, consents=$7, outcome=$8 WHERE id=$1", [d.id, d.title, d.stage, d.updatedAt, d.rationale, JSON.stringify(bodyOf(d)), JSON.stringify(d.consents), d.outcome]);
}

async function addEvent(d: Decision, p: Principal | null, action: string, from: Stage | null, to: Stage | null, note?: string | null) {
  await q("INSERT INTO app.decision_events (decision_id, at, actor_id, actor_role, action, from_stage, to_stage, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [d.id, now(), p?.userId ?? null, p?.role ?? null, action, from, to, note ?? null]);
}

export async function eventsOf(id: string): Promise<DecisionEvent[]> {
  const rows = await q<any>("SELECT * FROM app.decision_events WHERE decision_id = $1 ORDER BY id", [id]);
  const out: DecisionEvent[] = [];
  for (const r of rows) out.push({ id: r.id, at: r.at, actorId: r.actor_id, actorName: await userName(r.actor_id), actorRole: r.actor_role, action: r.action, fromStage: r.from_stage, toStage: r.to_stage, note: r.note });
  return out;
}

export async function getDecision(id: string): Promise<Decision | null> {
  await migrateDecisions();
  const [row] = await q<any>("SELECT * FROM app.decisions WHERE id = $1", [id]);
  return row ? hydrate(row) : null;
}

export async function listAll(): Promise<Decision[]> {
  await migrateDecisions();
  const rows = await q<any>("SELECT * FROM app.decisions ORDER BY updated_at DESC");
  const out: Decision[] = [];
  for (const r of rows) out.push(await hydrate(r));
  return out;
}

// ── visibility ───────────────────────────────────────────────────────────────

export async function canSee(p: Principal, d: Decision): Promise<boolean> {
  if (d.createdBy === p.userId) return true;
  if (p.role === "ROLE_COMPLIANCE" || p.role === "ROLE_CIO") return true;
  const accs = new Set(await accessibleAccounts(p));
  if (d.accountIds.some((a) => accs.has(a))) return true;
  const invs = new Set(await accessibleInvestors(p));
  return d.investorIds.some((i) => invs.has(i));
}

// ── routing and checks ───────────────────────────────────────────────────────

function route(d: Pick<Decision, "type" | "notionalInr" | "aumInr" | "checks">) {
  const reasons: string[] = [];
  if (d.type === "EXCEPTION_REQUEST") reasons.push("A mandate exception always needs the CIO.");
  if (d.notionalInr >= THRESHOLDS.cioNotionalInr) reasons.push(`Trade value ${inr(d.notionalInr)} is at or above ${inr(THRESHOLDS.cioNotionalInr)}.`);
  const pct = d.aumInr ? (d.notionalInr / d.aumInr) * 100 : 0;
  if (pct >= THRESHOLDS.cioPctOfAum) reasons.push(`Trade value is ${r2(pct)}% of the portfolio, at or above ${THRESHOLDS.cioPctOfAum}%.`);
  if (d.checks.some((c) => c.id === "uncovered" && c.status === "warn")) reasons.push("Some breaches are not cured by this proposal.");
  return { needsCio: reasons.length > 0, reasons };
}

async function runChecks(d: Decision): Promise<Check[]> {
  const checks: Check[] = [];
  const accs = await q<any>("SELECT account_id, status, restriction_note FROM account_master WHERE account_id = ANY($1::text[])", [d.accountIds]);
  const restricted = accs.filter((a: any) => a.status !== "ACTIVE");
  checks.push(restricted.length
    ? { id: "restriction", label: "Accounts open for trading", status: d.type === "REBALANCE" ? "fail" : "warn", detail: restricted.map((a: any) => `${a.account_id} is ${String(a.status).toLowerCase()}${a.restriction_note ? ` (${a.restriction_note})` : ""}`).join("; ") }
    : { id: "restriction", label: "Accounts open for trading", status: "pass", detail: `${d.accountIds.length} account(s), none restricted or frozen.` });

  const kyc = await q<any>("SELECT investor_id, investor_name, kyc_status FROM investor_master WHERE investor_id = ANY($1::text[])", [d.investorIds]);
  const bad = kyc.filter((k: any) => k.kyc_status !== "VERIFIED");
  checks.push(bad.length
    ? { id: "kyc", label: "KYC verified", status: "fail", detail: bad.map((k: any) => `${k.investor_name}: ${String(k.kyc_status).toLowerCase()}`).join("; ") }
    : { id: "kyc", label: "KYC verified", status: "pass", detail: `All ${kyc.length} client(s) verified.` });

  if (d.type === "REBALANCE") {
    const worse = d.trades.filter((t) => t.limit != null && t.toPct > t.limit);
    checks.push(worse.length
      ? { id: "cure", label: "Trades cure the breach", status: "fail", detail: worse.map((t) => `${t.symbol} in ${t.accountId} ends at ${r2(t.toPct)}%, still above ${t.limit}%`).join("; ") }
      : { id: "cure", label: "Trades cure the breach", status: "pass", detail: `Every trade brings its rule back inside the limit (${d.trades.map((t) => `${t.symbol} ${r2(t.fromPct)}% to ${r2(t.toPct)}%`).slice(0, 3).join(", ")}${d.trades.length > 3 ? "…" : ""}).` });
    const covered = new Set(d.trades.map((t) => `${t.ruleId}:${t.accountId}`));
    const open = d.breaches.filter((b) => b.severity === "HARD" && !covered.has(`${b.ruleId}:${b.accountId}`));
    checks.push(open.length
      ? { id: "uncovered", label: "Other hard breaches", status: "warn", detail: `${open.length} hard breach(es) in these accounts are not addressed by trading and need a separate decision.` }
      : { id: "uncovered", label: "Other hard breaches", status: "pass", detail: "No other hard breach is left open in these accounts." });
    checks.push({ id: "sell_only", label: "Cannot create a new breach", status: "pass", detail: "Sell-only: this proposal cannot push any maximum-limit rule over its limit. Where the proceeds are redeployed is a separate, later decision." });
  } else {
    checks.push(d.rationale.trim().length >= 40
      ? { id: "rationale", label: "Reason for the exception", status: "pass", detail: "A written reason is on file." }
      : { id: "rationale", label: "Reason for the exception", status: "fail", detail: "Write why the breach should be allowed and for how long (at least a couple of sentences)." });
  }
  return checks;
}

async function refresh(d: Decision) {
  d.checks = await runChecks(d);
  const r = route(d);
  d.needsCio = r.needsCio;
  d.cioReasons = r.reasons;
}

// ── creating ─────────────────────────────────────────────────────────────────

export async function createDraft(p: Principal, input: { type: DecisionType; portfolioId: string; title?: string; rationale?: string; exceptionDays?: number; recommendationId?: string }): Promise<Decision> {
  await migrateDecisions();
  if (!can(p, "PREPARE_PROPOSAL")) throw new AccessDenied(`${p.roleName} cannot prepare investment proposals (needs PREPARE_PROPOSAL).`);
  const recId = input.recommendationId?.trim() || null;
  if (recId) {
    const inFlight = (await listAll()).find((x) => x.recommendationId === recId && isOpen(x.stage));
    if (inFlight) throw new Error(`${inFlight.id} is already open for this recommendation (${STAGE_LABEL[inFlight.stage].toLowerCase()}).`);
  }
  const [pf] = await q<any>("SELECT portfolio_id, portfolio_name FROM portfolio_master WHERE portfolio_id = $1", [input.portfolioId]);
  if (!pf) throw new Error(`No portfolio ${input.portfolioId}.`);
  const mine = new Set(await accessibleAccounts(p));
  const accounts = (await q<any>("SELECT account_id, investor_id FROM account_master WHERE portfolio_id = $1 AND account_type = 'PMS_DISCRETIONARY' ORDER BY 1", [pf.portfolio_id])).filter((a: any) => mine.has(a.account_id));
  if (!accounts.length) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised for portfolio ${pf.portfolio_id}.`);
  const ids = accounts.map((a: any) => a.account_id);
  const rules = await checkMandate(ids);
  const breaches = rules.filter((r) => r.status === "BREACH").map((r) => ({ ruleId: r.ruleId, accountId: r.accountId, ruleType: r.ruleType, offender: r.offender ?? null, actual: r.actual, limit: r.limit, severity: r.severity }));
  const names = new Map((await q<any>("SELECT investor_id, investor_name FROM investor_master")).map((r: any) => [r.investor_id, r.investor_name]));
  const ownerOf = new Map<string, string>(accounts.map((a: any) => [a.account_id, a.investor_id]));
  const aum = (await overview(ids)).nav;

  const trades: Trade[] = [];
  let accountIds: string[] = [];
  let investorIds: string[] = [];
  if (input.type === "REBALANCE") {
    let n = 0;
    for (const acc of accounts) {
      const prop = await prepareRebalance(acc.account_id);
      for (const t of prop.trades) {
        const b = breaches.find((x) => x.ruleId === t.rule && x.accountId === acc.account_id);
        n++;
        trades.push({ id: `T${n}`, accountId: acc.account_id, investorId: acc.investor_id, investorName: names.get(acc.investor_id) ?? acc.investor_id, symbol: t.symbol, isin: t.isin, side: "SELL", qty: t.qty, price: t.price, value: r2(t.proceeds), ruleId: t.rule, limit: b?.limit ?? null, fromPct: r2(t.fromPct), toPct: r2(t.toPct) });
      }
    }
    if (!trades.length) throw new Error("There is no hard breach in this portfolio that can be cured by trading. Request a mandate exception instead, or there is nothing to do.");
    accountIds = [...new Set(trades.map((t) => t.accountId))];
    investorIds = [...new Set(trades.map((t) => t.investorId))];
  } else {
    if (!breaches.length) throw new Error("This portfolio has no mandate breach to request an exception for.");
    accountIds = [...new Set(breaches.map((b) => b.accountId))];
    investorIds = [...new Set(accountIds.map((a) => ownerOf.get(a)!))];
  }
  const notional = trades.reduce((s, t) => s + t.value, 0);
  const [seq] = await q<any>("SELECT nextval('app.decision_seq') AS n");
  const id = `DEC-${String(seq.n).padStart(4, "0")}`;
  const d: Decision = {
    id, type: input.type, title: input.title?.trim() || (input.type === "REBALANCE" ? `${pf.portfolio_name}: trim to cure ${new Set(trades.map((t) => t.ruleId)).size === 1 ? "a mandate breach" : "mandate breaches"}` : `${pf.portfolio_name}: mandate exception request`),
    portfolioId: pf.portfolio_id, portfolioName: pf.portfolio_name, stage: "DRAFT", createdBy: p.userId, createdByName: p.name, createdAt: now(), updatedAt: now(),
    rationale: input.rationale?.trim() ?? "", trades, exceptionDays: input.type === "EXCEPTION_REQUEST" ? Math.max(1, Math.min(180, Math.round(input.exceptionDays ?? 30))) : null,
    breaches: breaches.filter((b) => accountIds.includes(b.accountId)), investorIds, accountIds, consents: {}, notionalInr: r2(notional), aumInr: r2(aum), needsCio: false, cioReasons: [], checks: [], outcome: null, recommendationId: recId,
  };
  await refresh(d);
  await q("INSERT INTO app.decisions (id, type, title, portfolio_id, stage, created_by, created_at, updated_at, rationale, body, consents, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [d.id, d.type, d.title, d.portfolioId, d.stage, d.createdBy, d.createdAt, d.updatedAt, d.rationale, JSON.stringify(bodyOf(d)), "{}", null]);
  await addEvent(d, p, "CREATED", null, "DRAFT", d.type === "REBALANCE" ? `Drafted from ${trades.length} trade(s) that cure ${new Set(trades.map((t) => t.ruleId)).size} breach rule(s).` : "Drafted a mandate exception request.");
  await trail(p, d, "DECISION_CREATED", `${p.name} drafted ${d.id}: ${d.title}`);
  return d;
}

export async function edit(p: Principal, id: string, patch: { title?: string; rationale?: string; dropTrades?: string[]; exceptionDays?: number }): Promise<Decision> {
  const d = await mustGet(id);
  if (d.createdBy !== p.userId) throw new AccessDenied("Only the person who prepared a proposal can edit it.");
  if (d.stage !== "DRAFT") throw new Error("A proposal can only be edited while it is a draft. Withdraw it or ask for changes.");
  if (patch.title != null) d.title = patch.title.trim() || d.title;
  if (patch.rationale != null) d.rationale = patch.rationale;
  if (patch.exceptionDays != null && d.type === "EXCEPTION_REQUEST") d.exceptionDays = Math.max(1, Math.min(180, Math.round(patch.exceptionDays)));
  if (patch.dropTrades?.length) {
    d.trades = d.trades.filter((t) => !patch.dropTrades!.includes(t.id));
    if (!d.trades.length) throw new Error("Removing every trade would leave nothing to approve. Withdraw the proposal instead.");
    d.accountIds = [...new Set(d.trades.map((t) => t.accountId))];
    d.investorIds = [...new Set(d.trades.map((t) => t.investorId))];
    d.notionalInr = r2(d.trades.reduce((s, t) => s + t.value, 0));
  }
  await refresh(d);
  await save(d);
  await addEvent(d, p, "EDITED", "DRAFT", "DRAFT", patch.dropTrades?.length ? `Removed ${patch.dropTrades.length} trade(s).` : null);
  return d;
}

// ── what can this person do now ──────────────────────────────────────────────

export interface ActionOption { action: string; label: string; tone: "primary" | "danger" | "neutral"; needsNote: boolean; disabledReason?: string; investors?: { id: string; name: string }[] }

export async function actionsFor(p: Principal, d: Decision): Promise<ActionOption[]> {
  const ev = await eventsOf(d.id);
  const actorAt = (action: string) => [...ev].reverse().find((e) => e.action === action)?.actorId ?? null;
  const out: ActionOption[] = [];
  const mine = d.createdBy === p.userId;
  const withdraw: ActionOption = { action: "WITHDRAW", label: "Withdraw", tone: "neutral", needsNote: true };

  switch (d.stage) {
    case "DRAFT":
      if (mine) out.push({ action: "SUBMIT", label: "Submit for compliance review", tone: "primary", needsNote: false }, withdraw);
      break;
    case "COMPLIANCE_REVIEW":
    case "CIO_APPROVAL": {
      const cap = d.stage === "COMPLIANCE_REVIEW" ? "REVIEW_PROPOSAL" : "APPROVE_DECISION";
      if (can(p, cap)) {
        let why: string | undefined;
        if (mine) why = "Maker-checker: you prepared this, so someone else has to decide it.";
        else if (d.stage === "CIO_APPROVAL" && actorAt("COMPLIANCE_APPROVE") === p.userId) why = "Maker-checker: you already approved this as Compliance.";
        const label = d.stage === "COMPLIANCE_REVIEW" ? "Approve as Compliance" : "Approve as CIO";
        out.push({ action: "APPROVE", label, tone: "primary", needsNote: false, disabledReason: why }, { action: "REQUEST_CHANGES", label: "Send back for changes", tone: "neutral", needsNote: true, disabledReason: why }, { action: "REJECT", label: "Reject", tone: "danger", needsNote: true, disabledReason: why });
      } else if (mine) out.push(withdraw);
      if (can(p, "PREPARE_PROPOSAL") && mine && !out.some((o) => o.action === "WITHDRAW")) out.push(withdraw);
      break;
    }
    case "CLIENT_CONSENT": {
      if (can(p, "RECORD_CONSENT")) {
        const mineInv = new Set(await accessibleInvestors(p));
        const pending = d.investorIds.filter((i) => !d.consents[i] && mineInv.has(i));
        const names = new Map((await q<any>("SELECT investor_id, investor_name FROM investor_master WHERE investor_id = ANY($1::text[])", [pending])).map((r: any) => [r.investor_id, r.investor_name]));
        out.push({ action: "RECORD_CONSENT", label: pending.length ? `Record consent for ${pending.length} client${pending.length > 1 ? "s" : ""}` : "Record client consent", tone: "primary", needsNote: false, investors: pending.map((id) => ({ id, name: names.get(id) ?? id })), disabledReason: pending.length ? undefined : "None of the clients still waiting on consent is yours." });
      }
      if (mine) out.push(withdraw);
      break;
    }
    case "EXECUTION":
      if (can(p, "BOOK_EXECUTION")) out.push({ action: "BOOK_EXECUTION", label: "Record execution", tone: "primary", needsNote: true });
      break;
    case "RECONCILIATION":
      if (can(p, "BOOK_EXECUTION")) out.push({ action: "CONFIRM_RECONCILED", label: "Confirm reconciled", tone: "primary", needsNote: false, disabledReason: actorAt("BOOK_EXECUTION") === p.userId ? "Maker-checker: you booked this, so a second person has to reconcile it." : undefined });
      break;
    default:
  }
  return out;
}

export const waitingOn = (d: Decision) => (isOpen(d.stage) ? STAGE_ROLE[d.stage] ?? null : null);

export function plan(d: Decision) {
  const steps: { stage: Stage; label: string; role: string }[] = [{ stage: "DRAFT", label: "Prepared", role: "Portfolio manager" }, { stage: "COMPLIANCE_REVIEW", label: "Compliance review", role: "Compliance" }];
  if (d.needsCio) steps.push({ stage: "CIO_APPROVAL", label: "CIO approval", role: "Chief Investment Officer" });
  if (d.type === "REBALANCE") steps.push({ stage: "CLIENT_CONSENT", label: "Client consent", role: "Each client's relationship manager" }, { stage: "EXECUTION", label: "Execution", role: "Operations" }, { stage: "RECONCILIATION", label: "Reconciliation", role: "Operations (a second person)" });
  steps.push({ stage: "CLOSED", label: d.type === "REBALANCE" ? "Closed" : "Exception in force", role: "" });
  return steps;
}

// ── acting ───────────────────────────────────────────────────────────────────

async function mustGet(id: string) {
  const d = await getDecision(id);
  if (!d) throw new Error(`No decision ${id}.`);
  return d;
}

async function trail(p: Principal, d: Decision, action: string, summary: string) {
  await recordAudit(p, { action, entityType: "DECISION", entityId: d.id, outcome: "ALLOWED" });
  await recordActivity({ actorType: "USER", actorUserId: p.userId, activityType: action, entityType: "DECISION", entityId: d.id, summary }).catch(() => {});
}

export class MakerCheckerError extends AccessDenied {}

export async function act(p: Principal, id: string, action: string, body: { note?: string; mode?: string; investorIds?: string[] } = {}): Promise<Decision> {
  const d = await mustGet(id);
  if (!(await canSee(p, d))) throw new AccessDenied(`${p.name} (${p.roleName}) cannot see ${d.id}.`);
  const option = (await actionsFor(p, d)).find((o) => o.action === action);
  if (!option) {
    await recordAudit(p, { action: `DECISION_${action}`, entityType: "DECISION", entityId: d.id, outcome: "DENIED", reason: `${p.roleName} cannot ${action} at ${d.stage}` });
    throw new AccessDenied(`${p.roleName} cannot ${action.toLowerCase().replace(/_/g, " ")} a decision that is at ${STAGE_LABEL[d.stage].toLowerCase()}.`);
  }
  if (option.disabledReason) {
    await recordAudit(p, { action: `DECISION_${action}`, entityType: "DECISION", entityId: d.id, outcome: "BLOCKED", reason: option.disabledReason });
    throw new MakerCheckerError(option.disabledReason);
  }
  const note = body.note?.trim() || null;
  if (option.needsNote && !note) throw new Error("A note is required for this step.");
  const from = d.stage;
  let to: Stage = from;
  let eventAction = action;

  switch (action) {
    case "SUBMIT": {
      await refresh(d);
      const failed = d.checks.filter((c) => c.status === "fail");
      if (failed.length) throw new Error(`Pre-trade checks failed: ${failed.map((c) => `${c.label} (${c.detail})`).join("; ")}`);
      if (d.rationale.trim().length < 20) throw new Error("Write the rationale before submitting: why this, why now.");
      to = "COMPLIANCE_REVIEW";
      break;
    }
    case "APPROVE":
      if (from === "COMPLIANCE_REVIEW") {
        eventAction = "COMPLIANCE_APPROVE";
        to = d.needsCio ? "CIO_APPROVAL" : d.type === "REBALANCE" ? "CLIENT_CONSENT" : "CLOSED";
      } else {
        eventAction = "CIO_APPROVE";
        to = d.type === "REBALANCE" ? "CLIENT_CONSENT" : "CLOSED";
      }
      if (to === "CLOSED") d.outcome = `Exception granted for ${d.exceptionDays} days.`;
      break;
    case "REQUEST_CHANGES":
      to = "DRAFT";
      break;
    case "REJECT":
      to = "REJECTED";
      d.outcome = "Rejected.";
      break;
    case "RECORD_CONSENT": {
      const pending = new Set(option.investors!.map((i) => i.id));
      const chosen = (body.investorIds?.length ? body.investorIds : [...pending]).filter((i) => pending.has(i));
      if (!chosen.length) throw new Error("Pick at least one client whose consent you are recording.");
      for (const i of chosen) d.consents[i] = { by: p.userId, byName: p.name, at: now(), mode: body.mode ?? "recorded", note };
      if (d.investorIds.every((i) => d.consents[i])) to = "EXECUTION";
      break;
    }
    case "BOOK_EXECUTION":
      to = "RECONCILIATION";
      break;
    case "CONFIRM_RECONCILED":
      to = "CLOSED";
      d.outcome = "Executed and reconciled.";
      break;
    case "WITHDRAW":
      to = "WITHDRAWN";
      d.outcome = "Withdrawn by the maker.";
      break;
    default:
      throw new Error(`Unknown action ${action}.`);
  }
  d.stage = to;
  await save(d);
  const detail = action === "RECORD_CONSENT" ? `${note ?? ""}${note ? " " : ""}(${Object.keys(d.consents).length} of ${d.investorIds.length} clients consented)`.trim() : note;
  await addEvent(d, p, eventAction, from, to, detail);
  await trail(p, d, `DECISION_${eventAction}`, `${p.name} (${p.roleName}): ${eventAction.toLowerCase().replace(/_/g, " ")} on ${d.id} (${STAGE_LABEL[from]} to ${STAGE_LABEL[to]})`);
  return d;
}
