"use client";

import { authHeaders } from "@/lib/auth-token";
import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, ArrowLeft, ArrowRight, Gauge, Globe2, Lock, Minus, RefreshCw, ShieldAlert, ShieldCheck, Sparkles, Target, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import RecordsTabs from "@/components/workbench/RecordsTabs";
import { SipsTab, WalletTab } from "@/components/workbench/WalletTabs";
import Recommendations from "@/components/workbench/Recommendations";
import PredictionCard from "@/components/predict/PredictionCard";
import SipOutlook from "@/components/predict/SipOutlook";
import HealthBadge from "@/components/predict/HealthBadge";
import { Avatar, Card, CardTitle, Chip, Clamp, Donut, Empty, HealthRing, Meter, Tabs, Tile } from "@/components/workbench/ui";
import { API_URL } from "@/lib/api";
import { crore, useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import { GOAL_LABEL, HEALTH_LABEL, HEALTH_TONE, ago, pct, pp, type GoalState, type Insight, type IntelItem, type RuleState, type Sev, type TwinResponse } from "@/lib/clients";
import { cn } from "@/lib/utils";

const TABS = ["Overview", "Performance", "Holdings", "Whole wallet", "SIPs", "Goals", "Mandate & risk", "Market & activity", "Records"] as const;
type Tab = (typeof TABS)[number];
const RECORD_VIEWS = ["Records", "Relationships", "Timeline", "Documents"] as const;

const words = (s: string) => s.replace(/_/g, " ").toLowerCase();
const SEV_TONE: Record<Sev, "red" | "amber" | "gray"> = { high: "red", medium: "amber", low: "gray" };
const GOAL_CHIP = { ON_TRACK: "green", STRETCH: "amber", AT_RISK: "red", UNKNOWN: "gray" } as const;
const PERIOD_LABEL: Record<string, string> = { "1M": "1 month", "3M": "3 months", "6M": "6 months", YTD: "Year to date", "1Y": "1 year", SI: "Since start" };

function InsightRow({ it, good }: { it: Insight; good?: boolean }) {
  return (
    <li className="flex gap-2.5">
      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", good ? "bg-emerald-500" : it.weight >= 3 ? "bg-rose-500" : it.weight === 2 ? "bg-amber-400" : "bg-ink-4")} />
      <div className="min-w-0">
        <p className="text-[13px] font-medium leading-snug text-ink">{it.title}</p>
        <p className="line-clamp-2 text-[12px] leading-snug text-ink-3" title={it.detail}>{it.detail}</p>
      </div>
    </li>
  );
}

function Growth({ series, height = 230 }: { series: TwinResponse["series"]; height?: number }) {
  const chart = series.map((p) => ({ ...p, label: p.date.slice(0, 7) }));
  return (
    <div style={{ height }} role="img" aria-label="Growth of their money versus the blended benchmark">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: -14 }}>
          <defs><linearGradient id="pf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2F6BFF" stopOpacity={0.22} /><stop offset="1" stopColor="#2F6BFF" stopOpacity={0} /></linearGradient></defs>
          <CartesianGrid stroke="#EEF0F4" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: "#9AA3B2" }} tickLine={false} axisLine={false} minTickGap={32} />
          <YAxis domain={["auto", "auto"]} tick={{ fontSize: 10.5, fill: "#9AA3B2" }} tickLine={false} axisLine={false} width={44} />
          <Tooltip formatter={(v, n) => [typeof v === "number" ? v.toFixed(1) : String(v ?? ""), String(n)]} contentStyle={{ borderRadius: 12, border: "1px solid #E6E8EE", fontSize: 12 }} />
          <Area type="monotone" dataKey="portfolioIdx" name="Their money" stroke="#2F6BFF" strokeWidth={2.2} fill="url(#pf)" dot={false} />
          <Line type="monotone" dataKey="benchmarkIdx" name="Benchmark" stroke="#9AA3B2" strokeWidth={1.8} strokeDasharray="5 4" dot={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function GoalCard({ g, cagr }: { g: GoalState; cagr: number | null }) {
  const need = g.requiredCagrPct;
  const scale = Math.max(need ?? 0, cagr ?? 0, 1) * 1.15;
  const tone = g.status === "AT_RISK" ? "rose" : g.status === "STRETCH" ? "amber" : "green";
  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[14px] font-semibold text-ink">{g.name}</p>
          <p className="text-[12px] text-ink-3">{crore(g.target)}{g.targetDate ? ` by ${g.targetDate.slice(0, 4)}` : ""}{g.yearsLeft != null ? ` · ${g.yearsLeft} yrs left` : ""}</p>
        </div>
        <Chip tone={GOAL_CHIP[g.status]}>{GOAL_LABEL[g.status]}</Chip>
      </div>
      {need != null && cagr != null && (
        <div className="mt-3 space-y-2">
          <div><div className="mb-1 flex justify-between text-[11px] text-ink-3"><span>Needs</span><span className="tabular-nums text-ink-2">{need}% a year</span></div><Meter value={(need / scale) * 100} tone={tone} /></div>
          <div><div className="mb-1 flex justify-between text-[11px] text-ink-3"><span>Achieved so far</span><span className="tabular-nums text-ink-2">{cagr}% a year</span></div><Meter value={(cagr / scale) * 100} /></div>
        </div>
      )}
      <p className="mt-3 line-clamp-2 text-[11.5px] leading-snug text-ink-4" title={g.why}>{g.why}</p>
    </Card>
  );
}

function RuleLine({ r }: { r: RuleState }) {
  const used = r.limit && r.actual != null && r.operator === "<=" ? (r.actual / r.limit) * 100 : null;
  const tone = r.status === "BREACH" ? "rose" : r.status === "NEAR" ? "amber" : "green";
  return (
    <li className="py-2.5">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-[12.5px] text-ink-2">{words(r.ruleType)}{r.offender ? <span className="text-ink-4"> · {r.offender}</span> : null}</p>
        <span className="flex shrink-0 items-center gap-2 text-[11.5px] tabular-nums text-ink-3">
          {r.limit != null && r.actual != null ? `${r.actual}% / ${r.limit}%` : ""}
          <Chip tone={r.status === "BREACH" ? "red" : r.status === "NEAR" ? "amber" : "green"}>{r.status === "PASS" ? "Pass" : r.status === "NEAR" ? "Near" : "Breach"}</Chip>
        </span>
      </div>
      {used != null && <div className="mt-1.5"><Meter value={used} tone={tone} mark={100} /></div>}
    </li>
  );
}

function IntelRow({ i }: { i: IntelItem }) {
  const Icon = i.sentiment === "negative" ? TrendingDown : i.sentiment === "positive" ? TrendingUp : Minus;
  return (
    <li className="flex gap-3 py-3 first:pt-0 last:pb-0">
      <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg", i.sentiment === "negative" ? "bg-rose-50 text-rose-600" : i.sentiment === "positive" ? "bg-emerald-50 text-emerald-600" : "bg-canvas text-ink-3")}><Icon size={15} /></span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-snug text-ink">{i.headline}</p>
        <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-ink-3" title={i.summary}>{i.summary}</p>
        <p className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Chip tone={i.impact === "high" ? "red" : i.impact === "medium" ? "amber" : "gray"}>{i.impact} impact</Chip>
          {i.sources.slice(0, 2).map((s) => <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" className="max-w-[160px] truncate rounded-full border border-line px-2 py-0.5 text-[10.5px] text-brand-700 hover:bg-brand-50">{s.title}</a>)}
        </p>
      </div>
    </li>
  );
}

export default function ClientPage() {
  const { id } = useParams<{ id: string }>();
  const { userId } = useUser();
  const { data, error, loading, reload } = useApi<TwinResponse>(`/api/clients/${id}/twin`);
  const [tab, setTab] = useState<Tab>("Overview");
  const [recordView, setRecordView] = useState<(typeof RECORD_VIEWS)[number]>("Records");
  const [busy, setBusy] = useState<null | "check" | "market">(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function refresh(market: boolean) {
    setBusy(market ? "market" : "check");
    setMsg(null);
    try {
      const res = await fetch(`${API_URL}/api/clients/${id}/refresh${market ? "?market=1" : ""}`, { method: "POST", headers: authHeaders() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setMsg(market ? "Market read complete." : body.changed ? "Updated: something changed." : "Checked: nothing has changed.");
      reload();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) return <p className="py-20 text-center text-sm text-ink-3">Building the twin…</p>;
  if (error || !data) return <p className="py-20 text-center text-sm text-rose-600">{error ?? "Not found"}</p>;

  const { state: s, brief, series, events, intel, market, monitor } = data;
  const full = data.scope === "full";
  const y1 = s.returns.find((r) => r.period === "1Y") ?? s.returns.find((r) => r.period === "SI");
  const onTrack = s.goals.filter((g) => g.status === "ON_TRACK").length;
  const weak = brief.weaknesses.slice(0, 3);
  const strong = brief.strengths.slice(0, 2);
  const rules = [...s.mandate.rules].sort((a, b) => ({ BREACH: 0, NEAR: 1, PASS: 2 }[a.status] - { BREACH: 0, NEAR: 1, PASS: 2 }[b.status]));

  return (
    <div className="space-y-4">
      <Link href="/workbench/clients" className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft size={14} /> Clients &amp; Portfolios</Link>

      {/* Verdict */}
      <Card pad="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <HealthRing score={s.health.score} label={s.health.label} name={s.name} size={68} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">{s.name}</h1>
                <Chip tone={HEALTH_TONE[s.health.label]}>{HEALTH_LABEL[s.health.label]}</Chip>
                <Chip tone={s.kycStatus === "VERIFIED" ? "green" : "red"}>KYC {words(s.kycStatus)}</Chip>
              </div>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{s.investorId} · {s.classification ?? s.type}{s.rmName ? ` · RM ${s.rmName}` : ""} · {s.accounts.length} account{s.accounts.length === 1 ? "" : "s"}</p>
            </div>
          </div>
          {full && monitor && (
            <div className="flex flex-col items-end gap-1.5">
              <div className="flex gap-2">
                <button onClick={() => refresh(false)} disabled={!!busy} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:bg-canvas disabled:opacity-60"><RefreshCw size={13} className={busy === "check" ? "animate-spin" : ""} /> Re-check</button>
                <button onClick={() => refresh(true)} disabled={!!busy} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:bg-canvas disabled:opacity-60"><Globe2 size={13} className={busy === "market" ? "animate-pulse" : ""} /> {busy === "market" ? "Reading…" : "Read the market"}</button>
              </div>
              <p className="text-[11px] text-ink-4" role="status">{msg ?? `Monitoring · checked ${ago(monitor.lastChecked)}`}</p>
            </div>
          )}
        </div>
        <div className="mt-4 flex items-start gap-2.5 rounded-xl bg-brand-50/60 px-4 py-3">
          <Sparkles size={15} className="mt-0.5 shrink-0 text-brand-600" />
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium text-ink">{brief.headline}</p>
            <Clamp className="mt-0.5">{brief.narrative}</Clamp>
          </div>
        </div>
        {data.note && <p className="mt-3 flex items-start gap-2 rounded-xl bg-canvas px-4 py-2 text-[12px] text-ink-3"><Lock size={13} className="mt-0.5 shrink-0" />{data.note}</p>}
      </Card>

      <Recommendations path={`/api/clients/${id}/recommendations`} onOpenTab={(t) => (TABS as readonly string[]).includes(t) && setTab(t as Tab)} />

      {/* Key numbers */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Managed with us" value={crore(s.nav)} sub={s.netWorth.pmsSharePct != null ? `${s.netWorth.pmsSharePct}% of ${crore(s.netWorth.netWorthInr ?? 0)}` : `${s.accounts.length} account(s)`} tone="blue" icon={Wallet} />
        <Tile label="1-year return" value={pct(y1?.returnPct)} sub={`${pp(y1?.excessPct)} vs benchmark`} subTone={(y1?.excessPct ?? 0) >= 0 ? "good" : "bad"} tone={(y1?.excessPct ?? 0) >= 0 ? "green" : "red"} icon={(y1?.excessPct ?? 0) >= 0 ? TrendingUp : TrendingDown} />
        <Tile label="Goals" value={s.goals.length ? `${onTrack} of ${s.goals.length}` : "None"} sub={s.goals.length ? "on track" : "no goals on file"} subTone={s.goals.length && onTrack < s.goals.length ? "bad" : undefined} tone="violet" icon={Target} />
        <Tile label="Equity vs risk cap" value={`${s.risk.equityPct}%`} sub={s.risk.maxEquityPct != null ? `cap ${s.risk.maxEquityPct}%` : "no risk profile"} subTone={s.risk.withinCap === false ? "bad" : s.risk.withinCap ? "good" : undefined} tone={s.risk.withinCap === false ? "amber" : "green"} icon={Gauge} />
      </div>

      <Tabs tabs={TABS} value={tab} onChange={setTab} counts={{ "Mandate & risk": s.mandate.breach || undefined, "Market & activity": intel.length || undefined } as Partial<Record<Tab, number>>} />

      {/* Predictive layer (UI-07, UI-08, SIP outlook) */}
      <div className="grid gap-4 lg:grid-cols-3">
        <HealthBadge investorId={s.investorId} />
        <PredictionCard investorId={s.investorId} />
        <SipOutlook investorId={s.investorId} />
      </div>

      {tab === "Overview" && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-4">
            <Card>
              <CardTitle right={<span className="text-[11px] text-ink-4">Max drawdown {pct(s.maxDrawdownPct)}</span>}>Growth of 100 vs benchmark</CardTitle>
              <Growth series={series} />
            </Card>
            <Card>
              <CardTitle>Where their money sits</CardTitle>
              <ul className="divide-y divide-line/70">
                {s.accounts.map((a) => (
                  <li key={a.accountId} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium text-ink">{a.strategy} {a.status === "RESTRICTED" && <Chip tone="amber">Restricted</Chip>}</p>
                        <p className="text-[11.5px] text-ink-3">{a.accountId} · since start {pct(a.returnSincePct)} vs {pct(a.benchmarkSincePct)}</p>
                      </div>
                      <div className="text-right"><p className="text-[13px] font-semibold tabular-nums text-ink">{crore(a.nav)}</p><p className="text-[11px] text-ink-3">{a.sharePct}%</p></div>
                    </div>
                    <div className="mt-2"><Meter value={a.sharePct} /></div>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          <div className="space-y-4">
            <Card>
              <CardTitle right={<ShieldAlert size={14} className="text-rose-400" />}>What matters</CardTitle>
              {weak.length || strong.length ? (
                <ul className="space-y-3">
                  {weak.map((it) => <InsightRow key={it.id} it={it} />)}
                  {strong.map((it) => <InsightRow key={it.id} it={it} good />)}
                </ul>
              ) : <p className="text-[12.5px] text-ink-3">Nothing stands out.</p>}
            </Card>
            {brief.actions.length > 0 && (
              <Card>
                <CardTitle>Suggested next steps</CardTitle>
                <ul className="space-y-2.5">
                  {brief.actions.slice(0, 3).map((a) => (
                    <li key={a.id}>
                      <Link href={`/?ask=${encodeURIComponent(a.chatPrompt)}`} className="focus-ring group flex items-center justify-between gap-2 rounded-lg">
                        <span className="min-w-0 text-[12.5px] font-medium leading-snug text-ink">{a.title}</span>
                        <ArrowRight size={14} className="shrink-0 text-ink-4 transition-transform group-hover:translate-x-0.5 group-hover:text-brand-600" />
                      </Link>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[10.5px] text-ink-4">Opens chat with the request filled in. Nothing executes without approval.</p>
              </Card>
            )}
            <Card>
              <CardTitle>Allocation</CardTitle>
              <Donut slices={s.allocation.assetClass} size={104} />
            </Card>
          </div>
        </div>
      )}

      {tab === "Whole wallet" && <WalletTab id={id} />}
      {tab === "SIPs" && <SipsTab id={id} />}

      {tab === "Performance" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {s.returns.map((r) => (
              <Card key={r.period} pad="p-3.5">
                <p className="text-[11px] text-ink-3">{PERIOD_LABEL[r.period] ?? r.period}</p>
                <p className="mt-0.5 text-[19px] font-semibold tracking-tight text-ink">{pct(r.returnPct)}</p>
                <p className="text-[11px] text-ink-4">bm {pct(r.benchmarkPct)}</p>
                <p className={cn("text-[11.5px] font-medium", (r.excessPct ?? 0) >= 0 ? "text-emerald-600" : "text-rose-600")}>{pp(r.excessPct)}</p>
              </Card>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <Card><CardTitle>Growth of 100 vs benchmark</CardTitle><Growth series={series} height={280} /></Card>
            <div className="space-y-4">
              <Card>
                <CardTitle>Last month</CardTitle>
                <ul className="space-y-2">
                  {s.contributors.slice(0, 3).map((c) => <li key={c.symbol} className="flex justify-between text-[12.5px]"><span className="text-ink-2">{c.symbol}</span><span className="font-medium tabular-nums text-emerald-600">+{crore(c.pnl)}</span></li>)}
                  {s.detractors.filter((d) => d.pnl < 0).slice(0, 3).map((c) => <li key={c.symbol} className="flex justify-between text-[12.5px]"><span className="text-ink-2">{c.symbol}</span><span className="font-medium tabular-nums text-rose-600">-{crore(Math.abs(c.pnl))}</span></li>)}
                </ul>
              </Card>
              <Card>
                <CardTitle>Trends</CardTitle>
                <ul className="space-y-2.5">
                  {brief.trends.slice(0, 4).map((t) => <li key={t.id}><p className="text-[12.5px] font-medium text-ink">{t.label}</p><p className="line-clamp-2 text-[11.5px] leading-snug text-ink-3" title={t.detail}>{t.detail}</p></li>)}
                </ul>
              </Card>
            </div>
          </div>
        </div>
      )}

      {tab === "Holdings" && (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <Card><CardTitle>Asset class</CardTitle><Donut slices={s.allocation.assetClass} size={96} /></Card>
            <Card><CardTitle>Sector</CardTitle><Donut slices={s.allocation.sector} size={96} /></Card>
            <Card>
              <CardTitle>Concentration</CardTitle>
              <dl className="space-y-2.5 text-[12.5px]">
                <div className="flex justify-between"><dt className="text-ink-3">Largest position</dt><dd className="font-semibold text-ink">{s.concentration.top1 ? `${s.concentration.top1.symbol} ${s.concentration.top1.weight}%` : "n/a"}</dd></div>
                <div className="flex justify-between"><dt className="text-ink-3">Top five</dt><dd className="font-semibold text-ink">{s.concentration.top5Pct}%</dd></div>
                <div className="flex justify-between"><dt className="text-ink-3">Effective positions</dt><dd className="font-semibold text-ink">{s.concentration.effectivePositions}</dd></div>
                <div className="flex justify-between"><dt className="text-ink-3">Main sector</dt><dd className="font-semibold text-ink">{s.concentration.topSector ? `${s.concentration.topSector.name} ${s.concentration.topSector.weight}%` : "n/a"}</dd></div>
              </dl>
            </Card>
          </div>
          <RecordsTabs tab="Holdings" investorId={s.investorId} />
        </div>
      )}

      {tab === "Goals" && (
        s.goals.length ? (
          <div className="space-y-3">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{s.goals.map((g) => <GoalCard key={g.goalId} g={g} cagr={s.historicalCagrPct} />)}</div>
            <p className="text-[11px] leading-relaxed text-ink-4">Indicative: assumes the assets we manage alone fund each goal, with no further deposits. On track means the return needed is under 80% of what the money has compounded at; a stretch is up to 125%; beyond that is at risk.</p>
          </div>
        ) : <Empty>No active goals are on file for this person.</Empty>
      )}

      {tab === "Mandate & risk" && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <Card>
            <CardTitle right={<Chip tone={s.mandate.breach ? "red" : "green"}>{s.mandate.breach} breach · {s.mandate.near} near · {s.mandate.pass} pass</Chip>}>Mandate limits</CardTitle>
            <ul className="divide-y divide-line/70">{rules.map((r) => <RuleLine key={`${r.accountId}-${r.ruleId}`} r={r} />)}</ul>
          </Card>
          <div className="space-y-4">
            <Card>
              <CardTitle>Suitability</CardTitle>
              {s.risk.category ? (
                <>
                  <p className="text-[13px] font-medium capitalize text-ink">{words(s.risk.category)}</p>
                  <div className="mt-2 flex justify-between text-[11.5px] text-ink-3"><span>Equity {s.risk.equityPct}%</span><span>cap {s.risk.maxEquityPct ?? "n/a"}%</span></div>
                  <div className="mt-1"><Meter value={s.risk.maxEquityPct ? (s.risk.equityPct / s.risk.maxEquityPct) * 100 : 0} tone={s.risk.withinCap === false ? "rose" : "green"} mark={100} /></div>
                  <p className="mt-2 text-[11.5px] text-ink-4">{s.risk.stale ? `Assessment expired ${s.risk.validUntil}.` : s.risk.validUntil ? `Valid until ${s.risk.validUntil}.` : ""} PMS assets only.</p>
                </>
              ) : <p className="text-[12.5px] text-ink-3">No risk assessment on file.</p>}
            </Card>
            <Card>
              <CardTitle>How the health score is built</CardTitle>
              {s.health.components.length ? (
                <ul className="space-y-2">
                  {s.health.components.map((c) => <li key={c.name} className="flex items-start justify-between gap-3 text-[12px]"><span className="min-w-0 text-ink-2" title={c.why}>{c.name}</span><span className="shrink-0 font-semibold tabular-nums text-rose-600">{c.delta}</span></li>)}
                </ul>
              ) : <p className="text-[12px] text-ink-3">No deductions: a clean 100.</p>}
              <p className="mt-3 text-[10.5px] text-ink-4">Starts at 100. Every deduction is computed from the data; nothing is judged by a model.</p>
            </Card>
          </div>
        </div>
      )}

      {tab === "Market & activity" && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <Card>
            <CardTitle right={<span className="text-[10.5px] text-ink-4">{market?.source}</span>}>Market news for what they hold</CardTitle>
            {intel.length ? <ul>{intel.slice(0, 6).map((i) => <IntelRow key={i.id ?? i.headline} i={i} />)}</ul> : <p className="text-[12.5px] text-ink-3">No market reading yet. Use “Read the market” above.</p>}
            <p className="mt-3 text-[10.5px] leading-snug text-ink-4">Public instrument and sector names only: nothing about this person is sent. Context, not advice; no computed figure changes.</p>
          </Card>
          <Card>
            <CardTitle right={<Activity size={14} className="text-ink-4" />}>Change log</CardTitle>
            {events.length ? (
              <ol className="space-y-3">
                {events.slice(0, 8).map((e) => (
                  <li key={e.id} className="flex gap-2.5">
                    <Chip tone={SEV_TONE[e.severity]}>{e.severity}</Chip>
                    <div className="min-w-0"><p className="text-[12.5px] font-medium leading-snug text-ink">{e.title}</p><p className="text-[10.5px] text-ink-4">{ago(e.createdAt)}</p></div>
                  </li>
                ))}
              </ol>
            ) : <p className="text-[12.5px] text-ink-3">Nothing has changed since monitoring began.</p>}
          </Card>
        </div>
      )}

      {tab === "Records" && (
        <div className="space-y-4">
          <div className="inline-flex rounded-full border border-line bg-white p-1 shadow-chip">
            {RECORD_VIEWS.map((v) => (
              <button key={v} onClick={() => setRecordView(v)} className={cn("focus-ring rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors", recordView === v ? "bg-brand-50 text-brand-700" : "text-ink-3 hover:text-ink")}>{v === "Records" ? "Profile" : v}</button>
            ))}
          </div>
          <RecordsTabs tab={recordView} investorId={s.investorId} />
        </div>
      )}
    </div>
  );
}
