"use client";

import { AlertTriangle, CalendarClock, FileText } from "lucide-react";
import { Card, CardTitle, Chip, Empty, Tile } from "@/components/workbench/ui";
import AddOutsideForm from "./AddOutsideForm";
import { crore, useApi } from "@/lib/use-api";
import type { SipsResponse, WalletItem, WalletView } from "@/lib/wallet";
import { cn } from "@/lib/utils";

const when = (iso?: string | null) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "n/a");

/**
 * Local stand-in for Yash's <SipOutlook investorId sipId />, which is not merged yet (it is his component: predictions).
 * Same props, so the real one drops in by changing this import. It makes no prediction and says so.
 */
export function SipOutlook({ investorId, sipId }: { investorId: string; sipId: string }) {
  return (
    <p className="rounded-xl bg-canvas px-3 py-2 text-[11.5px] text-ink-4" data-stub="SipOutlook" data-investor={investorId} data-sip={sipId}>
      Outlook for this SIP (will it continue, step up or stop) arrives with the prediction models. Nothing is estimated here.
    </p>
  );
}

function Source({ i }: { i: Pick<WalletItem, "source" | "asOf" | "ageDays" | "stale"> }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-3">
      <FileText size={11} className="shrink-0 text-ink-4" />
      <span className="truncate" title={i.source.label}>{i.source.fileName ?? i.source.label}</span>
      <span className="text-ink-4">· as of {when(i.asOf)}</span>
      {i.stale && <Chip tone="amber">Stale{i.ageDays != null ? ` ${i.ageDays}d` : ""}</Chip>}
    </span>
  );
}

export function WalletTab({ id }: { id: string }) {
  const { data: w, error, loading, reload } = useApi<WalletView>(`/api/clients/${id}/wallet-view`);
  if (loading && !w) return <p className="py-10 text-center text-sm text-ink-3">Reading the whole wallet…</p>;
  if (error || !w) return <p className="py-10 text-center text-sm text-rose-600">{error ?? "Not available"}</p>;
  const nothing = w.heldAway.categories.length === 0 && w.protection.items.length === 0;

  return (
    <div className="space-y-4">
      <div className="flex justify-end"><AddOutsideForm investorId={id} mode="any" onSaved={reload} /></div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="With us (PMS)" value={crore(w.inHouse.navInr)} sub={w.totals.inHouseSharePct != null ? `${w.totals.inHouseSharePct}% of what we can see` : undefined} tone="blue" />
        <Tile label="Held elsewhere" value={crore(w.heldAway.totalInr)} sub={`${w.heldAway.categories.reduce((n, c) => n + c.count, 0)} product(s)`} tone="violet" />
        <Tile label="Total visible" value={crore(w.totals.walletInr)} sub={`as of ${when(w.asOf)}`} tone="green" />
        <Tile label="Insurance cover" value={crore(w.protection.totalCoverInr)} sub={w.protection.withoutNominee ? `${w.protection.withoutNominee} without a nominee` : "all nominated"} subTone={w.protection.withoutNominee ? "bad" : undefined} tone="amber" />
      </div>

      {w.conflicts.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/50">
          <CardTitle right={<AlertTriangle size={14} className="text-amber-500" />}>To resolve</CardTitle>
          <ul className="space-y-1.5 text-[12.5px] text-ink-2">{w.conflicts.map((c, i) => <li key={i}>· {c.detail}</li>)}</ul>
        </Card>
      )}

      {nothing ? (
        <Card><Empty>Nothing held elsewhere is on record for this client. Upload a held-away statement, bank statement, policy or FD receipt from the Records tab.</Empty></Card>
      ) : (
        <>
          {w.heldAway.categories.map((c) => (
            <Card key={c.category}>
              <CardTitle right={<span className="text-[12px] font-semibold tabular-nums text-ink">{crore(c.totalInr)}</span>}>{c.label}</CardTitle>
              <ul className="divide-y divide-line/70">
                {c.items.map((i) => (
                  <li key={i.productId} className="flex flex-wrap items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-ink">{i.name}</p>
                      <p className="text-[11.5px] text-ink-3">{i.heldAt} · {i.identifier}{i.maturityDate ? ` · matures ${when(i.maturityDate)}${i.daysToMaturity != null && i.daysToMaturity >= 0 && i.daysToMaturity <= 45 ? ` (${i.daysToMaturity} days)` : ""}` : ""}</p>
                      <Source i={i} />
                    </div>
                    <div className="text-right">
                      <p className="text-[13px] font-semibold tabular-nums text-ink">{crore(i.valueInr ?? 0)}</p>
                      <p className="text-[10.5px] text-ink-4">{i.valueBasis}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
          {w.protection.items.length > 0 && (
            <Card>
              <CardTitle right={<span className="text-[12px] tabular-nums text-ink-3">premium {crore(w.protection.annualPremiumInr)} a year</span>}>Insurance</CardTitle>
              <ul className="divide-y divide-line/70">
                {w.protection.items.map((i) => (
                  <li key={i.productId} className="flex flex-wrap items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-ink">{i.name} {!i.nominee && <Chip tone="red">No nominee</Chip>}</p>
                      <p className="text-[11.5px] text-ink-3">{i.heldAt} · {i.identifier}{i.maturityDate ? ` · renews ${when(i.maturityDate)}` : ""}{i.nominee ? ` · nominee ${i.nominee}` : ""}</p>
                      <Source i={i} />
                    </div>
                    <p className="text-[13px] font-semibold tabular-nums text-ink">cover {crore(i.sumAssuredInr ?? 0)}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}

      {w.duplicates.length > 0 && (
        <Card>
          <CardTitle>Counted once</CardTitle>
          <ul className="space-y-1.5 text-[12.5px] text-ink-2">
            {w.duplicates.map((d) => <li key={d.productId}>· {d.name} is also held in PMS account {d.inAccount}, so it is not added again.</li>)}
          </ul>
        </Card>
      )}
      <p className="text-[11px] leading-relaxed text-ink-4">{w.method}</p>
    </div>
  );
}

export function SipsTab({ id }: { id: string }) {
  const { data, error, loading, reload } = useApi<SipsResponse>(`/api/clients/${id}/sips-view`);
  if (loading && !data) return <p className="py-10 text-center text-sm text-ink-3">Reading the SIPs…</p>;
  if (error || !data) return <p className="py-10 text-center text-sm text-rose-600">{error ?? "Not available"}</p>;
  if (!data.sips.length) return <div className="space-y-4"><div className="flex justify-end"><AddOutsideForm investorId={id} mode="sip" onSaved={reload} /></div><Card><Empty>No SIP is on record for this client. If they invest in other funds through a SIP, add it here.</Empty></Card></div>;
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><AddOutsideForm investorId={id} mode="sip" onSaved={reload} /></div>
      {data.sips.map((s) => (
        <Card key={s.sipId}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[14px] font-semibold text-ink">{s.scheme}</p>
              <p className="text-[11.5px] text-ink-3">{s.folio} · {crore(s.amountInr)} {s.frequency.toLowerCase()} on day {s.debitDay} · since {when(s.startDate)}{s.endDate ? ` · ends ${when(s.endDate)}` : ""}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone={s.status === "ACTIVE" ? "green" : "gray"}>{s.status.toLowerCase()}</Chip>
              <Chip tone="blue">{s.stats.streak} paid in a row</Chip>
              {s.stats.bounces12 > 0 && <Chip tone="red">{s.stats.bounces12} bounced</Chip>}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div><p className="text-[11px] text-ink-3">Next debit</p><p className="flex items-center gap-1 text-[13px] font-medium text-ink"><CalendarClock size={13} className="text-ink-4" />{when(s.nextDebit)}</p></div>
            <div><p className="text-[11px] text-ink-3">Mandate expires</p><p className={cn("text-[13px] font-medium", s.mandate.daysLeft != null && s.mandate.daysLeft <= 60 ? "text-amber-600" : "text-ink")}>{when(s.mandate.expiry)}{s.mandate.daysLeft != null ? ` (${s.mandate.daysLeft}d)` : ""}</p></div>
            <div><p className="text-[11px] text-ink-3">Instalments on record</p><p className="text-[13px] font-medium text-ink">{s.stats.successes} of {s.stats.total} paid</p></div>
            <div><p className="text-[11px] text-ink-3">Last bounce</p><p className="text-[13px] font-medium text-ink">{when(s.stats.lastBounce)}</p></div>
          </div>

          <div className="mt-3">
            <p className="mb-1.5 text-[11px] text-ink-3">Recent instalments (newest first)</p>
            <ul className="flex flex-wrap gap-1.5" aria-label="Instalment calendar">
              {s.instalments.map((i) => (
                <li key={i.dueDate} title={`${when(i.dueDate)} · ${crore(i.amountInr)}${i.reason ? ` · ${i.reason}` : ""}`}
                  className={cn("rounded-lg border px-2 py-1 text-[11px] tabular-nums", i.status === "SUCCESS" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : i.status === "BOUNCED" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-line bg-canvas text-ink-3")}>
                  {new Date(`${i.dueDate}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" })} {i.status === "SUCCESS" ? "✓" : i.status === "BOUNCED" ? "✕" : "…"}
                </li>
              ))}
            </ul>
          </div>

          {s.attention.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-xl bg-amber-50/60 px-3 py-2 text-[12px] text-amber-800">{s.attention.map((a, i) => <li key={i}>· {a}</li>)}</ul>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <Source i={s} />
          </div>
          <div className="mt-2"><SipOutlook investorId={data.investorId} sipId={s.sipId} /></div>
        </Card>
      ))}
      <p className="text-[11px] leading-relaxed text-ink-4">{data.method}</p>
    </div>
  );
}
