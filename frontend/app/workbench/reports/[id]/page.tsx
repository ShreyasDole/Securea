"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Download, Lock, Send, Share2, ShieldCheck, Users, X } from "lucide-react";
import { Button } from "@/components/workbench/Parts";
import { Card, CardTitle, Chip } from "@/components/workbench/ui";
import { API_URL, downloadFile } from "@/lib/api";
import { send } from "@/lib/api-write";
import { when } from "@/lib/decisions";
import { RELEASE_LABEL, RELEASE_TONE, typeLabel, type Release, type ReportDetail, type Share } from "@/lib/reports";
import { useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

const INPUT = "focus-ring w-full rounded-xl border border-line bg-white px-3 py-2 text-[13px] text-ink";
type Person = { user_id: string; full_name: string; role_name: string };

function Downloads({ id }: { id: string }) {
  const { me, userId } = useUser();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!me?.capabilities.includes("EXPORT_FILES")) return <p className="flex items-center gap-1.5 text-[11.5px] text-ink-4"><Lock size={12} /> Your role cannot export files.</p>;
  async function get(ext: "pdf" | "xlsx") {
    setBusy(ext);
    setErr(null);
    try { await downloadFile(`/api/reports/${id}.${ext}`, userId, `${id}.${ext}`); } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <Button onClick={() => get("pdf")} disabled={!!busy}><Download size={14} /> {busy === "pdf" ? "Preparing…" : "PDF"}</Button>
        <Button variant="ghost" onClick={() => get("xlsx")} disabled={!!busy}><Download size={14} /> {busy === "xlsx" ? "Preparing…" : "Excel"}</Button>
      </div>
      {err && <p className="text-[11.5px] text-rose-600" role="alert">{err}</p>}
    </div>
  );
}

function ShareWithTeam({ id }: { id: string }) {
  const { userId } = useUser();
  const people = useApi<Person[]>("/api/users");
  const shares = useApi<Share[]>(`/api/reports/${id}/shares`);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const already = new Set((shares.data ?? []).map((s) => s.sharedWith));
  const options = (people.data ?? []).filter((u) => u.user_id !== userId && !already.has(u.user_id));

  async function share() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await send<{ shared: Share[]; skipped: { userId: string; reason: string }[] }>("POST", `/api/reports/${id}/share`, userId, { userIds: picked, note });
      setMsg({ ok: r.skipped.length === 0, text: [r.shared.length ? `Shared with ${r.shared.map((s) => s.sharedWithName).join(", ")}.` : "", ...r.skipped.map((s) => s.reason)].filter(Boolean).join(" ") });
      setPicked([]);
      setNote("");
      shares.reload();
    } catch (e: any) { setMsg({ ok: false, text: e.message }); } finally { setBusy(false); }
  }
  async function unshare(uid: string) {
    await fetch(`${API_URL}/api/reports/${id}/shares/${uid}`, { method: "DELETE", headers: { "x-user-id": userId } });
    shares.reload();
  }

  return (
    <Card>
      <CardTitle right={<Users size={14} className="text-ink-4" />}>Share with the team</CardTitle>
      <p className="mb-3 text-[12px] text-ink-3">Colleagues find it under “Shared with me”. A share never widens access: you can only pick people who can already see what this report covers.</p>
      {(shares.data ?? []).length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-1.5">
          {shares.data!.map((s) => (
            <li key={s.sharedWith} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas/60 py-1 pl-3 pr-1.5 text-[12px] text-ink-2" title={s.note ?? undefined}>
              {s.sharedWithName}
              <button onClick={() => unshare(s.sharedWith)} aria-label={`Stop sharing with ${s.sharedWithName}`} className="focus-ring grid h-5 w-5 place-items-center rounded-full text-ink-4 hover:bg-white hover:text-rose-600"><X size={12} /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2.5">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Colleagues">
          {options.map((u) => {
            const on = picked.includes(u.user_id);
            return (
              <button key={u.user_id} type="button" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== u.user_id) : [...picked, u.user_id])}
                className={cn("focus-ring rounded-full border px-3 py-1 text-[12px] transition-colors", on ? "border-brand-300 bg-brand-50 text-brand-700" : "border-line bg-white text-ink-3 hover:text-ink")}>
                {u.full_name} <span className="text-ink-4">· {u.role_name}</span>
              </button>
            );
          })}
          {!options.length && <p className="text-[12px] text-ink-4">{people.loading ? "Loading colleagues…" : "Everyone is already included."}</p>}
        </div>
        <input className={INPUT} placeholder="A note for them (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        <div className="flex items-center justify-between gap-3">
          <p className={cn("min-w-0 text-[11.5px]", msg?.ok === false ? "text-rose-600" : "text-ink-3")} role="status">{msg?.text}</p>
          <Button onClick={share} disabled={busy || !picked.length}><Share2 size={14} /> {busy ? "Sharing…" : `Share${picked.length ? ` with ${picked.length}` : ""}`}</Button>
        </div>
      </div>
    </Card>
  );
}

function ReleaseRow({ r, reload }: { r: Release; reload: () => void }) {
  const { me, userId } = useUser();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const mine = r.requestedBy === userId;
  const canDecide = r.state === "PENDING" && !mine && !!me?.capabilities.includes("APPROVE_REQUESTS");

  async function act(kind: "APPROVE" | "REJECT" | "SENT") {
    setBusy(kind);
    setErr(null);
    try {
      if (kind === "SENT") await send("POST", `/api/reports/${r.reportId}/releases/${r.id}/sent`, userId, { note });
      else await send("POST", `/api/approvals/${r.approvalId}/decision`, userId, { decision: kind, note });
      reload();
    } catch (e: any) { setErr(e.message); setBusy(null); }
  }

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-ink">{r.recipientName}{r.recipientOrg ? <span className="font-normal text-ink-3">, {r.recipientOrg}</span> : null} <span className="font-normal text-ink-4">· {r.recipientEmail}</span></p>
          <p className="text-[11.5px] text-ink-3">{r.formats.join(" + ").toUpperCase()} · asked by {r.requestedByName} · {when(r.requestedAt)} · {r.approvalId}</p>
          {r.message && <p className="mt-1 text-[12px] italic text-ink-3">“{r.message}”</p>}
        </div>
        <Chip tone={RELEASE_TONE[r.state]}>{RELEASE_LABEL[r.state]}</Chip>
      </div>
      {r.containsClientData && <p className="mt-1.5 text-[11.5px] text-amber-700">This report contains client data.</p>}
      {r.decidedByName && <p className="mt-1.5 text-[11.5px] text-ink-3">{r.state === "REJECTED" ? "Rejected" : "Approved"} by {r.decidedByName}{r.decidedAt ? `, ${when(r.decidedAt)}` : ""}{r.decisionNote ? `: “${r.decisionNote}”` : ""}</p>}
      {r.state === "SENT" && <p className="mt-1.5 text-[11.5px] text-ink-3">Recorded as sent by {r.sentByName}{r.sentAt ? `, ${when(r.sentAt)}` : ""}{r.sentNote ? `: “${r.sentNote}”` : ""}</p>}
      {(canDecide || (mine && r.state === "APPROVED")) && (
        <div className="mt-2.5 space-y-2">
          <input className={INPUT} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder={canDecide ? "Reason (shown to the requester)" : "How and when you sent it (optional)"} />
          <div className="flex flex-wrap gap-2">
            {canDecide && <>
              <Button onClick={() => act("APPROVE")} disabled={!!busy}><ShieldCheck size={14} /> {busy === "APPROVE" ? "Approving…" : "Approve release"}</Button>
              <Button variant="ghost" onClick={() => act("REJECT")} disabled={!!busy || !note.trim()} title={note.trim() ? undefined : "Say why you are rejecting it"}>{busy === "REJECT" ? "Rejecting…" : "Reject"}</Button>
            </>}
            {mine && r.state === "APPROVED" && <Button onClick={() => act("SENT")} disabled={!!busy}><Send size={14} /> {busy === "SENT" ? "Recording…" : "I have sent it"}</Button>}
          </div>
        </div>
      )}
      {err && <p className="mt-2 text-[12px] text-rose-600" role="alert">{err}</p>}
    </li>
  );
}

function ReleaseOutside({ id }: { id: string }) {
  const { me, userId } = useUser();
  const releases = useApi<Release[]>(`/api/reports/${id}/releases`);
  const mayAsk = me?.role === "ROLE_PM" || me?.role === "ROLE_RM";
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ recipientName: "", recipientOrg: "", recipientEmail: "", message: "" });
  const [formats, setFormats] = useState<string[]>(["pdf"]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  async function ask() {
    setBusy(true);
    setErr(null);
    try {
      await send("POST", `/api/reports/${id}/releases`, userId, { ...f, formats });
      setF({ recipientName: "", recipientOrg: "", recipientEmail: "", message: "" });
      setOpen(false);
      releases.reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  const rows = releases.data ?? [];
  if (!mayAsk && !rows.length) return null;
  return (
    <Card>
      <CardTitle right={<ShieldCheck size={14} className="text-ink-4" />}>Send outside the firm</CardTitle>
      <p className="mb-3 text-[12px] text-ink-3">A report leaves the firm only after Compliance approves it for a named recipient. SECUREA does not send email: once it is approved, send it yourself and record that you did.</p>
      {rows.length > 0 && <ul className="divide-y divide-line/60">{rows.map((r) => <ReleaseRow key={r.id} r={r} reload={releases.reload} />)}</ul>}
      {mayAsk && !open && <div className={rows.length ? "mt-3" : ""}><Button variant="ghost" onClick={() => setOpen(true)}><Send size={14} /> Ask to send this outside</Button></div>}
      {mayAsk && open && (
        <div className={cn("space-y-2.5", rows.length ? "mt-3 border-t border-line/60 pt-3" : "")}>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <input className={INPUT} placeholder="Recipient name" value={f.recipientName} onChange={set("recipientName")} />
            <input className={INPUT} placeholder="Organisation (optional)" value={f.recipientOrg} onChange={set("recipientOrg")} />
          </div>
          <input className={INPUT} type="email" placeholder="Recipient email" value={f.recipientEmail} onChange={set("recipientEmail")} />
          <textarea className={INPUT} rows={2} maxLength={400} placeholder="Why they should receive it (Compliance sees this)" value={f.message} onChange={set("message")} />
          <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-ink-2">
            {(["pdf", "xlsx"] as const).map((x) => (
              <label key={x} className="inline-flex items-center gap-1.5"><input type="checkbox" checked={formats.includes(x)} onChange={(e) => setFormats(e.target.checked ? [...formats, x] : formats.filter((y) => y !== x))} /> {x === "pdf" ? "PDF" : "Excel"}</label>
            ))}
          </div>
          {err && <p className="text-[12px] text-rose-600" role="alert">{err}</p>}
          <div className="flex gap-2">
            <Button onClick={ask} disabled={busy || !formats.length || !f.recipientName.trim() || !f.recipientEmail.trim()}>{busy ? "Sending request…" : "Request approval"}</Button>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

export default function ReportPage() {
  const { id } = useParams<{ id: string }>();
  const { userId } = useUser();
  const { data: r, error, loading } = useApi<ReportDetail>(`/api/reports/${id}`);
  if (loading && !r) return <p className="py-20 text-center text-sm text-ink-3">Opening the report…</p>;
  if (error || !r) return <p className="py-20 text-center text-sm text-rose-600">{error ?? "Not found"}</p>;

  return (
    <div className="space-y-4">
      <Link href="/workbench/reports" className="focus-ring inline-flex items-center gap-1.5 rounded-full text-[12.5px] text-ink-3 hover:text-ink"><ArrowLeft size={14} /> Reports</Link>

      <Card pad="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-ink">{r.title}</h1>
            <p className="mt-0.5 text-[12.5px] text-ink-3">{r.id} · {typeLabel(r.type)} · as of {r.spec.asOf ?? "n/a"}{r.spec.period ? ` · ${r.spec.period}` : ""} · {r.spec.pages} page{r.spec.pages === 1 ? "" : "s"} · by {r.spec.generatedBy.name}{r.ownerId !== userId ? " (shared with you)" : ""}</p>
          </div>
          <Downloads id={r.id} />
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-4">
          {r.spec.sections.map((s) => (
            <Card key={s.title}>
              <CardTitle right={<span className="text-[11px] text-ink-4">{s.tool.replace(/_/g, " ")}</span>}>{s.title}</CardTitle>
              <p className={cn("text-[13px] leading-relaxed", s.error ? "text-ink-4" : "text-ink-2")}>{s.error ? `Not available: ${s.error}` : s.commentary}</p>
            </Card>
          ))}
          {(r.spec.sources.length > 0 || r.spec.methodNotes.length > 0) && (
            <Card>
              <CardTitle>Sources and method</CardTitle>
              <ul className="space-y-1 text-[12px] text-ink-3">
                {r.spec.sources.map((s) => <li key={s.label}>· {s.label}</li>)}
                {r.spec.methodNotes.map((n) => <li key={n}>· {n}</li>)}
              </ul>
              <p className="mt-2 text-[11px] text-ink-4">The full tables are in the PDF and Excel downloads.</p>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          <ShareWithTeam id={r.id} />
          <ReleaseOutside id={r.id} />
        </div>
      </div>
    </div>
  );
}
