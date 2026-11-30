"use client";
// SIP outlook: next-debit probability, stop and bounce risk, recommended debit date and step-up suggestion per SIP.
import { Card, CardTitle, Chip, Empty } from "@/components/workbench/ui";
import { crore, useApi } from "@/lib/use-api";
import { bandView } from "@/lib/predict";
import { pctOf, words, type SipOutlookRow, type SipPred } from "@/lib/desk-api";

function Stat({ label, pred, target }: { label: string; pred: SipPred | null; target: string }) {
  if (!pred) return <div><p className="text-[10.5px] text-ink-4">{label}</p><p className="text-[12.5px] text-ink-4">n/a</p></div>;
  const view = bandView(target, pred.band);
  return (
    <div>
      <p className="text-[10.5px] text-ink-4">{label}</p>
      <Chip tone={pred.band ? view.tone : "gray"}>{pctOf(pred.probability)}{pred.band ? ` · ${view.label}` : ""}</Chip>
    </div>
  );
}

export default function SipOutlook({ investorId, sipId }: { investorId: string; sipId?: string }) {
  const path = `/api/clients/${encodeURIComponent(investorId)}/sip-outlook${sipId ? `?sipId=${encodeURIComponent(sipId)}` : ""}`;
  const { data, error, loading } = useApi<{ sips: SipOutlookRow[] }>(path);
  return (
    <Card>
      <CardTitle>SIP outlook</CardTitle>
      {loading && <p className="text-[12px] text-ink-4">Loading SIP outlook…</p>}
      {error && <p className="text-[12px] text-rose-600" role="alert">{error}</p>}
      {!loading && !error && !data?.sips.length && <Empty>No SIPs on record.</Empty>}
      <div className="space-y-3">
        {data?.sips.map((s) => (
          <div key={s.sipId} className="rounded-xl border border-line px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-ink">{s.schemeName}</p>
              <span className="text-[11.5px] text-ink-3">{s.amountInr != null ? `${crore(s.amountInr)} / month` : ""}{s.debitDay ? ` · day ${s.debitDay}` : ""}{s.status ? ` · ${words(s.status)}` : ""}</span>
            </div>
            {!s.hasPredictions ? (
              <p className="mt-1 text-[11.5px] text-ink-4">No predictions yet for this SIP.</p>
            ) : (
              <>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <Stat label="Next debit clears" pred={s.nextDebit} target="SIP_NEXT_INSTALMENT" />
                  <Stat label="Stop in 90 days" pred={s.stopRisk} target="SIP_STOP_90D" />
                  <Stat label="Next debit bounces" pred={s.bounceRisk} target="SIP_BOUNCE_NEXT" />
                </div>
                {s.recommendedDebitDay != null && s.recommendedDebitDay !== s.debitDay && (
                  <p className="mt-2 text-[11.5px] text-ink-2">Recommended debit date: day {s.recommendedDebitDay} of the month (after salary credit).</p>
                )}
                {s.stepUp && (
                  <p className="mt-1 text-[11.5px] text-ink-2">
                    Step-up: {pctOf(s.stepUp.probability)} likely to accept{s.stepUp.affordableAmountInr != null ? `; affordable increase about ${crore(s.stepUp.affordableAmountInr)} a month` : ""}.
                  </p>
                )}
                {(s.bounceRisk ?? s.stopRisk ?? s.nextDebit)?.reasons.length ? (
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-ink-3">
                    {(s.bounceRisk ?? s.stopRisk ?? s.nextDebit)!.reasons.map((r) => <li key={r.feature}>{r.label}</li>)}
                  </ul>
                ) : null}
                <p className="mt-1 text-[10.5px] text-ink-4">{(s.nextDebit ?? s.stopRisk ?? s.bounceRisk)?.modelVersion} · as of {(s.nextDebit ?? s.stopRisk ?? s.bounceRisk)?.asOf}</p>
              </>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}
