"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, FileText, Plus, ShieldCheck } from "lucide-react";
import { Button } from "@/components/workbench/Parts";
import { Card, CardTitle, Chip, Empty, Segmented } from "@/components/workbench/ui";
import { send } from "@/lib/api-write";
import { PERIODS, REPORT_TYPES, RELEASE_LABEL, RELEASE_TONE, typeLabel, type ReleaseInbox, type ReportRow, type ReportType, type SharedReportRow } from "@/lib/reports";
import { useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import { when } from "@/lib/decisions";

type View = "mine" | "shared" | "approvals";
type ScopeKind = "portfolio" | "investor" | "all";
const SEL = "focus-ring w-full rounded-xl border border-line bg-white px-3 py-2 text-[13px] text-ink";

function Generate({ onDone }: { onDone: () => void }) {
  const { me, userId } = useUser();
  const router = useRouter();
  const portfolios = useApi<{ portfolioId: string; name: string }[]>("/api/portfolios");
  const canClients = !!me?.capabilities.includes("VIEW_INVESTOR_PII");
  const clients = useApi<{ investorId: string; name?: string }[]>(canClients ? "/api/clients" : null);
  const [type, setType] = useState<ReportType>("PORTFOLIO_REVIEW");
  const [kind, setKind] = useState<ScopeKind>("portfolio");
  const [scopeId, setScopeId] = useState("");
  const [period, setPeriod] = useState("1Y");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const needsClient = type === "INVESTOR_SUMMARY";
  const effKind: ScopeKind = needsClient ? "investor" : kind;
  const ready = effKind === "all" || !!scopeId;

  async function go() {
    setBusy(true);
    setErr(null);
    try {
      const body: Record<string, unknown> = { type, period };
      if (effKind !== "all") { body.scope_kind = effKind; body.scope_id = scopeId; }
      if (effKind === "investor") body.investor_id = scopeId;
      const r = await send<{ reportId: string }>("POST", "/api/reports", userId, body);
      onDone();
      router.push(`/workbench/reports/${r.reportId}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  }

  return (
    <Card pad="p-4">
      <CardTitle>Generate a report</CardTitle>
      <div className="grid gap-3 md:grid-cols-4">
        <label className="text-[11.5px] text-ink-3">Report
          <select className={SEL} value={type} onChange={(e) => { setType(e.target.value as ReportType); setScopeId(""); }}>
            {REPORT_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </label>
        <label className="text-[11.5px] text-ink-3">Covers
          <select className={SEL} value={effKind} disabled={needsClient} onChange={(e) => { setKind(e.target.value as ScopeKind); setScopeId(""); }}>
            <option value="portfolio">One portfolio</option>
            {canClients && <option value="investor">One client</option>}
            <option value="all">Everything I can see</option>
          </select>
        </label>
        <label className="text-[11.5px] text-ink-3">{effKind === "investor" ? "Client" : effKind === "portfolio" ? "Portfolio" : "Scope"}
          {effKind === "all" ? <p className="mt-2 text-[12.5px] text-ink-4">No choice needed.</p> : (
            <select className={SEL} value={scopeId} onChange={(e) => setScopeId(e.target.value)}>
              <option value="">Choose…</option>
              {effKind === "portfolio" ? (portfolios.data ?? []).map((p) => <option key={p.portfolioId} value={p.portfolioId}>{p.name} ({p.portfolioId})</option>)
                : (clients.data ?? []).map((c) => <option key={c.investorId} value={c.investorId}>{c.name ?? c.investorId}</option>)}
            </select>
          )}
        </label>
        <label className="text-[11.5px] text-ink-3">Period
          <select className={SEL} value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[11.5px] text-ink-4">{REPORT_TYPES.find((t) => t.key === type)?.hint} Figures come from the same tools the chat uses; the report's wording only restates them.</p>
        <Button onClick={go} disabled={busy || !ready}><Plus size={14} /> {busy ? "Generating…" : "Generate"}</Button>
      </div>
      {err && <p className="mt-2 text-[12px] text-rose-600" role="alert">{err}</p>}
    </Card>
  );
}

function ReportList({ rows, empty, shared }: { rows: (ReportRow | SharedReportRow)[]; empty: string; shared?: boolean }) {
  if (!rows.length) return <Card><Empty>{empty}</Empty></Card>;
  return (
    <Card pad="p-2">
      <ul className="divide-y divide-line/60">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/workbench/reports/${r.id}`} className="focus-ring group flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-canvas/60">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><FileText size={16} /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium text-ink">{r.title}</span>
                <span className="block text-[11.5px] text-ink-3">
                  {r.id} · {typeLabel(r.type)} · {when(r.createdAt)}
                  {shared && "sharedByName" in r ? ` · shared by ${r.sharedByName ?? r.sharedBy}` : ""}
                </span>
                {shared && "note" in r && r.note && <span className="block truncate text-[11.5px] italic text-ink-4">“{r.note}”</span>}
              </span>
              <ArrowRight size={14} className="text-ink-4 group-hover:text-brand-600" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function ReportsPage() {
  const { me } = useUser();
  const canGenerate = !!me?.capabilities.includes("GENERATE_REPORT");
  const isApprover = !!me?.capabilities.includes("APPROVE_REQUESTS");
  const [view, setView] = useState<View>(canGenerate ? "mine" : "shared");
  const mine = useApi<ReportRow[]>("/api/reports");
  const shared = useApi<SharedReportRow[]>("/api/report-shares");
  const releases = useApi<ReleaseInbox[]>("/api/report-releases");
  const waiting = (releases.data ?? []).filter((r) => r.state === "PENDING");
  const toDecide = waiting.filter((r) => r.canDecide).length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-ink"><FileText size={18} className="text-brand-600" /> Reports</h1>
        <p className="mt-1 text-[13px] text-ink-3">Generate a report, download it, share it with colleagues, or ask Compliance to approve sending it outside the firm.</p>
      </div>

      {canGenerate && <Generate onDone={mine.reload} />}

      <Segmented<View>
        value={view} onChange={setView}
        options={[
          { key: "mine", label: "My reports", count: mine.data?.length },
          { key: "shared", label: "Shared with me", count: shared.data?.length },
          { key: "approvals", label: isApprover ? "Release approvals" : "My release requests", count: isApprover ? toDecide || undefined : waiting.length || undefined },
        ]}
      />

      {view === "mine" && (mine.loading && !mine.data ? <p className="py-8 text-center text-sm text-ink-3">Loading…</p> : <ReportList rows={mine.data ?? []} empty="You have not generated a report yet." />)}
      {view === "shared" && (shared.loading && !shared.data ? <p className="py-8 text-center text-sm text-ink-3">Loading…</p> : <ReportList shared rows={shared.data ?? []} empty="Nobody has shared a report with you." />)}
      {view === "approvals" && (
        <Card pad="p-2">
          {!releases.data?.length ? <Empty>{isApprover ? "No report is waiting to leave the firm." : "You have not asked to send a report outside the firm."}</Empty> : (
            <ul className="divide-y divide-line/60">
              {releases.data.map((r) => (
                <li key={r.id}>
                  <Link href={`/workbench/reports/${r.reportId}`} className="focus-ring group flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-canvas/60">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-600"><ShieldCheck size={16} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-ink">{r.title} <span className="font-normal text-ink-4">to {r.recipientName}{r.recipientOrg ? `, ${r.recipientOrg}` : ""}</span></span>
                      <span className="block text-[11.5px] text-ink-3">{r.reportId} · asked by {r.requestedByName} · {when(r.requestedAt)}{r.containsClientData ? " · contains client data" : ""}</span>
                    </span>
                    {r.canDecide && <Chip tone="blue">Your decision</Chip>}
                    <Chip tone={RELEASE_TONE[r.state]}>{RELEASE_LABEL[r.state]}</Chip>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
