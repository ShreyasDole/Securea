"use client";

import { downloadUrl } from "@/lib/auth-token";
// WB-09: the documents behind an investor's Twin: list, preview link, status and lineage.
import { useRef, useState } from "react";
import { ChevronDown, ExternalLink, FileText, Loader2, UploadCloud } from "lucide-react";
import { Pill } from "./Parts";
import { API_URL } from "@/lib/api";
import { uploadDocument } from "@/lib/api-write";
import { api } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

interface Doc {
  id: string;
  fileName: string;
  docType: string;
  status: "UPLOADED" | "EXTRACTED" | "MATCHED" | "PROPOSED" | "APPLIED" | "REJECTED";
  investorId: string | null;
  accounts: string[];
  uploadedBy: string;
  uploadedAt: string;
  size: number;
}
interface Lineage {
  table: string;
  key: Record<string, string>;
  field: string;
  value: unknown;
  sourceType: string;
  changeSetId: string;
  recordedAt: string;
}

const TONE: Record<Doc["status"], "green" | "amber" | "red" | "blue" | "gray"> = { UPLOADED: "gray", EXTRACTED: "blue", MATCHED: "blue", PROPOSED: "amber", APPLIED: "green", REJECTED: "red" };
const kb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

export default function DocumentsTab({ investorId, canUpload }: { investorId: string; canUpload: boolean }) {
  const { userId } = useUser();
  const docs = useApi<Doc[]>(`/api/documents?investor_id=${investorId}`);
  const [lineage, setLineage] = useState<Record<string, Lineage[] | "loading">>({});
  const [uploads, setUploads] = useState<{ name: string; pct: number; error?: string }[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const toggle = async (id: string) => {
    if (lineage[id]) {
      setLineage((l) => {
        const n = { ...l };
        delete n[id];
        return n;
      });
      return;
    }
    setLineage((l) => ({ ...l, [id]: "loading" }));
    try {
      const rows = await api<Lineage[]>(`/api/documents/${id}/lineage`, userId);
      setLineage((l) => ({ ...l, [id]: rows }));
    } catch {
      setLineage((l) => ({ ...l, [id]: [] }));
    }
  };

  const add = (files: File[]) => {
    for (const f of files.slice(0, 5)) {
      setUploads((u) => [...u, { name: f.name, pct: 0 }]);
      const set = (fn: (x: (typeof uploads)[number]) => (typeof uploads)[number]) => setUploads((u) => u.map((x) => (x.name === f.name ? fn(x) : x)));
      uploadDocument(f, userId, (pct) => set((x) => ({ ...x, pct })))
        .then(() => {
          setUploads((u) => u.filter((x) => x.name !== f.name));
          docs.reload();
        })
        .catch((e) => set((x) => ({ ...x, error: e.message })));
    }
  };

  return (
    <div className="space-y-3">
      <input ref={input} type="file" accept=".pdf,.xlsx" multiple className="sr-only" aria-label="Upload documents for this investor" onChange={(e) => { add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      {canUpload && (
        <div className="flex items-center justify-between rounded-2xl border border-dashed border-line bg-canvas px-4 py-3">
          <p className="text-[12px] text-ink-3">Statements, KYC forms and profile uploads. Each is read, matched and compared with the Twin.</p>
          <button onClick={() => input.current?.click()} className="focus-ring inline-flex shrink-0 items-center gap-2 rounded-full bg-white px-3.5 py-1.5 text-[12px] font-medium text-ink-2 shadow-chip hover:text-brand-700">
            <UploadCloud size={14} /> Upload
          </button>
        </div>
      )}
      {uploads.map((u) => (
        <div key={u.name} className="rounded-xl border border-line px-3 py-2 text-[12px]">
          <div className="flex items-center justify-between"><span className="truncate text-ink-2">{u.name}</span><span className={u.error ? "text-rose-600" : "text-ink-3"}>{u.error ?? `${u.pct}%`}</span></div>
          {!u.error && <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-canvas"><div className="h-full bg-brand-500 transition-[width]" style={{ width: `${u.pct}%` }} /></div>}
        </div>
      ))}

      {docs.loading && <p className="flex items-center gap-2 text-sm text-ink-3"><Loader2 size={14} className="animate-spin" /> Loading…</p>}
      {docs.error && <p role="alert" className="text-sm text-ink-3">{docs.error}</p>}
      {docs.data && docs.data.length === 0 && <p className="text-sm text-ink-3">No documents for this investor yet.</p>}

      <ul className="space-y-2">
        {(docs.data ?? []).map((d) => {
          const lin = lineage[d.id];
          return (
            <li key={d.id} className="rounded-2xl border border-line p-3">
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><FileText size={17} /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <a href="#" onClick={(e) => { e.preventDefault(); const w = window.open("about:blank", "_blank"); downloadUrl(`/api/documents/${d.id}/file`).then((u) => { if (w) w.location.href = u; else window.open(u, "_blank"); }).catch(() => w?.close()); }} className="inline-flex min-w-0 items-center gap-1.5 truncate text-[13px] font-medium text-ink hover:text-brand-700">
                      <span className="truncate">{d.fileName}</span><ExternalLink size={12} className="shrink-0" />
                    </a>
                    <Pill tone={TONE[d.status]}>{d.status.toLowerCase()}</Pill>
                  </div>
                  <p className="mt-0.5 text-[11px] text-ink-3">
                    {d.id} · {d.docType.replace(/_/g, " ").toLowerCase()}{d.accounts.length ? ` · ${d.accounts.join(", ")}` : ""} · {kb(d.size)} · uploaded {String(d.uploadedAt).slice(0, 10)} by {d.uploadedBy}
                  </p>
                </div>
                <button onClick={() => toggle(d.id)} aria-expanded={!!lin} className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-full border border-line px-3 py-1 text-[11px] font-medium text-ink-2 hover:bg-canvas">
                  Lineage <ChevronDown size={12} className={cn("transition", lin && "rotate-180")} />
                </button>
              </div>
              {lin === "loading" && <p className="mt-2 text-[11px] text-ink-3">Loading…</p>}
              {Array.isArray(lin) && (
                <div className="mt-3 rounded-xl bg-canvas p-3 text-[12px]">
                  {lin.length === 0 ? (
                    <p className="text-ink-3">No value in the Twin came from this document. {d.status === "PROPOSED" ? "A proposal is waiting for approval." : "Ask SECUREA to compare it, then propose an update."}</p>
                  ) : (
                    <ul className="space-y-1">
                      {lin.map((l, i) => (
                        <li key={i} className="flex flex-wrap items-center gap-1.5 text-ink-2">
                          <span className="font-medium text-ink">{l.table}.{l.field}</span>
                          <span>=</span>
                          <span className="rounded bg-white px-1.5 py-0.5 text-brand-700">{String(l.value)}</span>
                          <span className="text-ink-3">{Object.values(l.key).join(" / ")} · {l.changeSetId} · {String(l.recordedAt).slice(0, 10)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
