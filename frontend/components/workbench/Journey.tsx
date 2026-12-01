"use client";

import { useState } from "react";
import { ArrowRight, Check, Loader2, RotateCcw, X } from "lucide-react";
import { login } from "@/lib/auth-token";
import { when, type DecisionDetail } from "@/lib/decisions";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

// Who acts at each stage. Mirrors the decision engine, which is what enforces it.
const STAGE_ROLE: Record<string, string> = {
  DRAFT: "ROLE_PM", COMPLIANCE_REVIEW: "ROLE_COMPLIANCE", CIO_APPROVAL: "ROLE_CIO", CLIENT_CONSENT: "ROLE_RM", EXECUTION: "ROLE_OPS", RECONCILIATION: "ROLE_OPS",
};
const WHAT: Record<string, string> = {
  DRAFT: "Prepares the proposal and submits it for review.",
  COMPLIANCE_REVIEW: "Checks the trades against the mandate and the rules. Approves, or sends it back with a note.",
  CIO_APPROVAL: "Signs off because the trade is large or an exception to the mandate.",
  CLIENT_CONSENT: "Records each affected client's consent. Nothing moves without it.",
  EXECUTION: "Books the trades with the broker.",
  RECONCILIATION: "A second person confirms the books match, so one person cannot hide a mistake.",
};
const DEMO = process.env.NEXT_PUBLIC_DEMO === "1";
const DEMO_PASSWORD = DEMO ? "demo@123" : "";

/** The story of one decision: who did what and when, who has it now, and (in demo mode) a button to become the next person. */
export default function Journey({ d }: { d: DecisionDetail }) {
  const { users, userId, signIn } = useUser();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const idx = d.plan.findIndex((s) => s.stage === d.stage);
  const ended = d.stage === "REJECTED" || d.stage === "WITHDRAWN";
  const closed = d.stage === "CLOSED";
  const nameOf = (id: string | null) => users.find((u) => u.user_id === id)?.full_name ?? null;

  // the most recent event that moved the decision out of a stage
  const left = (stage: string) => [...d.events].reverse().find((e) => e.fromStage === stage && e.toStage !== stage);
  // people who could act at a stage: the role's users, minus the person who executed (reconciliation needs someone else)
  const executor = left("EXECUTION")?.actorId ?? null;
  const candidates = (stage: string) =>
    users.filter((u) => u.role_id === STAGE_ROLE[stage] && !(stage === "RECONCILIATION" && u.user_id === executor));

  const current = !ended && !closed && idx >= 0 ? d.plan[idx] : null;
  const next = current ? candidates(current.stage) : [];
  const youAreUp = !!current && next.some((u) => u.user_id === userId);
  const sentBack = d.stage === "DRAFT" ? [...d.events].reverse().find((e) => e.action === "REQUEST_CHANGES") : null;

  async function switchTo(id: string) {
    setBusy(id);
    setErr(null);
    try {
      await login(id, DEMO_PASSWORD);
      signIn(id);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <ol className="grid gap-y-4 sm:grid-cols-2 lg:grid-cols-6">
        {d.plan.map((s, i) => {
          const done = !ended && (closed || (idx >= 0 && i < idx));
          const now = !ended && !closed && i === idx;
          const ev = s.stage === "DRAFT" ? { actorName: d.createdByName, at: d.createdAt } : left(s.stage);
          const who = candidates(s.stage);
          return (
            <li key={s.stage} className="relative flex gap-2.5 pr-3">
              <span className={cn("mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold", done ? "bg-emerald-500 text-white" : now ? "bg-brand-500 text-white shadow-glow ring-4 ring-brand-100" : "bg-canvas text-ink-4")}>
                {done ? <Check size={14} /> : ended && i === Math.max(idx, 0) ? <X size={13} /> : i + 1}
              </span>
              <span className="min-w-0">
                <span className={cn("block text-[12.5px] font-semibold", now ? "text-brand-700" : done ? "text-ink" : "text-ink-3")}>{s.label}</span>
                <span className="block text-[11px] text-ink-3">{s.role}</span>
                {done && ev && <span className="mt-0.5 block text-[11px] text-emerald-700">{ev.actorName}, {when(ev.at)}</span>}
                {now && <span className="mt-0.5 block text-[11px] font-medium text-brand-700">Waiting on {who.length ? who.map((u) => u.full_name.split(" ")[0]).join(" or ") : s.role.toLowerCase()}</span>}
                {!done && !now && who.length > 0 && <span className="mt-0.5 block text-[11px] text-ink-4">{who.map((u) => u.full_name.split(" ")[0]).join(" or ")}</span>}
              </span>
            </li>
          );
        })}
      </ol>

      {sentBack && (
        <p className="mt-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-900">
          <RotateCcw size={14} className="mt-0.5 shrink-0" /> Sent back to the portfolio manager by {sentBack.actorName}{sentBack.note ? `: ${sentBack.note}` : "."} It goes round again after the changes.
        </p>
      )}

      {DEMO && (
        <div className="mt-4 rounded-xl border border-brand-100 bg-brand-50/50 px-4 py-3">
          {ended ? (
            <p className="text-[12.5px] text-ink-2">This decision ended here ({d.stageLabel.toLowerCase()}). The chain stops, and the trail above is kept for audit.</p>
          ) : closed ? (
            <p className="text-[12.5px] text-ink-2"><b className="font-semibold text-emerald-700">Done.</b> The breach is cured and every step is on the record: who prepared it, who reviewed it, who consented, who executed it and who reconciled it.</p>
          ) : current ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 text-[12.5px] text-ink-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-brand-700">Walkthrough · step {idx + 1} of {d.plan.length}</p>
                <p className="mt-0.5"><b className="font-semibold text-ink">{current.role}</b>: {WHAT[current.stage]}</p>
                {youAreUp && <p className="mt-0.5 text-emerald-700">You are the right person for this step. Use the action panel below.</p>}
              </div>
              {!youAreUp && (
                <div className="flex flex-wrap gap-2">
                  {next.slice(0, 2).map((u) => (
                    <button key={u.user_id} onClick={() => switchTo(u.user_id)} disabled={!!busy} className="focus-ring inline-flex items-center gap-1.5 rounded-full bg-brand-500 px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-glow hover:bg-brand-600 disabled:opacity-60">
                      {busy === u.user_id ? <Loader2 size={13} className="animate-spin" /> : null} Continue as {u.full_name} <ArrowRight size={13} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : null}
          {err && <p role="alert" className="mt-2 text-[12px] text-rose-700">{err}</p>}
        </div>
      )}
    </div>
  );
}
