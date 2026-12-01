// Create Twin (Workflow 1). A new investor is a TWIN_CREATE change set: rows for the investor, risk assessment,
// goals, preferences, accounts and the RM's access are proposed together and reach the Twin only when the
// activation is approved (policy AP01). Until then the draft lives in app.twin_drafts and nothing in the Twin changes.
import { ensureSchema } from "../db/migrate.js";
import { getDb, q } from "../db/client.js";
import { config } from "../config.js";
import { AccessDenied, can, type Principal } from "../auth/principal.js";
import { canSeeDocument, getDocument } from "../documents/store.js";
import { attachApproval, getApproval, onApprovalResolved, proposeChange, recordAudit, requestApproval, supersedeChangeSet, type ChangeInput } from "../documents/write-layer.js";

export interface DraftInput {
  investor: {
    investor_name: string;
    investor_classification?: string;
    investor_type?: string;
    pan?: string;
    email?: string;
    mobile?: string;
    date_of_birth_or_incorporation?: string;
    residential_status?: string;
    tax_status?: string;
    address_city?: string;
    address_state?: string;
    address_pincode?: string;
    rm_user_id?: string;
  };
  risk?: { risk_category: string; max_equity_allocation_pct?: number; risk_tolerance?: string; risk_capacity?: string; questionnaire_score?: number; assessment_date?: string };
  goals?: { goal_name: string; goal_type?: string; target_amount_inr?: number; target_date?: string; priority?: number }[];
  preferences?: { restriction_type: string; value: string; limit_pct?: number; reason?: string }[];
  accounts?: { account_name: string; portfolio_id: string; account_type?: string; custodian_name?: string; custodian_client_code?: string; dp_id?: string; demat_client_id?: string }[];
}

export class Invalid extends Error {
  constructor(public problems: string[]) {
    super(problems.join(" "));
  }
}
export class DuplicateInvestor extends Error {
  constructor(public existing: { investor_id: string; investor_name: string }, why: string) {
    super(`${why} ${existing.investor_name} (${existing.investor_id}) is already in the Twin.`);
  }
}

const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TYPE_OF = (c: string) => (/huf/i.test(c) ? "HUF" : /trust/i.test(c) ? "TRUST" : /corporate|company|pvt|ltd/i.test(c) ? "CORPORATE" : "INDIVIDUAL");

let ready: Promise<void> | null = null;
export function migrateTwinDrafts(): Promise<void> {
  ready ??= ensureSchema() // table comes from src/db/schema/006_twin_drafts.sql
    .catch((e) => {
      ready = null;
      throw e;
    });
  return ready;
}

export type DraftStatus = "DRAFT" | "PENDING_APPROVAL" | "ACTIVE" | "REJECTED";
export interface Draft {
  id: string;
  investorId: string;
  name: string;
  status: DraftStatus;
  changeSetId: string | null;
  approvalRequestId: string | null;
  input: DraftInput;
  documentIds: string[];
  createdBy: string;
  createdAt: string;
}
const toDraft = (r: any): Draft => ({ id: r.id, investorId: r.investor_id, name: r.name, status: r.status, changeSetId: r.change_set_id, approvalRequestId: r.approval_request_id, input: r.input, documentIds: r.document_ids ?? [], createdBy: r.created_by, createdAt: r.created_at });

const nextNum = async (sql: string) => ((await q<{ n: number }>(sql))[0]?.n ?? 0) + 1;
const pad = (n: number, w = 3) => String(n).padStart(w, "0");

// ── ids ──────────────────────────────────────────────────────────────────────
// While a draft is being edited its record ids are only a preview (the next free numbers). They are reserved for real, under a
// lock and inside a transaction, when the draft is activated, so two drafts can never end up with the same account or permission id.
type Kind = "risk" | "goal" | "pref" | "account" | "permission";
type Starts = Record<Kind, number>;
const KINDS: Kind[] = ["risk", "goal", "pref", "account", "permission"];
const ID_SOURCE: Record<Kind, { table: string; column: string }> = {
  risk: { table: "investor_risk_profile", column: "assessment_id" },
  goal: { table: "investor_goals", column: "goal_id" },
  pref: { table: "investor_preferences", column: "preference_id" },
  account: { table: "account_master", column: "account_id" },
  permission: { table: "user_permissions", column: "permission_id" },
};
const ID_LOCK = 727_274_020;
const maxSql = (k: Kind) => `SELECT COALESCE(MAX(NULLIF(regexp_replace(${ID_SOURCE[k].column}, '\\D', '', 'g'), '')::int), 0) AS n FROM ${ID_SOURCE[k].table}`;

async function previewStarts(): Promise<Starts> {
  const out = {} as Starts;
  for (const k of KINDS) out[k] = await nextNum(maxSql(k));
  return out;
}

const idDemand = (input: DraftInput, hasRm: boolean): Record<Kind, number> => ({
  risk: input.risk ? 1 : 0, goal: input.goals?.length ?? 0, pref: input.preferences?.length ?? 0, account: input.accounts?.length ?? 0, permission: hasRm ? 1 : 0,
});

/** Reserves `demand[k]` consecutive numbers per kind. One transaction, one advisory lock: concurrent callers queue up. */
async function reserveStarts(demand: Record<Kind, number>): Promise<Starts> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [ID_LOCK]);
    const out = {} as Starts;
    for (const k of KINDS) {
      const inTable = Number((await tx.query<{ n: number }>(maxSql(k))).rows[0]?.n ?? 0);
      const counter = Number((await tx.query<{ last_value: number }>("SELECT last_value FROM app.id_counters WHERE name = $1", [k])).rows[0]?.last_value ?? 0);
      const start = Math.max(inTable, counter) + 1;
      out[k] = start;
      if (demand[k] > 0) await tx.query("INSERT INTO app.id_counters (name, last_value) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET last_value = EXCLUDED.last_value", [k, start + demand[k] - 1]);
    }
    return out;
  });
}

function validate(p: Principal, input: DraftInput): string[] {
  const out: string[] = [];
  const i = input.investor ?? ({} as DraftInput["investor"]);
  if (!i.investor_name?.trim()) out.push("The investor's name is required.");
  if (i.pan && !PAN.test(i.pan.toUpperCase())) out.push("PAN must look like ABCDE1234F.");
  if (i.date_of_birth_or_incorporation && !ISO.test(i.date_of_birth_or_incorporation)) out.push("Date of birth must be YYYY-MM-DD.");
  if (i.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(i.email)) out.push("The email address is not valid.");
  if (input.risk) {
    const m = input.risk.max_equity_allocation_pct;
    if (m != null && (m < 0 || m > 100)) out.push("Maximum equity must be between 0 and 100.");
    if (!input.risk.risk_category) out.push("The risk category is required when a risk assessment is given.");
  }
  for (const g of input.goals ?? []) {
    if (!g.goal_name?.trim()) out.push("Every goal needs a name.");
    if (g.target_date && !ISO.test(g.target_date)) out.push(`Goal "${g.goal_name}": the target date must be YYYY-MM-DD.`);
    if (g.target_amount_inr != null && (!Number.isFinite(Number(g.target_amount_inr)) || Number(g.target_amount_inr) < 0)) out.push(`Goal "${g.goal_name}": the target amount must be a positive number.`);
    else if (g.target_amount_inr != null && Number(g.target_amount_inr) > 1_000_000_000_000) out.push(`Goal "${g.goal_name}": a target of more than ₹1,00,000 crore looks like a typo. Please check the amount.`);
  }
  for (const a of input.accounts ?? []) if (!a.portfolio_id || !a.account_name) out.push("Every account needs a name and a strategy.");
  void p;
  return out;
}

/** `actor` is whoever prepared the draft (not necessarily who activates it); `starts` are the record ids to use (reserved at activation). */
async function buildChanges(actor: { userId: string; role: string }, investorId: string, draftId: string, input: DraftInput, starts?: Starts): Promise<ChangeInput[]> {
  const ids = starts ?? (await previewStarts());
  const i = input.investor;
  const classification = i.investor_classification ?? "Individual - HNI";
  const rm = i.rm_user_id ?? (actor.role === "ROLE_RM" ? actor.userId : undefined);
  if (rm) {
    const [u] = await q<any>("SELECT 1 FROM users WHERE user_id = $1 AND role_id = 'ROLE_RM' AND status = 'ACTIVE'", [rm]);
    if (!u) throw new Invalid([`${rm} is not an active relationship manager.`]);
  }
  const today = config.today;
  const out: ChangeInput[] = [
    {
      op: "INSERT",
      table: "investor_master",
      key: { investor_id: investorId },
      row: {
        investor_id: investorId, investor_name: i.investor_name.trim(), investor_type: i.investor_type ?? TYPE_OF(classification), residential_status: i.residential_status ?? "RESIDENT", country_of_residence: "IN",
        investor_classification: classification, pan: i.pan ? i.pan.toUpperCase() : null, kyc_status: "PENDING", kyc_verified_date: null, date_of_birth_or_incorporation: i.date_of_birth_or_incorporation ?? null,
        email: i.email ?? null, mobile: i.mobile ?? null, address_city: i.address_city ?? null, address_state: i.address_state ?? null, address_pincode: i.address_pincode ?? null,
        correspondence_city_india: i.address_city ?? null, tax_status: i.tax_status ?? "Resident Individual", rm_user_id: rm ?? null, onboarding_date: today, status: "ACTIVE", source_id: "SRC_UPLOAD", source_record_id: `TWIN-${draftId}`,
      },
    },
  ];
  let ra = ids.risk;
  if (input.risk) {
    const r = input.risk;
    const id = `RA${pad(ra++)}`;
    const date = r.assessment_date ?? today;
    const valid = new Date(`${date}T00:00:00Z`);
    valid.setUTCFullYear(valid.getUTCFullYear() + 2);
    out.push({
      op: "INSERT", table: "investor_risk_profile", key: { assessment_id: id },
      row: { assessment_id: id, investor_id: investorId, assessment_date: date, questionnaire_score: r.questionnaire_score ?? null, risk_tolerance: r.risk_tolerance ?? r.risk_category, risk_capacity: r.risk_capacity ?? r.risk_category, risk_category: r.risk_category, max_equity_allocation_pct: r.max_equity_allocation_pct ?? null, valid_until: valid.toISOString().slice(0, 10), is_current: "Y", assessed_by_user_id: actor.userId, source_id: "SRC_UPLOAD" },
    });
  }
  let gl = ids.goal;
  for (const g of input.goals ?? []) {
    const id = `GL${pad(gl++)}`;
    out.push({ op: "INSERT", table: "investor_goals", key: { goal_id: id }, row: { goal_id: id, investor_id: investorId, goal_type: g.goal_type ?? "OTHER", goal_name: g.goal_name, target_amount_inr: g.target_amount_inr ?? null, target_date: g.target_date ?? null, priority: g.priority ?? 1, status: "ACTIVE", created_date: today, source_id: "SRC_UPLOAD" } });
  }
  let pr = ids.pref;
  for (const x of input.preferences ?? []) {
    const id = `PR${pad(pr++)}`;
    out.push({ op: "INSERT", table: "investor_preferences", key: { preference_id: id }, row: { preference_id: id, investor_id: investorId, restriction_type: x.restriction_type, value: x.value, limit_pct: x.limit_pct ?? null, reason: x.reason ?? null, effective_date: today, source_id: "SRC_UPLOAD" } });
  }
  let ac = ids.account;
  for (const a of input.accounts ?? []) {
    const [pf] = await q<any>("SELECT 1 FROM portfolio_master WHERE portfolio_id = $1", [a.portfolio_id]);
    if (!pf) throw new Invalid([`Strategy ${a.portfolio_id} does not exist.`]);
    const id = `ACC${pad(ac++)}`;
    out.push({
      op: "INSERT", table: "account_master", key: { account_id: id },
      row: { account_id: id, investor_id: investorId, account_type: a.account_type ?? "PMS_DISCRETIONARY", account_name: a.account_name, portfolio_id: a.portfolio_id, custodian_name: a.custodian_name ?? null, custodian_client_code: a.custodian_client_code ?? null, dp_id: a.dp_id ?? null, demat_client_id: a.demat_client_id ?? null, open_date: today, status: "ACTIVE", base_currency: "INR", source_id: "SRC_UPLOAD" },
    });
  }
  if (rm) {
    const n = ids.permission;
    out.push({ op: "INSERT", table: "user_permissions", key: { permission_id: `PM${pad(n)}` }, row: { permission_id: `PM${pad(n)}`, user_id: rm, scope_type: "INVESTOR", scope_id: investorId, access_level: "READ_WRITE", pii_visible: "Y", granted_by: actor.userId, granted_at: new Date().toISOString() } });
  }
  return out;
}

async function duplicateOf(i: DraftInput["investor"], exceptInvestorId?: string) {
  if (!i.pan) return null;
  const [d] = await q<any>("SELECT investor_id, investor_name FROM investor_master WHERE pan = $1 AND investor_id <> COALESCE($2, '')", [i.pan.toUpperCase(), exceptInvestorId ?? null]);
  return d ?? null;
}

export function requireCreator(p: Principal) {
  if (!can(p, "UPLOAD_DATA") && !can(p, "ACTIVATE_TWIN")) throw new AccessDenied(`The ${p.roleName} role cannot create a Financial Twin.`);
}

export async function createDraft(p: Principal, input: DraftInput): Promise<Draft> {
  await migrateTwinDrafts();
  requireCreator(p);
  const problems = validate(p, input);
  if (problems.length) throw new Invalid(problems);
  // an RM who creates a Twin covers it unless they name someone else: record that on the draft so the review shows it
  if (!input.investor.rm_user_id && p.role === "ROLE_RM") input.investor.rm_user_id = p.userId;
  const dup = await duplicateOf(input.investor);
  if (dup) throw new DuplicateInvestor(dup, "That PAN belongs to an existing investor.");
  const draftNo = await nextNum("SELECT COALESCE(MAX(NULLIF(regexp_replace(id, '\\D', '', 'g'), '')::int), 0) AS n FROM app.twin_drafts");
  const id = `TW${pad(draftNo)}`;
  // an investor id is reserved by the draft: after existing ids, and after other drafts that have not activated yet
  const investorNo = await nextNum(`SELECT GREATEST(COALESCE((SELECT MAX(NULLIF(regexp_replace(investor_id, '\\D', '', 'g'), '')::int) FROM investor_master), 0),
                                                     COALESCE((SELECT MAX(NULLIF(regexp_replace(investor_id, '\\D', '', 'g'), '')::int) FROM app.twin_drafts), 0)) AS n`);
  const investorId = `INV${pad(investorNo)}`;
  const changes = await buildChanges(p, investorId, id, input);
  const { changeSetId } = await proposeChange(p, { title: `Create Financial Twin: ${input.investor.investor_name.trim()}`, sourceType: "TWIN_CREATE", sourceRef: id, changes });
  const now = new Date().toISOString();
  await q("INSERT INTO app.twin_drafts (id, investor_id, name, status, change_set_id, input, created_by, created_at, updated_at) VALUES ($1,$2,$3,'DRAFT',$4,$5::jsonb,$6,$7,$7)", [id, investorId, input.investor.investor_name.trim(), changeSetId, JSON.stringify(input), p.userId, now]);
  return (await getDraft(p, id))!;
}

export async function getDraft(p: Principal, id: string): Promise<Draft | null> {
  await migrateTwinDrafts();
  const [r] = await q<any>("SELECT * FROM app.twin_drafts WHERE id = $1", [id]);
  if (!r) return null;
  const d = toDraft(r);
  if (d.createdBy !== p.userId && !can(p, "APPROVE_REQUESTS") && !can(p, "ACTIVATE_TWIN") && !can(p, "APPROVE_DOCUMENT_EXTRACTION")) throw new AccessDenied(`${p.name} (${p.roleName}) cannot open draft ${id}.`);
  return d;
}

export async function listDrafts(p: Principal): Promise<Draft[]> {
  await migrateTwinDrafts();
  const rows = await q<any>("SELECT * FROM app.twin_drafts ORDER BY id DESC");
  return rows.map(toDraft).filter((d) => d.createdBy === p.userId || can(p, "APPROVE_REQUESTS") || can(p, "ACTIVATE_TWIN"));
}

/** Replaces the draft's fields. The old change set is superseded; the investor id stays. */
export async function updateDraft(p: Principal, id: string, input: DraftInput): Promise<Draft> {
  const d = await getDraft(p, id);
  if (!d) throw new Error(`No draft ${id}.`);
  if (d.createdBy !== p.userId) throw new AccessDenied("Only the creator of a draft can edit it.");
  if (d.status !== "DRAFT") throw new Invalid([`A draft that is ${d.status.toLowerCase().replace(/_/g, " ")} cannot be edited.`]);
  const problems = validate(p, input);
  if (problems.length) throw new Invalid(problems);
  if (!input.investor.rm_user_id && d.input.investor.rm_user_id) input.investor.rm_user_id = d.input.investor.rm_user_id;
  const dup = await duplicateOf(input.investor);
  if (dup) throw new DuplicateInvestor(dup, "That PAN belongs to an existing investor.");
  const changes = await buildChanges(p, d.investorId, id, input);
  if (d.changeSetId) await supersedeChangeSet(d.changeSetId);
  const { changeSetId } = await proposeChange(p, { title: `Create Financial Twin: ${input.investor.investor_name.trim()}`, sourceType: "TWIN_CREATE", sourceRef: id, changes });
  await q("UPDATE app.twin_drafts SET input = $2::jsonb, name = $3, change_set_id = $4, updated_at = $5 WHERE id = $1", [id, JSON.stringify(input), input.investor.investor_name.trim(), changeSetId, new Date().toISOString()]);
  return (await getDraft(p, id))!;
}

export async function attachDocuments(p: Principal, id: string, documentIds: string[]): Promise<Draft> {
  const d = await getDraft(p, id);
  if (!d) throw new Error(`No draft ${id}.`);
  if (d.createdBy !== p.userId) throw new AccessDenied("Only the creator of a draft can attach documents.");
  if (d.status !== "DRAFT") throw new Invalid([`A draft that is ${d.status.toLowerCase().replace(/_/g, " ")} cannot take more documents.`]);
  for (const docId of documentIds) {
    const doc = await getDocument(docId.toUpperCase());
    if (!doc) throw new Invalid([`No document ${docId}.`]);
    if (!(await canSeeDocument(p, doc))) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to open ${doc.id}.`);
  }
  const all = [...new Set([...d.documentIds, ...documentIds.map((x) => x.toUpperCase())])];
  await q("UPDATE app.twin_drafts SET document_ids = $2::jsonb, updated_at = $3 WHERE id = $1", [id, JSON.stringify(all), new Date().toISOString()]);
  return (await getDraft(p, id))!;
}

// ── review ───────────────────────────────────────────────────────────────────

export interface ChecklistItem {
  key: "profile" | "kyc" | "risk" | "goals" | "accounts" | "holdings";
  label: string;
  status: "DONE" | "MISSING" | "WARNING";
  detail: string;
  blocking: boolean;
}
export interface Discrepancy {
  field: string;
  draftValue: string | number | null;
  documentValue: string | number | null;
  documentId: string;
  fileName: string;
  kind: "MISMATCH" | "NEW";
}
export interface Review {
  draftId: string;
  investorId: string;
  name: string;
  status: DraftStatus;
  checklist: ChecklistItem[];
  discrepancies: Discrepancy[];
  warnings: string[];
  relationships: { rm: { id: string; name: string } | null; accounts: { id: string; name: string; strategy: string }[]; possibleLinks: { investorId: string; name: string; why: string }[] };
  documents: { id: string; fileName: string; docType: string; status: string }[];
  blockers: string[];
  readyToActivate: boolean;
}

const norm = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

export async function reviewDraft(p: Principal, id: string): Promise<Review> {
  const d = await getDraft(p, id);
  if (!d) throw new Error(`No draft ${id}.`);
  const i = d.input.investor;
  const checklist: ChecklistItem[] = [];
  const warnings: string[] = [];
  const discrepancies: Discrepancy[] = [];

  // documents attached to the draft, compared with what was entered
  const docs: Review["documents"] = [];
  let holdingsLines = 0;
  let kycDoc: { status?: string; verified?: string; samePerson: boolean } | null = null;
  for (const docId of d.documentIds) {
    const doc = await getDocument(docId);
    if (!doc?.extraction) continue;
    docs.push({ id: doc.id, fileName: doc.fileName, docType: doc.docType, status: doc.status });
    const ex = doc.extraction;
    const diff = (field: string, mine: unknown, theirs: unknown, same: boolean) => {
      if (theirs == null || theirs === "") return;
      if (mine == null || mine === "") discrepancies.push({ field, draftValue: null, documentValue: theirs as any, documentId: doc.id, fileName: doc.fileName, kind: "NEW" });
      else if (!same) discrepancies.push({ field, draftValue: mine as any, documentValue: theirs as any, documentId: doc.id, fileName: doc.fileName, kind: "MISMATCH" });
    };
    if (doc.docType === "KYC_FORM") {
      const f = ex.fields;
      // a form only counts when its PAN is the draft's PAN: a form for someone else is not this investor's KYC
      kycDoc = { status: String(f.kyc_status ?? ""), verified: String(f.kyc_verified_date ?? ""), samePerson: !!i.pan && norm(i.pan) === norm(f.pan) };
      diff("pan", i.pan?.toUpperCase(), f.pan, norm(i.pan) === norm(f.pan));
      diff("date_of_birth", i.date_of_birth_or_incorporation, f.date_of_birth, i.date_of_birth_or_incorporation === f.date_of_birth);
      diff("mobile", i.mobile, f.mobile, digits(i.mobile) === digits(f.mobile));
      diff("investor_name", i.investor_name, ex.identifiers.name, norm(i.investor_name) === norm(ex.identifiers.name));
    } else if (doc.docType === "CAS_STATEMENT" || doc.docType === "CUSTODIAN_STATEMENT") {
      diff("pan", i.pan?.toUpperCase(), ex.identifiers.pan, norm(i.pan) === norm(ex.identifiers.pan));
      diff("investor_name", i.investor_name, ex.identifiers.name, norm(i.investor_name) === norm(ex.identifiers.name));
      holdingsLines += ex.accounts.reduce((n, a) => n + a.holdings.length, 0);
      if (ex.injection?.flagged) warnings.push(`${doc.fileName} contains text addressed to an AI. It was ignored; refer it to Compliance.`);
    }
    if (ex.injection?.flagged && doc.docType === "KYC_FORM") warnings.push(`${doc.fileName} contains text addressed to an AI. It was ignored; refer it to Compliance.`);
  }

  const dup = await duplicateOf(i, d.investorId);
  if (dup) warnings.push(`The PAN matches ${dup.investor_name} (${dup.investor_id}), who is already in the Twin: a probable duplicate.`);

  const missingProfile = [!i.pan && "PAN", !i.date_of_birth_or_incorporation && "date of birth", !i.mobile && "mobile", !i.email && "email"].filter(Boolean) as string[];
  checklist.push({ key: "profile", label: "Investor profile", status: missingProfile.length ? "WARNING" : "DONE", detail: missingProfile.length ? `Missing ${missingProfile.join(", ")}.` : "Name, PAN, date of birth and contact are present.", blocking: false });
  checklist.push({
    key: "kyc", label: "KYC",
    status: kycDoc?.samePerson && kycDoc.status === "VERIFIED" ? "DONE" : kycDoc ? "WARNING" : "MISSING",
    detail: kycDoc
      ? kycDoc.samePerson
        ? `A KYC form for this PAN is attached (status on the form: ${kycDoc.status}${kycDoc.verified ? `, verified ${kycDoc.verified}` : ""}). The Twin starts as PENDING until Compliance accepts it.`
        : "A KYC form is attached, but its PAN is not this investor's, so it does not count. The Twin starts with KYC PENDING."
      : "No KYC form is attached. The Twin starts with KYC PENDING.",
    blocking: false,
  });
  checklist.push({ key: "risk", label: "Risk assessment", status: d.input.risk ? "DONE" : "MISSING", detail: d.input.risk ? `${d.input.risk.risk_category}${d.input.risk.max_equity_allocation_pct != null ? `, maximum equity ${d.input.risk.max_equity_allocation_pct}%` : ""}.` : "No risk assessment: risk-fit questions cannot be answered.", blocking: false });
  const goals = d.input.goals ?? [];
  const undated = goals.filter((g) => !g.target_date);
  checklist.push({ key: "goals", label: "Goals", status: !goals.length ? "MISSING" : undated.length ? "WARNING" : "DONE", detail: !goals.length ? "No goals recorded." : undated.length ? `${undated.length} goal(s) have no target date, so progress cannot be judged.` : `${goals.length} goal(s) with dates.`, blocking: false });
  const accounts = d.input.accounts ?? [];
  checklist.push({ key: "accounts", label: "Accounts", status: accounts.length ? "DONE" : "MISSING", detail: accounts.length ? `${accounts.length} PMS account(s) will be created.` : "No account is linked yet; the Twin will have a profile but no portfolio.", blocking: false });
  checklist.push({ key: "holdings", label: "Holdings", status: holdingsLines ? "WARNING" : "MISSING", detail: holdingsLines ? `${holdingsLines} holding line(s) are on the attached statement. Positions come from the PMS and custodian feeds, not from a statement, so they appear after the first sync.` : "Positions arrive from the PMS and custodian feeds after the account is linked.", blocking: false });

  const blockers: string[] = [];
  if (!i.investor_name?.trim()) blockers.push("The investor's name is required.");
  if (dup) blockers.push(`Duplicate: ${dup.investor_name} (${dup.investor_id}) has the same PAN. Use the existing Twin.`);
  if (d.status !== "DRAFT") blockers.push(`The draft is already ${d.status.toLowerCase().replace(/_/g, " ")}.`);

  // relationship preview: who covers the investor, which strategies, and people who may be related
  const [rm] = i.rm_user_id || d.input.investor.rm_user_id ? await q<any>("SELECT user_id, full_name FROM users WHERE user_id = $1", [i.rm_user_id]) : [];
  const accountRows = [];
  for (const a of accounts) {
    const [pf] = await q<any>("SELECT portfolio_name FROM portfolio_master WHERE portfolio_id = $1", [a.portfolio_id]);
    accountRows.push({ id: "(assigned on activation)", name: a.account_name, strategy: pf?.portfolio_name ?? a.portfolio_id });
  }
  const surname = norm(i.investor_name).split(" ").filter((w) => w.length > 2).pop();
  const possible = surname
    ? await q<any>("SELECT investor_id, investor_name, address_city FROM investor_master WHERE lower(investor_name) LIKE $1 AND investor_id <> $2 LIMIT 5", [`%${surname}%`, d.investorId])
    : [];
  const possibleLinks = possible.map((x: any) => ({ investorId: x.investor_id, name: x.investor_name, why: norm(x.address_city) && norm(x.address_city) === norm(i.address_city) ? "same surname and city" : "same surname" }));

  return {
    draftId: d.id, investorId: d.investorId, name: d.name, status: d.status, checklist, discrepancies, warnings,
    relationships: { rm: rm ? { id: rm.user_id, name: rm.full_name } : null, accounts: accountRows, possibleLinks },
    documents: docs, blockers, readyToActivate: blockers.length === 0,
  };
}

// ── activation ───────────────────────────────────────────────────────────────

export async function activateDraft(p: Principal, id: string): Promise<{ draft: Draft; approvalRequestId: string; approverRoles: string[] }> {
  const d = await getDraft(p, id);
  if (!d) throw new Error(`No draft ${id}.`);
  const review = await reviewDraft(p, id);
  if (d.status !== "DRAFT") throw new Invalid([`A draft that is ${d.status.toLowerCase().replace(/_/g, " ")} cannot be activated.`]);
  if (!review.readyToActivate) throw new Invalid(review.blockers);
  if (!d.changeSetId) throw new Error("The draft has no change set.");

  // Claim the draft atomically: only one caller can move it out of DRAFT, so two activations can never both go ahead.
  const claimed = await q("UPDATE app.twin_drafts SET status = 'PENDING_APPROVAL', updated_at = $2 WHERE id = $1 AND status = 'DRAFT' RETURNING id", [id, new Date().toISOString()]);
  if (!claimed.length) {
    const now = await getDraft(p, id);
    throw new Invalid([`The draft is already ${(now?.status ?? "not a draft").toLowerCase().replace(/_/g, " ")}.`]);
  }

  let approvalRequestId: string | null = null;
  try {
    // Record ids (accounts, permissions, goals, ...) are reserved now, under a lock, and the change set is rebuilt with them.
    // Whoever prepared the draft stays the author of the rows; the activator only asks for the approval.
    const author = { userId: d.createdBy ?? p.userId, role: (await q<any>("SELECT role_id FROM users WHERE user_id = $1", [d.createdBy]))[0]?.role_id ?? p.role };
    const hasRm = !!(d.input.investor.rm_user_id || (author.role === "ROLE_RM" && author.userId));
    const starts = await reserveStarts(idDemand(d.input, hasRm));
    const changes = await buildChanges(author, d.investorId, id, d.input, starts);
    await supersedeChangeSet(d.changeSetId);
    const { changeSetId } = await proposeChange(p, { title: `Create Financial Twin: ${d.name}`, sourceType: "TWIN_CREATE", sourceRef: id, changes });
    approvalRequestId = await requestApproval(p, {
      actionType: "TWIN_ACTIVATION",
      subjectType: "INVESTOR",
      subjectId: d.investorId,
      payload: { draftId: d.id, investorName: d.name, documentIds: d.documentIds, discrepancies: review.discrepancies.length },
      changeSetId,
    });
    await attachApproval(changeSetId, approvalRequestId);
    await q("UPDATE app.twin_drafts SET change_set_id = $2, approval_request_id = $3, updated_at = $4 WHERE id = $1", [id, changeSetId, approvalRequestId, new Date().toISOString()]);
  } catch (e) {
    // nothing was asked of an approver: hand the draft back so it can be fixed and activated again
    if (!approvalRequestId) await q("UPDATE app.twin_drafts SET status = 'DRAFT', updated_at = $2 WHERE id = $1 AND status = 'PENDING_APPROVAL'", [id, new Date().toISOString()]);
    throw e;
  }
  await recordAudit(p, { action: "REQUEST_TWIN_ACTIVATION", entityType: "INVESTOR", entityId: d.investorId, outcome: "ALLOWED", reason: d.name });
  const ap = (await getApproval(approvalRequestId))!;
  return { draft: (await getDraft(p, id))!, approvalRequestId, approverRoles: ap.approverRoles };
}

// the decision moves the draft on; the default handler has already applied the change set on approval
onApprovalResolved(async (req, outcome) => {
  if (req.actionType !== "TWIN_ACTIVATION") return;
  const draftId = req.payload?.draftId as string | undefined;
  if (!draftId) return;
  await migrateTwinDrafts();
  await q("UPDATE app.twin_drafts SET status = $2, updated_at = $3 WHERE id = $1", [draftId, outcome === "APPROVED" ? "ACTIVE" : "REJECTED", new Date().toISOString()]);
});
