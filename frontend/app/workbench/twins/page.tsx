"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Activity, ArrowRight, Radar, Search, ShieldAlert, Target } from "lucide-react";
import { Panel, Pill } from "@/components/workbench/Parts";
import { crore, useApi } from "@/lib/use-api";
import { GOAL_TONE, HEALTH_LABEL, HEALTH_TONE, ago, initials, pct, pp, type ClientSummary } from "@/lib/clients";
import { cn } from "@/lib/utils";

const ring = { HEALTHY: "#34C37E", WATCH: "#F59E0B", AT_RISK: "#F43F5E" } as const;

function HealthDial({ score, label, name }: { score: number; label: keyof typeof ring; name: string }) {
  const R = 26, C = 2 * Math.PI * R;
  return (
    <div className="relative h-16 w-16 shrink-0">
      <svg viewBox="0 0 64 64" className="h-16 w-16 -rotate-90" role="img" aria-label={`${name}: health ${score} out of 100`}>
        <circle cx="32" cy="32" r={R} fill="none" stroke="#EEF0F4" strokeWidth="6" />
        <motion.circle cx="32" cy="32" r={R} fill="none" stroke={ring[label]} strokeWidth="6" strokeLinecap="round" strokeDasharray={C}
          initial={{ strokeDashoffset: C }} animate={{ strokeDashoffset: C * (1 - score / 100) }} transition={{ duration: 0.9, ease: "easeOut" }} />
      </svg>
      <span className="absolute inset-0 grid place-items-center">
        <span className="grid h-10 w-10 place-items-center rounded-full bg-brand-50 text-[12px] font-semibold text-brand-700">{initials(name)}</span>
      </span>
      <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-white px-1.5 text-[10.5px] font-semibold text-ink shadow-chip">{score}</span>
    </div>
  );
}

export default function TwinsPage() {
  const { data, error, loading } = useApi<ClientSummary[]>("/api/clients");
  const [query, setQuery] = useState("");
  const rows = useMemo(() => (data ?? []).filter((p) => !query || `${p.name} ${p.investorId} ${(p.strategies ?? []).join(" ")}`.toLowerCase().includes(query.toLowerCase())), [data, query]);

  if (loading) return <p className="py-20 text-center text-sm text-ink-3">Reading the twins…</p>;
  if (error) return <p className="py-20 text-center text-sm text-rose-600">{error}</p>;
  if (!data?.length) return <Panel><p className="text-sm text-ink-3">No client twins are visible to this user.</p></Panel>;

  const attention = data.filter((p) => p.healthLabel && p.healthLabel !== "HEALTHY").length;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-ink"><Radar size={18} className="text-brand-600" /> Financial Twins</h1>
          <p className="mt-1 text-[13px] text-ink-3">One live twin per client, monitored continuously. Those who need you first. {attention ? `${attention} of ${data.length} need attention.` : "Everyone is in good shape."}</p>
        </div>
        <label className="relative">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a client" aria-label="Find a client"
            className="focus-ring w-56 rounded-full border border-line bg-white py-2 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4" />
        </label>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {rows.map((p, i) => (
          <motion.div key={p.investorId} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.04 }}>
            <Link href={`/workbench/twins/${p.investorId}`} className="focus-ring group block rounded-3xl">
              <Panel className="transition-shadow group-hover:shadow-float">
                {p.pending || p.health == null ? (
                  <div>
                    <p className="text-[15px] font-semibold text-ink">{p.name ?? p.investorId}</p>
                    <p className="mt-2 text-[12.5px] text-ink-3">The monitor is taking its first reading. Open the twin to trigger it.</p>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start gap-4">
                      <HealthDial score={p.health} label={p.healthLabel!} name={p.name ?? "?"} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-[15px] font-semibold text-ink">{p.name}</p>
                          <Pill tone={HEALTH_TONE[p.healthLabel!]}>{HEALTH_LABEL[p.healthLabel!]}</Pill>
                          {p.kycStatus && p.kycStatus !== "VERIFIED" && <Pill tone="red">KYC {p.kycStatus.toLowerCase()}</Pill>}
                          {p.scope === "partial" && <Pill tone="gray">{p.accountsVisible} of {p.accountsTotal} accounts</Pill>}
                        </div>
                        <p className="mt-0.5 truncate text-[12px] text-ink-3">{p.investorId} · {p.classification}{p.rmName ? ` · RM ${p.rmName}` : ""}</p>
                        <p className="mt-1 text-[12.5px] text-ink-2">{crore(p.nav ?? 0)} managed{p.netWorthInr ? ` of ${crore(p.netWorthInr)} net worth` : ""}</p>
                      </div>
                      <ArrowRight size={16} className="mt-1 text-ink-4 transition-transform group-hover:translate-x-1 group-hover:text-brand-600" />
                    </div>

                    <p className="mt-3 truncate text-[12px] text-ink-3">In {(p.strategies ?? []).join(" · ")}</p>

                    <div className="mt-3 grid grid-cols-3 gap-3 border-t border-line/70 pt-3 text-[12px]">
                      {(["1M", "1Y", "SI"] as const).map((k) => {
                        const r = p.returns?.[k];
                        return (
                          <div key={k}>
                            <p className="text-ink-4">{k === "SI" ? "Since start" : k === "1Y" ? "1 year" : "1 month"}</p>
                            <p className="mt-0.5 text-[14px] font-semibold text-ink">{pct(r?.returnPct)}</p>
                            <p className={cn("text-[11px]", (r?.excessPct ?? 0) >= 0 ? "text-emerald-600" : "text-rose-600")}>{pp(r?.excessPct)} vs bm</p>
                          </div>
                        );
                      })}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11.5px]">
                      {p.goals?.map((g) => <Pill key={g.name} tone={GOAL_TONE[g.status]}><Target size={10} className="mr-1" />{g.name}</Pill>)}
                      {p.mandate && p.mandate.breach > 0 && <Pill tone="red"><ShieldAlert size={11} className="mr-1" />{p.mandate.breach} mandate breach{p.mandate.breach > 1 ? "es" : ""}</Pill>}
                    </div>

                    <p className="mt-3 flex items-center gap-1.5 truncate text-[11px] text-ink-4">
                      <Activity size={11} className="shrink-0" />
                      {p.concern ? <span className="truncate">Main drag: {p.concern.name}</span> : <span>No open concerns</span>}
                      <span className="shrink-0">· {p.scope === "full" ? `checked ${ago(p.lastChecked)}` : "live view"}</span>
                    </p>
                  </>
                )}
              </Panel>
            </Link>
          </motion.div>
        ))}
      </div>
      {!rows.length && <p className="py-10 text-center text-sm text-ink-3">No client matches “{query}”.</p>}
    </div>
  );
}
