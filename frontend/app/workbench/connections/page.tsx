"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Database, FileSpreadsheet, FileText, Plus, RefreshCw, Upload, X } from "lucide-react";
import { Button, Panel, Pill } from "@/components/workbench/Parts";
import { useApi } from "@/lib/use-api";
import { uploadDocument, type UploadedDoc } from "@/lib/api-write";
import { useUser } from "@/lib/user-context";

const CATALOG = ["Portfolio management system", "Custodian", "Market data", "Benchmark provider", "CRM", "SharePoint", "Custom API"];

interface Source { source_id: string; source_name: string; source_type: string; data_provided: string; sync_frequency: string; delivery_format: string; status: string }
interface SyncLatest { source_id: string; status: string; started_at: string; file_name: string; rows_received: number; rows_loaded: number; rows_rejected: number; error_message: string | null }
interface SyncInfo { latest: SyncLatest[]; lastSuccess: { source_id: string; last_success: string }[]; problems: (SyncLatest & { run_id: string })[] }
interface Mapping { mapping_id: string; source_field: string; twin_field: string; transform_rule: string; required: string }
interface Finding { category: string; key: string; severity: "high" | "medium" | "low"; summary: string }

const short = (ts?: string | null) => (ts ? ts.replace("T", " ").slice(0, 16) : "never");

function health(src: Source, latest?: SyncLatest): { tone: "green" | "amber" | "red" | "gray"; label: string } {
  if (src.status === "ARCHIVED") return { tone: "gray", label: "Archived" };
  if (!latest) return { tone: "gray", label: src.status === "CONNECTED" ? "No runs yet" : src.status.toLowerCase() };
  if (latest.status === "FAILED") return { tone: "red", label: "Failed" };
  if (latest.status === "DELAYED" || latest.status === "PARTIAL") return { tone: "amber", label: latest.status === "DELAYED" ? "Delayed" : "Partial" };
  return { tone: "green", label: "Healthy" };
}

export default function ConnectionsPage() {
  const [adding, setAdding] = useState(false);
  const { userId, me } = useUser();
  const [uploads, setUploads] = useState<{ key: number; name: string; pct: number; doc?: UploadedDoc; error?: string }[]>([]);
  const canUpload = !!me?.capabilities.includes("UPLOAD_DATA");

  // Each file is uploaded for real: stored, read, matched to an investor and compared with the Twin.
  const addFiles = (files: File[]) => {
    for (const f of files.slice(0, 10)) {
      const key = Date.now() + Math.random();
      setUploads((u) => [...u, { key, name: f.name, pct: 0 }]);
      const set = (fn: (x: (typeof uploads)[number]) => (typeof uploads)[number]) => setUploads((u) => u.map((x) => (x.key === key ? fn(x) : x)));
      uploadDocument(f, userId, (pct) => set((x) => ({ ...x, pct })))
        .then((doc) => set((x) => ({ ...x, pct: 100, doc })))
        .catch((e) => set((x) => ({ ...x, error: e.message })));
    }
  };
  const sources = useApi<Source[]>("/api/workbench/connections");
  const sync = useApi<SyncInfo>("/api/workbench/sync");
  const mappings = useApi<Mapping[]>("/api/workbench/field-mappings");
  const findings = useApi<Finding[]>("/api/workbench/findings");

  const latest = new Map((sync.data?.latest ?? []).map((l) => [l.source_id, l]));
  const lastOk = new Map((sync.data?.lastSuccess ?? []).map((l) => [l.source_id, l.last_success]));
  const breaks = (findings.data ?? []).filter((f) => f.category.startsWith("RECON_"));
  const refresh = () => { sources.reload(); sync.reload(); findings.reload(); };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[21px] font-semibold tracking-tight text-ink">Data &amp; Connections</h1>
          <p className="mt-1 text-sm text-ink-3">Where the Twin gets its data, and whether it can be trusted.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={refresh}><RefreshCw size={15} /> Refresh</Button>
          <Button onClick={() => setAdding(true)}><Plus size={15} /> Add connection</Button>
        </div>
      </div>

      <Panel title="Connected systems">
        {sources.error && <p className="text-sm text-rose-700" role="alert">{sources.error}</p>}
        <ul className="grid gap-3 md:grid-cols-2">
          {(sources.data ?? []).map((c) => {
            const l = latest.get(c.source_id);
            const h = health(c, l);
            return (
              <li key={c.source_id} className="rounded-2xl border border-line p-3.5">
                <div className="flex items-center gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><Database size={18} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold text-ink">{c.source_name}</p>
                    <p className="text-[11px] text-ink-3">{c.source_type.replace(/_/g, " ").toLowerCase()} · {c.sync_frequency.toLowerCase()} · {c.delivery_format}</p>
                  </div>
                  <Pill tone={h.tone}>{h.label}</Pill>
                </div>
                <p className="mt-2.5 text-[11.5px] text-ink-3">
                  {l ? <>Last run {short(l.started_at)} · {l.rows_loaded.toLocaleString("en-IN")} of {l.rows_received.toLocaleString("en-IN")} rows{l.rows_rejected ? ` (${l.rows_rejected} rejected)` : ""}</> : "No sync history"}
                  {lastOk.has(c.source_id) && l && l.status !== "SUCCESS" && <> · last good run {short(lastOk.get(c.source_id))}</>}
                </p>
                {l?.error_message && <p className="mt-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11.5px] text-rose-700">{l.error_message}</p>}
              </li>
            );
          })}
        </ul>
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Upload documents and data">
          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); if (canUpload) addFiles(Array.from(e.dataTransfer.files)); }}
            className="flex cursor-pointer flex-col items-center rounded-2xl border-2 border-dashed border-brand-200 bg-brand-50/30 px-6 py-8 text-center transition focus-within:ring-2 focus-within:ring-brand-300 hover:bg-brand-50/60"
          >
            <Upload className="text-brand-500" />
            <span className="mt-3 text-sm font-medium text-ink">Drop PDF or Excel files</span>
            <span className="mt-1 text-xs text-ink-3">{canUpload ? "or click to browse. Each file is read and compared with the Twin; nothing changes until a person approves." : "Your role cannot upload documents."}</span>
            <input type="file" multiple accept=".pdf,.xlsx" disabled={!canUpload} className="sr-only" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          </label>
          {uploads.length > 0 && (
            <ul className="mt-3 space-y-2">
              {uploads.map((u) => (
                <li key={u.key} className="rounded-xl bg-canvas px-3 py-2 text-sm text-ink-2">
                  <div className="flex items-center gap-2.5">
                    {/\.xlsx$/i.test(u.name) ? <FileSpreadsheet size={15} className="text-emerald-600" /> : <FileText size={15} className="text-brand-600" />}
                    <span className="flex-1 truncate">{u.name}</span>
                    {u.error ? <Pill tone="red">Failed</Pill> : u.doc ? <Pill tone={u.doc.duplicate ? "gray" : "green"}>{u.doc.duplicate ? "Already uploaded" : u.doc.status.toLowerCase()}</Pill> : <Pill tone="amber">{u.pct}%</Pill>}
                  </div>
                  {!u.doc && !u.error && <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white" role="progressbar" aria-valuenow={u.pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-brand-500 transition-[width]" style={{ width: `${u.pct}%` }} /></div>}
                  {u.error && <p role="alert" className="mt-1 text-xs text-rose-700">{u.error}</p>}
                  {u.doc && (
                    <p className="mt-1 text-xs text-ink-3">
                      {u.doc.id} · {u.doc.docType.replace(/_/g, " ").toLowerCase()}{u.doc.investorId ? ` · ${u.doc.investorId}` : " · no investor matched"}
                      {u.doc.comparison ? ` · ${u.doc.comparison.match} of ${u.doc.comparison.lines} lines match${u.doc.comparison.mismatch + u.doc.comparison.newItems > 0 ? `, ${u.doc.comparison.mismatch + u.doc.comparison.newItems} to review` : ""}` : ""}
                    </p>
                  )}
                  {u.doc?.warnings.slice(0, 2).map((w) => <p key={w} className="mt-1 text-xs text-amber-700">{w}</p>)}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-[11px] text-ink-3">Open an investor in My Financial Twin to see their documents, or ask SECUREA to review one.</p>
        </Panel>

        <Panel title="Field mapping · Trident custodian file">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[360px] text-left text-[12px]">
              <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
                <tr><th className="pb-2 font-medium">Source field</th><th className="pb-2 font-medium">Twin field</th><th className="pb-2 font-medium">Rule</th></tr>
              </thead>
              <tbody>
                {(mappings.data ?? []).map((f) => (
                  <tr key={f.mapping_id} className="border-t border-line align-top">
                    <td className="py-2 pr-2 font-mono text-[11px] text-ink-2">{f.source_field}</td>
                    <td className="py-2 pr-2 text-ink">{f.twin_field}</td>
                    <td className="py-2 text-ink-3">{f.transform_rule}{f.required === "Y" && <span className="ml-1 font-semibold text-brand-600">required</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <Panel title={`Reconciliation breaks · ${breaks.length} open`}>
        {breaks.length === 0 ? (
          <p className="text-sm text-ink-3">PMS and custodian agree. Nothing to review.</p>
        ) : (
          <ul className="divide-y divide-line">
            {breaks.map((b) => (
              <li key={b.category + b.key} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-3">
                <div className="min-w-[220px] flex-1">
                  <p className="text-[13px] font-medium text-ink">{b.key}</p>
                  <p className="text-[12px] text-ink-3">{b.summary}</p>
                </div>
                <Pill tone={b.severity === "high" ? "red" : "amber"}>{b.category.replace("RECON_BREAK_", "").replace(/_/g, " ").toLowerCase()}</Pill>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[11px] text-ink-3">Force-matching a break needs Operations approval (and Compliance above ₹1 lakh).</p>
      </Panel>

      <AnimatePresence>
        {adding && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 grid place-items-center bg-ink/20 p-4 backdrop-blur-sm">
            <motion.div role="dialog" aria-modal="true" aria-label="Add connection" initial={{ y: 16 }} animate={{ y: 0 }} className="w-full max-w-md rounded-[28px] bg-white p-6 shadow-float">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-ink">Add a connection</h2>
                <button onClick={() => setAdding(false)} aria-label="Close" className="focus-ring grid h-9 w-9 place-items-center rounded-full hover:bg-canvas"><X size={17} /></button>
              </div>
              <ul className="mt-4 grid grid-cols-2 gap-2.5">
                {CATALOG.map((c) => (
                  <li key={c}>
                    <button onClick={() => setAdding(false)} className="focus-ring w-full rounded-2xl border border-line px-3.5 py-3 text-left text-sm font-medium text-ink transition hover:border-brand-300 hover:bg-brand-50/50">{c}</button>
                  </li>
                ))}
              </ul>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
