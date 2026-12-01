"use client";
// The proposal brief behind a Pre-sales opportunity: why this client, why now, the checks it has passed, the facts the proposal rests on,
// and what happens next. SECUREA prepares it; the RM decides, and a client's consent comes before anything is done.

import { useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, MessageSquareText, ShieldAlert } from "lucide-react";
import { Card, CardTitle, Chip } from "@/components/workbench/ui";
import { crore, useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import { dismissNba, snoozeNba } from "@/lib/predict";
import { pctOf, words } from "@/lib/desk-api";

interface Gate { name: string; passed: boolean; detail: string }
interface Nba {
  nbaId: string; investorId: string; actionType: string; productId: string | null; valueInr: number | null; confidence: number | null; band: string | null;
  reasons: string[]; gates: Gate[]; proposal: { decisionType: string; payload: Record<string, unknown> }; status: string; asOf: string; expiresAt: string | null; modelVersion: string | null;
}
interface Explain { whyNow?: string; score?: { formula: string; propensity: number; valueInr: number; uplift: number; confidence: number }; whyNotAlternatives?: { reason: string; productId: string; actionType: string }[] }

const DISMISS_REASONS = ["Not suitable now", "Client already declined", "Already actioned elsewhere", "Wrong data", "Other"];
const SKIP = new Set(["gates", "reasons", "modelVersions", "score", "actionType", "investorId", "investorName", "asOf", "holdingId", "subjectId"]);
const nice = (k: string) => k.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const show = (k: string, v: unknown): string => {
  if (v == null || v === "") return "n/a";
  if (typeof v === "number") return /inr$/i.test(k) ? crore(v) : String(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

const NEXT: Record<string, string[]> = {
  TASK: ["The relationship manager refreshes the record (KYC or risk profile) with the client.", "Once it is current, product proposals for this client are unblocked automatically."],
  DEFAULT: [
    "The relationship manager speaks to the client within the contact rules shown above and explains the idea in plain words.",
    "Suitability is recorded against the client's risk profile. Compliance reviews anything that changes what they hold.",
    "Large or unusual proposals also go to the CIO.",
    "The client gives consent. Only then does Operations book anything, and a second person reconciles it.",
  ],
};

export default function ProposalPage() {
  const { nbaId } = useParams<{ nbaId: string }>();
  const { userId } = useUser();
  const router = useRouter();
  const nba = useApi<Nba>(`/api/nba/${encodeURIComponent(nbaId)}`);
  const why = useApi<Explain>(`/api/nba/${encodeURIComponent(nbaId)}/explain`);
  const [reason, setReason] = useState(DISMISS_REASONS[0]);
  const [dismissing, setDismissing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run(done: string, fn: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      setMsg(done);
      setTimeout(() => router.push("/workbench/desk"), 900);
    } catch (e: any) {
      setErr(e.message);
    }
  }

  const back = <Link href="/workbench/desk" className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft size={14} /> Pre-sales desk</Link>;
  if (nba.loading && !nba.data) return <div className="space-y-4">{back}<p className="py-16 text-center text-sm text-ink-3">Preparing the proposal…</p></div>;
  if (nba.error || !nba.data) return <div className="space-y-4">{back}<Card><p className="text-[13px] text-rose-600" role="alert">{nba.error ?? "This proposal is not available."}</p></Card></div>;

  const n = nba.data;
  const p = n.proposal?.payload ?? {};
  const name = String(p.investorName ?? n.investorId);
  const blocked = n.gates.filter((g) => !g.passed);
  const facts = Object.entries(p).filter(([k, v]) => !SKIP.has(k) && v != null && typeof v !== "object");
  const steps = NEXT[n.proposal?.decisionType === "TASK" ? "TASK" : "DEFAULT"];
  const closed = n.status !== "ACTIVE" && n.status !== "SNOOZED";

  return (
    <div className="space-y-4">
      {back}

      <Card pad="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">Proposal brief · {n.nbaId}</p>
            <h1 className="mt-0.5 text-[22px] font-semibold leading-tight tracking-tight text-ink">{words(n.actionType)}{n.productId ? ` · ${n.productId}` : ""}</h1>
            <p className="mt-0.5 text-[13px] text-ink-3">For <Link href={`/workbench/clients/${n.investorId}`} className="font-medium text-brand-700 hover:underline">{name}</Link> · as of {n.asOf}{n.expiresAt ? `, valid until ${String(n.expiresAt).slice(0, 10)}` : ""}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {n.valueInr != null && <Chip tone="blue">{crore(n.valueInr)} expected value</Chip>}
            {n.band && <Chip tone={n.band === "HIGH" ? "green" : n.band === "MEDIUM" ? "amber" : "gray"}>{pctOf(n.confidence)} confidence</Chip>}
            {closed && <Chip tone="gray">{words(n.status)}</Chip>}
          </div>
        </div>
        {blocked.length > 0 && (
          <p className="mt-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-[12.5px] text-amber-900" role="status">
            <ShieldAlert size={15} className="mt-0.5 shrink-0" /> This cannot go to the client yet: {blocked.map((g) => `${words(g.name)} (${g.detail})`).join("; ")}
          </p>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Card>
            <CardTitle>Why this client, why now</CardTitle>
            <ul className="space-y-1.5 text-[13px] leading-relaxed text-ink-2">{n.reasons.map((r, i) => <li key={i}>· {typeof r === "string" ? r : JSON.stringify(r)}</li>)}</ul>
            {why.data?.whyNow && <p className="mt-3 text-[12px] text-ink-3">{why.data.whyNow}</p>}
            {why.data?.score && <p className="mt-1 text-[11.5px] text-ink-4">How it was scored: {why.data.score.formula}. Estimate, not certainty.</p>}
          </Card>

          {facts.length > 0 && (
            <Card>
              <CardTitle>What the proposal rests on</CardTitle>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12.5px]">
                {facts.map(([k, v]) => <div key={k}><dt className="text-ink-4">{nice(k)}</dt><dd className="font-medium text-ink">{show(k, v)}</dd></div>)}
              </dl>
            </Card>
          )}

          <Card>
            <CardTitle>What happens next</CardTitle>
            <ol className="space-y-2 text-[12.5px] leading-relaxed text-ink-2">
              {steps.map((s, i) => <li key={i} className="flex gap-2.5"><span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-canvas text-[10.5px] font-semibold text-ink-3">{i + 1}</span>{s}</li>)}
            </ol>
            <p className="mt-3 text-[11.5px] text-ink-4">SECUREA prepares this. It never contacts the client, trades or moves money.</p>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardTitle>Checks before it reaches the client</CardTitle>
            <ul className="space-y-2">
              {n.gates.map((g) => (
                <li key={g.name} className="flex items-start gap-2 text-[12.5px]">
                  {g.passed ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-500" /> : <ShieldAlert size={15} className="mt-0.5 shrink-0 text-rose-500" />}
                  <span><span className="font-medium text-ink">{words(g.name)}</span><span className="block text-[11.5px] text-ink-3">{g.detail}</span></span>
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <CardTitle>Your move</CardTitle>
            <div className="flex flex-col gap-2">
              <Link href={`/?ask=${encodeURIComponent(`Draft a short, plain note I can use to talk to ${name} about this: ${words(n.actionType)}. Use only facts from their record.`)}`} className="focus-ring inline-flex items-center justify-center gap-1.5 rounded-full bg-brand-500 px-3.5 py-2 text-[12.5px] font-semibold text-white shadow-glow hover:bg-brand-600">
                <MessageSquareText size={14} /> Draft the client note with Ask SECUREA
              </Link>
              <Link href={`/workbench/clients/${n.investorId}`} className="focus-ring inline-flex items-center justify-center rounded-full border border-line bg-white px-3.5 py-2 text-[12.5px] font-medium text-ink-2 hover:bg-canvas">Open the client</Link>
              {!closed && (
                <>
                  <button onClick={() => run("Snoozed for 7 days.", () => snoozeNba(userId, n.nbaId, new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)))} className="focus-ring rounded-full border border-line bg-white px-3.5 py-2 text-[12.5px] font-medium text-ink-2 hover:bg-canvas">Snooze 7 days</button>
                  {!dismissing ? (
                    <button onClick={() => setDismissing(true)} className="focus-ring rounded-full border border-line bg-white px-3.5 py-2 text-[12.5px] font-medium text-ink-2 hover:bg-canvas">Dismiss</button>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <select aria-label="Dismiss reason" value={reason} onChange={(e) => setReason(e.target.value)} className="focus-ring rounded-lg border border-line bg-white px-2 py-1.5 text-[12px] text-ink-2">{DISMISS_REASONS.map((r) => <option key={r}>{r}</option>)}</select>
                      <button onClick={() => run("Dismissed. The reason feeds the models.", () => dismissNba(userId, n.nbaId, reason))} className="focus-ring rounded-full bg-rose-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-rose-700">Confirm dismiss</button>
                    </div>
                  )}
                </>
              )}
            </div>
            {msg && <p className="mt-2 text-[12px] text-emerald-700" role="status">{msg}</p>}
            {err && <p className="mt-2 text-[12px] text-rose-600" role="alert">{err}</p>}
          </Card>
        </div>
      </div>
    </div>
  );
}
