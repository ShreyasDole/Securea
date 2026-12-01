"use client";
// UI-08 "Likely next": the client's top 3 probability predictions with band, reasons, model version and a suggested action.
import { Sparkles } from "lucide-react";
import { Card, CardTitle, Chip, Empty, Meter } from "@/components/workbench/ui";
import { crore, useApi } from "@/lib/use-api";
import { pctOf, type LikelyNextItem } from "@/lib/desk-api";
import { bandView } from "@/lib/predict";

export default function PredictionCard({ investorId }: { investorId: string }) {
  const { data, error, loading } = useApi<{ items: LikelyNextItem[] }>(`/api/clients/${encodeURIComponent(investorId)}/likely-next`);
  return (
    <Card className="flex flex-col">
      <CardTitle right={<Sparkles size={14} className="text-brand-600" />}>Likely next</CardTitle>
      {loading && <p className="text-[12px] text-ink-4">Loading predictions…</p>}
      {error && <p className="text-[12px] text-rose-600" role="alert">{error}</p>}
      {!loading && !error && !data?.items.length && <Empty>No predictions for this client yet.</Empty>}
      <div className="space-y-2">
        {data?.items.map((p) => (
          <details key={p.id} className="group rounded-xl border border-line px-3 py-2">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium text-ink">{p.title}</span>
                <span className="block truncate text-[11px] text-ink-3">{p.valueInr != null ? `${crore(p.valueInr)} est. · ` : ""}{p.reasons.slice(0, 2).map((r) => r.label).join(" · ")}</span>
              </span>
              <Chip tone={bandView(p.target, p.band).tone}>{pctOf(p.probability)} · {bandView(p.target, p.band).label}</Chip>
            </summary>
            <div className="mt-2 border-t border-line/70 pt-2">
              <Meter value={Math.round(p.probability * 100)} tone={({ red: "rose", amber: "amber", green: "green" } as const)[bandView(p.target, p.band).tone]} />
              <ul className="mt-1.5 list-disc pl-4 text-[11.5px] text-ink-3">
                {p.reasons.map((r) => <li key={r.feature}>{r.label}</li>)}
              </ul>
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-ink-4">
                <span>{p.modelVersion} · as of {p.asOf}{p.horizonDays ? ` · ${p.horizonDays}-day horizon` : ""}</span>
                <span className="font-medium text-brand-700">{p.action}</span>
              </div>
            </div>
          </details>
        ))}
      </div>
      {!!data?.items.length && <p className="mt-3 text-[10.5px] text-ink-4">Estimates, not certainties. The RM decides what to do.</p>}
    </Card>
  );
}
