"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Briefcase, Coins, Layers, ShieldAlert, TrendingDown, TrendingUp, Users } from "lucide-react";
import Recommendations from "@/components/workbench/Recommendations";
import IdeasPanel from "@/components/workbench/IdeasPanel";
import { LiveBadge, LivePrice } from "@/components/workbench/LiveParts";
import { useLivePrices } from "@/lib/use-live";
import { Avatar, Card, CardTitle, Chip, Donut, Meter, Tabs, Tile, type Slice } from "@/components/workbench/ui";
import { STAGE_TONE, type DecisionRow } from "@/lib/decisions";
import { pct, pp } from "@/lib/clients";
import { crore, useApi } from "@/lib/use-api";
import { cn } from "@/lib/utils";

interface PortfolioDetail {
  portfolioId: string; name: string; description: string; assetClass: string; pmName: string | null; benchmark: string | null;
  fees: { managementPct: number; performancePct: number; hurdlePct: number }; minInvestment: number;
  asOf: string; aum: number; cashPct: number; positions: number; unrealisedGainPct: number;
  returns: { period: string; returnPct: number; benchmarkPct: number | null; excessPct: number | null }[];
  allocation: { assetClass: Slice[]; sector: Slice[]; marketCap: Slice[] };
  top: { symbol: string; name: string; value: number; weight: number; gainPct: number; sector: string | null }[];
  mandate: { ruleId: string; accountId: string; ruleType: string; scope: string; operator: string; limit: number | null; actual: number | null; status: "PASS" | "NEAR" | "BREACH"; severity: "HARD" | "SOFT"; offender: string | null; detail: string }[];
  clients: { investorId: string; name: string; accountId: string; status: string; nav: number }[];
  clientCount: number; canSeeClients: boolean;
}

const ALL_TABS = ["Overview", "Ideas", "Holdings", "Mandate", "Clients"] as const;
type Tab = (typeof ALL_TABS)[number];
const PERIOD_LABEL: Record<string, string> = { "1M": "1 month", "3M": "3 months", "6M": "6 months", YTD: "Year to date", "1Y": "1 year", SI: "Since start" };
const RANK = { BREACH: 0, NEAR: 1, PASS: 2 } as const;
const words = (s: string) => s.replace(/_/g, " ").toLowerCase();

function Proposals({ portfolioId }: { portfolioId: string }) {
  const live = useApi<DecisionRow[]>("/api/decisions?scope=open");
  const here = (live.data ?? []).filter((d) => d.portfolioId === portfolioId);
  if (!here.length) return null;
  return (
    <Card pad="p-4">
      <CardTitle>Decisions in flight</CardTitle>
      <ul className="divide-y divide-line/60">
        {here.map((d) => (
          <li key={d.id}>
            <Link href={`/workbench/decisions/${d.id}`} className="focus-ring group flex items-center justify-between gap-3 rounded-lg py-2">
              <span className="min-w-0 truncate text-[12.5px] font-medium text-ink">{d.title} <span className="font-normal text-ink-4">· {d.id}</span></span>
              <Chip tone={STAGE_TONE[d.stage]}>{d.stageLabel}</Chip>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function PortfolioPage() {
  const { id } = useParams<{ id: string }>();
  const { data: d, error, loading } = useApi<PortfolioDetail>(`/api/portfolios/${id}`);
  const [tab, setTab] = useState<Tab>("Overview");
  const live = useLivePrices(tab === "Holdings" ? `/api/portfolios/${id}/live` : null);
  const liveBySym = new Map((live.data?.items ?? []).map((i) => [i.symbol.toUpperCase(), i]));

  if (loading && !d) return <p className="py-20 text-center text-sm text-ink-3">Reading the portfolio…</p>;
  if (error || !d) return <p className="py-20 text-center text-sm text-rose-600">{error ?? "Not found"}</p>;

  const tabs = ALL_TABS.filter((t) => t !== "Clients" || d.canSeeClients);
  const rules = [...d.mandate].sort((a, b) => RANK[a.status] - RANK[b.status]);
  const breaches = rules.filter((r) => r.status === "BREACH").length;
  const near = rules.filter((r) => r.status === "NEAR").length;
  const y1 = d.returns.find((r) => r.period === "1Y");

  return (
    <div className="space-y-4">
      <Link href="/workbench/clients?view=portfolios" className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft size={14} /> Clients &amp; Portfolios</Link>

      <Card pad="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-glow"><Briefcase size={24} /></span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">{d.name}</h1>
                {breaches > 0 ? <Chip tone="red"><ShieldAlert size={10} />{breaches} breach{breaches > 1 ? "es" : ""}</Chip> : near > 0 ? <Chip tone="amber">{near} near limit</Chip> : <Chip tone="green">Within mandate</Chip>}
              </div>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{d.portfolioId} · {d.assetClass.toLowerCase()} · PM {d.pmName ?? "unassigned"} · benchmark {d.benchmark ?? "none"}</p>
            </div>
          </div>
          <p className="max-w-md text-[12.5px] leading-relaxed text-ink-3">{d.description}</p>
        </div>
      </Card>

      <Recommendations path={`/api/portfolios/${d.portfolioId}/recommendations`} onOpenTab={(t) => ALL_TABS.includes(t as Tab) && setTab(t as Tab)} />
      <Proposals portfolioId={d.portfolioId} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Assets under management" value={crore(d.aum)} sub={`as of ${d.asOf}`} tone="blue" icon={Coins} />
        <Tile label="1-year return" value={pct(y1?.returnPct, 1)} sub={`${pp(y1?.excessPct)} vs benchmark`} subTone={(y1?.excessPct ?? 0) >= 0 ? "good" : "bad"} tone={(y1?.excessPct ?? 0) >= 0 ? "green" : "red"} icon={(y1?.excessPct ?? 0) >= 0 ? TrendingUp : TrendingDown} />
        <Tile label="Clients" value={d.clientCount} sub={`${d.positions} positions`} tone="violet" icon={Users} />
        <Tile label="Fees" value={`${d.fees.managementPct}%`} sub={d.fees.performancePct ? `+ ${d.fees.performancePct}% over ${d.fees.hurdlePct}%` : "no performance fee"} tone="amber" icon={Layers} />
      </div>

      <Tabs tabs={tabs} value={tab} onChange={setTab} counts={{ Mandate: breaches || undefined, Clients: d.clientCount } as Partial<Record<Tab, number>>} />

      {tab === "Overview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {d.returns.map((r) => (
              <Card key={r.period} pad="p-3.5">
                <p className="text-[11px] text-ink-3">{PERIOD_LABEL[r.period] ?? r.period}</p>
                <p className="mt-0.5 text-[19px] font-semibold tracking-tight text-ink">{pct(r.returnPct, 1)}</p>
                <p className="text-[11px] text-ink-4">bm {pct(r.benchmarkPct, 1)}</p>
                <p className={cn("text-[11.5px] font-medium", (r.excessPct ?? 0) >= 0 ? "text-emerald-600" : "text-rose-600")}>{pp(r.excessPct)}</p>
              </Card>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <Card><CardTitle>Asset class</CardTitle><Donut slices={d.allocation.assetClass} size={96} /></Card>
            <Card><CardTitle>Sector</CardTitle><Donut slices={d.allocation.sector} size={96} /></Card>
            <Card><CardTitle>Market cap</CardTitle><Donut slices={d.allocation.marketCap} size={96} /></Card>
          </div>
        </div>
      )}

      {tab === "Ideas" && <IdeasPanel portfolioId={d.portfolioId} />}

      {tab === "Holdings" && (
        <Card>
          <CardTitle right={<span className="flex items-center gap-3"><LiveBadge live={live.data} failed={live.failed} /><span className="text-[11px] text-ink-4">{crore(d.aum)} · {d.cashPct.toFixed(1)}% cash</span></span>}>Largest positions</CardTitle>
          {live.data && live.data.priced > 0 && (
            <p className="mb-3 rounded-xl bg-canvas px-3 py-2 text-[12px] text-ink-2">
              Live equity value {crore(live.data.livePricedValue)}{" "}
              <span className={cn("font-medium", live.data.deltaInr >= 0 ? "text-emerald-600" : "text-rose-600")}>
                ({live.data.deltaInr >= 0 ? "+" : "−"}{crore(Math.abs(live.data.deltaInr))}{live.data.deltaPct != null ? `, ${live.data.deltaPct >= 0 ? "+" : ""}${live.data.deltaPct.toFixed(2)}%` : ""})
              </span>{" "}
              against the {d.asOf} close. Indicative only; the official NAV is unchanged.
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[12px]">
              <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
                <tr><th className="pb-2 font-medium">Instrument</th><th className="pb-2 font-medium">Sector</th><th className="pb-2 text-right font-medium">Value</th><th className="pb-2 text-right font-medium">Gain</th><th className="pb-2 pl-4 font-medium">Live price</th><th className="w-40 pb-2 pl-4 font-medium">% of NAV</th></tr>
              </thead>
              <tbody>
                {d.top.slice(0, 12).map((h) => (
                  <tr key={h.symbol} className="border-t border-line/70 hover:bg-canvas/60">
                    <td className="py-2.5 pr-3">
                      <Link href={`/workbench/stocks/${encodeURIComponent(h.symbol)}`} className="focus-ring group inline-flex items-center gap-2 rounded" title={`Open ${h.symbol}: chart, valuation and fundamentals`}>
                        <span>
                          <span className="block font-medium text-ink group-hover:text-brand-700 group-hover:underline">{h.name}</span>
                          <span className="block text-[11px] text-ink-3">{h.symbol}</span>
                        </span>
                        <ArrowRight size={13} className="text-ink-4 opacity-0 transition-opacity group-hover:opacity-100" />
                      </Link>
                    </td>
                    <td className="py-2.5 pr-3 text-ink-2">{h.sector ?? "n/a"}</td>
                    <td className="py-2.5 text-right tabular-nums text-ink-2">{crore(h.value)}</td>
                    <td className={cn("py-2.5 text-right tabular-nums", h.gainPct >= 0 ? "text-emerald-600" : "text-rose-600")}>{h.gainPct.toFixed(1)}%</td>
                    <td className="py-2.5 pl-4"><LivePrice item={liveBySym.get(h.symbol.toUpperCase())} /></td>
                    <td className="py-2.5 pl-4"><div className="flex items-center gap-2"><div className="flex-1"><Meter value={h.weight * 4} /></div><span className="w-10 text-right font-medium tabular-nums text-ink">{h.weight.toFixed(1)}%</span></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === "Mandate" && (
        <Card>
          <CardTitle right={<Chip tone={breaches ? "red" : "green"}>{breaches} breach · {near} near · {rules.length - breaches - near} pass</Chip>}>Mandate rules</CardTitle>
          <ul className="divide-y divide-line/70">
            {rules.map((r) => {
              const used = r.limit && r.actual != null && r.operator === "<=" ? (r.actual / r.limit) * 100 : null;
              return (
                <li key={`${r.ruleId}-${r.accountId}`} className="py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-[12.5px] text-ink-2">{words(r.ruleType)}{r.offender ? <span className="text-ink-4"> · {r.offender}</span> : null} <span className="text-ink-4">· {r.accountId}</span></p>
                    <span className="flex shrink-0 items-center gap-2 text-[11.5px] tabular-nums text-ink-3">{r.actual != null && r.limit != null ? `${r.actual}% / ${r.limit}%` : ""}<Chip tone={r.status === "BREACH" ? "red" : r.status === "NEAR" ? "amber" : "green"}>{r.status === "PASS" ? "Pass" : r.status === "NEAR" ? "Near" : "Breach"}</Chip></span>
                  </div>
                  {used != null && <div className="mt-1.5"><Meter value={used} mark={100} tone={r.status === "BREACH" ? "rose" : r.status === "NEAR" ? "amber" : "green"} /></div>}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {tab === "Clients" && (
        <Card pad="p-2">
          <ul className="divide-y divide-line/60">
            {d.clients.map((c) => (
              <li key={c.accountId}>
                <Link href={`/workbench/clients/${c.investorId}`} className="focus-ring group flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-canvas/60">
                  <Avatar name={c.name} size={36} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium text-ink">{c.name}</span><span className="block text-[11px] text-ink-3">{c.investorId} · {c.accountId}</span></span>
                  <span className="text-[13px] font-semibold tabular-nums text-ink">{crore(c.nav)}</span>
                  <ArrowRight size={14} className="text-ink-4 group-hover:text-brand-600" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
