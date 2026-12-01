"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Lightbulb } from "lucide-react";
import { Button } from "@/components/workbench/Parts";
import { Card, CardTitle, Chip } from "@/components/workbench/ui";
import { send } from "@/lib/api-write";
import { STAGE_TONE } from "@/lib/decisions";
import { PRIORITY_LABEL, PRIORITY_TONE, type Recommendation, type RecommendationSet } from "@/lib/recommendations";
import { useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";

/**
 * What to do next, for a portfolio or a client. Decision-type items draft straight into the decision flow
 * (and remember which recommendation they came from); the rest point at the tab where a person deals with them.
 */
export default function Recommendations({ path, onOpenTab }: { path: string; onOpenTab?: (tab: string) => void }) {
  const { userId } = useUser();
  const router = useRouter();
  const { data, error, loading, reload } = useApi<RecommendationSet>(path);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  async function start(r: Recommendation) {
    if (r.action?.kind !== "DECISION") return;
    setBusy(r.id);
    setErr(null);
    try {
      const d = await send<{ id: string }>("POST", "/api/decisions", userId, { type: r.action.type, portfolioId: r.action.portfolioId, recommendationId: r.id });
      router.push(`/workbench/decisions/${d.id}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(null);
      reload();
    }
  }

  if (loading && !data) return null;
  if (error) return <p className="text-[12px] text-ink-4">Recommendations are unavailable right now ({error}).</p>;
  if (!data) return null;
  if (!data.items.length) {
    return (
      <Card pad="p-4">
        <p className="flex items-center gap-2 text-[13px] text-ink-3"><Lightbulb size={14} className="text-emerald-500" /> Nothing to act on right now.</p>
      </Card>
    );
  }

  return (
    <Card className="border-brand-100 bg-gradient-to-br from-brand-50/60 to-white" pad="p-4">
      <CardTitle right={<span className="text-[11px] text-ink-4">as of {data.asOf}</span>}>Recommendations</CardTitle>
      <ul className="divide-y divide-line/60">
        {(all ? data.items : data.items.slice(0, 2)).map((r) => {
          const open = r.decisions.find((d) => d.open);
          const act = r.action;
          return (
            <li key={r.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-semibold leading-snug text-ink">
                    <Chip tone={PRIORITY_TONE[r.priority]}>{PRIORITY_LABEL[r.priority]}</Chip>
                    {r.title}
                  </p>
                  <p className="mt-1 text-[12.5px] leading-snug text-ink-3">{r.why}</p>
                  {r.evidence.length > 0 && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-[11.5px] font-medium text-brand-700 hover:underline">Why ({r.evidence.length})</summary>
                      <ul className="mt-1 space-y-0.5">
                        {r.evidence.map((e, i) => <li key={i} className="text-[11.5px] text-ink-4">· {e}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  {open ? (
                    <Link href={`/workbench/decisions/${open.id}`} className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12px] font-medium text-brand-700 hover:underline">
                      {open.id} <Chip tone={STAGE_TONE[open.stage]}>{open.stageLabel}</Chip> <ArrowRight size={13} />
                    </Link>
                  ) : act?.kind === "DECISION" ? (
                    data.canAct ? (
                      <Button onClick={() => start(r)} disabled={!!busy}>{busy === r.id ? "Preparing…" : act.label}</Button>
                    ) : (
                      <span className="max-w-[200px] text-right text-[11px] text-ink-4">A portfolio manager can turn this into a proposal.</span>
                    )
                  ) : act?.kind === "REVIEW" && act.tab && onOpenTab ? (
                    <Button variant="ghost" onClick={() => onOpenTab(act.tab!)}>{act.label}</Button>
                  ) : null}
                  {!open && act?.kind === "DECISION" && data.canAct && <span className="max-w-[220px] text-right text-[10.5px] text-ink-4">{act.note}</span>}
                  {!open && r.decisions[0] && <span className="text-[10.5px] text-ink-4">Last: {r.decisions[0].id}, {r.decisions[0].stageLabel.toLowerCase()}</span>}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {data.items.length > 2 && (
        <button type="button" onClick={() => setAll((a) => !a)} className="focus-ring mt-2 rounded text-[12px] font-medium text-brand-700 hover:underline">
          {all ? "Show fewer" : `Show ${data.items.length - 2} more`}
        </button>
      )}
      {err && <p className="mt-2 text-[12px] text-rose-600" role="alert">{err}</p>}
    </Card>
  );
}
