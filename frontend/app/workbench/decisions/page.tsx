"use client";

import { useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight, Lock, Scale } from "lucide-react";
import { Panel, Pill } from "@/components/workbench/Parts";
import { useApi } from "@/lib/use-api";
import { STAGE_TONE, rupees, when, type DecisionMeta, type DecisionRow } from "@/lib/decisions";
import { cn } from "@/lib/utils";

const SCOPES = [["mine", "Needs me"], ["open", "In flight"], ["all", "Everything"]] as const;

export default function DecisionsPage() {
  const [scope, setScope] = useState<(typeof SCOPES)[number][0]>("mine");
  const { data, error, loading } = useApi<DecisionRow[]>(`/api/decisions?scope=${scope}`);
  const meta = useApi<DecisionMeta>("/api/decisions/meta");

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-ink"><Scale size={18} className="text-brand-600" /> Decisions</h1>
        <p className="mt-1 text-[13px] text-ink-3">Every investment proposal, from the portfolio manager's draft to a reconciled trade. Each step belongs to one role, and nobody signs off their own work.</p>
      </div>

      <div role="tablist" aria-label="Show" className="inline-flex rounded-full border border-line bg-white p-1 shadow-chip">
        {SCOPES.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={scope === k} onClick={() => setScope(k)}
            className={cn("focus-ring rounded-full px-4 py-1.5 text-[12.5px] font-medium transition-colors", scope === k ? "bg-brand-50 text-brand-700" : "text-ink-3 hover:text-ink")}>{label}</button>
        ))}
      </div>

      {loading && !data ? <p className="py-12 text-center text-sm text-ink-3">Loading…</p> : error ? <p className="py-12 text-center text-sm text-rose-600">{error}</p> : !data?.length ? (
        <Panel>
          <p className="text-sm text-ink-3">{scope === "mine" ? "Nothing is waiting on you." : "No decisions here yet."} A portfolio manager starts one from a portfolio page, where a mandate breach can be cured by trimming or covered by an exception request.</p>
        </Panel>
      ) : (
        <ul className="space-y-3">
          {data.map((d, i) => (
            <motion.li key={d.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.03 }}>
              <Link href={`/workbench/decisions/${d.id}`} className="focus-ring group block rounded-3xl">
                <Panel className="transition-shadow group-hover:shadow-float">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[14.5px] font-semibold text-ink">{d.title}</p>
                        <Pill tone={STAGE_TONE[d.stage]}>{d.stageLabel}</Pill>
                        {d.yourMove && <Pill tone="blue">Your move</Pill>}
                        {d.needsCio && d.open && <Pill tone="gray">CIO sign-off</Pill>}
                      </div>
                      <p className="mt-1 text-[12px] text-ink-3">
                        {d.id} · {d.type === "REBALANCE" ? "Rebalance" : "Mandate exception"} · {d.portfolioName} · prepared by {d.createdByName} · {when(d.updatedAt)}
                      </p>
                      <p className="mt-1.5 text-[12.5px] text-ink-2">
                        {d.type === "REBALANCE" ? `${rupees(d.notionalInr)} across ${d.clients} client${d.clients === 1 ? "" : "s"}` : `${d.clients} client${d.clients === 1 ? "" : "s"} affected`}
                        {d.open && d.waitingOn ? ` · waiting on ${d.waitingOn.toLowerCase()}` : ""}
                        {d.stage === "CLIENT_CONSENT" ? ` · ${d.consented} of ${d.clients} consented` : ""}
                        {!d.open && d.outcome ? ` · ${d.outcome}` : ""}
                      </p>
                      {d.blocked && !d.yourMove && <p className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-ink-4"><Lock size={11} /> {d.blocked}</p>}
                    </div>
                    <ArrowRight size={16} className="mt-1 shrink-0 text-ink-4 transition-transform group-hover:translate-x-1 group-hover:text-brand-600" />
                  </div>
                </Panel>
              </Link>
            </motion.li>
          ))}
        </ul>
      )}

      {meta.data && (
        <Panel title="How decisions are controlled">
          <ul className="space-y-2 text-[12.5px] leading-relaxed text-ink-2">
            {meta.data.rules.map((r) => <li key={r} className="flex gap-2"><span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-brand-500" />{r}</li>)}
          </ul>
        </Panel>
      )}
    </div>
  );
}
