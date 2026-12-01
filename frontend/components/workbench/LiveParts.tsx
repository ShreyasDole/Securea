"use client";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { LiveBook, LiveItem } from "@/lib/use-live";

const inr2 = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "Live · updated 10:42:05", or why there is no live data. Honest about delay and source. */
export function LiveBadge({ live, failed }: { live: LiveBook | null; failed: boolean }) {
  if (!live) return <span className="text-[11px] text-ink-4">{failed ? "Live prices unavailable" : "Fetching live prices…"}</span>;
  const t = new Date(live.fetchedAt).toLocaleTimeString("en-IN", { hour12: false });
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-3" title={`${live.source}. ${live.priced} of ${live.equityPositions} equity positions priced.`}>
      <span className={cn("h-2 w-2 rounded-full", failed ? "bg-amber-400" : live.marketOpen ? "animate-pulse bg-emerald-500" : "bg-slate-400")} />
      {failed ? "Refresh failed, showing last reading" : live.marketOpen ? "Live (delayed)" : "Market closed, last price"} · updated {t}
    </span>
  );
}

/** Live price with the day's change; flashes briefly when the price moves. */
export function LivePrice({ item }: { item?: LiveItem }) {
  const prev = useRef<number | null>(null);
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  const price = item?.livePrice ?? null;
  useEffect(() => {
    if (price != null && prev.current != null && price !== prev.current) {
      setFlash(price > prev.current ? "up" : "down");
      const t = setTimeout(() => setFlash(null), 1200);
      prev.current = price;
      return () => clearTimeout(t);
    }
    prev.current = price;
  }, [price]);
  if (price == null) return <span className="text-[11px] text-ink-4">no live price</span>;
  const ch = item?.dayChangePct;
  return (
    <span className={cn("inline-block rounded px-1 transition-colors duration-700", flash === "up" && "bg-emerald-100", flash === "down" && "bg-rose-100")}>
      <span className="font-medium text-ink">{inr2(price)}</span>
      {ch != null && <span className={cn("ml-1.5 text-[11px]", ch >= 0 ? "text-emerald-600" : "text-rose-600")}>{ch >= 0 ? "+" : ""}{ch.toFixed(2)}%</span>}
    </span>
  );
}

