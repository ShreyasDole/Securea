"use client";

// The card for a document compared with the Twin: what differs, why, and the path to changing the Twin.
// Nothing here writes to the Twin. "Propose update" raises a proposal; a person with the right role approves it,
// and only then do the values change (and carry this document as their source).
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, FileText, Loader2, Plus, ShieldCheck, ThumbsDown, ThumbsUp, XCircle } from "lucide-react";
import { api } from "@/lib/api";
import { ApiError, send } from "@/lib/api-write";
import { decide, roleNames, type Approval } from "@/lib/approvals";
import type { Block } from "@/lib/blocks";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

type DocBlock = Extract<Block, { type: "document" }>;

interface ProposeResult {
  approvalRequestId: string;
  approverRoles: string[];
  applies: { key: string; label: string; from: unknown; to: unknown }[];
  notApplied: { key: string; label: string; reason: string }[];
}

const show = (v: unknown) => (v == null || v === "" ? "none" : typeof v === "number" ? v.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : String(v));

const TONE = {
  match: { icon: CheckCircle2, cls: "text-emerald-600", chip: "bg-emerald-50 text-emerald-700", label: "Matches" },
  mismatch: { icon: AlertTriangle, cls: "text-amber-600", chip: "bg-amber-50 text-amber-700", label: "Differs" },
  new: { icon: Plus, cls: "text-brand-600", chip: "bg-brand-50 text-brand-700", label: "New" },
} as const;

export default function DocumentCard({ file, docType, period, matched, fields, documentId, status, notes, warnings, differences, summary }: DocBlock) {
  const { userId } = useUser();
  const [open, setOpen] = useState(false);
  const [proposals, setProposals] = useState<Approval[] | null>(null);
  const [busy, setBusy] = useState<"propose" | "approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState<ProposeResult["notApplied"]>([]);
  const [docStatus, setDocStatus] = useState(status);

  const load = useCallback(async () => {
    if (!documentId) return;
    try {
      setProposals(await api<Approval[]>(`/api/documents/${documentId}/proposals`, userId));
    } catch (e: any) {
      setError(e.message);
    }
  }, [documentId, userId]);
  useEffect(() => {
    load();
  }, [load]);

  const latest = proposals?.[0] ?? null;
  const waiting = latest?.status === "PENDING";
  const hasDiffs = (differences?.length ?? 0) > 0;

  const propose = async () => {
    setBusy("propose");
    setError(null);
    try {
      const r = await send<ProposeResult>("POST", `/api/documents/${documentId}/propose`, userId, {});
      setLeft(r.notApplied);
      setDocStatus("PROPOSED");
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const decideNow = async (decision: "APPROVE" | "REJECT") => {
    if (!latest) return;
    setBusy(decision === "APPROVE" ? "approve" : "reject");
    setError(null);
    try {
      const done = await decide(latest.id, decision, undefined, userId);
      setDocStatus(done.status === "APPROVED" ? "APPLIED" : "REJECTED");
      await load();
    } catch (e: any) {
      setError(e instanceof ApiError && e.body?.reason === "MAKER_CHECKER" ? `${e.message} (maker-checker rule)` : e.message);
    } finally {
      setBusy(null);
    }
  };

  const counts = summary
    ? ([
        [summary.quantityDiffs, "quantity"],
        [summary.priceDiffs, "price"],
        [summary.unknownEntities, "unknown ISIN"],
        [summary.missingInTwin, "not in the ledger"],
        [summary.missingInDoc, "missing from the document"],
      ] as const).filter(([n]) => n > 0)
    : [];

  return (
    <div className="rounded-2xl border border-line bg-white p-4 shadow-chip">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 text-brand-600"><FileText size={19} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink">{file}</p>
          <p className="text-xs text-ink-3">{docType}{period ? ` · ${period}` : ""}{documentId ? ` · ${documentId}` : ""}</p>
        </div>
        {docStatus && <span className="rounded-full bg-canvas px-2.5 py-1 text-[10.5px] font-semibold capitalize text-ink-2">{docStatus.toLowerCase()}</span>}
      </div>
      <p className="mt-3 rounded-xl bg-canvas px-3 py-2 text-xs text-ink-2">Matched to <b className="font-medium text-ink">{matched}</b></p>

      {counts.length > 0 && (
        <p className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          {counts.map(([n, label]) => <span key={label} className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800">{n} {label}</span>)}
        </p>
      )}

      <ul className="mt-3 divide-y divide-line">
        {fields.map((f) => {
          const t = TONE[f.status];
          return (
            <li key={f.label} className="flex items-center gap-3 py-2.5 text-sm">
              <t.icon size={16} className={t.cls} />
              <span className="flex-1 text-ink-2">{f.label}</span>
              <span className="text-right font-medium text-ink">{f.value}</span>
              <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", t.chip)}>{t.label}</span>
            </li>
          );
        })}
      </ul>

      {open && hasDiffs && (
        <ul className="mt-3 space-y-2 rounded-xl bg-canvas p-3 text-xs" aria-label="Differences in detail">
          {differences!.map((d) => (
            <li key={`${d.field}-${d.label}`}>
              <p className="font-medium text-ink">{d.label} <span className="font-normal text-ink-3">· {d.status.replace(/_/g, " ").toLowerCase()}</span></p>
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-ink-2">
                <span>document {show(d.extracted)}</span><ArrowRight size={11} className="text-ink-4" /><span>Twin {show(d.twin)}</span>
              </p>
              {d.note && <p className="mt-0.5 text-ink-3">{d.note}</p>}
            </li>
          ))}
        </ul>
      )}

      {documentId && (
        <div className="mt-3 space-y-1 text-xs text-ink-3">
          {(notes ?? []).filter((n) => !/writes nothing/.test(n)).map((n) => <p key={n}>{n}</p>)}
          {(warnings ?? []).map((w) => <p key={w} className="text-amber-700">{w}</p>)}
        </div>
      )}

      {latest && (
        <div className={cn("mt-4 rounded-xl border p-3 text-sm", latest.status === "APPROVED" ? "border-emerald-200 bg-emerald-50/60" : latest.status === "REJECTED" ? "border-rose-200 bg-rose-50/60" : "border-brand-200 bg-brand-50/50")}>
          <p className="flex items-center gap-2 font-medium text-ink">
            {latest.status === "APPROVED" ? <CheckCircle2 size={16} className="text-emerald-600" /> : latest.status === "REJECTED" ? <XCircle size={16} className="text-rose-600" /> : <ShieldCheck size={16} className="text-brand-600" />}
            {latest.status === "PENDING" && `Sent for approval to ${roleNames(latest.approverRoles)} (${latest.id})`}
            {latest.status === "APPROVED" && `Approved and applied (${latest.id}). The Twin now carries these values, with ${documentId} as their source.`}
            {latest.status === "REJECTED" && `Rejected (${latest.id})${latest.decisionNote ? `: ${latest.decisionNote}` : ""}. The Twin is unchanged.`}
          </p>
          {latest.changeSet && latest.status !== "APPROVED" && (
            <ul className="mt-2 space-y-1 text-xs text-ink-2">
              {latest.changeSet.changes.slice(0, 6).map((c, i) => (
                <li key={i} className="flex flex-wrap items-center gap-1.5">
                  <span className="text-ink-3">{c.table}.{c.field ?? "new row"}</span>
                  {c.op === "UPDATE" && <><span className="text-ink-3 line-through">{show(c.oldValue)}</span><ArrowRight size={11} className="text-ink-4" /><span className="font-medium text-brand-700">{show(c.newValue)}</span></>}
                  {c.op === "INSERT" && <span className="font-medium text-brand-700">adds a row</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {left.length > 0 && (
        <details className="mt-3 text-xs text-ink-3">
          <summary className="cursor-pointer font-medium text-ink-2">{left.length} difference{left.length === 1 ? "" : "s"} left for people to resolve</summary>
          <ul className="mt-2 space-y-1.5">{left.map((l) => <li key={l.key}><b className="font-medium text-ink-2">{l.label}:</b> {l.reason}</li>)}</ul>
        </details>
      )}

      {error && <p role="alert" className="mt-3 text-xs text-rose-700">{error}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {documentId && !waiting && docStatus !== "APPLIED" && hasDiffs && (
          <button onClick={propose} disabled={busy !== null} className="focus-ring inline-flex items-center gap-2 rounded-full bg-brand-500 px-4 py-2 text-sm font-medium text-white shadow-glow transition hover:bg-brand-600 disabled:opacity-70">
            {busy === "propose" ? <Loader2 size={15} className="animate-spin" /> : <ThumbsUp size={15} />}
            Propose update
          </button>
        )}
        {waiting && latest?.canDecide && (
          <>
            <button onClick={() => decideNow("APPROVE")} disabled={busy !== null} className="focus-ring inline-flex items-center gap-2 rounded-full bg-brand-500 px-4 py-2 text-sm font-medium text-white shadow-glow transition hover:bg-brand-600 disabled:opacity-70">
              {busy === "approve" ? <Loader2 size={15} className="animate-spin" /> : <ThumbsUp size={15} />}Approve &amp; update Twin
            </button>
            <button onClick={() => decideNow("REJECT")} disabled={busy !== null} className="focus-ring inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-sm font-medium text-ink-2 hover:bg-canvas disabled:opacity-70">
              {busy === "reject" ? <Loader2 size={15} className="animate-spin" /> : <ThumbsDown size={15} />}Reject
            </button>
          </>
        )}
        {waiting && !latest?.canDecide && <p className="text-xs text-ink-3">Waiting for {roleNames(latest!.approverRoles)}. The person who requested or uploaded it cannot approve it (maker-checker).</p>}
        {hasDiffs && (
          <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-sm font-medium text-ink-2 hover:bg-canvas">
            Review differences <ChevronDown size={14} className={cn("transition", open && "rotate-180")} />
          </button>
        )}
      </div>
      {!documentId && <p className="mt-3 text-xs text-ink-3">This is a demo card. Nothing is stored.</p>}
    </div>
  );
}
