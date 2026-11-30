"use client";
// Renders a "prediction" block (UI-23): each item shows probability (bar), band, top reasons and an optional
// suggested next step. Predictions are estimates; the footer always states the as-of date, model version and method.
import type { Block } from "@/lib/blocks";
import { bandView } from "@/lib/predict";

type PredictionBlockProps = Extract<Block, { type: "prediction" }>;

const BAND_STYLE: Record<string, string> = {
  red: "bg-red-50 text-red-700 border-red-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  green: "bg-emerald-50 text-emerald-700 border-emerald-200",
};
const BAR_STYLE: Record<string, string> = { red: "bg-red-500", amber: "bg-amber-500", green: "bg-emerald-500" };

export default function PredictionBlock({ title, investor, items, asOf, modelVersion, method }: PredictionBlockProps) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">{title}</p>
        {investor && <span className="text-[11px] text-ink-3">{investor}</span>}
      </div>
      {items.length === 0 ? (
        <p className="text-[12px] text-ink-3">No predictions available for this scope yet.</p>
      ) : (
        <ul className="space-y-2.5">
          {items.map((it, i) => {
            const view = bandView(it.target, it.band);
            const p = it.probability;
            return (
              <li key={`${it.target}-${i}`} className="rounded-lg border border-line p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-ink">{it.label}</span>
                  <span className="flex items-center gap-1.5">
                    {p != null && <span className="text-[12.5px] font-semibold tabular-nums text-ink">{Math.round(p * 100)}%</span>}
                    {it.value && <span className="text-[12px] tabular-nums text-ink-2">{it.value}</span>}
                    {it.band && (
                      <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${BAND_STYLE[view.tone]}`}>{view.label}</span>
                    )}
                  </span>
                </div>
                {p != null && (
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-canvas" aria-hidden>
                    <div className={`h-full ${BAR_STYLE[view.tone]}`} style={{ width: `${Math.max(2, Math.min(100, p * 100))}%` }} />
                  </div>
                )}
                {it.reasons.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11.5px] text-ink-2">
                    {it.reasons.slice(0, 3).map((r, j) => (
                      <li key={j}>{r}</li>
                    ))}
                  </ul>
                )}
                {it.action && (
                  <p className="mt-1.5 text-[11.5px] text-ink-2">
                    <span className="font-medium text-ink">Suggested next step for the RM: </span>
                    {it.action}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-[10.5px] text-ink-3">
        Estimate, not a certainty. As of {asOf ?? "n/a"} · model {modelVersion} · {method}. A human reviews before any client contact.
      </p>
    </div>
  );
}
