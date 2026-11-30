"use client";

// Model registry (UI-48): every model version with status and headline metrics, filtered by target group.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { useUser } from "@/lib/user-context";
import { Card, CardTitle, Chip, Empty, Segmented } from "@/components/workbench/ui";
import { num, pct, statusTone, type ModelGroup, type RegistryRow } from "@/lib/models-api";

const GROUPS = ["All", "SIP", "Retention", "Growth", "Contact"] as const;
type G = (typeof GROUPS)[number];

export default function ModelsPage() {
  const { userId } = useUser();
  const [rows, setRows] = useState<RegistryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState<G>("All");

  useEffect(() => {
    setRows(null);
    setError(null);
    api<{ models: RegistryRow[] }>("/api/models", userId)
      .then((r) => setRows(r.models))
      .catch((e) => setError(e.message));
  }, [userId]);

  const shown = useMemo(() => (rows ?? []).filter((r) => group === "All" || r.group === (group as ModelGroup)), [rows, group]);
  const count = (g: G) => (rows ?? []).filter((r) => g === "All" || r.group === g).length;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Models</h1>
        <p className="text-sm text-ink-3">Every prediction model, its versions, how well it scored on held-out data, and which version is live.</p>
      </div>
      <Segmented options={GROUPS.map((g) => ({ key: g, label: g, count: count(g) }))} value={group} onChange={setGroup} />
      <Card>
        <CardTitle>Registry</CardTitle>
        {error ? (
          <p className="text-sm text-rose-600">Could not load models: {error}</p>
        ) : rows == null ? (
          <p className="text-sm text-ink-3">Loading models…</p>
        ) : shown.length === 0 ? (
          <Empty>No models registered{group !== "All" ? ` in ${group}` : ""} yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-ink-3">
                <tr>
                  <th className="py-2">Model</th><th>Version</th><th>Target</th><th>Method</th><th>Status</th>
                  <th className="text-right">AUC</th><th className="text-right">Brier</th><th className="text-right">Precision@5%</th><th className="text-right">n</th><th>Trained</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={`${r.modelId}-${r.version}`} className="border-t border-line">
                    <td className="py-2 font-medium"><Link className="text-brand hover:underline" href={`/workbench/models/${encodeURIComponent(r.modelId)}`}>{r.modelId}</Link></td>
                    <td>v{r.version}</td>
                    <td>{r.target}</td>
                    <td>{r.method}</td>
                    <td><Chip tone={statusTone(r.status)}>{r.status}</Chip></td>
                    <td className="text-right">{num(r.metrics.auc)}</td>
                    <td className="text-right">{num(r.metrics.brier, 3)}</td>
                    <td className="text-right">{pct(r.metrics.precisionAt5)}</td>
                    <td className="text-right">{r.metrics.n ?? "–"}</td>
                    <td className="text-xs text-ink-3">{r.trainedFrom && r.trainedTo ? `${r.trainedFrom} to ${r.trainedTo}` : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
