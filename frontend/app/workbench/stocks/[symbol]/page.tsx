"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowLeft } from "lucide-react";
import { Card, CardTitle, Chip } from "@/components/workbench/ui";
import { crore } from "@/lib/use-api";
import { usePolledApi } from "@/lib/use-polled";
import { cn } from "@/lib/utils";

const RANGES = ["1D", "1M", "6M", "1Y", "5Y"] as const;
type Range = (typeof RANGES)[number];

interface Stock {
  symbol: string;
  source: string;
  fetchedAt: string;
  marketOpen: boolean;
  name: string;
  exchange: string;
  currency: string;
  profile: { sector: string | null; industry: string | null; website: string | null; employees: number | null; summary: string | null };
  quote: { price: number | null; previousClose: number | null; change: number | null; changePct: number | null; dayHigh: number | null; dayLow: number | null; week52High: number | null; week52Low: number | null; volume: number | null; marketCap: number | null; quoteTime: string | null };
  valuation: { trailingPE: number | null; forwardPE: number | null; priceToBook: number | null; eps: number | null; bookValue: number | null; dividendYieldPct: number | null; beta: number | null; priceToSales: number | null };
  fundamentals: { revenue: number | null; revenueGrowthPct: number | null; grossMarginPct: number | null; operatingMarginPct: number | null; profitMarginPct: number | null; roePct: number | null; roaPct: number | null; debtToEquity: number | null; currentRatio: number | null; freeCashflow: number | null; totalCash: number | null; totalDebt: number | null };
  range: string;
  history: { t: string; close: number }[];
  fundamentalsAvailable: boolean;
}

const rs = (n: number | null) => (n == null ? "n/a" : `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const x = (n: number | null, d = 2) => (n == null ? "n/a" : n.toFixed(d));
const pc = (n: number | null) => (n == null ? "n/a" : `${n.toFixed(1)}%`);
const cr = (n: number | null) => (n == null ? "n/a" : crore(n));

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-xl bg-canvas px-3 py-2.5" title={hint}>
      <p className="text-[11px] text-ink-3">{label}</p>
      <p className="mt-0.5 text-[14px] font-semibold text-ink">{value}</p>
    </div>
  );
}

export default function StockPage() {
  const { symbol } = useParams<{ symbol: string }>();
  const router = useRouter();
  const sym = decodeURIComponent(String(symbol)).toUpperCase();
  const [range, setRange] = useState<Range>("1Y");
  // refreshes itself: every 15s while the market is open, every minute when it is closed
  const { data, error, loading, failed } = usePolledApi<Stock>(`/api/market/stocks/${encodeURIComponent(sym)}?range=${range}`, (d) => (d?.marketOpen === false ? 60_000 : 15_000));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const price = data?.quote.price ?? null;
  const prevPrice = useRef<number | null>(null);
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  useEffect(() => {
    if (price != null && prevPrice.current != null && price !== prevPrice.current) {
      setFlash(price > prevPrice.current ? "up" : "down");
      const t = setTimeout(() => setFlash(null), 1500);
      prevPrice.current = price;
      return () => clearTimeout(t);
    }
    prevPrice.current = price;
  }, [price]);
  const ageSec = data?.quote.quoteTime ? Math.max(0, Math.round((now - Date.parse(data.quote.quoteTime)) / 1000)) : null;
  const ageText = ageSec == null ? "" : ageSec < 90 ? `${ageSec}s ago` : ageSec < 5400 ? `${Math.round(ageSec / 60)} min ago` : "";

  const chart = useMemo(() => (data?.history ?? []).map((p) => ({ t: p.t, close: p.close })), [data]);
  const up = (chart.at(-1)?.close ?? 0) >= (chart[0]?.close ?? 0);
  const color = up ? "#059669" : "#e11d48";
  const retPct = chart.length > 1 ? ((chart[chart.length - 1].close - chart[0].close) / chart[0].close) * 100 : null;
  const fmtT = (t: string) => new Date(t).toLocaleDateString("en-IN", range === "1D" ? { hour: "2-digit", minute: "2-digit" } : range === "5Y" ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" });

  return (
    <div className="space-y-4">
      <button onClick={() => router.back()} className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft size={14} /> Back</button>

      {loading && !data && <p className="py-16 text-center text-sm text-ink-3">Loading {sym}…</p>}
      {error && !data && (
        <Card><p className="text-[13px] text-rose-600" role="alert">{error}</p><Link href="/workbench/clients" className="mt-2 inline-block text-[12px] text-brand-700 hover:underline">Back to clients</Link></Card>
      )}

      {data && (
        <>
          <Card pad="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">{data.name}</h1>
                  <Chip tone="blue">{data.exchange}: {data.symbol}</Chip>
                  {data.profile.sector && <Chip tone="gray">{data.profile.sector}</Chip>}
                </div>
                {data.profile.industry && <p className="mt-0.5 text-[12.5px] text-ink-3">{data.profile.industry}</p>}
              </div>
              <div className="text-right">
                <p className={cn("inline-block rounded-lg px-2 text-[26px] font-semibold leading-tight text-ink transition-colors duration-700", flash === "up" && "bg-emerald-100", flash === "down" && "bg-rose-100")}>{rs(data.quote.price)}</p>
                {data.quote.change != null && data.quote.changePct != null && (
                  <p className={cn("text-[13px] font-medium", data.quote.change >= 0 ? "text-emerald-600" : "text-rose-600")}>
                    {data.quote.change >= 0 ? "+" : ""}{data.quote.change.toFixed(2)} ({data.quote.changePct >= 0 ? "+" : ""}{data.quote.changePct.toFixed(2)}%) today
                  </p>
                )}
                <p className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-ink-4">
                  <span className={cn("h-1.5 w-1.5 rounded-full", failed ? "bg-amber-400" : data.marketOpen ? "animate-pulse bg-emerald-500" : "bg-slate-400")} />
                  {failed ? "Refresh failed, showing the last price" : data.marketOpen ? "Live" : "Market closed"}
                  {data.quote.quoteTime ? ` · last trade ${new Date(data.quote.quoteTime).toLocaleString("en-IN", data.marketOpen ? { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}${data.marketOpen && ageText ? ` (${ageText})` : ""}` : ""}
                  {data.marketOpen && !failed ? " · updates every 15s" : ""}
                </p>
              </div>
            </div>
          </Card>

          <Card>
            <CardTitle
              right={
                <div className="flex gap-1" role="tablist" aria-label="Chart range">
                  {RANGES.map((r) => (
                    <button key={r} role="tab" aria-selected={range === r} onClick={() => setRange(r)} className={cn("focus-ring rounded-full px-2.5 py-1 text-[11.5px] font-medium", range === r ? "bg-brand-500 text-white" : "text-ink-3 hover:bg-canvas")}>{r}</button>
                  ))}
                </div>
              }
            >
              Price{retPct != null ? <span className={cn("ml-2 text-[11.5px] font-medium normal-case tracking-normal", retPct >= 0 ? "text-emerald-600" : "text-rose-600")}>{retPct >= 0 ? "+" : ""}{retPct.toFixed(1)}% over {range}</span> : null}
            </CardTitle>
            {chart.length ? (
              <div className={cn("h-72 w-full transition-opacity", data.range !== range && "opacity-50")}>
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chart} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
                    <defs>
                      <linearGradient id="px" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.25} /><stop offset="100%" stopColor={color} stopOpacity={0} /></linearGradient>
                    </defs>
                    <CartesianGrid stroke="#EEF0F4" vertical={false} />
                    <XAxis dataKey="t" tickFormatter={fmtT} tick={{ fontSize: 11, fill: "#6B7588" }} axisLine={false} tickLine={false} minTickGap={48} />
                    <YAxis domain={["auto", "auto"]} tick={{ fontSize: 11, fill: "#6B7588" }} axisLine={false} tickLine={false} width={56} tickFormatter={(v) => `₹${Math.round(Number(v)).toLocaleString("en-IN")}`} />
                    <Tooltip labelFormatter={(t) => new Date(String(t)).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: range === "1D" ? "2-digit" : undefined, minute: range === "1D" ? "2-digit" : undefined })} formatter={(v) => [rs(Number(v)), "Close"]} />
                    <Area type="monotone" dataKey="close" stroke={color} strokeWidth={2} fill="url(#px)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="py-10 text-center text-[12.5px] text-ink-3">No price history for this range.</p>
            )}
          </Card>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardTitle>Trading</CardTitle>
              <div className="grid grid-cols-2 gap-2">
                <Stat label="Day range" value={`${x(data.quote.dayLow)} – ${x(data.quote.dayHigh)}`} />
                <Stat label="52-week range" value={`${x(data.quote.week52Low)} – ${x(data.quote.week52High)}`} />
                <Stat label="Previous close" value={rs(data.quote.previousClose)} />
                <Stat label="Volume" value={data.quote.volume != null ? data.quote.volume.toLocaleString("en-IN") : "n/a"} />
                <Stat label="Market cap" value={cr(data.quote.marketCap)} />
                <Stat label="Beta" value={x(data.valuation.beta)} hint="How much the stock moves against the market. Above 1 is more volatile." />
              </div>
            </Card>
            <Card>
              <CardTitle>Valuation</CardTitle>
              <div className="grid grid-cols-2 gap-2">
                <Stat label="P/E (trailing)" value={x(data.valuation.trailingPE, 1)} hint="Price divided by the last 12 months of earnings per share." />
                <Stat label="P/E (forward)" value={x(data.valuation.forwardPE, 1)} hint="Price divided by expected next-year earnings." />
                <Stat label="Price / book" value={x(data.valuation.priceToBook, 2)} />
                <Stat label="EPS (trailing)" value={rs(data.valuation.eps)} />
                <Stat label="Book value / share" value={rs(data.valuation.bookValue)} />
                <Stat label="Dividend yield" value={data.valuation.dividendYieldPct != null ? `${data.valuation.dividendYieldPct.toFixed(2)}%` : "n/a"} />
              </div>
            </Card>
            <Card>
              <CardTitle>Fundamentals</CardTitle>
              <div className="grid grid-cols-2 gap-2">
                <Stat label="Revenue (12m)" value={cr(data.fundamentals.revenue)} />
                <Stat label="Revenue growth" value={pc(data.fundamentals.revenueGrowthPct)} />
                <Stat label="Operating margin" value={pc(data.fundamentals.operatingMarginPct)} />
                <Stat label="Profit margin" value={pc(data.fundamentals.profitMarginPct)} />
                <Stat label="Return on equity" value={pc(data.fundamentals.roePct)} />
                <Stat label="Debt / equity" value={x(data.fundamentals.debtToEquity, 1)} hint="Yahoo reports this as a percentage-style ratio; compare within the same sector." />
                <Stat label="Free cash flow" value={cr(data.fundamentals.freeCashflow)} />
                <Stat label="Current ratio" value={x(data.fundamentals.currentRatio)} />
              </div>
            </Card>
          </div>

          {!data.fundamentalsAvailable && <p className="text-[12px] text-amber-700">Valuation and fundamentals could not be fetched right now. The price and chart above are still live.</p>}

          {data.profile.summary && (
            <Card>
              <CardTitle right={data.profile.website ? <a href={data.profile.website} target="_blank" rel="noreferrer" className="text-[11.5px] font-medium text-brand-700 hover:underline">Website</a> : undefined}>About</CardTitle>
              <p className="line-clamp-4 text-[12.5px] leading-relaxed text-ink-2">{data.profile.summary}</p>
              {data.profile.employees != null && <p className="mt-2 text-[11.5px] text-ink-4">{data.profile.employees.toLocaleString("en-IN")} employees</p>}
            </Card>
          )}

          <p className="text-center text-[11px] text-ink-4">{data.source}. Estimates, not advice. Figures are not part of the official NAV and can lag the exchange.</p>
        </>
      )}
    </div>
  );
}
