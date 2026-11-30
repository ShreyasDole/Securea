"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Check, CheckCircle2, CircleAlert, Lock, ShieldAlert, X } from "lucide-react";
import { Button, Panel, Pill } from "@/components/workbench/Parts";
import { send } from "@/lib/api-write";
import { useUser } from "@/lib/user-context";
import { useApi } from "@/lib/use-api";
import { EVENT_LABEL, STAGE_TONE, rupees, when, type ActionOption, type DecisionDetail, type DecisionMeta } from "@/lib/decisions";
import { cn } from "@/lib/utils";

const words = (s: string) => s.replace(/_/g, " ").toLowerCase();
const CHECK_ICON = { pass: <CheckCircle2 size={15} className="text-emerald-500" />, warn: <CircleAlert size={15} className="text-amber-500" />, fail: <ShieldAlert size={15} className="text-rose-500" /> };

function Tracker({ d }: { d: DecisionDetail }) {
  const idx = d.plan.findIndex((s) => s.stage === d.stage);
  const ended = d.stage === "REJECTED" || d.stage === "WITHDRAWN";
  return (
    <ol className="flex flex-wrap gap-y-3">
      {d.plan.map((s, i) => {
        const done = !ended && (d.stage === "CLOSED" || (idx >= 0 && i < idx));
        const now = !ended && i === idx && d.stage !== "CLOSED";
        return (
          <li key={s.stage} className="flex min-w-[120px] flex-1 items-start gap-2">
            <span className={cn("mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold", done ? "bg-emerald-500 text-white" : now ? "bg-brand-500 text-white shadow-glow" : "bg-canvas text-ink-4")}>{done ? <Check size={13} /> : i + 1}</span>
            <span className="min-w-0 pr-2">
              <span className={cn("block text-[12.5px] font-medium", now ? "text-brand-700" : done ? "text-ink" : "text-ink-3")}>{s.label}</span>
              {s.role && <span className="block text-[11px] text-ink-4">{s.role}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function ActionPanel({ d, onDone }: { d: DecisionDetail; onDone: () => void }) {
  const { userId } = useUser();
  const [note, setNote] = useState("");
  const [mode, setMode] = useState("Phone call");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const usable = d.actions.filter((a) => !a.disabledReason);
  const blocked = d.actions.find((a) => a.disabledReason);
  const consent = d.actions.find((a) => a.action === "RECORD_CONSENT" && !a.disabledReason);
  const needsNote = usable.some((a) => a.needsNote);

  useEffect(() => {
    setPicked(consent?.investors?.map((i) => i.id) ?? []);
  }, [consent?.investors?.length, d.stage]);

  async function go(a: ActionOption) {
    if (a.needsNote && !note.trim()) {
      setErr("Add a short note for this step.");
      return;
    }
    setBusy(a.action);
    setErr(null);
    try {
      await send("POST", `/api/decisions/${d.id}/actions`, userId, { action: a.action, note: note.trim() || undefined, mode: mode.toLowerCase(), investorIds: a.action === "RECORD_CONSENT" ? picked : undefined });
      setNote("");
      onDone();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  if (!usable.length && !blocked) {
    return (
      <Panel title="Your move">
        <p className="text-[12.5px] text-ink-3">{d.open ? `Nothing for you to do here. It is waiting on ${d.waitingOn?.toLowerCase() ?? "the next step"}.` : d.outcome ?? "This decision is finished."}</p>
      </Panel>
    );
  }
  return (
    <Panel title="Your move" className="ring-2 ring-brand-100">
      {blocked && !usable.length && (
        <p className="flex items-start gap-2 rounded-2xl bg-canvas px-4 py-3 text-[12.5px] text-ink-2"><Lock size={14} className="mt-0.5 shrink-0 text-ink-3" />{blocked.disabledReason}</p>
      )}
      {consent && (
        <div className="mb-4 space-y-3">
          <p className="text-[12.5px] text-ink-2">Record that you have taken these clients' consent to the trade.</p>
          <ul className="space-y-1.5">
            {consent.investors!.map((i) => (
              <li key={i.id}>
                <label className="flex items-center gap-2 text-[13px] text-ink">
                  <input type="checkbox" checked={picked.includes(i.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, i.id] : p.filter((x) => x !== i.id)))} className="h-4 w-4 accent-[#2563EB]" />
                  {i.name} <span className="text-[11px] text-ink-4">{i.id}</span>
                </label>
              </li>
            ))}
          </ul>
          <label className="block text-[12px] text-ink-3">How was it taken?
            <select value={mode} onChange={(e) => setMode(e.target.value)} className="focus-ring ml-2 rounded-lg border border-line bg-white px-2 py-1 text-[12.5px] text-ink">
              {["Phone call", "Email", "In-person meeting", "Signed consent form"].map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
        </div>
      )}
      {usable.length > 0 && (
        <>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} aria-label="Note"
            placeholder={needsNote ? "Add a note (required for this step)" : "Add a note (optional)"}
            className="focus-ring w-full resize-none rounded-2xl border border-line bg-white px-3.5 py-2.5 text-[13px] text-ink placeholder:text-ink-4" />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {usable.map((a) => (
              <Button key={a.action} variant={a.tone === "primary" ? "primary" : "ghost"} disabled={!!busy} onClick={() => go(a)}
                className={cn(a.tone === "danger" && "!border-rose-200 !text-rose-700 hover:!bg-rose-50")}>
                {a.tone === "danger" && <X size={14} />}{busy === a.action ? "Working…" : a.label}
              </Button>
            ))}
          </div>
        </>
      )}
      {err && <p className="mt-2.5 text-[12px] text-rose-600" role="alert">{err}</p>}
    </Panel>
  );
}

function DraftEditor({ d, onDone }: { d: DecisionDetail; onDone: () => void }) {
  const { userId } = useUser();
  const [rationale, setRationale] = useState(d.rationale);
  const [days, setDays] = useState(d.exceptionDays ?? 30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setRationale(d.rationale), [d.rationale]);

  async function save(extra: Record<string, unknown> = {}) {
    setBusy(true);
    setErr(null);
    try {
      await send("PATCH", `/api/decisions/${d.id}`, userId, { rationale, exceptionDays: d.type === "EXCEPTION_REQUEST" ? days : undefined, ...extra });
      onDone();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="Rationale">
      <textarea value={rationale} onChange={(e) => setRationale(e.target.value)} rows={4} aria-label="Rationale"
        placeholder="Why this, why now. This is what Compliance and the CIO will read."
        className="focus-ring w-full resize-y rounded-2xl border border-line bg-white px-3.5 py-2.5 text-[13px] leading-relaxed text-ink placeholder:text-ink-4" />
      {d.type === "EXCEPTION_REQUEST" && (
        <label className="mt-3 block text-[12.5px] text-ink-3">Exception runs for
          <input type="number" min={1} max={180} value={days} onChange={(e) => setDays(Number(e.target.value))} className="focus-ring mx-2 w-20 rounded-lg border border-line px-2 py-1 text-[13px] text-ink" />days
        </label>
      )}
      <div className="mt-3 flex items-center gap-3">
        <Button variant="ghost" onClick={() => save()} disabled={busy}>{busy ? "Saving…" : "Save draft"}</Button>
        {err && <span className="text-[12px] text-rose-600" role="alert">{err}</span>}
      </div>
    </Panel>
  );
}

export default function DecisionPage() {
  const { id } = useParams<{ id: string }>();
  const { userId } = useUser();
  const { data: d, error, loading, reload } = useApi<DecisionDetail>(`/api/decisions/${id}`);
  const meta = useApi<DecisionMeta>("/api/decisions/meta");
  const [dropErr, setDropErr] = useState<string | null>(null);

  if (loading && !d) return <p className="py-20 text-center text-sm text-ink-3">Loading…</p>;
  if (error || !d) return <p className="py-20 text-center text-sm text-rose-600">{error ?? "Not found"}</p>;

  const editable = d.isMaker && d.stage === "DRAFT";
  async function drop(tradeId: string) {
    setDropErr(null);
    try {
      await send("PATCH", `/api/decisions/${d!.id}`, userId, { dropTrades: [tradeId] });
      reload();
    } catch (e: any) {
      setDropErr(e.message);
    }
  }
  const sentBack = d.stage === "DRAFT" && [...d.events].reverse().find((e) => e.action === "REQUEST_CHANGES");
  const th = meta.data?.thresholds;

  return (
    <div className="space-y-5">
      <Link href="/workbench/decisions" className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft size={14} /> Decisions</Link>

      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold text-ink">{d.title}</h1>
          <Pill tone={STAGE_TONE[d.stage]}>{d.stageLabel}</Pill>
        </div>
        <p className="mt-1 text-[12.5px] text-ink-3">
          {d.id} · {d.type === "REBALANCE" ? "Rebalance" : "Mandate exception"} · <Link href={`/workbench/portfolios/${d.portfolioId}`} className="text-brand-700 hover:underline">{d.portfolioName}</Link> · prepared by {d.createdByName} · {when(d.createdAt)}
        </p>
        {d.outcome && <p className="mt-3 rounded-2xl bg-canvas px-4 py-2.5 text-[13px] text-ink-2">{d.outcome}</p>}
        {sentBack && <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-2.5 text-[12.5px] text-amber-900">Sent back by {sentBack.actorName}: {sentBack.note}</p>}
        <div className="mt-5"><Tracker d={d} /></div>
      </Panel>

      <ActionPanel d={d} onDone={reload} />

      <div className="grid gap-5 lg:grid-cols-5">
        <div className="space-y-5 lg:col-span-3">
          {editable ? <DraftEditor d={d} onDone={reload} /> : (
            <Panel title="Rationale"><p className="whitespace-pre-line text-[13px] leading-relaxed text-ink-2">{d.rationale || "No rationale was written."}</p>{d.type === "EXCEPTION_REQUEST" && <p className="mt-2 text-[12px] text-ink-3">Exception requested for {d.exceptionDays} days.</p>}</Panel>
          )}

          {d.type === "REBALANCE" ? (
            <Panel title={`Proposed trades · ${rupees(d.notionalInr)} sold`}>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-[12px]">
                  <thead className="text-[10.5px] uppercase tracking-wider text-ink-3"><tr><th className="pb-2 font-medium">Client · account</th><th className="pb-2 font-medium">Sell</th><th className="pb-2 font-medium">Value</th><th className="pb-2 font-medium">Weight</th><th className="pb-2" /></tr></thead>
                  <tbody>
                    {d.trades.map((t) => (
                      <tr key={t.id} className="border-t border-line">
                        <td className="py-2 pr-3"><p className="font-medium text-ink">{t.investorName}</p><p className="text-[11px] text-ink-3">{t.accountId}</p></td>
                        <td className="py-2 pr-3 text-ink-2">{t.qty.toLocaleString("en-IN")} × {t.symbol}<p className="text-[11px] text-ink-4">at {rupees(t.price)}</p></td>
                        <td className="py-2 pr-3 text-ink-2">{rupees(t.value)}</td>
                        <td className="py-2 pr-3 text-ink-2">{t.fromPct}% to <b className="font-semibold text-ink">{t.toPct}%</b><p className="text-[11px] text-ink-4">limit {t.limit ?? "n/a"}%</p></td>
                        <td className="py-2 text-right">{editable && d.trades.length > 1 && <button onClick={() => drop(t.id)} className="focus-ring rounded-full px-2 py-1 text-[11px] text-ink-3 hover:bg-canvas hover:text-rose-600">Remove</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {dropErr && <p className="mt-2 text-[12px] text-rose-600" role="alert">{dropErr}</p>}
              <p className="mt-3 text-[11px] text-ink-4">Prices are the latest close. Proceeds stay in cash until the portfolio manager decides where to redeploy them. SECUREA does not place the trade.</p>
            </Panel>
          ) : (
            <Panel title="Breaches the exception would cover">
              <ul className="divide-y divide-line/70">
                {d.breaches.map((b) => (
                  <li key={`${b.ruleId}-${b.accountId}`} className="py-2.5 first:pt-0 last:pb-0 text-[12.5px]">
                    <p className="font-medium text-ink">{words(b.ruleType)}{b.offender ? ` · ${b.offender}` : ""}</p>
                    <p className="text-[11.5px] text-ink-3">{b.accountId} · {b.actual ?? "n/a"}% against a limit of {b.limit ?? "n/a"}% · {b.severity.toLowerCase()} rule</p>
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <Panel title="Trail">
            <ol className="relative space-y-4 border-l border-line pl-5">
              {d.events.map((e) => (
                <li key={e.id} className="relative">
                  <span className="absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-brand-500 shadow" />
                  <p className="text-[12.5px] font-medium text-ink">{EVENT_LABEL[e.action] ?? words(e.action)} <span className="font-normal text-ink-3">· {e.actorName}</span></p>
                  {e.note && <p className="text-[12px] text-ink-2">{e.note}</p>}
                  <p className="text-[10.5px] text-ink-4">{when(e.at)}</p>
                </li>
              ))}
            </ol>
          </Panel>
        </div>

        <div className="space-y-5 lg:col-span-2">
          <Panel title="Pre-trade checks">
            <ul className="space-y-3">
              {d.checks.map((c) => (
                <li key={c.id} className="flex gap-2.5">
                  <span className="mt-0.5 shrink-0">{CHECK_ICON[c.status]}</span>
                  <div><p className="text-[12.5px] font-medium text-ink">{c.label}</p><p className="text-[11.5px] leading-relaxed text-ink-3">{c.detail}</p></div>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Who has to sign off">
            <p className="text-[12.5px] leading-relaxed text-ink-2">{d.needsCio ? "Compliance, then the CIO." : "Compliance only."}</p>
            <ul className="mt-2 space-y-1.5 text-[12px] text-ink-3">
              {d.needsCio ? d.cioReasons.map((r) => <li key={r}>{r}</li>) : <li>{th ? `The trade is under ${rupees(th.cioNotionalInr)} and under ${th.cioPctOfAum}% of the portfolio, so the CIO is not needed.` : "Below the CIO's threshold."}</li>}
            </ul>
          </Panel>

          {d.type === "REBALANCE" && (
            <Panel title={`Client consent · ${Object.keys(d.consents).length} of ${d.investorIds.length}`}>
              <ul className="space-y-2.5">
                {d.trades.filter((t, i, a) => a.findIndex((x) => x.investorId === t.investorId) === i).map((t) => {
                  const c = d.consents[t.investorId];
                  return (
                    <li key={t.investorId} className="flex items-start justify-between gap-3 text-[12.5px]">
                      <span className="text-ink">{t.investorName}</span>
                      {c ? <span className="text-right text-[11px] text-emerald-700">{c.mode} · {c.byName}<br /><span className="text-ink-4">{when(c.at)}</span></span> : <Pill tone="gray">pending</Pill>}
                    </li>
                  );
                })}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
