"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useUser } from "@/lib/user-context";

/**
 * Like useApi, but refreshes itself. The last good reading stays on screen while a refresh runs or fails (no flicker, no blanking),
 * and polling pauses while the tab is hidden. `everyMs` may depend on the data (for example slower when the market is closed).
 */
export function usePolledApi<T>(path: string | null, everyMs: number | ((d: T | null) => number)) {
  const { userId } = useUser();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [failed, setFailed] = useState(false);
  const latest = useRef<T | null>(null);
  const every = useRef(everyMs);
  every.current = everyMs;

  useEffect(() => {
    if (!path) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(latest.current == null);
    const load = async () => {
      if (!document.hidden) {
        try {
          const d = await api<T>(path, userId);
          if (alive) { latest.current = d; setData(d); setError(null); setFailed(false); }
        } catch (e: any) {
          if (alive) { setFailed(true); if (latest.current == null) setError(e.message); }
        }
        if (alive) setLoading(false);
      }
      if (alive) timer = setTimeout(load, typeof every.current === "function" ? every.current(latest.current) : every.current);
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [path, userId]);

  return { data, error, loading, failed };
}
