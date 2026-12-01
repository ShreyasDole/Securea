"use client";
// Pre-sales desk (UI-01..UI-06): today's opportunities, clients at risk, money moving. Every number comes from
// backend/src/routes/presales.ts; the RM decides and the client consents before anything happens.
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock, ChevronLeft, ChevronRight, Sparkles, X } from "lucide-react";
import { Card, CardTitle, Chip, Empty, Tile } from "@/components/workbench/ui";
import { crore, useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import { dismissNba, explainNba, snoozeNba } from "@/lib/predict";
import { bandView } from "@/lib/predict";
import { pctOf, words, type AtRiskRow, type DeskOpportunity, type DeskSummary, type MoneyMovingItem } from "@/lib/desk-api";

const ACTIONS = ["", "SIP_STEP_UP", "SIP_DATE_CHANGE", "SIP_RENEWAL", "RETENTION_CALL", "PRODUCT_PROPOSAL", "REINVESTMENT", "TAX_ACTION", "PROTECTION_REVIEW", "NOMINATION_UPDATE", "KYC_OR_RISK_REFRESH", "LAS_INSTEAD_OF_REDEMPTION"];
const CATS = ["", "MF_SIP", "MF_LUMPSUM", "STP", "SWP", "PMS", "AIF", "BOND", "NCD", "GSEC", "SGB", "FD", "TERM_INSURANCE", "HEALTH_INSURANCE", "NPS", "LAS", "TAX_SERVICE", "ETF", "INTERNATIONAL", "ESTATE"];
const DISMISS_REASONS = ["Not suitable now", "Client already declined", "Already actioned elsewhere", "Wrong data", "Other"];
const sel = "focus-ring rounded-lg border border-line bg-white px-2 py-1.5 text-[12px] text-ink-2";
const btn = "focus-ring rounded-full border border-line bg-white px-2.5 py-1 text-[11.5px] font-medium text-ink-2 hover:bg-canvas disabled:opacity-50";

const PAGE_SIZE = 10;

/** Client-side paging: returns the current slice plus a Pager to render under the list. Resets to page 1 when `resetKey` changes. */
function usePaged<T>(items: T[] | undefined, resetKey = "") {
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [resetKey, items?.length]);
  const total = items?.length ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const cur = Math.min(page, pages - 1);
  return { slice: (items ?? []).slice(cur * PAGE_SIZE, (cur + 1) * PAGE_SIZE), page: cur, pages, total, setPage };
}

function Pager({ page, pages, total, setPage }: { page: number; pages: number; total: number; setPage: (n: number) => void }) {
  if (total <= PAGE_SIZE) return null;
  const from = page * PAGE_SIZE + 1;
  const to = Math.min(total, (page + 1) * PAGE_SIZE);
  const nav = "focus-ring grid h-7 w-7 place-items-center rounded-full border border-line bg-white text-ink-2 hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-40";
  return (
    <nav className="mt-4 flex items-center justify-between border-t border-line pt-3" aria-label="Pagination">
      <span className="text-[11.5px] text-ink-3">{from}–{to} of {total}</span>
      <div className="flex items-center gap-2">
        <button className={nav} aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /></button>
        <span className="text-[11.5px] tabular-nums text-ink-3">Page {page + 1} of {pages}</span>
        <button className={nav} aria-label="Next page" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><ChevronRight size={14} /></button>
      </div>
    </nav>
  );
}

export default function DeskPage() {
  const { userId } = useUser();
  const [actionType, setActionType] = useState("");
  const [productCategory, setProductCategory] = useState("");
  const [band, setBand] = useState("");
  const [minValue, setMinValue] = useState("");
  const [explain, setExplain] = useState<{ nbaId: string; body: any; error?: string } | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [reason, setReason] = useState(DISMISS_REASONS[0]);
  const [msg, setMsg] = useState<string | null>(null);

  const qs = new URLSearchParams();
  if (actionType) qs.set("actionType", actionType);
  if (productCategory) qs.set("productCategory", productCategory);
  if (band) qs.set("band", band);
  if (minValue && Number(minValue) > 0) qs.set("minValue", String(Number(minValue) * 1e5));

  const summary = useApi<DeskSummary>("/api/desk/summary");
  const opp = useApi<{ items: DeskOpportunity[] }>(`/api/desk/opportunities?${qs}`);
  const risk = useApi<{ items: AtRiskRow[]; method: string }>("/api/desk/at-risk");
  const moving = useApi<{ items: MoneyMovingItem[]; from: string; to: string }>("/api/desk/money-moving");

  const oppPage = usePaged(opp.data?.items, qs.toString());
  const riskPage = usePaged(risk.data?.items);
  const movePage = usePaged(moving.data?.items);

  async function run(label: string, f: () => Promise<unknown>) {
    try {
      await f();
      setMsg(label);
      opp.reload();
      summary.reload();
    } catch (e: any) {
      setMsg(e.message ?? "That did not work.");
    }
  }
  async function openExplain(nbaId: string) {
    setExplain({ nbaId, body: null });
    try {
      setExplain({ nbaId, body: await explainNba(userId, nbaId) });
    } catch (e: any) {
      setExplain({ nbaId, body: null, error: e.message });
    }
  }
  const snoozeUntil = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

  const s = summary.data;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] font-semibold tracking-tight text-ink">Pre-sales desk</h1>
        <p className="text-[12.5px] text-ink-3">What your clients are likely to need next, ranked. {s ? `As of ${s.asOf} · ${s.clientsInScope} clients in your scope.` : ""} Estimates only; you decide, the client consents.</p>
      </div>

      {summary.error && <p className="text-[12px] text-rose-600" role="alert">{summary.error}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Tile label="Opportunities" value={s ? String(s.opportunities.count) : "…"} sub={s ? `${crore(s.opportunities.valueInr)} expected value · ${s.opportunities.highConfidence} high confidence` : undefined} tone="blue" icon={Sparkles} />
        <Tile label="Money at risk" value={s ? crore(s.atRisk.moneyAtRiskInr) : "…"} sub={s ? `${s.atRisk.count} clients · ${s.atRisk.high} high risk` : undefined} tone="red" icon={AlertTriangle} />
        <Tile label={`Money moving, next ${s?.moneyMoving.windowDays ?? 45} days`} value={s ? crore(s.moneyMoving.amountInr) : "…"} sub={s ? `${s.moneyMoving.count} events` : undefined} tone="amber" icon={CalendarClock} />
      </div>
      {msg && <p className="rounded-xl bg-canvas px-3 py-2 text-[12px] text-ink-2" role="status">{msg}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Card>
          <CardTitle>Today's opportunities</CardTitle>
          <div className="mb-3 flex flex-wrap gap-2" aria-label="Filters">
            <select aria-label="Action type" className={sel} value={actionType} onChange={(e) => setActionType(e.target.value)}>{ACTIONS.map((a) => <option key={a} value={a}>{a ? words(a) : "All actions"}</option>)}</select>
            <select aria-label="Product" className={sel} value={productCategory} onChange={(e) => setProductCategory(e.target.value)}>{CATS.map((c) => <option key={c} value={c}>{c ? words(c) : "All products"}</option>)}</select>
            <select aria-label="Confidence band" className={sel} value={band} onChange={(e) => setBand(e.target.value)}><option value="">All confidence</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option></select>
            <input aria-label="Minimum value in lakh" className={`${sel} w-32`} type="number" min={0} placeholder="Min value (₹ L)" value={minValue} onChange={(e) => setMinValue(e.target.value)} />
          </div>
          {opp.loading && <p className="text-[12px] text-ink-4">Loading opportunities…</p>}
          {opp.error && <p className="text-[12px] text-rose-600" role="alert">{opp.error}</p>}
          {!opp.loading && !opp.error && !opp.data?.items.length && <Empty>No open opportunities match these filters.</Empty>}
          <div className="space-y-3">
            {oppPage.slice.map((o) => (
              <div key={o.nbaId} className="rounded-xl border border-line px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[13.5px] font-medium text-ink">{words(o.actionType)}{o.productName ? ` · ${o.productName}` : ""}</p>
                    <Link href={`/workbench/clients/${o.investorId}`} className="text-[12px] text-brand-700 hover:underline">{o.investorName}</Link>
                  </div>
                  <div className="flex items-center gap-2">
                    {o.valueInr != null && <span className="text-[12.5px] font-medium text-ink">{crore(o.valueInr)}</span>}
                    {o.band && <Chip tone={o.band === "HIGH" ? "green" : o.band === "MEDIUM" ? "amber" : "gray"}>{pctOf(o.confidence)} confidence</Chip>}
                  </div>
                </div>
                <ul className="mt-1.5 list-disc pl-4 text-[11.5px] text-ink-3">{o.reasons.map((r, i) => <li key={i}>{typeof r === "string" ? r : JSON.stringify(r)}</li>)}</ul>
                <p className="mt-1 text-[11px] text-ink-4">Checks: {o.gatesPassed} of {o.gatesTotal} passed{o.blocked ? ` · blocked by ${o.gates.filter((g) => !g.passed).map((g) => words(g.name)).join(", ")}` : ""}{o.modelVersion ? ` · ${o.modelVersion}` : ""}</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Link href={`/workbench/desk/${encodeURIComponent(o.nbaId)}`} className={btn} title="Open the proposal brief: why, the checks it passed and what happens next">Open proposal</Link>
                  <button className={btn} onClick={() => run("Snoozed for 7 days.", () => snoozeNba(userId, o.nbaId, snoozeUntil(7)))}>Snooze 7 days</button>
                  <button className={btn} onClick={() => setDismissing(dismissing === o.nbaId ? null : o.nbaId)}>Dismiss</button>
                  <button className={btn} onClick={() => openExplain(o.nbaId)}>Explain</button>
                </div>
                {dismissing === o.nbaId && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select aria-label="Dismiss reason" className={sel} value={reason} onChange={(e) => setReason(e.target.value)}>{DISMISS_REASONS.map((r) => <option key={r}>{r}</option>)}</select>
                    <button className={btn} onClick={() => run("Dismissed. The reason feeds the models.", async () => { await dismissNba(userId, o.nbaId, reason); setDismissing(null); })}>Confirm dismiss</button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <Pager {...oppPage} />
        </Card>

        <div className="space-y-4">
          {explain && (
            <Card>
              <CardTitle right={<button aria-label="Close" onClick={() => setExplain(null)}><X size={14} /></button>}>Why this action</CardTitle>
              {!explain.body && !explain.error && <p className="text-[12px] text-ink-4">Loading explanation…</p>}
              {explain.error && <p className="text-[12px] text-rose-600" role="alert">{explain.error}</p>}
              {explain.body && <ExplainBody body={explain.body} />}
            </Card>
          )}
          <Card>
            <CardTitle>Clients at risk</CardTitle>
            {risk.loading && <p className="text-[12px] text-ink-4">Loading…</p>}
            {risk.error && <p className="text-[12px] text-rose-600" role="alert">{risk.error}</p>}
            {!risk.loading && !risk.error && !risk.data?.items.length && <Empty>No retention predictions yet.</Empty>}
            <ol className="space-y-2">
              {riskPage.slice.map((r) => (
                <li key={r.investorId} className="rounded-lg border border-line px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <Link href={`/workbench/clients/${r.investorId}`} className="text-[12.5px] font-medium text-ink hover:underline">{r.investorName}</Link>
                    <span className="text-[12px] font-medium text-ink">{r.moneyAtRiskInr != null ? crore(r.moneyAtRiskInr) : "n/a"}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-3">
                    {r.band && <Chip tone={bandView("ATTRITION_90D", r.band).tone}>{pctOf(r.probability)} · {bandView("ATTRITION_90D", r.band).label}</Chip>}
                    <span className="truncate">{r.mainReason ?? "No reason recorded"}</span>
                  </div>
                </li>
              ))}
            </ol>
            <Pager {...riskPage} />
            {risk.data?.method && <p className="mt-2 text-[10.5px] text-ink-4">{risk.data.method}</p>}
          </Card>
          <Card>
            <CardTitle>Money moving</CardTitle>
            {moving.loading && <p className="text-[12px] text-ink-4">Loading…</p>}
            {moving.error && <p className="text-[12px] text-rose-600" role="alert">{moving.error}</p>}
            {!moving.loading && !moving.error && !moving.data?.items.length && <Empty>Nothing maturing or idle in the window.</Empty>}
            <ul className="space-y-2">
              {movePage.slice.map((m) => (
                <li key={m.id} className="flex items-start justify-between gap-2 text-[12px]">
                  <div className="min-w-0">
                    <Chip tone={m.kind === "MATURITY" ? "violet" : m.kind === "IDLE_CASH" ? "amber" : "blue"}>{words(m.kind)}</Chip>{" "}
                    <Link href={`/workbench/clients/${m.investorId}`} className="font-medium text-ink hover:underline">{m.investorName}</Link>
                    <p className="truncate text-[11px] text-ink-3">{m.date} · {m.detail}</p>
                  </div>
                  <span className="shrink-0 font-medium text-ink">{m.amountInr != null ? crore(m.amountInr) : ""}</span>
                </li>
              ))}
            </ul>
            <Pager {...movePage} />
            {moving.data && <p className="mt-2 text-[10.5px] text-ink-4">{moving.data.from} to {moving.data.to}</p>}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Renders whatever the NBA explain endpoint returns: known fields first, otherwise a readable key list. */
function ExplainBody({ body }: { body: any }) {
  const list = (v: any) => (Array.isArray(v) ? v : v ? [v] : []);
  const line = (x: any) => (typeof x === "string" ? x : x?.label ?? x?.reason ?? x?.detail ?? JSON.stringify(x));
  const sections: [string, any[]][] = [["Why this", list(body.whyThis ?? body.reasons)], ["Why now", list(body.whyNow)], ["Why not the alternatives", list(body.whyNotAlternatives ?? body.alternatives)], ["Checks", list(body.gates)]];
  return (
    <div className="space-y-2 text-[12px] text-ink-2">
      {body.summary && <p>{String(body.summary)}</p>}
      {sections.filter(([, v]) => v.length).map(([h, v]) => (
        <div key={h}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-4">{h}</p>
          <ul className="list-disc pl-4">{v.map((x, i) => <li key={i}>{line(x)}</li>)}</ul>
        </div>
      ))}
    </div>
  );
}
