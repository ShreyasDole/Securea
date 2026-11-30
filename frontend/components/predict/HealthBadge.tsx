"use client";
// UI-07 Relationship health: score 0-100, trend and its components.
import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import { Card, CardTitle, Chip, Empty, Meter } from "@/components/workbench/ui";
import { useApi } from "@/lib/use-api";
import type { ClientHealth } from "@/lib/desk-api";

export default function HealthBadge({ investorId }: { investorId: string }) {
  const { data, error, loading } = useApi<ClientHealth>(`/api/clients/${encodeURIComponent(investorId)}/health`);
  const Icon = data?.trend === "UP" ? TrendingUp : data?.trend === "DOWN" ? TrendingDown : Minus;
  const tone = data?.score == null ? "gray" : data.score >= 70 ? "green" : data.score >= 45 ? "amber" : "red";
  return (
    <Card>
      <CardTitle>Relationship health</CardTitle>
      {loading && <p className="text-[12px] text-ink-4">Loading…</p>}
      {error && <p className="text-[12px] text-rose-600" role="alert">{error}</p>}
      {!loading && !error && data && !data.available && <Empty>No health score yet.</Empty>}
      {data?.available && (
        <>
          <div className="flex items-center gap-2">
            <span className="text-[24px] font-semibold text-ink">{data.score}</span>
            <Chip tone={tone}><Icon size={12} className="mr-1 inline" />{data.trend === "UP" ? "Improving" : data.trend === "DOWN" ? "Declining" : "Stable"}{data.delta != null ? ` (${data.delta > 0 ? "+" : ""}${data.delta})` : ""}</Chip>
          </div>
          <div className="mt-2"><Meter value={data.score ?? 0} tone={tone === "green" ? "green" : tone === "amber" ? "amber" : "rose"} /></div>
          <ul className="mt-2 space-y-0.5 text-[11.5px] text-ink-3">
            {data.components.slice(0, 5).map((c) => <li key={c.feature}>{c.contribution >= 0 ? "+" : ""}{Math.round(c.contribution * 10) / 10} · {c.label}</li>)}
          </ul>
          <p className="mt-1.5 text-[10.5px] text-ink-4">{data.modelVersion} · as of {data.asOf}</p>
        </>
      )}
    </Card>
  );
}
