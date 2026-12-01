"use client";

import { useState } from "react";
import {
  Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid,
} from "recharts";
import {
  AlertTriangle, ArrowRight, CheckCircle2, Download, FileText, Loader2, Plus, ShieldCheck, ThumbsDown, ThumbsUp, XCircle,
} from "lucide-react";
import { cn, pct } from "@/lib/utils";
import { api, downloadFile } from "@/lib/api";
import { useUser } from "@/lib/user-context";
import type { Block } from "@/lib/blocks";
import DocumentCard from "./DocumentCard";
import PredictionBlock from "@/components/predict/PredictionBlock";

const PALETTE = ["#1F55E6", "#5C8DFF", "#8DB3FF", "#B9D1FF", "#DCE9FF", "#9AA3B2"];

function Card({ title, children, className, action }: { title?: string; children: React.ReactNode; className?: string; action?: React.ReactNode }) {
  return (
    <div className={cn("rounded-2xl border border-line bg-white p-4 shadow-chip", className)}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">{title}</p>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/** Saves a file from the API. The server checks EXPORT_FILE and records the export; a refusal is shown, not hidden. */
function useDownload() {
  const { userId } = useUser();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, path: string, name: string) => {
    setBusy(key);
    setError(null);
    try {
      await downloadFile(path, userId, name);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

function CsvButton({ query }: { query?: string }) {
  const { busy, error, run } = useDownload();
  if (!query) return null;
  return (
    <span className="inline-flex items-center gap-2">
      {error && <span className="text-[11px] text-rose-600">{error}</span>}
      <button
        onClick={() => run("csv", `/api/export?${query}`, "export.csv")}
        disabled={busy !== null}
        title="Export the full table as CSV"
        aria-label="Export as CSV"
        className="focus-ring inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[10.5px] font-medium normal-case tracking-normal text-ink-2 hover:bg-canvas disabled:opacity-60"
      >
        {busy ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />} CSV
      </button>
    </span>
  );
}

function Facts({ items, title }: { items: Extract<Block, { type: "facts" }>["items"]; title?: string }) {
  return (
    <div>
      {title && <p className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">{title}</p>}
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      {items.map((f) => (
        <div key={f.label} className="rounded-2xl border border-line bg-white p-3.5 shadow-chip">
          <p className="text-[10.5px] text-ink-3">{f.label}</p>
          <p
            className={cn(
              "mt-1 text-[15px] font-semibold tracking-tight",
              f.tone === "up" && "text-emerald-600",
              f.tone === "down" && "text-rose-600",
              f.tone === "warn" && "text-amber-600",
            )}
          >
            {f.value}
          </p>
        </div>
      ))}
    </div>
    </div>
  );
}

function Allocation({ data, note, title }: Extract<Block, { type: "allocation" }>) {
  return (
    <Card title={title ?? "Asset allocation"}>
      <div className="flex flex-col items-center gap-4 sm:flex-row">
        {/* Fixed size, no entry animation: a responsive container measured inside the animated chat bubble can read 0 and draw nothing. */}
        <div className="h-44 w-44 shrink-0">
          <PieChart width={176} height={176}>
            <Pie data={data} dataKey="weight" nameKey="name" cx="50%" cy="50%" innerRadius={52} outerRadius={78} paddingAngle={2} stroke="none" isAnimationActive={false}>
              {data.map((_, i) => (
                <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
              ))}
            </Pie>
            <Tooltip formatter={(v) => `${Number(v).toFixed(1)}%`} />
          </PieChart>
        </div>
        <ul className="w-full space-y-2">
          {data.map((d, i) => (
            <li key={d.name} className="flex items-center gap-2.5 text-sm">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />
              <span className="flex-1 text-ink-2">{d.name}</span>
              <span className="font-medium text-ink">{d.weight.toFixed(1)}%</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="mt-3 border-t border-line pt-3 text-xs text-ink-3">{note}</p>
    </Card>
  );
}

function Performance({ data, benchmark, title, method }: Extract<Block, { type: "performance" }>) {
  return (
    <Card title={title ?? "Cumulative return"}>
      <div className="h-56">
        <ResponsiveContainer>
          <LineChart data={data} margin={{ left: -18, right: 8, top: 8 }}>
            <CartesianGrid stroke="#EEF0F4" vertical={false} />
            <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#6B7588" }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: "#6B7588" }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}%`} />
            <Tooltip formatter={(v) => `${Number(v).toFixed(1)}%`} />
            <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
            <Line name="Portfolio" dataKey="portfolio" stroke="#1F55E6" strokeWidth={2.5} dot={false} />
            {benchmark && <Line name={benchmark} dataKey="benchmark" stroke="#9AA3B2" strokeWidth={2} strokeDasharray="5 4" dot={false} />}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {method && <p className="mt-2 text-[10.5px] text-ink-3">{method}</p>}
    </Card>
  );
}

function Prices({ data, title, adjusted, note }: Extract<Block, { type: "prices" }>) {
  const showRaw = adjusted && data.some((d) => Math.abs(d.raw - d.price) > 0.01);
  return (
    <Card title={`${title} · ${adjusted ? "adjusted" : "raw"} close`}>
      <div className="h-56">
        <ResponsiveContainer>
          <LineChart data={data} margin={{ left: -8, right: 8, top: 8 }}>
            <CartesianGrid stroke="#EEF0F4" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: "#6B7588" }} axisLine={false} tickLine={false} minTickGap={36} />
            <YAxis tick={{ fontSize: 11, fill: "#6B7588" }} axisLine={false} tickLine={false} domain={["auto", "auto"]} tickFormatter={(v) => `₹${v}`} />
            <Tooltip formatter={(v) => `₹${Number(v).toLocaleString("en-IN")}`} />
            {showRaw && <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />}
            <Line name={adjusted ? "Adjusted" : "Close"} dataKey="price" stroke="#1F55E6" strokeWidth={2.5} dot={false} />
            {showRaw && <Line name="Raw (unadjusted)" dataKey="raw" stroke="#9AA3B2" strokeWidth={1.5} strokeDasharray="5 4" dot={false} />}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-[10.5px] text-ink-3">{note}</p>
    </Card>
  );
}

function News({ items, title, note }: Extract<Block, { type: "news" }>) {
  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-ink-3">No usable news events in this range.</p>
      ) : (
        <ul className="space-y-2.5">
          {items.map((n, i) => (
            <li key={i} className="flex gap-3 text-sm">
              <span className="w-[78px] shrink-0 text-xs text-ink-3">{n.date}</span>
              <div className="min-w-0 flex-1">
                <p className="text-ink">{n.headline}</p>
                <p className="text-[11px] text-ink-3">
                  {n.kind.toLowerCase().replace(/_/g, " ")}
                  {n.symbol ? ` · ${n.symbol}` : ""}
                </p>
              </div>
              {n.sentiment != null && (
                <span className={cn("self-start rounded-full px-2 py-0.5 text-[10.5px] font-medium", n.sentiment > 0.1 ? "bg-emerald-50 text-emerald-700" : n.sentiment < -0.1 ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600")}>
                  {n.sentiment > 0.1 ? "positive" : n.sentiment < -0.1 ? "negative" : "neutral"}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 border-t border-line pt-3 text-xs text-ink-3">{note}</p>
    </Card>
  );
}

function DataTable({ title, columns, rows, note }: Extract<Block, { type: "table" }>) {
  return (
    <Card title={title} className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-left text-sm">
        <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
          <tr>
            {columns.map((c, i) => (
              <th key={i} className={cn("pb-2 font-medium", i > 0 && "pl-3")}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-t border-line">
              {r.map((cell, ci) => {
                const text = cell == null ? "—" : String(cell);
                const bad = /^(INCOMPLETE|rejected|excluded|no factsheet)/i.test(text);
                return (
                  <td key={ci} className={cn("py-2.5 text-ink-2", ci === 0 && "font-medium text-ink", ci > 0 && "pl-3", bad && "text-amber-600")}>
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {note && <p className="mt-3 border-t border-line pt-3 text-xs text-ink-3">{note}</p>}
    </Card>
  );
}

function Holdings({ rows, title, export: exportQuery }: Extract<Block, { type: "holdings" }>) {
  return (
    <Card title={title ?? "Top holdings"} className="overflow-x-auto" action={<CsvButton query={exportQuery} />}>
      <table className="w-full min-w-[460px] text-left text-sm">
        <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
          <tr>
            <th className="pb-2 font-medium">Instrument</th>
            <th className="pb-2 font-medium">Value</th>
            <th className="pb-2 font-medium">Weight</th>
            <th className="pb-2 text-right font-medium">Gain</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-t border-line">
              <td className="py-2.5 pr-3">
                <p className="font-medium text-ink">{r.name}</p>
                <p className="text-xs text-ink-3">{r.cls}</p>
              </td>
              <td className="py-2.5 text-ink-2">{r.value}</td>
              <td className="py-2.5">
                <div className="flex items-center gap-2">
                  <span className="h-1.5 w-20 overflow-hidden rounded-full bg-brand-50">
                    <span className="block h-full rounded-full bg-brand-500" style={{ width: `${Math.min(r.weight * 2.5, 100)}%` }} />
                  </span>
                  <span className="text-xs text-ink-2">{r.weight}%</span>
                </div>
              </td>
              <td className={cn("py-2.5 text-right font-medium", r.pnl >= 0 ? "text-emerald-600" : "text-rose-600")}>{pct(r.pnl)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Concentration({ rows, title }: Extract<Block, { type: "concentration" }>) {
  return (
    <Card title={title ?? "Exposure vs limit"}>
      <ul className="space-y-3">
        {rows.map((r) => {
          const breach = r.weight > r.limit;
          const near = !breach && r.weight > r.limit * 0.85;
          return (
            <li key={r.name}>
              <div className="mb-1 flex items-center justify-between text-sm">
                <span className="flex items-center gap-1.5 text-ink-2">
                  {r.name}
                  {breach && <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-600">Over limit</span>}
                  {near && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-600">Near limit</span>}
                </span>
                <span className="font-medium text-ink">{r.weight}%</span>
              </div>
              <div className="relative h-2 rounded-full bg-canvas">
                <span
                  className={cn("absolute inset-y-0 left-0 rounded-full", breach ? "bg-rose-500" : near ? "bg-amber-400" : "bg-brand-500")}
                  style={{ width: `${Math.min(r.weight * 2.4, 100)}%` }}
                />
                <span className="absolute -top-1 h-4 w-px bg-ink-4" style={{ left: `${r.limit * 2.4}%` }} title={`Limit ${r.limit}%`} />
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-xs text-ink-3">Vertical marker shows the 25% single-sector limit.</p>
    </Card>
  );
}

function Proposal({ title, changes, checks, note, status }: Extract<Block, { type: "proposal" }>) {
  const [state, setState] = useState<"pending" | "approved" | "rejected">("pending");
  return (
    <Card>
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-ink">{title}</p>
        <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[10.5px] font-semibold text-amber-700">
          {state === "pending" ? status : state === "approved" ? "Approved" : "Rejected"}
        </span>
      </div>
      <ul className="mt-3 space-y-2">
        {changes.map((c) => (
          <li key={c.label} className="flex items-center gap-3 rounded-xl bg-canvas px-3 py-2 text-sm">
            <span className="flex-1 text-ink-2">{c.label}</span>
            <span className="text-ink-3 line-through">{c.from}</span>
            <ArrowRight size={14} className="text-ink-4" />
            <span className="font-semibold text-brand-700">{c.to}</span>
          </li>
        ))}
      </ul>
      <ul className="mt-3 space-y-1.5">
        {checks.map((c) => (
          <li key={c.label} className="flex items-start gap-2 text-[12px] text-ink-2">
            {c.ok ? <ShieldCheck size={15} className="mt-0.5 shrink-0 text-emerald-600" /> : <XCircle size={15} className="mt-0.5 shrink-0 text-rose-600" />}
            {c.label}
          </li>
        ))}
      </ul>
      {note && <p className="mt-3 rounded-xl bg-amber-50/70 px-3 py-2 text-[12px] text-amber-800">{note}</p>}
      {state === "pending" ? (
        <div className="mt-4 flex gap-2">
          <button onClick={() => setState("approved")} className="focus-ring inline-flex items-center gap-2 rounded-full bg-brand-500 px-4 py-2 text-sm font-medium text-white shadow-glow hover:bg-brand-600">
            <ThumbsUp size={15} /> Approve
          </button>
          <button onClick={() => setState("rejected")} className="focus-ring inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-sm font-medium text-ink-2 hover:bg-canvas">
            <ThumbsDown size={15} /> Reject
          </button>
        </div>
      ) : (
        <p className="mt-4 text-sm text-ink-2">
          {state === "approved"
            ? "Recorded in the approval history. Execution runs through the authorised integration and is verified afterwards."
            : "Recorded in the approval history. No action was taken."}
        </p>
      )}
    </Card>
  );
}

interface StoredReportView {
  spec: { sections: { title: string; commentary: string; error?: string; blocks: Block[] }[]; methodNotes: string[] };
}

function Report({ reportId, title, pages, asOf, scope, sections, downloads, sources }: Extract<Block, { type: "report" }>) {
  const { userId } = useUser();
  const { busy, error, run } = useDownload();
  const [preview, setPreview] = useState<StoredReportView | null>(null);
  const [opening, setOpening] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const togglePreview = async () => {
    if (preview) return setPreview(null);
    setOpening(true);
    setPreviewError(null);
    try {
      setPreview(await api<StoredReportView>(`/api/reports/${reportId}`, userId));
    } catch (e) {
      setPreviewError((e as Error).message);
    } finally {
      setOpening(false);
    }
  };

  const btn = "focus-ring inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium disabled:opacity-60";
  return (
    <Card>
      <div className="flex items-start gap-4">
        <div className="hidden h-28 w-20 shrink-0 rounded-lg border border-line bg-gradient-to-b from-white to-brand-50 p-2 shadow-chip sm:block">
          <span className="block h-1.5 w-10 rounded bg-brand-500" />
          <span className="mt-2 block h-1 w-full rounded bg-brand-100" />
          <span className="mt-1 block h-1 w-4/5 rounded bg-brand-100" />
          <span className="mt-1 block h-1 w-3/5 rounded bg-brand-100" />
          <span className="mt-3 block h-8 w-full rounded bg-brand-100" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">{title}</p>
          <p className="text-xs text-ink-3">
            {reportId} · {pages} page{pages === 1 ? "" : "s"} · as of {asOf ?? "latest data"} · {scope}
          </p>
          <ul className="mt-3 grid gap-1 text-[12px] text-ink-2 sm:grid-cols-2">
            {sections.map((s, i) => (
              <li key={s.title} className="flex gap-2"><span className="text-ink-4">{i + 1}.</span>{s.title}</li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-ink-3">Sources: {sources.join(" · ")}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button onClick={() => run("pdf", downloads.pdf, `${reportId}.pdf`)} disabled={busy !== null} className={cn(btn, "bg-brand-500 text-white shadow-glow hover:bg-brand-600")}>
              {busy === "pdf" ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Download PDF
            </button>
            <button onClick={() => run("xlsx", downloads.xlsx, `${reportId}.xlsx`)} disabled={busy !== null} className={cn(btn, "border border-line text-ink-2 hover:bg-canvas")}>
              {busy === "xlsx" ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} XLSX
            </button>
            <button onClick={togglePreview} disabled={opening} className={cn(btn, "border border-line text-ink-2 hover:bg-canvas")}>
              {opening && <Loader2 size={15} className="animate-spin" />} {preview ? "Close preview" : "Open preview"}
            </button>
          </div>
          {(error || previewError) && <p className="mt-2 text-xs text-rose-600">{error ?? previewError}</p>}
        </div>
      </div>
      {preview && (
        <div className="mt-4 space-y-4 border-t border-line pt-4">
          {preview.spec.sections.map((s) => (
            <div key={s.title} className="space-y-2">
              <p className="text-sm font-semibold text-ink">{s.title}</p>
              {s.error ? <p className="text-xs text-amber-600">Not available: {s.error}</p> : <p className="text-[13px] text-ink-2">{s.commentary}</p>}
              {s.blocks.map((b, i) => <BlockView key={i} block={b} />)}
            </div>
          ))}
          {preview.spec.methodNotes.length > 0 && (
            <div>
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">Method</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] text-ink-3">{preview.spec.methodNotes.map((n) => <li key={n}>{n}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function Draft({ title, to, subject, body, status, note }: Extract<Block, { type: "draft" }>) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard can be blocked; the text stays selectable */
    }
  };
  return (
    <Card title={title}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700">{status}</span>
        <span>To: {to}</span>
      </div>
      <p className="text-sm font-semibold text-ink">{subject}</p>
      <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-canvas p-3 font-sans text-[13px] leading-relaxed text-ink-2">{body}</pre>
      <div className="mt-3 flex items-center justify-between gap-3">
        <p className="text-[11px] text-ink-3">{note}</p>
        <button onClick={copy} className="focus-ring shrink-0 rounded-full border border-line px-3 py-1 text-xs font-medium text-ink-2 hover:bg-canvas">{copied ? "Copied" : "Copy draft"}</button>
      </div>
    </Card>
  );
}

const SEV = {
  high: "bg-rose-50 text-rose-700",
  medium: "bg-amber-50 text-amber-700",
  low: "bg-canvas text-ink-3",
} as const;

function Mandate({ title, rules, export: exportQuery }: Extract<Block, { type: "mandate" }>) {
  const tone = { BREACH: "bg-rose-50 text-rose-700", NEAR: "bg-amber-50 text-amber-700", PASS: "bg-emerald-50 text-emerald-700" } as const;
  return (
    <Card title={title} className="overflow-x-auto" action={<CsvButton query={exportQuery} />}>
      <table className="w-full min-w-[480px] text-left text-[12px]">
        <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
          <tr><th className="pb-2 font-medium">Account</th><th className="pb-2 font-medium">Rule</th><th className="pb-2 font-medium">Limit</th><th className="pb-2 font-medium">Actual</th><th className="pb-2 text-right font-medium">Status</th></tr>
        </thead>
        <tbody>
          {rules.map((r, i) => (
            <tr key={i} className="border-t border-line align-top" title={r.detail}>
              <td className="py-2 pr-2 font-medium text-ink">{r.account}</td>
              <td className="py-2 pr-2 capitalize text-ink-2">{r.rule}</td>
              <td className="py-2 pr-2 text-ink-2">{r.limit}</td>
              <td className="py-2 pr-2 font-medium text-ink">{r.actual}</td>
              <td className="py-2 text-right"><span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", tone[r.status])}>{r.status === "PASS" ? "Pass" : r.status === "NEAR" ? "Near limit" : `Breach · ${r.severity.toLowerCase()}`}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Findings({ title, items }: Extract<Block, { type: "findings" }>) {
  if (items.length === 0) return null;
  return (
    <Card title={title}>
      <ul className="space-y-2.5">
        {items.map((f, i) => (
          <li key={i} className="flex items-start gap-2.5 text-[12px]">
            <AlertTriangle size={14} className={cn("mt-0.5 shrink-0", f.severity === "high" ? "text-rose-500" : f.severity === "medium" ? "text-amber-500" : "text-ink-4")} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink">{f.key}</span>
              <span className="block text-ink-3">{f.summary}</span>
            </span>
            <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", SEV[f.severity])}>{f.category.replace(/_/g, " ").toLowerCase()}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function InvestorCard({ name, code, kind, kyc, risk, riskNote, netWorth, goals, flags }: Extract<Block, { type: "investor" }>) {
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">{name}</p>
          <p className="text-[11px] text-ink-3">{code} · {kind}</p>
        </div>
        <span className={cn("rounded-full px-2.5 py-1 text-[10.5px] font-semibold", kyc === "VERIFIED" ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700")}>KYC {kyc.toLowerCase()}</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-[12px] sm:grid-cols-3">
        <div><dt className="text-ink-3">Risk profile</dt><dd className="font-medium text-ink">{risk}{riskNote && <span className="ml-1 text-amber-600">· {riskNote}</span>}</dd></div>
        <div><dt className="text-ink-3">Net worth</dt><dd className="font-medium text-ink">{netWorth}</dd></div>
        <div><dt className="text-ink-3">Goals</dt><dd className="font-medium text-ink">{goals.join(", ") || "—"}</dd></div>
      </dl>
      {flags.length > 0 && (
        <ul className="mt-3 space-y-1.5 border-t border-line pt-3">
          {flags.map((f) => (
            <li key={f} className="flex items-start gap-2 text-[12px] text-amber-800"><AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-500" />{f}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Actions({ actions }: Extract<Block, { type: "actions" }>) {
  return (
    <div className="space-y-2">
      {actions.map((a) => (
        <div key={a.id} className={cn("flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3", a.allowed ? "border-line bg-white shadow-chip" : "border-rose-100 bg-rose-50/50")}>
          {a.allowed ? <ShieldCheck size={16} className="text-emerald-600" /> : <XCircle size={16} className="text-rose-500" />}
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-ink">{a.label}</p>
            <p className="text-[11px] text-ink-3">
              {a.allowed ? (a.requiresApproval ? `Needs approval${a.approverRoles ? ` from ${a.approverRoles.map((r) => r.replace("ROLE_", "").toLowerCase()).join(" or ")}` : ""}` : "Allowed") : (a.note ?? "Not available")}
              {!a.inMvp && a.allowed ? " · preview (not in MVP)" : ""}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case "facts": return <Facts items={block.items} title={block.title} />;
    case "allocation": return <Allocation {...block} />;
    case "performance": return <Performance {...block} />;
    case "holdings": return <Holdings {...block} />;
    case "prices": return <Prices {...block} />;
    case "news": return <News {...block} />;
    case "table": return <DataTable {...block} />;
    case "concentration": return <Concentration {...block} />;
    case "document": return <DocumentCard {...block} />;
    case "proposal": return <Proposal {...block} />;
    case "mandate": return <Mandate {...block} />;
    case "findings": return <Findings {...block} />;
    case "investor": return <InvestorCard {...block} />;
    case "actions": return <Actions {...block} />;
    case "report": return <Report {...block} />;
    case "draft": return <Draft {...block} />;
    case "prediction": return <PredictionBlock {...block} />;
  }
}
