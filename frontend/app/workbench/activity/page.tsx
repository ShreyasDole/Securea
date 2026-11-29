"use client";

import { useState } from "react";
import { AlertTriangle, Bell, CheckCircle2, Database, FileText, GitCompare, ShieldAlert, XCircle } from "lucide-react";
import { Panel, Pill } from "@/components/workbench/Parts";
import { useApi } from "@/lib/use-api";
import { cn } from "@/lib/utils";

interface Act { activity_id: string; ts: string; actor_type: string; actor: string; activity_type: string; entity_type: string; entity_id: string; summary: string }
interface Approvals { counts: { status: string; n: number }[]; rows: { request_id: string; action_type: string; subject_id: string; status: string; requested_at: string; decision_note: string | null; sla_breached: string; maker_checker_ok: string; requested_by: string }[] }
interface Audit { audit_id: string; ts: string; user_name: string; action: string; entity_type: string; entity_id: string; outcome: string; reason: string | null }

const FILTERS = [
  { label: "All", prefix: "" },
  { label: "Approvals", prefix: "APPROVAL" },
  { label: "Mandate", prefix: "MANDATE" },
  { label: "Sync", prefix: "SYNC" },
  { label: "Documents", prefix: "DOCUMENT" },
  { label: "Reconciliation", prefix: "RECON" },
  { label: "Alerts", prefix: "NEWS" },
] as const;

function meta(type: string) {
  if (type.startsWith("APPROVAL_REJECTED")) return { icon: XCircle, cls: "bg-rose-50 text-rose-600", tone: "red" as const };
  if (type.startsWith("APPROVAL")) return { icon: CheckCircle2, cls: "bg-emerald-50 text-emerald-600", tone: "green" as const };
  if (type.startsWith("MANDATE") || type.startsWith("SECURITY")) return { icon: ShieldAlert, cls: "bg-rose-50 text-rose-600", tone: "red" as const };
  if (type.startsWith("SYNC")) return { icon: Database, cls: "bg-brand-50 text-brand-600", tone: "blue" as const };
  if (type.startsWith("DOCUMENT") || type.startsWith("REPORT")) return { icon: FileText, cls: "bg-violet-50 text-violet-600", tone: "gray" as const };
  if (type.startsWith("RECON")) return { icon: GitCompare, cls: "bg-amber-50 text-amber-600", tone: "amber" as const };
  if (type.startsWith("NEWS")) return { icon: Bell, cls: "bg-amber-50 text-amber-600", tone: "amber" as const };
  return { icon: AlertTriangle, cls: "bg-canvas text-ink-3", tone: "gray" as const };
}

const when = (ts: string) => ts.replace("T", " ").slice(0, 16);

export default function ActivityPage() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>(FILTERS[0]);
  const acts = useApi<Act[]>(`/api/workbench/activity${filter.prefix ? `?type=${filter.prefix}` : ""}`);
  const approvals = useApi<Approvals>("/api/workbench/approvals");
  const audit = useApi<Audit[]>("/api/workbench/audit");

  const count = (s: string) => approvals.data?.counts.find((c) => c.status === s)?.n ?? 0;
  const pending = (approvals.data?.rows ?? []).filter((r) => r.status === "PENDING");

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[21px] font-semibold tracking-tight text-ink">Activity &amp; History</h1>
        <p className="mt-1 text-sm text-ink-3">Who did what and when. Every approval and execution is recorded.</p>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <Panel>
          <div role="group" aria-label="Filter activity" className="mb-4 flex flex-wrap gap-2">
            {FILTERS.map((k) => (
              <button
                key={k.label}
                onClick={() => setFilter(k)}
                aria-pressed={filter.label === k.label}
                className={cn(
                  "focus-ring rounded-full border px-3.5 py-1.5 text-[12px] font-medium transition",
                  filter.label === k.label ? "border-brand-500 bg-brand-500 text-white shadow-glow" : "border-line bg-white text-ink-2 hover:border-brand-300",
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
          {acts.error && <p className="text-sm text-rose-700" role="alert">{acts.error}</p>}
          <ul className="divide-y divide-line">
            {(acts.data ?? []).map((a) => {
              const m = meta(a.activity_type);
              return (
                <li key={a.activity_id} className="flex items-start gap-3 py-3.5">
                  <span className={cn("mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full", m.cls)}><m.icon size={16} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] text-ink">{a.summary}</p>
                    <p className="mt-0.5 text-[11px] text-ink-3">{a.actor} · {when(a.ts)} · {a.entity_type.toLowerCase()} {a.entity_id}</p>
                  </div>
                  <Pill tone={m.tone}>{a.activity_type.replace(/_/g, " ").toLowerCase()}</Pill>
                </li>
              );
            })}
            {acts.loading && <li className="py-6 text-center text-sm text-ink-3">Loading…</li>}
            {!acts.loading && (acts.data ?? []).length === 0 && !acts.error && <li className="py-6 text-center text-sm text-ink-3">Nothing here yet.</li>}
          </ul>
        </Panel>

        <div className="space-y-5">
          <Panel title="Approvals">
            <div className="grid grid-cols-3 gap-2 text-center">
              {[["Approved", count("APPROVED")], ["Rejected", count("REJECTED")], ["Pending", count("PENDING")]].map(([l, n]) => (
                <div key={l as string} className="rounded-2xl bg-canvas py-3"><p className="text-xl font-semibold text-ink">{n}</p><p className="text-[10.5px] text-ink-3">{l}</p></div>
              ))}
            </div>
            {pending.length > 0 && (
              <ul className="mt-4 space-y-2.5">
                {pending.map((p) => (
                  <li key={p.request_id} className="rounded-2xl bg-amber-50/60 p-3">
                    <p className="text-[12px] font-medium text-ink">{p.action_type.replace(/_/g, " ").toLowerCase()} · {p.subject_id}</p>
                    <p className="mt-0.5 text-[11px] text-ink-3">{p.requested_by} · {when(p.requested_at)}{p.sla_breached === "Y" ? " · SLA breached" : ""}</p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Audit trail">
            {audit.error ? (
              <p className="text-[12px] text-ink-3">{audit.error}</p>
            ) : (
              <ul className="space-y-2.5">
                {(audit.data ?? []).slice(0, 8).map((a) => (
                  <li key={a.audit_id} className="text-[12px]">
                    <p className="text-ink-2"><b className="font-medium text-ink">{a.user_name}</b> · {a.action.replace(/_/g, " ").toLowerCase()} {a.entity_id}</p>
                    <p className="text-[11px] text-ink-3">{when(a.ts)} · <span className={a.outcome === "ALLOWED" ? "text-emerald-600" : "text-rose-600"}>{a.outcome.toLowerCase()}</span>{a.reason ? ` · ${a.reason}` : ""}</p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
