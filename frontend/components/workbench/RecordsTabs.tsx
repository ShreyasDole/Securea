"use client";

import Link from "next/link";
import { useLivePrices } from "@/lib/use-live";
import { LiveBadge, LivePrice } from "./LiveParts";
import RelationshipGraph, { type GraphData } from "./RelationshipGraph";
import DocumentsTab from "./DocumentsTab";
import { Pill } from "./Parts";
import { Card, CardTitle } from "./ui";
import { useUser } from "@/lib/user-context";
import { crore, useApi } from "@/lib/use-api";
import { cn } from "@/lib/utils";

interface Portfolio {
  asOf: string;
  nav: number;
  unrealisedGainPct: number;
  top: { symbol: string; name: string; value: number; weight: number; gainPct: number; sector: string | null }[];
}
interface TimelineRow { date: string; kind: string; what: string; amount: number | null }
interface Profile {
  investor: any;
  risk: any | null;
  riskStale: boolean;
  financial: any | null;
  goals: any[];
  accounts: any[];
  flags: string[];
  dataConfidence: { score: number };
}

/** Same look as the rest of the Workbench: a compact card with a small caps title. */
function Panel({ title, children }: { title?: string; children: React.ReactNode }) {
  return <Card>{title && <CardTitle>{title}</CardTitle>}{children}</Card>;
}

export const RECORD_TABS = ["Overview", "Holdings", "Records", "Relationships", "Timeline", "Documents"] as const;
export type RecordTab = (typeof RECORD_TABS)[number];

/** The per-client record views that used to live on a separate "Twin Records" page. One client, one place. */
export default function RecordsTabs({ tab, investorId }: { tab: Exclude<RecordTab, "Overview">; investorId: string }) {
  const { me } = useUser();
  const portfolio = useApi<Portfolio>(tab === "Holdings" ? `/api/workbench/investors/${investorId}/portfolio` : null);
  const profile = useApi<Profile>(tab === "Records" ? `/api/workbench/investors/${investorId}` : null);
  const live = useLivePrices(tab === "Holdings" ? `/api/workbench/investors/${encodeURIComponent(investorId)}/live` : null);
  const liveBySym = new Map((live.data?.items ?? []).map((i) => [i.symbol.toUpperCase(), i]));
  const timeline = useApi<TimelineRow[]>(tab === "Timeline" ? `/api/workbench/investors/${investorId}/timeline` : null);
  const graph = useApi<GraphData>(tab === "Relationships" ? `/api/workbench/investors/${investorId}/graph` : null);

  if (tab === "Holdings")
    return (
      <Panel title="Top holdings">
        {portfolio.error ? (
          <p className="text-sm text-ink-3">{portfolio.error}</p>
        ) : !portfolio.data ? (
          <p className="text-sm text-ink-3">Loading…</p>
        ) : (
          <div className="overflow-x-auto">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] text-ink-3">{crore(portfolio.data.nav)} managed as of {portfolio.data.asOf}; {portfolio.data.unrealisedGainPct.toFixed(1)}% gain on cost.</p>
              <LiveBadge live={live.data} failed={live.failed} />
            </div>
            {live.data && live.data.priced > 0 && (
              <p className="mb-3 rounded-xl bg-canvas px-3 py-2 text-[12px] text-ink-2">
                Live equity value {crore(live.data.livePricedValue)}{" "}
                <span className={cn("font-medium", live.data.deltaInr >= 0 ? "text-emerald-600" : "text-rose-600")}>
                  ({live.data.deltaInr >= 0 ? "+" : "−"}{crore(Math.abs(live.data.deltaInr))}{live.data.deltaPct != null ? `, ${live.data.deltaPct >= 0 ? "+" : ""}${live.data.deltaPct.toFixed(2)}%` : ""})
                </span>{" "}
                against the {portfolio.data.asOf} close. Indicative only; the official NAV above is unchanged.
              </p>
            )}
            <table className="w-full min-w-[640px] text-left text-[12px]">
              <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
                <tr><th className="pb-2 font-medium">Instrument</th><th className="pb-2 font-medium">Sector</th><th className="pb-2 font-medium">Value</th><th className="pb-2 font-medium">Gain</th><th className="pb-2 font-medium">Live price</th><th className="pb-2 text-right font-medium">% of NAV</th></tr>
              </thead>
              <tbody>
                {portfolio.data.top.slice(0, 15).map((h) => {
                  const lv = liveBySym.get(h.symbol.toUpperCase());
                  return (
                    <tr key={h.symbol} className="border-t border-line">
                      <td className="py-2 pr-3">
                        <Link href={`/workbench/stocks/${encodeURIComponent(h.symbol)}`} className="focus-ring group block rounded" title={`Open ${h.symbol}: chart, valuation and fundamentals`}>
                          <p className="font-medium text-ink group-hover:text-brand-700 group-hover:underline">{h.name}</p>
                          <p className="text-[11px] text-ink-3">{h.symbol}</p>
                        </Link>
                      </td>
                      <td className="py-2 pr-3 text-ink-2">{h.sector ?? "n/a"}</td>
                      <td className="py-2 pr-3 text-ink-2">{crore(h.value)}</td>
                      <td className={cn("py-2 pr-3", h.gainPct >= 0 ? "text-emerald-600" : "text-rose-600")}>{h.gainPct.toFixed(1)}%</td>
                      <td className="py-2 pr-3"><LivePrice item={lv} /></td>
                      <td className="py-2 text-right font-medium text-ink">{h.weight.toFixed(1)}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    );

  if (tab === "Records") {
    const d = profile.data;
    if (profile.error) return <Panel><p className="text-sm text-rose-600">{profile.error}</p></Panel>;
    if (!d) return <Panel><p className="text-sm text-ink-3">Loading…</p></Panel>;
    return (
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Profile on file">
          <dl className="grid grid-cols-2 gap-3 text-[12.5px]">
            <div><dt className="text-ink-4">Risk category</dt><dd className="font-medium text-ink">{d.risk ? String(d.risk.risk_category).toLowerCase().replace(/_/g, " ") : "none on file"}{d.riskStale && <span className="ml-1"><Pill tone="amber">expired</Pill></span>}</dd></div>
            <div><dt className="text-ink-4">Max equity</dt><dd className="font-medium text-ink">{d.risk?.max_equity_allocation_pct != null ? `${d.risk.max_equity_allocation_pct}%` : "n/a"}</dd></div>
            <div><dt className="text-ink-4">Net worth (CRM)</dt><dd className="font-medium text-ink">{d.financial?.net_worth_inr ? crore(d.financial.net_worth_inr) : "n/a"}</dd></div>
            <div><dt className="text-ink-4">Record confidence</dt><dd className="font-medium text-ink">{d.dataConfidence.score} / 100</dd></div>
          </dl>
          {d.flags.length > 0 && (
            <ul className="mt-4 space-y-1.5 rounded-2xl bg-amber-50/70 p-3.5">
              {d.flags.map((f) => <li key={f} className="text-[12px] text-amber-900">{f}</li>)}
            </ul>
          )}
        </Panel>
        <Panel title="Accounts and goals">
          <ul className="grid gap-2 sm:grid-cols-2">
            {d.accounts.map((a) => (
              <li key={a.account_id} className="rounded-xl border border-line px-3 py-2 text-[12px]">
                <span className="flex items-center justify-between"><b className="font-medium text-ink">{a.account_id}</b><Pill tone={a.status === "ACTIVE" ? "green" : "red"}>{String(a.status).toLowerCase()}</Pill></span>
                <span className="text-ink-3">{a.account_name}</span>
              </li>
            ))}
          </ul>
          <ul className="mt-4 flex flex-wrap gap-2">
            {d.goals.map((g) => (
              <li key={g.goal_id} className="rounded-full bg-canvas px-3 py-1 text-[12px] text-ink-2">
                {g.goal_name}{g.target_amount_inr ? ` · ${crore(g.target_amount_inr)}` : ""}{g.target_date ? ` by ${String(g.target_date).slice(0, 4)}` : ""}
              </li>
            ))}
            {d.goals.length === 0 && <li className="text-[12px] text-ink-3">No goals on file.</li>}
          </ul>
        </Panel>
      </div>
    );
  }

  if (tab === "Relationships")
    return <Panel>{graph.data ? <RelationshipGraph key={investorId} data={graph.data} /> : <p className="text-sm text-ink-3">{graph.error ?? "Loading…"}</p>}</Panel>;

  if (tab === "Timeline")
    return (
      <Panel title="Timeline">
        <ol className="relative space-y-4 border-l border-line pl-5">
          {(timeline.data ?? []).map((e, i) => (
            <li key={i} className="relative">
              <span className="absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-brand-500 shadow" />
              <p className="text-[12.5px] text-ink">{e.what}{e.amount != null ? ` · ${crore(Math.abs(e.amount))}` : ""}</p>
              <p className="text-[11px] text-ink-3">{e.date} · {e.kind.toLowerCase().replace(/_/g, " ")}</p>
            </li>
          ))}
          {timeline.loading && <li className="text-sm text-ink-3">Loading…</li>}
          {timeline.error && <li className="text-sm text-rose-600">{timeline.error}</li>}
        </ol>
      </Panel>
    );

  return <Panel><DocumentsTab key={investorId} investorId={investorId} canUpload={!!me?.capabilities.includes("UPLOAD_DATA")} /></Panel>;
}
