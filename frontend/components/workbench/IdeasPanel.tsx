"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Lightbulb, Sparkles } from "lucide-react";
import { Button } from "@/components/workbench/Parts";
import { Card, CardTitle, Chip, Empty } from "@/components/workbench/ui";
import { send } from "@/lib/api-write";
import { useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";

interface Idea {
  id: string;
  kind: "TRIM" | "REDUCE_SECTOR" | "ADD_SECTOR" | "CASH" | "WATCH";
  priority: "high" | "medium" | "low";
  title: string;
  facts: string[];
  candidates?: { symbol: string; name: string; benchmarkWeightPct: number }[];
  canDraft: boolean;
  reasoning: string;
}
interface IdeaSet { portfolioId: string; portfolioName: string; asOf: string; reasoningBy: "ai" | "rules"; ideas: Idea[]; note: string; canPrepare: boolean }

const TONE = { high: "red", medium: "amber", low: "gray" } as const;
const LABEL = { high: "Look at first", medium: "Worth a look", low: "Keep in mind" } as const;
const KIND = { TRIM: "Trim", REDUCE_SECTOR: "Lighten", ADD_SECTOR: "Consider adding", CASH: "Cash", WATCH: "Watch" } as const;

/** Ideas for a portfolio manager to review, each with the facts behind it and plain-words reasoning. Nothing is traded from here. */
export default function IdeasPanel({ portfolioId }: { portfolioId: string }) {
  const { userId } = useUser();
  const router = useRouter();
  const { data, error, loading } = useApi<IdeaSet>(`/api/portfolios/${portfolioId}/ideas`);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function draft(i: Idea) {
    setBusy(i.id);
    setErr(null);
    try {
      const d = await send<{ id: string }>("POST", "/api/decisions", userId, { type: "REBALANCE", portfolioId });
      router.push(`/workbench/decisions/${d.id}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(null);
    }
  }

  if (loading && !data) return <Card><p className="py-8 text-center text-sm text-ink-3">Looking for ideas…</p></Card>;
  if (error || !data) return <Card><p className="text-[13px] text-rose-600" role="alert">{error ?? "Ideas are not available right now."}</p></Card>;
  if (!data.ideas.length) return <Card><Empty>Nothing stands out in {data.portfolioName} right now.</Empty></Card>;

  return (
    <div className="space-y-3">
      <Card pad="p-4">
        <CardTitle right={<span className="inline-flex items-center gap-1 text-[11px] text-ink-4">{data.reasoningBy === "ai" && <Sparkles size={11} className="text-brand-600" />}{data.reasoningBy === "ai" ? "Reasoning worded by AI from the facts" : "Reasoning from rules"} · as of {data.asOf}</span>}>Ideas for your review</CardTitle>
        <p className="text-[12px] text-ink-3">{data.note}</p>
      </Card>

      {data.ideas.map((i) => (
        <Card key={i.id} pad="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-semibold text-ink">
                <Chip tone={TONE[i.priority]}>{LABEL[i.priority]}</Chip>
                <Chip tone="blue">{i.kind === "ADD_SECTOR" && !i.candidates?.length ? "Lighter than benchmark" : KIND[i.kind]}</Chip>
                {i.title}
              </p>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">{i.reasoning}</p>

              {i.candidates && i.candidates.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {i.candidates.map((c) => (
                    <li key={c.symbol}>
                      <Link href={`/workbench/stocks/${encodeURIComponent(c.symbol)}`} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-1 text-[11.5px] text-ink-2 hover:border-brand-300 hover:text-brand-700" title={`${c.name}: open chart, valuation and fundamentals`}>
                        {c.symbol} <span className="text-ink-4">{c.benchmarkWeightPct.toFixed(1)}% of benchmark</span> <ArrowRight size={11} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}

              <details className="mt-2">
                <summary className="cursor-pointer text-[11.5px] font-medium text-brand-700 hover:underline">The facts behind it ({i.facts.length})</summary>
                <ul className="mt-1 space-y-0.5">{i.facts.map((f, k) => <li key={k} className="text-[11.5px] text-ink-3">· {f}</li>)}</ul>
              </details>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-1.5">
              {i.canDraft ? (
                data.canPrepare ? (
                  <Button onClick={() => draft(i)} disabled={!!busy}>{busy === i.id ? "Preparing…" : "Prepare proposal"}</Button>
                ) : (
                  <span className="max-w-[200px] text-right text-[11px] text-ink-4">A portfolio manager can turn this into a proposal.</span>
                )
              ) : (
                <Link href={`/?ask=${encodeURIComponent(`Tell me more about this idea for ${data.portfolioName}: ${i.title}`)}`} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:bg-canvas">
                  <Lightbulb size={13} /> Ask SECUREA
                </Link>
              )}
            </div>
          </div>
        </Card>
      ))}
      {err && <p className="text-[12px] text-rose-600" role="alert">{err}</p>}
    </div>
  );
}
