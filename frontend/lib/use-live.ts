"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useUser } from "@/lib/user-context";

export interface LiveItem {
  symbol: string;
  livePrice: number | null;
  dayChangePct: number | null;
  quoteTime: string | null;
  eodValue: number;
  liveValue: number | null;
  deltaInr: number | null;
}
export interface LiveBook {
  source: string;
  fetchedAt: string;
  marketOpen: boolean;
  priced: number;
  equityPositions: number;
  eodPricedValue: number;
  livePricedValue: number;
  deltaInr: number;
  deltaPct: number | null;
  items: LiveItem[];
}

/** Polls the live-price overlay. Keeps the last good reading if a refresh fails, and pauses while the tab is hidden. */
export function useLivePrices(path: string | null, everyMs = 30_000) {
  const { userId } = useUser();
  const [data, setData] = useState<LiveBook | null>(null);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    if (!path) return;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      if (document.hidden) return schedule();
      try {
        const d = await api<LiveBook>(path, userId);
        if (alive.current) {
          setData(d);
          setFailed(false);
        }
      } catch {
        if (alive.current) setFailed(true);
      }
      schedule();
    };
    const schedule = () => {
      if (alive.current) timer = setTimeout(load, everyMs);
    };
    load();
    return () => {
      alive.current = false;
      clearTimeout(timer);
    };
  }, [path, userId, everyMs]);

  return { data, failed };
}
