"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Activity, ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, Globe2, Lock, Minus, RefreshCw, ShieldAlert, ShieldCheck, Sparkles, Target, TrendingDown, TrendingUp, Users,
} from "lucide-react";
import { Bar, Button, Panel, Pill } from "@/components/workbench/Parts";
import { API_URL } from "@/lib/api";
import { crore, useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import {
  GOAL_LABEL, GOAL_TONE, HEALTH_LABEL, HEALTH_TONE, ago, initials, pct, pp,
  type GoalState, type Insight, type IntelItem, type RuleState, type Sev, type TwinResponse,
} from "@/lib/clients";
import { cn } from "@/lib/utils";

const SEV_TONE: Record<Sev, "red" | "amber" | "gray"> = { high: "red", medium: "amber", low: "gray" };
const dot = { HEALTHY: "bg-emerald-500", WATCH: "bg-amber-400", AT_RISK: "bg-rose-500" } as const;
const words = (s: string) => s.replace(/_/g, " ").toLowerCase();

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <div className="rounded-2xl border border-line/70 bg-white px-4 py-3">
      <p className="text-[11.5px] text-ink-3">{label}</p>
      <p className="mt-1 text-[20px] font-semibold leading-none text-ink">{value}</p>
      {sub && <p className={cn("mt-1.5 text-[11.5px]", tone === "good" ? "text-emerald-600" : tone === "bad" ? "text-rose-600" : "text-ink-3")}>{sub}</p>}
    </div>
  );
}

function InsightList({ items, tone, empty }: { items: Insight[]; tone: "good" | "bad"; empty: string }) {
  if (!items.length) return <p className="text-[12.5px] text-ink-3">{empty}</p>;
  return (
    <ul className="space-y-3">
      {items.map((it) => (
        <li key={it.id} className="flex gap-3">
          <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", tone === "good" ? "bg-emerald-500" : it.weight >= 3 ? "bg-rose-500" : it.weight === 2 ? "bg-amber-400" : "bg-ink-4")} />
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-ink">{it.title}</p>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-3">{it.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function GoalRow({ g, cagr }: { g: GoalState; cagr: number | null }) {
  const need = g.requiredCagrPct;
  const scale = Math.max(need ?? 0, cagr ?? 0, 1) * 1.15;
  return (
    <li className="py-3.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-ink">{g.name}</p>
          <p className="text-[12px] text-ink-3">{crore(g.target)} {g.targetDate ? `by ${g.targetDate}${g.yearsLeft != null ? ` (${g.yearsLeft} yrs)` : ""}` : "· no target date on file"}</p>
        </div>
        <Pill tone={GOAL_TONE[g.status]}>{GOAL_LABEL[g.status]}</Pill>
      </div>
      {need != null && cagr != null && (
        <div className="mt-2.5 space-y-1.5" aria-label={`Needs ${need}% a year; achieved ${cagr}% a year`}>
          <div className="flex items-center gap-2 text-[11px] text-ink-3"><span className="w-28 shrink-0">Needs</span><div className="flex-1"><Bar value={(need / scale) * 100} tone={g.status === "AT_RISK" ? "rose" : g.status === "STRETCH" ? "amber" : "brand"} /></div><span className="w-20 shrink-0 whitespace-nowrap text-right tabular-nums text-ink-2">{need}% / yr</span></div>
          <div className="flex items-center gap-2 text-[11px] text-ink-3"><span className="w-28 shrink-0">Achieved so far</span><div className="flex-1"><Bar value={(cagr / scale) * 100} /></div><span className="w-20 shrink-0 whitespace-nowrap text-right tabular-nums text-ink-2">{cagr}% / yr</span></div>
        </div>
      )}
      <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">{g.why}</p>
    </li>
  );
}

function RuleRow({ r }: { r: RuleState }) {
  const used = r.limit && r.actual != null && r.operator === "<=" ? Math.min(100, (r.actual / r.limit) * 100) : null;
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 py-2.5">
      <p className="truncate text-[12.5px] text-ink-2">{words(r.ruleType)}{r.offender ? <span className="text-ink-4"> · {r.offender}</span> : null}<span className="text-ink-4"> · {r.strategy}</span></p>
      <div className="flex items-center gap-2">
        <span className="max-w-[220px] truncate text-[12px] tabular-nums text-ink-3" title={r.detail}>{r.limit == null || r.actual == null ? r.detail : `${r.actual}% ${r.operator} ${r.limit}%`}</span>
        <Pill tone={r.status === "BREACH" ? "red" : r.status === "NEAR" ? "amber" : "green"}>{r.status === "PASS" ? "Pass" : r.status === "NEAR" ? "Near" : "Breach"}</Pill>
      </div>
      {used != null && <div className="col-span-2"><Bar value={used} tone={r.status === "BREACH" ? "rose" : r.status === "NEAR" ? "amber" : "brand"} /></div>}
    </div>
  );
}

function IntelCard({ i }: { i: IntelItem }) {
  const Icon = i.sentiment === "negative" ? TrendingDown : i.sentiment === "positive" ? TrendingUp : Minus;
  return (
    <li className="rounded-2xl border border-line/70 p-3.5">
      <div className="flex items-start gap-2.5">
        <Icon size={15} className={cn("mt-0.5 shrink-0", i.sentiment === "negative" ? "text-rose-500" : i.sentiment === "positive" ? "text-emerald-500" : "text-ink-4")} />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium leading-snug text-ink">{i.headline}</p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">{i.summary}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
            <Pill tone={i.impact === "high" ? "red" : i.impact === "medium" ? "amber" : "gray"}>{i.impact} impact</Pill>
            {i.strategy && <span className="rounded-full bg-brand-50 px-2 py-0.5 text-brand-700">via {i.strategy}</span>}
            {i.affects.slice(0, 3).map((a) => <span key={a} className="rounded-full bg-canvas px-2 py-0.5 text-ink-3">{a}</span>)}
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-4">
            <span>{i.sourceMatch === "item" ? "Sources:" : "Sources consulted for this search:"}</span>
            {i.sources.map((s) => (
              <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" className="rounded-full border border-line px-2 py-0.5 text-brand-700 hover:bg-brand-50">{s.title}</a>
            ))}
          </p>
        </div>
      </div>
    </li>
  );
}

export default function ClientTwinPage() {
  const { id } = useParams<{ id: string }>();
  const { userId } = useUser();
  const { data, error, loading, reload } = useApi<TwinResponse>(`/api/clients/${id}/twin`);
  const [busy, setBusy] = useState<null | "check" | "market">(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function refresh(market: boolean) {
    setBusy(market ? "market" : "check");
    setMsg(null);
    try {
      const res = await fetch(`${API_URL}/api/clients/${id}/refresh${market ? "?market=1" : ""}`, { method: "POST", headers: { "x-user-id": userId } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setMsg(market ? "Market read complete for the strategies they hold." : body.changed ? "Twin updated: something changed." : "Checked: nothing has changed.");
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
  const m1 = s.returns.find((r) => r.period === "1M");
  const ytd = s.returns.find((r) => r.period === "YTD");
  const y1 = s.returns.find((r) => r.period === "1Y");
  const full = data.scope === "full";
  const chart = series.map((p) => ({ ...p, label: p.date.slice(0, 7) }));
  const onTrack = s.goals.filter((g) => g.status === "ON_TRACK").length;

  return (
    <div className="space-y-5">
      <Link href="/workbench/twins" className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft size={14} /> All clients</Link>

      {/* The person and the verdict */}
      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 gap-4">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-brand-50 text-[18px] font-semibold text-brand-700">{initials(s.name)}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-semibold text-ink">{s.name}</h1>
                <Pill tone={HEALTH_TONE[s.health.label]}>{HEALTH_LABEL[s.health.label]} · {s.health.score}/100</Pill>
                <Pill tone={s.kycStatus === "VERIFIED" ? "green" : "red"}>KYC {words(s.kycStatus)}</Pill>
              </div>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{s.investorId} · {s.classification ?? s.type}{s.rmName ? ` · relationship manager ${s.rmName}` : ""}</p>
              <p className="mt-4 flex items-start gap-2 text-[14px] leading-relaxed text-ink-2">
                <Sparkles size={15} className="mt-1 shrink-0 text-brand-600" />
                <span>{brief.narrative}</span>
              </p>
              <p className="mt-2 text-[11px] text-ink-4">{brief.narrativeSource === "gemini" ? "Summary written by Gemini from the computed figures below; it adds no numbers of its own." : "Summary assembled from the computed figures below."}</p>
            </div>
          </div>
          {full && monitor && (
            <div className="flex flex-col items-end gap-2">
              <p className="flex items-center gap-1.5 text-[11.5px] text-ink-3"><span className={cn("h-2 w-2 animate-pulse rounded-full", dot[s.health.label])} /> Monitoring · checked {ago(monitor.lastChecked)}</p>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => refresh(false)} disabled={!!busy} className="!px-3 !py-1.5 !text-[12px]"><RefreshCw size={13} className={busy === "check" ? "animate-spin" : ""} /> Re-check</Button>
                <Button variant="ghost" onClick={() => refresh(true)} disabled={!!busy} className="!px-3 !py-1.5 !text-[12px]"><Globe2 size={13} className={busy === "market" ? "animate-pulse" : ""} /> {busy === "market" ? "Reading the market…" : "Read the market"}</Button>
              </div>
              {msg && <p className="max-w-[260px] text-right text-[11.5px] text-ink-3" role="status">{msg}</p>}
            </div>
          )}
        </div>
        {data.note && <p className="mt-4 flex items-start gap-2 rounded-2xl bg-canvas px-4 py-2.5 text-[12px] text-ink-3"><Lock size={13} className="mt-0.5 shrink-0" />{data.note}</p>}
      </Panel>

      {/* Numbers */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Managed with us" value={crore(s.nav)} sub={s.netWorth.pmsSharePct != null ? `${s.netWorth.pmsSharePct}% of ${crore(s.netWorth.netWorthInr ?? 0)} net worth` : `${s.accounts.length} account(s)`} />
        <Stat label="Last month" value={pct(m1?.returnPct)} sub={`${pp(m1?.excessPct)} vs benchmark`} tone={(m1?.excessPct ?? 0) >= 0 ? "good" : "bad"} />
        <Stat label="Year to date" value={pct(ytd?.returnPct)} sub={`${pp(ytd?.excessPct)} vs benchmark`} tone={(ytd?.excessPct ?? 0) >= 0 ? "good" : "bad"} />
        <Stat label="1 year" value={pct(y1?.returnPct)} sub={`${pp(y1?.excessPct)} vs benchmark`} tone={(y1?.excessPct ?? 0) >= 0 ? "good" : "bad"} />
        <Stat label="Goals" value={s.goals.length ? `${onTrack} of ${s.goals.length} on track` : "None set"} tone={s.goals.length && onTrack === s.goals.length ? "good" : s.goals.length ? "bad" : undefined} sub={s.goals.length ? "PMS assets alone" : undefined} />
        <Stat label="Equity vs risk cap" value={`${s.risk.equityPct}%`} sub={s.risk.maxEquityPct != null ? `cap ${s.risk.maxEquityPct}% · ${words(s.risk.category ?? "")}` : "no risk profile"} tone={s.risk.withinCap === false ? "bad" : s.risk.withinCap ? "good" : undefined} />
      </div>

      {/* Where the money sits + goals */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Where their money sits">
          <ul className="divide-y divide-line/70">
            {s.accounts.map((a) => (
              <li key={a.accountId} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-ink">{a.strategy} {a.status === "RESTRICTED" && <Pill tone="amber">Restricted</Pill>}</p>
                    <p className="text-[11.5px] text-ink-3">{a.accountId} · {a.benchmark ?? "no benchmark"}</p>
                  </div>
                  <div className="text-right"><p className="text-[13px] font-semibold tabular-nums text-ink">{crore(a.nav)}</p><p className="text-[11.5px] text-ink-3">{a.sharePct}% of their money</p></div>
                </div>
                <div className="mt-2"><Bar value={a.sharePct} /></div>
                <p className="mt-1.5 text-[11.5px] text-ink-3">Since start {pct(a.returnSincePct)} vs {pct(a.benchmarkSincePct)} benchmark{a.restrictionNote ? ` · ${a.restrictionNote}` : ""}</p>
              </li>
            ))}
          </ul>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line/70 pt-3 text-[12px] text-ink-3">
            <p>Largest position<br /><span className="text-[14px] font-semibold text-ink">{s.concentration.top1 ? `${s.concentration.top1.symbol} ${s.concentration.top1.weight}%` : "n/a"}</span></p>
            <p>Top five<br /><span className="text-[14px] font-semibold text-ink">{s.concentration.top5Pct}%</span></p>
            <p>Main asset class<br /><span className="text-[14px] font-semibold text-ink">{s.allocation.assetClass[0] ? `${s.allocation.assetClass[0].name} ${s.allocation.assetClass[0].weight}%` : "n/a"}</span></p>
            <p>Main sector<br /><span className="text-[14px] font-semibold text-ink">{s.concentration.topSector ? `${s.concentration.topSector.name} ${s.concentration.topSector.weight}%` : "n/a"}</span></p>
          </div>
        </Panel>

        <Panel title="Their goals" action={<Target size={16} className="text-brand-600" />}>
          {s.goals.length ? (
            <>
              <ul className="divide-y divide-line/70">{s.goals.map((g) => <GoalRow key={g.goalId} g={g} cagr={s.historicalCagrPct} />)}</ul>
              <p className="mt-4 text-[11px] leading-relaxed text-ink-4">Indicative. Assumes the assets we manage alone fund each goal with no further deposits; their other assets are not modelled. “On track” means the return needed is under 80% of what the money has compounded at; “a stretch” up to 125%; beyond that “at risk”.</p>
            </>
          ) : <p className="text-[12.5px] text-ink-3">No active goals are on file for this person.</p>}
        </Panel>
      </div>

      {/* What happened + chart */}
      <div className="grid gap-5 lg:grid-cols-5">
        <Panel title="What happened" className="lg:col-span-2">
          <ul className="space-y-2.5">{brief.whatHappened.map((t, i) => <li key={i} className="text-[13px] leading-relaxed text-ink-2">{t}</li>)}</ul>
          <div className="mt-5 border-t border-line/70 pt-4">
            <p className="mb-3 text-[12px] font-medium text-ink-3">Trends</p>
            <ul className="space-y-3">
              {brief.trends.map((t) => {
                const Icon = t.direction === "up" ? ArrowUpRight : t.direction === "down" ? ArrowDownRight : ArrowRight;
                return (
                  <li key={t.id} className="flex gap-2.5">
                    <Icon size={15} className="mt-0.5 shrink-0 text-ink-3" />
                    <div><p className="text-[12.5px] font-medium text-ink">{t.label}</p><p className="text-[12px] leading-relaxed text-ink-3">{t.detail}</p></div>
                  </li>
                );
              })}
            </ul>
          </div>
        </Panel>

        <Panel title="Growth of 100 vs their benchmark" className="lg:col-span-3">
          <div className="h-64" role="img" aria-label="Growth of their money versus the blended benchmark since they started">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                <defs><linearGradient id="pf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2F6BFF" stopOpacity={0.2} /><stop offset="1" stopColor="#2F6BFF" stopOpacity={0} /></linearGradient></defs>
                <CartesianGrid stroke="#EEF0F4" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: "#9AA3B2" }} tickLine={false} axisLine={false} minTickGap={28} />
                <YAxis domain={["auto", "auto"]} tick={{ fontSize: 10.5, fill: "#9AA3B2" }} tickLine={false} axisLine={false} width={44} />
                <Tooltip formatter={(v, n) => [typeof v === "number" ? v.toFixed(1) : String(v ?? ""), String(n)]} contentStyle={{ borderRadius: 12, border: "1px solid #E6E8EE", fontSize: 12 }} />
                <Area type="monotone" dataKey="portfolioIdx" name="Their money" stroke="#2F6BFF" strokeWidth={2.2} fill="url(#pf)" dot={false} />
                <Line type="monotone" dataKey="benchmarkIdx" name="Blended benchmark" stroke="#9AA3B2" strokeWidth={1.8} strokeDasharray="5 4" dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-2 text-[11px] text-ink-4">Monthly time-weighted returns across all their accounts, linked; deposits and withdrawals excluded. The dashed line blends each strategy’s benchmark by how much they hold in it. Max drawdown {pct(s.maxDrawdownPct)}.</p>
        </Panel>
      </div>

      {/* Strengths and weaknesses */}
      <div className="grid gap-5 md:grid-cols-2">
        <Panel title="Strengths right now" action={<ShieldCheck size={16} className="text-emerald-500" />}><InsightList items={brief.strengths} tone="good" empty="No clear strengths stand out on the current data." /></Panel>
        <Panel title="Weaknesses right now" action={<ShieldAlert size={16} className="text-rose-500" />}><InsightList items={brief.weaknesses} tone="bad" empty="No weaknesses detected on the current data." /></Panel>
      </div>

      {/* Decisions */}
      {brief.actions.length > 0 && (
        <Panel title="What to do about it" action={<span className="text-[11.5px] text-ink-4">Opens the chat with the request filled in. Nothing executes without approval.</span>}>
          <ul className="divide-y divide-line/70">
            {brief.actions.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0"><p className="text-[13px] font-medium text-ink">{a.title}</p><p className="text-[12px] text-ink-3">{a.why}</p></div>
                <Link href={`/?ask=${encodeURIComponent(a.chatPrompt)}`} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-3.5 py-1.5 text-[12px] font-medium text-brand-700 hover:bg-brand-50">Take this to chat <ArrowRight size={13} /></Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {/* Risk, mandate, health, family */}
      <div className="grid gap-5 md:grid-cols-2">
        <Panel title="Suitability and mandate limits">
          <div className="mb-3 rounded-2xl bg-canvas px-4 py-3 text-[12.5px] text-ink-2">
            {s.risk.category ? <>Risk profile <b>{words(s.risk.category)}</b>, equity cap {s.risk.maxEquityPct ?? "n/a"}%, currently {s.risk.equityPct}% in equity{s.risk.stale ? ` · expired ${s.risk.validUntil}` : s.risk.validUntil ? ` · valid until ${s.risk.validUntil}` : ""}.</> : "No risk assessment on file."}
          </div>
          <div className="divide-y divide-line/70">{s.mandate.rules.map((r) => <RuleRow key={`${r.accountId}-${r.ruleId}`} r={r} />)}</div>
        </Panel>
        <div className="space-y-5">
          <Panel title="How the health score is built">
            <p className="mb-3 text-[12px] text-ink-3">Starts at 100. Every deduction is computed from the data; nothing is judged by a model.</p>
            {s.health.components.length ? (
              <ul className="space-y-2.5">
                {s.health.components.map((c, i) => (
                  <li key={i} className="flex items-start justify-between gap-3 text-[12.5px]">
                    <span className="min-w-0"><span className="font-medium text-ink">{c.name}</span><span className="block text-ink-3">{c.why}</span></span>
                    <span className="shrink-0 font-semibold tabular-nums text-rose-600">{c.delta}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[12.5px] text-ink-3">No deductions.</p>}
          </Panel>
          {s.relationships.length > 0 && (
            <Panel title="Family and related parties" action={<Users size={15} className="text-ink-4" />}>
              <ul className="space-y-2">
                {s.relationships.map((r, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 text-[12.5px]">
                    <span className="text-ink-2">{r.name} <span className="text-ink-4">· {words(r.type)}</span></span>
                    {r.investorId && <Link href={`/workbench/twins/${r.investorId}`} className="focus-ring rounded-full text-brand-700 hover:underline">Open twin</Link>}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>

      {/* Market + events */}
      {full && (
        <div className="grid gap-5 lg:grid-cols-5">
          <Panel title="Market intelligence for what they hold" className="lg:col-span-3" action={<span className="text-[11px] text-ink-4">{market?.source}</span>}>
            {intel.length ? <ul className="space-y-3">{intel.map((i) => <IntelCard key={i.id ?? i.headline} i={i} />)}</ul> : (
              <p className="text-[12.5px] leading-relaxed text-ink-3">{market?.lastAttempt ? "The last search found nothing relevant that could be backed by source pages." : "No market reading yet."} Use “Read the market” to search the web for news that bears on the strategies they hold.</p>
            )}
            <p className="mt-3 text-[11px] leading-relaxed text-ink-4">
              Fetched live via Google Search grounding for {market?.strategies.join(", ")}; only items with source pages are kept. {market?.lastOk ? `Last read ${ago(market.lastOk)}; refreshes about every ${Math.round(market.refreshEveryMs / 3600_000)} h.` : ""} Only public instrument and sector names are sent: nothing about this person. This is context, not advice, and it does not change any computed figure.
            </p>
          </Panel>
          <Panel title="Change log" className="lg:col-span-2" action={<Activity size={15} className="text-ink-4" />}>
            {events.length ? (
              <ol className="space-y-3">
                {events.map((e) => (
                  <li key={e.id} className="flex gap-2.5">
                    <Pill tone={SEV_TONE[e.severity]}>{e.severity}</Pill>
                    <div className="min-w-0"><p className="text-[12.5px] font-medium leading-snug text-ink">{e.title}</p><p className="mt-0.5 line-clamp-2 text-[11.5px] text-ink-3">{e.detail}</p><p className="mt-0.5 text-[10.5px] text-ink-4">{ago(e.createdAt)}</p></div>
                  </li>
                ))}
              </ol>
            ) : <p className="text-[12.5px] text-ink-3">Nothing has changed since monitoring began.</p>}
          </Panel>
        </div>
      )}
    </div>
  );
}
