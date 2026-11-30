"use client";

// Model detail (UI-49..UI-51, MS-03, MS-04, GV-26): card, metrics, lift and calibration charts, backtest,
// prediction-vs-outcome table and version history with activate / retire (Admin only; the server enforces it).
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api } from "@/lib/api";
import { send } from "@/lib/api-write";
import { useUser } from "@/lib/user-context";
import { Card, CardTitle, Chip, Empty, Tile } from "@/components/workbench/ui";
import { num, pct, statusTone, type Backtest, type FullMetrics, type ModelDetail, type OutcomeRow } from "@/lib/models-api";

const W = 320;
const H = 180;
const PAD = 28;

/** Lift by score decile: bars, with a dashed line at lift 1 (no better than random). */
function LiftChart({ lift }: { lift: NonNullable<FullMetrics["lift"]> }) {
  const max = Math.max(1.5, ...lift.map((l) => l.lift));
  const bw = (W - PAD * 2) / lift.length;
  const y = (v: number) => H - PAD - (v / max) * (H - PAD * 2);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-md" role="img" aria-label="Lift by score bin">
      <line x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} stroke="currentColor" opacity={0.3} />
      <line x1={PAD} x2={W - PAD} y1={y(1)} y2={y(1)} stroke="currentColor" strokeDasharray="4 3" opacity={0.5} />
      {lift.map((l, i) => (
        <g key={l.bin}>
          <rect x={PAD + i * bw + 2} y={y(l.lift)} width={bw - 4} height={H - PAD - y(l.lift)} fill="#2F6BFF" rx={2}>
            <title>{`Bin ${l.bin}: lift ${l.lift.toFixed(2)}, rate ${(l.rate * 100).toFixed(1)}%, n ${l.n}`}</title>
          </rect>
          <text x={PAD + i * bw + bw / 2} y={H - PAD + 12} fontSize={9} textAnchor="middle" fill="currentColor">{l.bin}</text>
        </g>
      ))}
      <text x={PAD} y={12} fontSize={9} fill="currentColor">lift (max {max.toFixed(1)}x)</text>
    </svg>
  );
}

/** Calibration: mean predicted vs observed rate per bin; the diagonal is perfect calibration. */
function CalibrationChart({ cal }: { cal: NonNullable<FullMetrics["calibration"]> }) {
  const sx = (v: number) => PAD + v * (W - PAD * 2);
  const sy = (v: number) => H - PAD - v * (H - PAD * 2);
  const pts = [...cal].sort((a, b) => a.meanPred - b.meanPred);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-md" role="img" aria-label="Calibration curve">
      <rect x={PAD} y={PAD} width={W - PAD * 2} height={H - PAD * 2} fill="none" stroke="currentColor" opacity={0.2} />
      <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} stroke="currentColor" strokeDasharray="4 3" opacity={0.5} />
      <polyline points={pts.map((c) => `${sx(c.meanPred)},${sy(c.observed)}`).join(" ")} fill="none" stroke="#7C5CFF" strokeWidth={2} />
      {pts.map((c) => (
        <circle key={c.bin} cx={sx(c.meanPred)} cy={sy(c.observed)} r={3} fill="#7C5CFF">
          <title>{`Predicted ${(c.meanPred * 100).toFixed(1)}%, observed ${(c.observed * 100).toFixed(1)}%, n ${c.n}`}</title>
        </circle>
      ))}
      <text x={W / 2} y={H - 6} fontSize={9} textAnchor="middle" fill="currentColor">predicted</text>
      <text x={6} y={H / 2} fontSize={9} fill="currentColor" transform={`rotate(-90 6 ${H / 2})`} textAnchor="middle">observed</text>
    </svg>
  );
}

export default function ModelDetailPage() {
  const { id } = useParams<{ id: string }>();
  const modelId = decodeURIComponent(String(id));
  const { userId } = useUser();
  const [detail, setDetail] = useState<ModelDetail | null>(null);
  const [outcomes, setOutcomes] = useState<{ outcomes: OutcomeRow[]; hitRate: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asOf, setAsOf] = useState("");
  const [bt, setBt] = useState<Backtest | null>(null);
  const [btError, setBtError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const base = `/api/models/${encodeURIComponent(modelId)}`;
  const load = useCallback(() => {
    setError(null);
    api<ModelDetail>(base, userId)
      .then((d) => {
        setDetail(d);
        setAsOf((a) => a || d.predictionDates[0] || "");
      })
      .catch((e) => setError(e.message));
    api<{ outcomes: OutcomeRow[]; hitRate: number | null }>(`${base}/outcomes?limit=50`, userId).then(setOutcomes).catch(() => setOutcomes({ outcomes: [], hitRate: null }));
  }, [base, userId]);
  useEffect(load, [load]);

  const runBacktest = () => {
    setBtError(null);
    setBt(null);
    api<Backtest>(`${base}/backtest?asOf=${encodeURIComponent(asOf)}`, userId).then(setBt).catch((e) => setBtError(e.message));
  };

  const changeStatus = async (version: number, verb: "activate" | "retire") => {
    setActionMsg(null);
    try {
      await send("POST", `${base}/versions/${version}/${verb}`, userId);
      setActionMsg(`Version ${version} ${verb === "activate" ? "activated" : "retired"}.`);
      load();
    } catch (e: any) {
      setActionMsg(e.message);
    }
  };

  if (error) return <p className="py-10 text-sm text-rose-600">Could not load {modelId}: {error}</p>;
  if (!detail) return <p className="py-10 text-center text-sm text-ink-3">Loading model…</p>;
  const cur = detail.current;
  const m = cur.fullMetrics;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">{detail.modelId} <span className="text-ink-3">v{cur.version}</span> <Chip tone={statusTone(cur.status)}>{cur.status}</Chip></h1>
        <p className="text-sm text-ink-3">{cur.target} · {cur.method} · horizon {cur.horizonDays ?? "–"} days · trained {cur.trainedFrom ?? "–"} to {cur.trainedTo ?? "–"}</p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Tile label="AUC" value={num(m.auc)} sub="held-out test" />
        <Tile label="Brier" value={num(m.brier, 3)} sub="lower is better" tone="violet" />
        <Tile label="Precision@5%" value={pct(m.precisionAt5)} tone="green" />
        <Tile label="Base rate" value={pct(m.baseRate, 1)} tone="amber" />
        <Tile label="Test rows" value={m.n ?? "–"} sub={`${m.positives ?? "–"} positives`} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardTitle>Lift by score bin</CardTitle>
          {m.lift?.length ? <LiftChart lift={m.lift} /> : <Empty>No lift table recorded for this version.</Empty>}
        </Card>
        <Card>
          <CardTitle>Calibration</CardTitle>
          {m.calibration?.length ? <CalibrationChart cal={m.calibration} /> : <Empty>No calibration table recorded for this version.</Empty>}
        </Card>
      </div>

      <Card>
        <CardTitle>Model card</CardTitle>
        {cur.card?.purpose ? (
          <dl className="grid gap-2 text-sm md:grid-cols-2">
            <div><dt className="text-xs text-ink-3">Purpose</dt><dd>{cur.card.purpose}</dd></div>
            <div><dt className="text-xs text-ink-3">Data</dt><dd>{cur.card.data ?? "–"}</dd></div>
            <div><dt className="text-xs text-ink-3">Fairness</dt><dd>{cur.card.fairness ?? "–"}</dd></div>
            <div><dt className="text-xs text-ink-3">Owner</dt><dd>{cur.card.owner ?? "–"}</dd></div>
            <div className="md:col-span-2"><dt className="text-xs text-ink-3">Limitations</dt><dd><ul className="list-disc pl-5">{(cur.card.limitations ?? []).map((l) => <li key={l}>{l}</li>)}</ul></dd></div>
            <div className="md:col-span-2"><dt className="text-xs text-ink-3">Features</dt><dd>{(cur.card.features?.map((f) => f.label) ?? cur.features).join(", ") || "–"}</dd></div>
          </dl>
        ) : (
          <Empty>No model card recorded for this version.</Empty>
        )}
      </Card>

      <Card>
        <CardTitle>Backtest</CardTitle>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor="asof">As of</label>
          <input id="asof" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="rounded border border-line px-2 py-1" />
          <button onClick={runBacktest} disabled={!asOf} className="rounded bg-brand px-3 py-1 text-white disabled:opacity-50">Run backtest</button>
          {detail.predictionDates.length > 0 && <span className="text-xs text-ink-3">Stored dates: {detail.predictionDates.slice(0, 6).join(", ")}</span>}
        </div>
        {btError && <p className="mt-2 text-sm text-rose-600">{btError}</p>}
        {bt && (
          <div className="mt-3 text-sm">
            <p className="font-medium">{bt.summary}</p>
            <p className="text-xs text-ink-3">Scored {bt.scored}, with outcomes {bt.labelled}; precision {pct(bt.precision)}, recall {pct(bt.recall)}. {bt.method}</p>
          </div>
        )}
      </Card>

      <Card>
        <CardTitle right={outcomes?.hitRate != null ? <span className="text-xs text-ink-3">hit rate {pct(outcomes.hitRate)}</span> : undefined}>Predictions vs outcomes</CardTitle>
        {outcomes == null ? (
          <p className="text-sm text-ink-3">Loading outcomes…</p>
        ) : outcomes.outcomes.length === 0 ? (
          <Empty>No observed outcomes recorded yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-ink-3"><tr><th className="py-2">As of</th><th>Investor</th><th>Subject</th><th>v</th><th className="text-right">Probability</th><th>Band</th><th>Observed</th><th>Observed on</th></tr></thead>
              <tbody>
                {outcomes.outcomes.map((o) => (
                  <tr key={o.predictionId} className="border-t border-line">
                    <td className="py-1">{o.asOf}</td><td>{o.investorId}</td><td>{o.subjectId}</td><td>{o.version}</td>
                    <td className="text-right">{pct(o.probability, 1)}</td><td>{o.band ?? "–"}</td>
                    <td>{o.observed == null ? "–" : <Chip tone={o.hit ? "green" : "red"}>{o.observed ? "Happened" : "Did not happen"}</Chip>}</td>
                    <td>{o.observedAt ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardTitle>Version history</CardTitle>
        {actionMsg && <p className="mb-2 text-sm text-ink-2">{actionMsg}</p>}
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ink-3"><tr><th className="py-2">Version</th><th>Status</th><th className="text-right">AUC</th><th>Trained</th><th>Activated</th><th /></tr></thead>
          <tbody>
            {detail.versions.map((v) => (
              <tr key={v.version} className="border-t border-line">
                <td className="py-1">v{v.version}</td>
                <td><Chip tone={statusTone(v.status)}>{v.status}</Chip></td>
                <td className="text-right">{num(v.metrics.auc)}</td>
                <td className="text-xs">{v.trainedFrom ?? "–"} to {v.trainedTo ?? "–"}</td>
                <td className="text-xs">{v.activatedAt ? `${String(v.activatedAt).slice(0, 10)} by ${v.activatedBy ?? "–"}` : "–"}</td>
                <td className="space-x-2 text-right">
                  {v.status !== "ACTIVE" && <button className="text-brand hover:underline" onClick={() => changeStatus(v.version, "activate")}>Activate</button>}
                  {v.status !== "RETIRED" && <button className="text-rose-600 hover:underline" onClick={() => changeStatus(v.version, "retire")}>Retire</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-ink-3">Only an Admin can activate or retire a version; every change is written to the audit trail.</p>
      </Card>
    </div>
  );
}
