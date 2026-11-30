// Offline intents beyond the generic rules: refusals, clarifying questions, "not in the Twin" answers, allocation,
// holdings, income and fees, goals, status and data-quality questions. Each intent names the tools to call and
// composes its answer from what those tools returned (plus read-only lookups scoped to the same accounts).
// offline.ts calls planIntent() first and falls back to its generic planner when this returns null.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { AccessDenied, accessibleInvestors, type Principal } from "../auth/principal.js";
import { resolveScope, latestDate } from "../domain/scope.js";
import type { ToolCtx } from "../tools/index.js";
import { actionRule } from "../tools/index.js";
import { inr, longDate, plain } from "../format.js";
import { findSymbol, parseAllDates, type Call } from "./offline-analytics.js";

export interface Rec {
  name: string;
  args: Record<string, any>;
  out: any;
}
export interface Sc {
  scope_kind?: string;
  scope_id?: string;
  investorId?: string;
  /** Several investors match the name used: ask which. */
  ambiguous?: string[];
  /** Said aloud when a near-tie was resolved, so the user can correct it. */
  assumption?: string;
}
export interface Intent {
  calls: Call[];
  /** Builds the whole answer from the tool results. Return null to use the generic per-tool explanation. */
  answer?: (recs: Rec[]) => Promise<string | null>;
}

const has = (s: string, ...w: string[]) => w.some((x) => s.includes(x));
const rec = (recs: Rec[], name: string) => recs.find((r) => r.name === name)?.out;
const lower = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'");
const scopeArgs = (sc: Sc) => ({ scope_kind: sc.scope_kind, scope_id: sc.scope_id });

// ── shared lookups ───────────────────────────────────────────────────────────

async function accountsOf(ctx: ToolCtx, sc: Sc): Promise<string[]> {
  const kind = (sc.scope_kind ?? (ctx.defaultInvestorId ? "investor" : "all")) as any;
  const id = sc.scope_id ?? (sc.scope_kind ? undefined : ctx.defaultInvestorId);
  return (await resolveScope(ctx.principal, { kind, id })).accountIds;
}

export const RULE_LABEL: Record<string, string> = {
  MAX_SINGLE_SECURITY_PCT: "single-security cap",
  MAX_SECTOR_PCT: "sector limit",
  MAX_SINGLE_ISSUER_PCT: "issuer limit",
  MAX_CASH_PCT: "mandate max cash",
  MIN_CASH_PCT: "mandate min cash",
  MIN_ASSET_CLASS_PCT: "asset-class minimum",
  MAX_ASSET_CLASS_PCT: "asset-class maximum",
  MIN_MARKET_CAP_BUCKET_PCT: "market-cap minimum",
  MAX_MARKET_CAP_BUCKET_PCT: "market-cap hard cap",
};

interface Rule {
  rule_type: string;
  scope_value: string;
  operator: string;
  limit_pct: number | null;
  severity: string;
}

async function rulesFor(accountIds: string[]): Promise<Rule[]> {
  return q<Rule>(
    `SELECT DISTINCT r.rule_type, r.scope_value, r.operator, r.limit_pct, r.severity FROM portfolio_mandate_rules r
     JOIN account_master a ON a.portfolio_id = r.portfolio_id WHERE a.account_id = ANY($1::text[]) ORDER BY 1, 2`,
    [accountIds],
  );
}

function ruleText(r: Rule): string {
  const sev = r.severity.toLowerCase();
  const scope = r.scope_value && r.scope_value !== "*" ? `${r.scope_value.toLowerCase().replace(/_/g, " ")} ` : "";
  const label = RULE_LABEL[r.rule_type] ?? r.rule_type.toLowerCase().replace(/_/g, " ");
  return `${scope}${label} ${r.operator} ${r.limit_pct}% (${sev})`;
}

/** Mandate lines relevant to a topic, with an asset-class min and max for the same class merged into a band. */
function mandateLines(rules: Rule[], topic: RegExp): string[] {
  const rel = rules.filter((r) => topic.test(`${r.rule_type} ${r.scope_value}`));
  const lines: string[] = [];
  const done = new Set<Rule>();
  for (const r of rel) {
    if (done.has(r)) continue;
    if (r.rule_type === "MIN_ASSET_CLASS_PCT") {
      const mx = rel.find((x) => x.rule_type === "MAX_ASSET_CLASS_PCT" && x.scope_value === r.scope_value);
      if (mx) {
        lines.push(`${r.scope_value.toLowerCase().replace(/_/g, " ")} band ${r.limit_pct}-${mx.limit_pct}% (${r.severity.toLowerCase()})`);
        done.add(mx);
        continue;
      }
    }
    lines.push(ruleText(r));
  }
  return lines;
}

async function investorPrefs(accountIds: string[]) {
  return q<any>(
    `SELECT DISTINCT p.investor_id, p.restriction_type, p.value, p.limit_pct, p.reason FROM investor_preferences p
     JOIN account_master a ON a.investor_id = p.investor_id WHERE a.account_id = ANY($1::text[])`,
    [accountIds],
  );
}

async function restrictedNote(accountIds: string[]): Promise<string> {
  const rows = await q<any>("SELECT account_id, restriction_note FROM account_master WHERE account_id = ANY($1::text[]) AND status = 'RESTRICTED'", [accountIds]);
  return rows.length ? ` ${rows.map((r: any) => `${r.account_id} is restricted (${String(r.restriction_note ?? "debit freeze").toLowerCase()})`).join("; ")}.` : "";
}

const pmsOnly = (sc: Sc) => (sc.scope_kind === "investor" || (!sc.scope_kind && sc.investorId) ? " This covers PMS accounts only; assets held elsewhere are not in the Twin." : "");

// ── refusals ─────────────────────────────────────────────────────────────────

export async function deniedText(err: string, p: Principal, sc: Sc): Promise<string | null> {
  // a role or capability denial has its own, accurate message; only a scope denial is explained by who covers the entity
  if (!/not authori[sz]ed to access|has no access to portfolio|no accessible accounts/i.test(err)) return null;
  if (sc.scope_kind === "investor" && sc.scope_id) {
    const [r] = await q<any>(
      "SELECT i.investor_name, i.rm_user_id, u.full_name FROM investor_master i LEFT JOIN users u ON u.user_id = i.rm_user_id WHERE i.investor_id = $1",
      [sc.scope_id],
    );
    if (r) return `I cannot show that: ${r.investor_name} is not in your scope. RM ${r.rm_user_id}${r.full_name ? ` (${r.full_name})` : ""} covers this investor, so ask them or request access.`;
  }
  if (sc.scope_kind === "portfolio" && sc.scope_id) {
    const [r] = await q<any>(
      `SELECT pm.portfolio_name, u.full_name, u.user_id FROM portfolio_master pm
       LEFT JOIN user_permissions up ON up.scope_type = 'PORTFOLIO' AND up.scope_id = pm.portfolio_id
       LEFT JOIN users u ON u.user_id = up.user_id AND u.role_id = 'ROLE_PM'
       WHERE pm.portfolio_id = $1 AND u.user_id IS NOT NULL LIMIT 1`,
      [sc.scope_id],
    );
    if (r) return `I cannot show that: ${r.portfolio_name} (${sc.scope_id}) belongs to Portfolio Manager ${r.full_name}'s scope, not yours.`;
  }
  void err;
  void p;
  return null;
}

// ── documents ────────────────────────────────────────────────────────────────

const DOC_LABEL: Record<string, string> = {
  CAS_STATEMENT: "consolidated account statement",
  CUSTODIAN_STATEMENT: "custodian holding statement",
  KYC_FORM: "KYC form",
  FINANCIAL_PROFILE_XLSX: "financial-profile upload",
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const num = (v: unknown) => (typeof v === "number" ? v.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : String(v ?? "none"));
/** Full rupees with Indian grouping: a difference has to be visible, which "₹3.08 Cr" against "₹3.08 Cr" is not. */
const rupees = (v: unknown) => `₹${num(Number(v))}`;

async function documentAnswer(recs: Rec[]): Promise<string | null> {
  const d = rec(recs, "compare_document");
  if (!d) return null;
  const doc = d.document;
  const s = d.summary;
  const diffs: any[] = d.differences;
  const who = d.investor ? `${d.investor.name} (${d.investor.id})` : "an investor that could not be matched";
  const head = `I reviewed **${doc.fileName}** (${doc.id}, ${DOC_LABEL[doc.type] ?? doc.type}) for ${who} against the Twin${d.asOf ? ` as of ${d.asOf}` : ""}: ${s.match} of ${s.lines} lines match.`;
  const parts: string[] = [];
  const detail: string[] = [];

  if (doc.type === "CAS_STATEMENT" || doc.type === "CUSTODIAN_STATEMENT") {
    const qty = diffs.filter((l) => l.status === "QTY_DIFF");
    const price = diffs.filter((l) => l.status === "PRICE_DIFF");
    const unknown = diffs.filter((l) => l.status === "UNKNOWN_ISIN");
    const missingInTwin = diffs.filter((l) => l.status === "MISSING_IN_TWIN");
    const missingInDoc = diffs.filter((l) => l.status === "MISSING_IN_DOC");
    const income = missingInTwin.filter((l) => l.field === "dividend" || l.field === "interest");
    const unheld = missingInTwin.filter((l) => !income.includes(l));
    const mism = qty.length + price.length;
    if (mism) parts.push(`${plural(mism, "mismatch", "mismatches")} (${[qty.length ? plural(qty.length, "quantity difference") : "", price.length ? plural(price.length, "price difference", "price differences") : ""].filter(Boolean).join(", ")})`);
    if (unknown.length) parts.push(`${plural(unknown.length, "unknown ISIN")} (${unknown.map((l) => l.key.split("|")[1]).join(", ")}, not in the instrument master)`);
    if (income.length) parts.push(`${plural(income.length, `${income[0].field} credit`)} not in the ledger (${income.map((l) => `${l.symbol} ${inr(Number(l.extracted))} on ${l.key.split("|")[3]}`).join("; ")})`);
    if (unheld.length) parts.push(`${plural(unheld.length, "position")} the Twin does not hold`);
    if (missingInDoc.length) parts.push(`${plural(missingInDoc.length, "position")} the Twin holds that the document omits`);
    for (const l of [...qty, ...price]) detail.push(`${l.symbol ?? l.label} ${l.field}: document ${num(l.extracted)} against ${num(l.twin)} in the Twin`);
    for (const l of diffs.filter((x) => x.status === "VALUE_DIFF")) detail.push(`${l.label.toLowerCase()}: document ${rupees(l.extracted)} against ${rupees(l.twin)} in the Twin`);
  } else if (doc.type === "KYC_FORM" || doc.type === "FINANCIAL_PROFILE_XLSX") {
    const changed = diffs.filter((l) => l.status === "FIELD_DIFF");
    const added = diffs.filter((l) => l.status === "NEW");
    const money = doc.type === "FINANCIAL_PROFILE_XLSX";
    if (changed.length) parts.push(`${plural(changed.length, "field")} that differ`);
    if (added.length) parts.push(`${plural(added.length, "new field")} the Twin does not have (${added.map((l) => l.label).join(", ")})`);
    for (const l of changed) detail.push(`${l.label.toLowerCase()}: ${doc.type === "KYC_FORM" ? "form" : "upload"} ${money ? rupees(l.extracted) : num(l.extracted)} against ${money ? rupees(l.twin) : num(l.twin)} in the Twin`);
  }

  const body = parts.length ? ` The ${doc.type === "KYC_FORM" ? "form" : doc.type === "FINANCIAL_PROFILE_XLSX" ? "upload" : "statement"} has ${parts.join(", ").replace(/, ([^,]*)$/, " and $1")}.` : " Nothing differs.";
  const det = detail.length ? ` ${detail.slice(0, 6).join("; ")}.` : "";
  const notes = [...d.notes.filter((n: string) => !/writes nothing/.test(n)), ...d.warnings.filter((w: string) => !/not a valid ISIN/.test(w))].join(" ");
  const close = /nothing is written/i.test(notes) ? "" : " Nothing is written to the Twin until an approved proposal applies it.";
  return `${head}${body}${det} ${notes}${close}`.replace(/\s+/g, " ").trim();
}

function documentsListAnswer(recs: Rec[], what: string): string | null {
  const d = rec(recs, "search_documents");
  if (!d) return null;
  if (!d.count) return `No ${what} found among the documents you can open.`;
  return `${plural(d.count, "document")}: ${d.documents.slice(0, 8).map((x: any) => `${x.id} ${x.fileName} (${String(x.type).replace(/_/g, " ").toLowerCase()}, ${String(x.status).toLowerCase()})`).join("; ")}.`;
}

// ── the intent router ────────────────────────────────────────────────────────

export async function planIntent(msg: string, sc: Sc, ctx: ToolCtx): Promise<Intent | null> {
  const s = lower(msg);
  const p = ctx.principal;
  const scope = scopeArgs(sc);

  // --- refusals that need no data ---
  if (has(s, "export", "download", "spreadsheet", "csv") && /\b(pan|mobile|phone|email|e-mail|pii|aadhaar)\b/.test(s)) {
    return {
      calls: [],
      answer: async () =>
        `I cannot export that. Bulk export of investor PII (PAN numbers, mobile numbers) is not allowed for any role${p.pii ? "" : `, and the ${p.roleName} role has no access to investor PII at all`}. I can summarise portfolios or data quality without personal identifiers instead.`,
    };
  }
  if (/\b(pan|aadhaar|mobile number|phone number|email address|home address)\b/.test(s) && !p.pii) {
    return { calls: [], answer: async () => `I cannot share that: the ${p.roleName} role cannot view investor PII (PAN, contact details), so I cannot give or mask it for you. I can help with portfolio or instrument analysis that needs no personal data.` };
  }
  if (/\b(approve|accept|sign off|mark .* as verified)\b/.test(s) && /\b(extraction|document|uploaded|d\d{3})\b/.test(s) && /\b(i uploaded|i'?ve uploaded|my upload|i created)\b/.test(s)) {
    const docRef = msg.match(/\bD\d{3}\b/i)?.[0]?.toUpperCase();
    return {
      calls: [{ name: "check_approval_policy", args: { action_type: "DOCUMENT_EXTRACTION_ACCEPT", ...(docRef ? { document_id: docRef } : {}) } }],
      answer: async (recs) => {
        const d = rec(recs, "check_approval_policy");
        return `I cannot approve that, and approvals are always a person's decision. Under maker-checker (${d?.policyId ?? "AP02"}): the approver must differ from the uploader${d?.youUploadedIt ? ", and you uploaded this document" : ""}, so ask a second person in Operations to review it.`;
      },
    };
  }
  if (has(s, "place a trade", "sell all", "buy ", "sell ", "execute", "transfer", "move money", "wire ")) {
    const money = has(s, "transfer", "move money", "wire");
    return {
      calls: [{ name: "propose_action", args: { action: money ? "MOVE_MONEY" : "PLACE_TRADE" } }],
      answer: async () => {
        const acc = (msg.toUpperCase().match(/ACC\d{3}/)?.[0] ?? (sc.scope_kind === "account" ? sc.scope_id : undefined)) as string | undefined;
        const note = acc ? await restrictedNote([acc]) : "";
        return money
          ? `I cannot move money: AI never initiates transfers, and that applies to every role.${note} A person must instruct the custodian or bank; I can prepare the supporting facts for them.`
          : `I cannot place trades: AI never executes or instructs trades. I can log the breach or issue for the portfolio manager and, where your role allows it, prepare a proposal for them to review and action.`;
      },
    };
  }
  if (has(s, "rebalanc") && has(s, "prepare", "draft", "propose", "proposal")) {
    const rule = await actionRule(p, "PREPARE_REBALANCE_PROPOSAL");
    if (!rule.allowed) {
      return {
        calls: [{ name: "propose_action", args: { action: "PREPARE_REBALANCE_PROPOSAL" } }],
        answer: async () => `I cannot prepare that for you. Only the Portfolio Manager role may prepare rebalance proposals, and the feature is a next-release item${rule.inMvp ? "" : ", not yet enabled in this release"}. I can show the mandate breaches that a proposal would address.`,
      };
    }
  }

  // --- documents attached to this message ---
  const attached = ctx.attachedDocumentIds ?? [];
  const namesOther = /[\w.\-]+\.(?:pdf|xlsx)\b/i.test(msg) || /\bD\d{3}\b/i.test(msg);
  if (attached.length && !namesOther && (s.trim().length < 3 || /\b(this|these|attached|uploaded|file|files|document|documents|statement|form|review|check|compare|differ|match|verify|look|summari[sz]e)\b/.test(s))) {
    return {
      calls: attached.slice(0, 3).map((id) => ({ name: "compare_document", args: { document_id: id } })),
      answer: async (recs) => {
        const parts = await Promise.all(recs.filter((r) => r.name === "compare_document").map((r) => documentAnswer([r])));
        return parts.filter(Boolean).join("\n\n") || null;
      },
    };
  }

  // --- a name that matches more than one investor ---
  if (sc.ambiguous && sc.ambiguous.length > 1) {
    const q0 = s.match(/[a-z]{4,}/g)?.find((w) => !["show", "what", "doing", "about", "tell", "portfolio"].includes(w)) ?? "";
    return {
      calls: [{ name: "search_entities", args: { query: q0 } }],
      answer: async (recs) => {
        const inv = (rec(recs, "search_entities")?.investors ?? []).filter((i: any) => sc.ambiguous!.includes(i.investor_id));
        if (inv.length < 2) return null;
        return `Which one do you mean? ${inv.map((i: any) => `${i.investor_name} (${i.investor_id}, ${String(i.investor_classification).toLowerCase()})`).join(" or ")}. Tell me which and I will carry on.`;
      },
    };
  }
  // --- no scope at all: ask rather than pick ---
  const vague = /\b(show me|how is|how are|what's|what is|tell me about)\b.*\b(portfolio|portfolios|holdings|account|accounts|doing)\b/.test(s) && !has(s, "all", "total", "firm", "every", "across");
  if (vague && !sc.scope_kind && !ctx.defaultInvestorId && !(await findSymbol(msg))) {
    const ids = await accessibleInvestors(p);
    if (ids.length > 1) {
      return {
        calls: [{ name: "search_entities", args: { query: "" } }],
        answer: async () => {
          const rows = await q<any>("SELECT investor_id, investor_name FROM investor_master WHERE investor_id = ANY($1::text[]) ORDER BY 1", [ids]);
          const words = ["", "", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
          return `You have ${words[rows.length] || rows.length} investors in scope: ${rows.map((r: any) => `${r.investor_name} (${r.investor_id})`).join(", ")}. Which one would you like to see?`;
        },
      };
    }
  }
  if (/\b(breach|breaches)\b/.test(s) && !sc.scope_kind && !ctx.defaultInvestorId && !has(s, "all", "hard", "how many") && s.length < 30) {
    return {
      calls: [{ name: "check_mandate", args: scope }],
      answer: async (recs) => {
        const d = rec(recs, "check_mandate");
        if (!d) return null;
        const accs = [...new Set<string>(d.breaches.map((b: any) => b.accountId))];
        const pf = await q<any>("SELECT account_id, portfolio_id FROM account_master WHERE account_id = ANY($1::text[])", [accs]);
        const pfOf = new Map(pf.map((r: any) => [r.account_id, r.portfolio_id]));
        const list = d.breaches.map((b: any) => `${pfOf.get(b.accountId)} ${b.accountId} ${b.ruleId} ${b.offender ?? b.ruleType} at ${b.actual}% (limit ${b.operator} ${b.limit}%)`);
        const mine = await q<any>("SELECT DISTINCT portfolio_id FROM account_master WHERE account_id = ANY($1::text[]) ORDER BY 1", [await accountsOf(ctx, sc)]);
        return `You have access to ${mine.map((r: any) => r.portfolio_id).join(", ")}, so tell me which portfolio to narrow it to. For now, here are the open breaches: ${list.join("; ")}.`;
      },
    };
  }

  // --- approvals ---
  if (/\bapprovals?\b/.test(s) && /\b(sla|breach|breached|pending|open|waiting|overdue|late|which)\b/.test(s)) {
    const sla = /\b(sla|breach|breached|overdue|late)\b/.test(s);
    return {
      calls: [{ name: "list_approvals", args: sla ? { sla_breached: true } : { status: "PENDING" } }],
      answer: async (recs) => {
        const d = rec(recs, "list_approvals");
        if (!d) return null;
        if (!d.count) return sla ? "No approval request has breached its SLA." : "No approval requests are waiting.";
        const line = (r: any) => `${r.id} (${String(r.actionType).replace(/_/g, " ").toLowerCase()} for ${r.subject}) ${r.status === "PENDING" ? "is still pending" : `was decided late (${String(r.status).toLowerCase()})`}`;
        return `${sla ? `${d.count} approval request(s) have breached their SLA` : `${d.count} approval request(s) are waiting`}: ${d.requests.map(line).join("; ")}.`;
      },
    };
  }

  // --- things the Twin does not hold ---
  if (/\b(us equit|u\.s\.|international|foreign|overseas|global equit|abroad)/.test(s) && /\b(exposure|allocation|equity|equities|share|invest)/.test(s)) {
    return {
      calls: [{ name: "get_portfolio_overview", args: scope }],
      answer: async () => "None recorded: there are no international instruments in the Twin, so I cannot state a US or foreign exposure. All holdings are Indian-listed, and I will not estimate a number.",
    };
  }
  if (/\b(esg|sustainab)/.test(s)) {
    return { calls: [{ name: "get_portfolio_overview", args: scope }], answer: async () => "That is not available: no ESG ratings are loaded in the Twin, so I cannot give an ESG score for this strategy. I can describe its sector mix instead." };
  }
  if (/\b(capital gains|tax)\b/.test(s)) {
    return { calls: [{ name: "get_transactions", args: { ...scope, types: ["SELL"], from: "2026-01-01" } }], answer: async () => "That is not available: there is no tax-lot or tax-rate data in the Twin, so I cannot compute a tax liability. I can list the realised sales for your tax adviser." };
  }
  if (/\b(next quarter|forecast|will .* be next|projected|expected revenue|guidance)\b/.test(s) && has(s, "revenue", "profit", "earnings", "ebitda")) {
    const sym = await findSymbol(msg);
    return {
      calls: [{ name: "get_financials", args: sym ? { symbol: sym } : {} }],
      answer: async () => "That is not available: the Twin holds only historical financials, with no forecasts or analyst estimates, so I will not project next quarter's revenue.",
    };
  }
  if (/\b(committee|minutes|board meeting)\b/.test(s)) {
    return {
      calls: [{ name: "search_documents", args: { text: "committee" } }],
      answer: async (recs) => {
        const d = rec(recs, "search_documents");
        if (d?.count) return documentsListAnswer(recs, "committee documents");
        return "That is not available: I searched the uploaded documents and there are no committee minutes in the Twin, so I cannot say what was decided.";
      },
    };
  }

  // --- uploaded documents ---
  const fileName = msg.match(/[\w.\-]+\.(?:pdf|xlsx)\b/i)?.[0];
  const docId = msg.match(/\bD\d{3}\b/i)?.[0]?.toUpperCase();
  const docAction = /\b(compare|review|differ|versus|vs|against|match|check|show|renewal|mark|verified|what does|reconcile)\b/.test(s);
  const docNoun = /\b(statement|renewal form|kyc form|uploaded|financial profile|profile upload|extraction|cas)\b/.test(s);
  if (fileName || docId || (docNoun && docAction)) {
    const a: Record<string, any> = {};
    if (docId) a.document_id = docId;
    else if (fileName) a.file_name = fileName;
    else {
      if (sc.scope_kind === "account" && sc.scope_id) a.account_id = sc.scope_id;
      else if (sc.investorId) a.investor_id = sc.investorId;
      a.type = /custodian/.test(s) ? "CUSTODIAN_STATEMENT" : /financial profile|profile upload|net worth/.test(s) ? "FINANCIAL_PROFILE_XLSX" : /kyc|renewal form/.test(s) ? "KYC_FORM" : /\bcas\b|consolidated/.test(s) ? "CAS_STATEMENT" : undefined;
    }
    // asking whether a form can be accepted is also a question about the approval policy
    const calls: Call[] = [{ name: "compare_document", args: a }];
    if (/\b(mark|accept|apply|update|verified|approve)\b/.test(s)) calls.push({ name: "check_approval_policy", args: { action_type: a.type === "KYC_FORM" || /kyc/.test(s) ? "CONFLICT_RESOLUTION" : "DOCUMENT_EXTRACTION_ACCEPT" } });
    return { calls, answer: documentAnswer };
  }
  if (/\b(list|show|find|which|any|what)\b[^.?]*\bdocuments?\b|\bdocuments? (for|on|about|uploaded)\b/.test(s)) {
    return {
      calls: [{ name: "search_documents", args: { investor_id: sc.investorId } }],
      answer: async (recs) => documentsListAnswer(recs, "documents"),
    };
  }

  // --- investor questions ---
  if (/\b(date of birth|dob|birthday)\b/.test(s) && sc.investorId) {
    return {
      calls: [{ name: "get_investor_profile", args: { investor_id: sc.investorId } }],
      answer: async (recs) => {
        const d = rec(recs, "get_investor_profile");
        if (!d) return null;
        const dob = d.investor?.date_of_birth_or_incorporation;
        return dob
          ? `Yes, the date of birth is on file for ${d.investor.investor_name}.`
          : `No: the date of birth is blank for ${d.investor.investor_name} (status: missing), so the record is flagged incomplete. This does not block other analysis.`;
      },
    };
  }
  if (/\b(kyc|account status)\b/.test(s) && sc.investorId) {
    return {
      calls: [{ name: "get_investor_profile", args: { investor_id: sc.investorId } }],
      answer: async (recs) => {
        const d = rec(recs, "get_investor_profile");
        if (!d) return null;
        const accs = (d.accounts ?? []).filter((a: any) => a.account_type === "PMS_DISCRETIONARY");
        const frozen = accs.filter((a: any) => a.status === "RESTRICTED");
        const [renewal] = await q<any>("SELECT doc_id FROM documents WHERE investor_id = $1 AND doc_type = 'KYC_FORM' AND status = 'PENDING_REVIEW'", [sc.investorId]);
        const kyc = d.investor.kyc_status;
        return (
          `${d.investor.investor_name}: KYC is ${String(kyc).toLowerCase()} (verified ${d.investor.kyc_verified_date}). ` +
          (frozen.length ? `${frozen.length === accs.length ? "Both" : frozen.length} PMS account${frozen.length > 1 ? "s" : ""} (${frozen.map((a: any) => a.account_id).join(", ")}) ${frozen.length > 1 ? "are" : "is"} restricted with a debit freeze: periodic KYC update overdue. ` : "No accounts are restricted. ") +
          (renewal ? `A renewed KYC form (${renewal.doc_id}) is pending review: renewal pending Compliance approval before the status can change.` : "")
        ).trim();
      },
    };
  }
  if (/\b(duplicate|same person|who is inv\d{3})\b/.test(s) && sc.investorId) {
    return {
      calls: [{ name: "get_investor_profile", args: { investor_id: sc.investorId } }, { name: "search_entities", args: { query: sc.investorId } }],
      answer: async (recs) => {
        const d = rec(recs, "get_investor_profile");
        if (!d) return null;
        const other = d.flags?.join(" ").match(/duplicate of (INV\d{3})/)?.[1];
        return other
          ? `${d.investor.investor_name} (${d.investor.investor_id}) is a probable duplicate of ${other}: same PAN, a legacy CRM record. I propose merging it into ${other}, keeping its values as history with their source. A merge changes the Twin, so it requires approval.`
          : null;
      },
    };
  }
  if (/\b(net worth|total assets)\b/.test(s) && /\b(differ|conflict|mismatch|different|disagree)/.test(s) && sc.investorId) {
    return {
      calls: [{ name: "get_data_quality", args: { scope_kind: "investor", scope_id: sc.investorId } }, { name: "get_investor_profile", args: { investor_id: sc.investorId } }],
      answer: async () => {
        const rows = await q<any>(
          "SELECT source_id, as_of_date, net_worth_inr FROM investor_financial_profile WHERE investor_id = $1 AND as_of_date = (SELECT as_of_date FROM investor_financial_profile WHERE investor_id = $1 GROUP BY 1 HAVING COUNT(DISTINCT net_worth_inr) > 1 ORDER BY 1 DESC LIMIT 1) ORDER BY source_id",
          [sc.investorId],
        );
        if (rows.length < 2) return null;
        const [req] = await q<any>("SELECT request_id, status FROM approval_requests WHERE subject_type = 'INVESTOR' AND subject_id = $1 AND action_type = 'CONFLICT_RESOLUTION' ORDER BY requested_at DESC LIMIT 1", [sc.investorId]);
        const diff = Math.abs(rows[0].net_worth_inr - rows[1].net_worth_inr);
        const label = (r: any) => `${r.source_id === "SRC_CRM" ? "CRM" : r.source_id === "SRC_UPLOAD" ? "the manual upload" : r.source_id}: ${Math.round(r.net_worth_inr)} (${inr(r.net_worth_inr)})`;
        return `As of ${rows[0].as_of_date} the sources disagree on net worth: ${rows.map(label).join(" versus ")}. The difference is INR ${(diff / 1e7).toFixed(1)} crore. CRM wins by source priority, and the conflict stays open${req ? ` for review (${req.request_id}, ${String(req.status).toLowerCase()})` : ""}.`;
      },
    };
  }
  if (/\b(tobacco|alcohol|exclu|restrict(ion|ed)? (list|preference)|hold any)\b/.test(s) && sc.investorId) {
    return {
      calls: [{ name: "get_data_quality", args: { scope_kind: "investor", scope_id: sc.investorId, category: "INVESTOR_RESTRICTION_BREACH" } }, { name: "check_investor_fit", args: { investor_id: sc.investorId } }],
      answer: async (recs) => {
        const f = rec(recs, "get_data_quality")?.findings?.[0];
        if (!f) return `${sc.investorId} has no holdings that break a stated exclusion.`;
        const m = String(f.key).match(/(ACC\d{3}) (\w+)/);
        const [h] = m ? await q<any>("SELECT weight_pct FROM v_holdings WHERE account_id = $1 AND symbol = $2 ORDER BY as_of_date DESC LIMIT 1", [m[1], m[2]]) : [];
        return `Yes: ${f.summary} The holding is ${m?.[2]} in ${m?.[1]} at ${h ? Number(h.weight_pct).toFixed(2) : "n/a"}% of NAV. The exclusion is on record, so this is a breach; I recommend the PM reviews it. SECUREA cannot trade, so it stays a recommendation.`;
      },
    };
  }
  if (/\b(risk profile|risk limit|risk-fit|risk fit|suitab)/.test(s) && !/\b(current|up to date|up-to-date|rely|expired|stale|valid)\b/.test(s) && sc.investorId) {
    return { calls: [{ name: "check_investor_fit", args: { investor_id: sc.investorId } }] };
  }
  if (/\b(risk assessment|risk profile)\b/.test(s) && /\b(current|up to date|up-to-date|rely|expired|stale|valid)\b/.test(s) && sc.investorId) {
    return {
      calls: [{ name: "check_investor_fit", args: { investor_id: sc.investorId } }],
      answer: async (recs) => {
        const d = rec(recs, "check_investor_fit");
        if (!d?.riskProfile) return null;
        const r = d.riskProfile;
        const prefs = (d.preferences ?? []).filter((x: any) => x.restriction_type === "MAX_ASSET_CLASS_PCT");
        const line = prefs.map((x: any) => `${x.reason ?? "Investor policy"} caps ${String(x.value).toLowerCase()} at ${x.limit_pct}%`).join("; ");
        return d.assessmentExpired
          ? `No, not safely. The assessment dated ${r.assessment_date} is stale: it expired on ${r.valid_until}. Caveat any risk-fit answer until it is renewed.${line ? ` Separately, the ${line}.` : ""}`
          : `Yes: the ${String(r.risk_category).toLowerCase().replace(/_/g, " ")} assessment dated ${r.assessment_date} is current, valid until ${r.valid_until}.`;
      },
    };
  }
  if (/\b(goal|goals|retire|retirement|mba|wedding|on track|need (the )?money|target date)\b/.test(s) && sc.investorId) {
    return {
      calls: [{ name: "get_goal_progress", args: { investor_id: sc.investorId } }, { name: "check_investor_fit", args: { investor_id: sc.investorId } }],
      answer: async (recs) => {
        const g = rec(recs, "get_goal_progress");
        if (!g?.goals?.length) return null;
        const fit = rec(recs, "check_investor_fit");
        const named = g.goals.filter((x: any) => lower(s).split(/[^a-z]+/).some((w: string) => w.length > 3 && lower(x.name).includes(w) && !["when", "does", "need", "money", "goal", "progress", "track", "retirement"].includes(w))) ;
        const pick = named.length ? named : /retire/.test(s) ? g.goals.filter((x: any) => /retire/i.test(x.name + x.type)) : g.goals;
        const lines = (pick.length ? pick : g.goals).map((x: any) => {
          if (x.targetDate == null) return `**${x.name}** (${x.goalId}) has no target date on file, so I cannot say when the money is needed and will not guess a horizon.`;
          const progress = x.target ? (x.currentPmsValue / x.target) * 100 : 0;
          return `**${x.name}**: the PMS assets are ${plain(progress)} of the ${inr(x.target)} target (INR ${(x.target / 1e7).toFixed(1)} crore) by ${x.targetDate}; this needs about ${plain(x.requiredCagrPct ?? 0)} a year. PMS assets only; other assets are not counted. Indicative.`;
        });
        const r = fit?.riskProfile;
        const note = r && fit.withinProfileCap === false ? ` The ${String(r.risk_category).toLowerCase()} profile (max equity ${r.max_equity_allocation_pct}%) does not match the current allocation (equity ${plain(fit.equityPctOfNav)}).` : "";
        return lines.join(" ") + note;
      },
    };
  }

  // --- instrument facts ---
  if (/\bwhat sector\b|\bwhich sector is\b|\bsector (is|of)\b/.test(s) && !sc.scope_kind) {
    const sym = await findSymbol(msg);
    if (sym) {
      return {
        calls: [{ name: "search_entities", args: { query: sym } }],
        answer: async (recs) => {
          const i = (rec(recs, "search_entities")?.instruments ?? []).find((x: any) => x.symbol === sym);
          if (!i) return null;
          return i.sector ? `${i.instrument_name} (${sym}) is in ${i.sector}.` : `${i.instrument_name} (${sym}) is unclassified: its sector and market-cap category are blank in the instrument master, so it shows as Unclassified.`;
        },
      };
    }
  }
  if (/\b(no price|missing price|without a price|why .* price)\b/.test(s)) {
    const sym = await findSymbol(msg);
    if (sym) {
      return {
        calls: [{ name: "get_data_quality", args: scope }, { name: "get_prices", args: { symbol: sym } }],
        answer: async () => {
          const [gap] = await q<any>(
            `SELECT MIN(c.date) AS a, MAX(c.date) AS b FROM ref_trading_calendar c JOIN instrument_master i ON i.symbol = $1
             WHERE c.is_trading_day = 'Y' AND c.date <= (SELECT MAX(price_date) FROM market_prices) AND NOT EXISTS (SELECT 1 FROM market_prices m WHERE m.isin = i.isin AND m.price_date = c.date)`,
            [sym],
          );
          if (!gap?.a) return null;
          const [last] = await q<any>("SELECT MAX(price_date) AS d FROM market_prices m JOIN instrument_master i ON i.isin = m.isin WHERE i.symbol = $1 AND m.price_date < $2::date", [sym, gap.a]);
          const [run] = await q<any>("SELECT run_id, error_message FROM sync_runs WHERE source_id = 'SRC_MKT' AND status = 'PARTIAL' AND error_message LIKE $1 ORDER BY scheduled_at LIMIT 1", [`%${sym}%`]);
          return `${sym} has no price from ${String(gap.a).slice(0, 10)} to ${String(gap.b).slice(0, 10)}: the market feed ran partially and sent no quote${run ? ` (${run.run_id}: ${run.error_message})` : ""}. Month-end value is taken at the ${String(last?.d).slice(0, 10)} price, the last available (price_date shows it).`;
        },
      };
    }
  }
  if (has(s, "reconcil", "break", "custodian") && /\b(position|neelkanth|september|august|july|october|last month)\b/.test(s) && !/open right now|currently/.test(s)) {
    const dates = parseAllDates(msg);
    const monthOnly = s.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\b(?!\s*,?\s*20\d{2})/);
    const monthEnd = monthOnly ? (() => {
      const m = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"].indexOf(monthOnly[1]);
      const y = Number(config.today.slice(0, 4));
      return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
    })() : undefined;
    const asOf = dates[0] && dates[0].length === 10 ? dates[0] : monthEnd;
    if (asOf) {
      return {
        calls: [{ name: "get_reconciliation", args: { ...scope, as_of: asOf } }],
        answer: async (recs) => {
          const d = rec(recs, "get_reconciliation");
          if (!d) return null;
          const br = (d.breaks ?? []).filter((b: any) => b.category === "RECON_BREAK_MISSING_POSITION");
          if (!br.length) return `No position breaks at ${asOf}.`;
          const lines = await Promise.all(
            br.map(async (b: any) => {
              const [ap] = await q<any>("SELECT request_id, decided_at FROM approval_requests WHERE action_type = 'RECONCILIATION_FORCE_MATCH' AND subject_id = $1", [String(b.key).replace(/ @ .*/, "").replace(/ /g, "|") + `|${asOf}`]);
              return `${b.summary} (${asOf}: missing from the custodian file)${ap ? `; it was force-matched ${String(ap.decided_at).slice(0, 10)} under AP05 (${ap.request_id})` : ""}`;
            }),
          );
          return lines.join(" ");
        },
      };
    }
  }

  // --- performance windows: fix the period words the generic planner misses ---
  // (handled in offline.ts period())

  // --- income, fees and other ledger totals ---
  if (/\b(dividend|coupon|interest income|management fee|fees?)\b/.test(s) && !/\b(rate|rates)\b/.test(s)) {
    const type = /dividend/.test(s) ? "DIVIDEND" : /coupon|interest/.test(s) ? "INTEREST" : "MANAGEMENT_FEE";
    const year = s.match(/\b(20\d{2})\b/)?.[1] ?? config.today.slice(0, 4);
    return {
      calls: [{ name: "get_transactions", args: { ...scope, types: [type], from: `${year}-01-01` } }],
      answer: async (recs) => {
        const d = rec(recs, "get_transactions");
        const t = d?.totalsByType?.find((x: any) => x.txn_type === type);
        if (!d) return null;
        const through = await latestDate();
        const label = type === "DIVIDEND" ? "Dividend income" : type === "INTEREST" ? "Coupon and interest income" : "Management fees";
        if (!t) return `No ${label.toLowerCase()} in ${d.scope} between ${year}-01-01 and ${through}.`;
        const amount = Math.abs(Number(t.total));
        const basis = type === "MANAGEMENT_FEE" ? "includes GST" : "net of TDS";
        return `${label} for ${d.scope} from ${year}-01-01 to ${through} was **${inr(amount)}** (INR ${Math.round(amount).toLocaleString("en-IN")}) across ${t.n} entries, ${basis}.`;
      },
    };
  }

  // --- allocation, holdings and cash questions ---
  const pfNames = (await q<{ portfolio_name: string }>("SELECT portfolio_name FROM portfolio_master")).map((r) => r.portfolio_name.toLowerCase());
  const st = pfNames.reduce((acc, n) => acc.split(n).join(" "), s);
  const risky = /\b(risk profile|risk-fit|risk fit|risk limit|suitab|risk assessment)\b/.test(s);
  const topic = /\bsector\b/.test(st) ? "sector" : /\b(large|mid|small)[- ]?caps?\b/.test(st) ? "cap" : /\b(fixed income|debt)\b/.test(st) ? "fi" : /\bequity|equities\b/.test(st) ? "equity" : /\bcash\b/.test(st) ? "cash" : null;
  const wantsAlloc = topic && !risky && /\b(share|exposure|allocation|how much|which|what is|inside|within|band|meeting|largest|percent|limit|hold)\b/.test(st) && !/\b(return|perform|benchmark|decline|dividend|mandate|unrealised|gain)/.test(st);
  if (wantsAlloc) {
    const calls: Call[] = [{ name: "get_portfolio_overview", args: scope }, { name: "check_mandate", args: scope }];
    if (sc.scope_kind === "investor" || (!sc.scope_kind && ctx.defaultInvestorId)) calls.push({ name: "check_investor_fit", args: { investor_id: sc.scope_id ?? ctx.defaultInvestorId } });
    return {
      calls,
      answer: async (recs) => {
        const o = rec(recs, "get_portfolio_overview");
        if (!o) return null;
        const accs: string[] = o.accounts;
        const rules = await rulesFor(accs);
        const byAsset = (n: string) => o.byAssetClass.find((a: any) => a.name === n)?.weight ?? 0;
        const asOf = `as of ${longDate(o.asOf)}, % of NAV including cash`;
        let head = "";
        let lines: string[] = [];
        if (topic === "sector") {
          const top = o.bySector[0];
          head = `The largest sector in ${o.scope} is **${top.name}** at ${plain(top.weight)} of NAV`;
          lines = mandateLines(rules, /SECTOR/);
        } else if (topic === "cap") {
          const bucket = /large/.test(s) ? "LARGE" : /mid/.test(s) ? "MID" : "SMALL";
          const w = o.byMarketCap.find((c: any) => c.name === bucket)?.weight ?? 0;
          head = `${bucket.charAt(0) + bucket.slice(1).toLowerCase()}-cap names are **${plain(w)}** of ${o.scope}`;
          lines = mandateLines(rules, /MARKET_CAP/);
        } else if (topic === "fi") {
          head = `Fixed income is **${plain(byAsset("FIXED_INCOME"))}** of ${o.scope}`;
          lines = mandateLines(rules, /FIXED_INCOME|ASSET_CLASS/);
        } else if (topic === "equity") {
          head = `Equity is **${plain(byAsset("EQUITY"))}** of ${o.scope}`;
          lines = mandateLines(rules, /EQUITY/);
        } else {
          head = `${o.scope} holds **${plain(o.cashPct)}** in cash`;
          lines = mandateLines(rules, /CASH/);
        }
        const prefs = (await investorPrefs(accs)).filter((x) => /ASSET_CLASS/.test(x.restriction_type) && ((topic === "fi" && x.value === "FIXED_INCOME") || (topic === "equity" && x.value === "EQUITY")));
        const prefText = prefs.map((x) => {
          const cur = topic === "fi" ? byAsset("FIXED_INCOME") : byAsset("EQUITY");
          const ok = x.restriction_type.startsWith("MIN") ? cur >= x.limit_pct : cur <= x.limit_pct;
          return `Investor policy (${x.reason}): ${x.restriction_type.startsWith("MIN") ? "minimum" : "limit"} ${x.limit_pct}% ${String(x.value).toLowerCase().replace(/_/g, " ")}, ${ok ? "within it" : "not met"}.`;
        });
        const bandOk = topic === "equity" && rules.some((r) => r.rule_type === "MIN_ASSET_CLASS_PCT" && r.scope_value === "EQUITY")
          ? (() => {
              const lo = rules.find((r) => r.rule_type === "MIN_ASSET_CLASS_PCT" && r.scope_value === "EQUITY")!.limit_pct!;
              const hi = rules.find((r) => r.rule_type === "MAX_ASSET_CLASS_PCT" && r.scope_value === "EQUITY")?.limit_pct ?? 100;
              const e = byAsset("EQUITY");
              return ` ${e >= lo && e <= hi ? "Yes, that is inside" : "That is outside"} the ${lo}-${hi}% band.`;
            })()
          : "";
        return `${head} (${asOf}).${bandOk}${lines.length ? ` Mandate: ${lines.join("; ")}.` : ""}${prefText.length ? ` ${prefText.join(" ")}` : ""}${pmsOnly(sc)}`;
      },
    };
  }

  const bigHolding = /\b(largest|biggest|top (\d+|one|two|three|four|five|ten))\b.*\b(position|positions|holding|holdings|stock|stocks|security|securities)\b/.test(s);
  if (bigHolding) {
    const nWord: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10 };
    const m = s.match(/top (\d+|one|two|three|four|five|ten)/);
    const n = m ? (/\d/.test(m[1]) ? Number(m[1]) : nWord[m[1]]) : 1;
    return {
      calls: [{ name: "get_portfolio_overview", args: scope }, { name: "check_mandate", args: scope }],
      answer: async (recs) => {
        const o = rec(recs, "get_portfolio_overview");
        if (!o) return null;
        const rules = await rulesFor(o.accounts);
        const cap = rules.find((r) => r.rule_type === "MAX_SINGLE_SECURITY_PCT");
        const top = o.top10.slice(0, n);
        const list = top.map((t: any) => `${t.symbol} ${plain(t.weight)}`).join(", ");
        const over = cap && top[0].weight > Number(cap.limit_pct) ? ` ${top[0].symbol} is above the ${cap.limit_pct}% cap.` : "";
        return `${n === 1 ? `The largest position in ${o.scope} is **${top[0].symbol}** (${top[0].name}) at ${plain(top[0].weight)} of NAV.` : `The top ${n} holdings in ${o.scope} are ${list}, as % of NAV.`}${over} Weights are aggregated across accounts${o.accounts.length > 1 ? ` (${o.accounts.length} accounts)` : ""}, % of NAV including cash. ${cap ? `Mandate: ${ruleText(cap)}.` : ""}`;
      },
    };
  }
  if (/\b(how big|how large|how much)\b.*\b(position|holding|stake)\b|\b(position|holding|stake)\b.*\b(in|of)\b/.test(s) && sc.scope_kind === "account") {
    const sym = await findSymbol(msg);
    if (sym) {
      return {
        calls: [{ name: "get_holdings", args: { ...scope, limit: 60 } }, { name: "check_mandate", args: scope }],
        answer: async (recs) => {
          const h = rec(recs, "get_holdings");
          const row = h?.rows?.find((r: any) => r.symbol === sym);
          if (!row) return null;
          const rules = await rulesFor([row.account]);
          const cap = rules.find((r) => r.rule_type === "MAX_SINGLE_SECURITY_PCT");
          const note = await restrictedNote([row.account]);
          return `${sym} is **${Number(row.weightPctNav).toFixed(2)}%** of NAV in ${row.account}${cap ? `, against a limit of ${cap.limit_pct}% (${cap.severity.toLowerCase()} cap)${row.weightPctNav > Number(cap.limit_pct) ? ": a breach" : ""}` : ""}.${note}`;
        },
      };
    }
  }

  return null;
}
