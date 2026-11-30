"use client";

// Create a Financial Twin (Workflow 1), step by step against the real endpoints:
//   POST/PUT /api/twins (draft), POST /api/twins/:id/documents, GET /api/twins/:id/review, POST /api/twins/:id/activate.
// Every screen shows what the backend returned. Nothing reaches the Twin until the activation is approved by someone else.
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Check, CircleDashed, FileUp, Loader2, Plus, ShieldCheck, Trash2, X } from "lucide-react";
import { Button } from "./Parts";
import { api } from "@/lib/api";
import { ApiError, send, uploadDocument, type UploadedDoc } from "@/lib/api-write";
import { roleNames } from "@/lib/approvals";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

const STEPS = [
  { title: "Investor details", desc: "Who the investor is. A PAN that already exists in the Twin is refused." },
  { title: "Risk and goals", desc: "The risk assessment, goals and exclusions the Twin will hold." },
  { title: "Accounts", desc: "Link a PMS strategy. Positions arrive from the PMS and custodian feeds." },
  { title: "Documents", desc: "Upload a KYC form or statement. It is read and compared with what you entered." },
  { title: "Review", desc: "What is complete, what is missing, and where documents disagree." },
  { title: "Activate", desc: "Ask for approval. The Twin is created only when someone else approves." },
] as const;

const CLASSES = ["Individual - HNI", "Individual - Retail", "HUF", "Family Trust", "Corporate Treasury"];
const RISKS = ["CONSERVATIVE", "MODERATE", "MODERATELY_AGGRESSIVE", "AGGRESSIVE"];

interface Draft { id: string; investorId: string; name: string; status: string }
interface ChecklistItem { key: string; label: string; status: "DONE" | "MISSING" | "WARNING"; detail: string }
interface Review {
  checklist: ChecklistItem[];
  discrepancies: { field: string; draftValue: string | number | null; documentValue: string | number | null; fileName: string; kind: "MISMATCH" | "NEW" }[];
  warnings: string[];
  relationships: { rm: { id: string; name: string } | null; accounts: { name: string; strategy: string }[]; possibleLinks: { investorId: string; name: string; why: string }[] };
  documents: { id: string; fileName: string; docType: string }[];
  blockers: string[];
  readyToActivate: boolean;
}
interface Options { strategies: { portfolio_id: string; portfolio_name: string }[]; relationshipManagers: { user_id: string; full_name: string }[] }

const input = "focus-ring w-full rounded-xl border border-line bg-white px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-4 focus:border-brand-400";
const label = "mb-1 block text-[11px] font-medium text-ink-3";

function Field({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={label}>{name}</span>
      {children}
    </label>
  );
}

export default function CreateTwinWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { userId, me } = useUser();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [options, setOptions] = useState<Options | null>(null);

  const [inv, setInv] = useState({ investor_name: "", investor_classification: CLASSES[0], pan: "", date_of_birth_or_incorporation: "", email: "", mobile: "", address_city: "", address_state: "", rm_user_id: "" });
  const [risk, setRisk] = useState({ risk_category: "", max_equity_allocation_pct: "" });
  const [goals, setGoals] = useState<{ goal_name: string; target_amount_inr: string; target_date: string }[]>([]);
  const [exclusions, setExclusions] = useState("");
  const [account, setAccount] = useState({ portfolio_id: "", custodian_client_code: "" });
  const [uploads, setUploads] = useState<{ name: string; pct: number; doc?: UploadedDoc; error?: string }[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [result, setResult] = useState<{ approvalRequestId: string; approverRoles: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setStep(0); setBusy(false); setError(null); setDraft(null); setReview(null); setResult(null); setUploads([]);
    setInv({ investor_name: "", investor_classification: CLASSES[0], pan: "", date_of_birth_or_incorporation: "", email: "", mobile: "", address_city: "", address_state: "", rm_user_id: "" });
    setRisk({ risk_category: "", max_equity_allocation_pct: "" }); setGoals([]); setExclusions(""); setAccount({ portfolio_id: "", custodian_client_code: "" });
    api<Options>("/api/twins/options", userId).then(setOptions).catch(() => setOptions(null));
  }, [open, userId]);

  const body = useCallback(() => {
    const clean = <T extends Record<string, any>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v != null));
    const strategy = options?.strategies.find((s) => s.portfolio_id === account.portfolio_id);
    return {
      investor: clean({ ...inv, pan: inv.pan.toUpperCase() }),
      risk: risk.risk_category ? clean({ risk_category: risk.risk_category, max_equity_allocation_pct: risk.max_equity_allocation_pct === "" ? "" : Number(risk.max_equity_allocation_pct) }) : undefined,
      goals: goals.filter((g) => g.goal_name.trim()).map((g) => clean({ goal_name: g.goal_name.trim(), target_amount_inr: g.target_amount_inr === "" ? "" : Number(g.target_amount_inr), target_date: g.target_date })),
      preferences: exclusions.split(",").map((x) => x.trim()).filter(Boolean).map((v) => ({ restriction_type: "EXCLUDE_SECTOR", value: v, reason: "Stated by the investor" })),
      accounts: account.portfolio_id ? [clean({ portfolio_id: account.portfolio_id, account_name: `${inv.investor_name.trim()} - ${strategy?.portfolio_name ?? account.portfolio_id}`, custodian_client_code: account.custodian_client_code })] : [],
    };
  }, [inv, risk, goals, exclusions, account, options]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e: any) {
      setError(e instanceof ApiError && e.body?.problems ? (e.body.problems as string[]).join(" ") : e.message);
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const d = draft ? await send<Draft>("PUT", `/api/twins/${draft.id}`, userId, body()) : await send<Draft>("POST", "/api/twins", userId, body());
      setDraft(d);
      setStep((s) => s + 1);
    });

  const addFiles = (files: File[]) => {
    if (!draft) return;
    for (const f of files.slice(0, 5)) {
      setUploads((u) => [...u, { name: f.name, pct: 0 }]);
      const set = (fn: (x: (typeof uploads)[number]) => (typeof uploads)[number]) => setUploads((u) => u.map((x) => (x.name === f.name ? fn(x) : x)));
      uploadDocument(f, userId, (pct) => set((x) => ({ ...x, pct })))
        .then(async (doc) => {
          await send("POST", `/api/twins/${draft.id}/documents`, userId, { documentIds: [doc.id] });
          set((x) => ({ ...x, pct: 100, doc }));
        })
        .catch((e) => set((x) => ({ ...x, error: e.message })));
    }
  };

  const loadReview = () =>
    run(async () => {
      if (!draft) return;
      setReview(await api<Review>(`/api/twins/${draft.id}/review`, userId));
      setStep(4);
    });

  const activate = () =>
    run(async () => {
      if (!draft) return;
      const r = await send<{ approvalRequestId: string; approverRoles: string[] }>("POST", `/api/twins/${draft.id}/activate`, userId);
      setResult(r);
    });

  const next = () => {
    if (step === 0) {
      if (!inv.investor_name.trim()) return setError("The investor's name is required.");
      return save();
    }
    if (step === 1 || step === 2) return save();
    if (step === 3) return loadReview();
    if (step === 4) return setStep(5);
    return activate();
  };

  const uploading = uploads.some((u) => !u.doc && !u.error);
  const last = step === STEPS.length - 1;

  return (
    <AnimatePresence>
      {open && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 grid place-items-center bg-ink/20 p-4 backdrop-blur-sm">
          <motion.div role="dialog" aria-modal="true" aria-label="Create a Financial Twin" initial={{ y: 16, scale: 0.98 }} animate={{ y: 0, scale: 1 }} exit={{ y: 8, opacity: 0 }} className="flex max-h-[92vh] w-full max-w-[680px] flex-col rounded-[28px] bg-white p-6 shadow-float">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-brand-600">{result ? "Sent for approval" : `Step ${step + 1} of ${STEPS.length}`}</p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight text-ink">{result ? "Activation requested" : STEPS[step].title}</h2>
                <p className="mt-1 text-sm text-ink-3">{result ? "The Twin is created when an approver accepts it." : STEPS[step].desc}</p>
              </div>
              <button onClick={onClose} aria-label="Close" className="focus-ring grid h-9 w-9 place-items-center rounded-full hover:bg-canvas"><X size={17} /></button>
            </div>

            <ol className="mt-5 flex gap-1.5" aria-label="Progress">
              {STEPS.map((s, i) => <li key={s.title} className={cn("h-1.5 flex-1 rounded-full", i <= step || result ? "bg-brand-500" : "bg-canvas")} />)}
            </ol>

            <div className="scroll-thin mt-6 min-h-[220px] flex-1 overflow-y-auto pr-1">
              {result ? (
                <div className="space-y-3 text-sm text-ink-2">
                  <div className="flex items-center gap-3 rounded-2xl bg-emerald-50 p-4">
                    <ShieldCheck className="text-emerald-600" />
                    <p><b className="font-medium text-ink">{draft?.name}</b> ({draft?.investorId}) is waiting for approval from {roleNames(result.approverRoles)} as request <b className="font-medium text-ink">{result.approvalRequestId}</b>.</p>
                  </div>
                  <p>Nothing has been added to the Twin yet. You cannot approve your own request; once someone else does, the investor, accounts and goals are created and the Twin carries their source.</p>
                  <p className="text-ink-3">You can follow the request under Activity.</p>
                </div>
              ) : step === 0 ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2"><Field name="Full name"><input className={input} value={inv.investor_name} onChange={(e) => setInv({ ...inv, investor_name: e.target.value })} placeholder="As on the PAN card" autoFocus /></Field></div>
                  <Field name="Classification"><select className={input} value={inv.investor_classification} onChange={(e) => setInv({ ...inv, investor_classification: e.target.value })}>{CLASSES.map((c) => <option key={c}>{c}</option>)}</select></Field>
                  <Field name="PAN"><input className={cn(input, "uppercase")} value={inv.pan} maxLength={10} onChange={(e) => setInv({ ...inv, pan: e.target.value })} placeholder="ABCDE1234F" /></Field>
                  <Field name="Date of birth or incorporation"><input type="date" className={input} value={inv.date_of_birth_or_incorporation} onChange={(e) => setInv({ ...inv, date_of_birth_or_incorporation: e.target.value })} /></Field>
                  <Field name="Mobile"><input className={input} value={inv.mobile} onChange={(e) => setInv({ ...inv, mobile: e.target.value })} placeholder="+91 98450 11223" /></Field>
                  <div className="sm:col-span-2"><Field name="Email"><input type="email" className={input} value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} /></Field></div>
                  <Field name="City"><input className={input} value={inv.address_city} onChange={(e) => setInv({ ...inv, address_city: e.target.value })} /></Field>
                  <Field name="State"><input className={input} value={inv.address_state} onChange={(e) => setInv({ ...inv, address_state: e.target.value })} /></Field>
                  {me?.role !== "ROLE_RM" && (
                    <div className="sm:col-span-2">
                      <Field name="Relationship manager">
                        <select className={input} value={inv.rm_user_id} onChange={(e) => setInv({ ...inv, rm_user_id: e.target.value })}>
                          <option value="">Assign later</option>
                          {(options?.relationshipManagers ?? []).map((r) => <option key={r.user_id} value={r.user_id}>{r.full_name} ({r.user_id})</option>)}
                        </select>
                      </Field>
                    </div>
                  )}
                </div>
              ) : step === 1 ? (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field name="Risk category"><select className={input} value={risk.risk_category} onChange={(e) => setRisk({ ...risk, risk_category: e.target.value })}><option value="">Not assessed yet</option>{RISKS.map((r) => <option key={r} value={r}>{r.toLowerCase().replace(/_/g, " ")}</option>)}</select></Field>
                    <Field name="Maximum equity (%)"><input type="number" min={0} max={100} className={input} value={risk.max_equity_allocation_pct} onChange={(e) => setRisk({ ...risk, max_equity_allocation_pct: e.target.value })} disabled={!risk.risk_category} /></Field>
                  </div>
                  <div>
                    <div className="mb-2 flex items-center justify-between"><span className={label}>Goals</span><button type="button" onClick={() => setGoals([...goals, { goal_name: "", target_amount_inr: "", target_date: "" }])} className="focus-ring inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-[11px] font-medium text-ink-2 hover:bg-canvas"><Plus size={12} /> Add goal</button></div>
                    {goals.length === 0 && <p className="text-xs text-ink-3">No goals yet. A goal without a target date is flagged in the review.</p>}
                    <ul className="space-y-2">
                      {goals.map((g, i) => (
                        <li key={i} className="grid grid-cols-[1fr_120px_140px_32px] items-center gap-2">
                          <input aria-label="Goal name" className={input} placeholder="Goal" value={g.goal_name} onChange={(e) => setGoals(goals.map((x, j) => (j === i ? { ...x, goal_name: e.target.value } : x)))} />
                          <input aria-label="Target amount" type="number" className={input} placeholder="₹ target" value={g.target_amount_inr} onChange={(e) => setGoals(goals.map((x, j) => (j === i ? { ...x, target_amount_inr: e.target.value } : x)))} />
                          <input aria-label="Target date" type="date" className={input} value={g.target_date} onChange={(e) => setGoals(goals.map((x, j) => (j === i ? { ...x, target_date: e.target.value } : x)))} />
                          <button type="button" onClick={() => setGoals(goals.filter((_, j) => j !== i))} aria-label="Remove goal" className="focus-ring grid h-8 w-8 place-items-center rounded-full text-ink-3 hover:bg-canvas"><Trash2 size={14} /></button>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <Field name="Sectors to exclude (comma separated)"><input className={input} value={exclusions} onChange={(e) => setExclusions(e.target.value)} placeholder="Tobacco, Alcohol" /></Field>
                </div>
              ) : step === 2 ? (
                <div className="space-y-3">
                  <Field name="PMS strategy">
                    <select className={input} value={account.portfolio_id} onChange={(e) => setAccount({ ...account, portfolio_id: e.target.value })}>
                      <option value="">No account yet</option>
                      {(options?.strategies ?? []).map((s) => <option key={s.portfolio_id} value={s.portfolio_id}>{s.portfolio_name}</option>)}
                    </select>
                  </Field>
                  {account.portfolio_id && <Field name="Custodian client code (optional)"><input className={input} value={account.custodian_client_code} onChange={(e) => setAccount({ ...account, custodian_client_code: e.target.value })} /></Field>}
                  <p className="rounded-xl bg-canvas px-3 py-2 text-xs text-ink-3">The account is created with the Twin. Holdings are not entered by hand: they arrive from the PMS and custodian feeds after the first sync.</p>
                </div>
              ) : step === 3 ? (
                <div className="space-y-3">
                  <input ref={fileRef} type="file" accept=".pdf,.xlsx" multiple className="sr-only" aria-label="Upload documents" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
                  <button type="button" onClick={() => fileRef.current?.click()} className="focus-ring w-full rounded-2xl border-2 border-dashed border-brand-200 bg-brand-50/30 p-8 text-center hover:bg-brand-50/60">
                    <FileUp className="mx-auto text-brand-500" />
                    <p className="mt-3 text-sm font-medium text-ink">Choose PDF or Excel files</p>
                    <p className="mt-1 text-xs text-ink-3">A KYC form or statement is compared with the details you entered. You can skip this step.</p>
                  </button>
                  <ul className="space-y-2">
                    {uploads.map((u) => (
                      <li key={u.name} className="rounded-xl bg-canvas px-3 py-2 text-sm text-ink-2">
                        <div className="flex items-center gap-2"><span className="flex-1 truncate">{u.name}</span>{u.error ? <span className="text-xs text-rose-600">Failed</span> : u.doc ? <span className="text-xs text-emerald-700">Attached as {u.doc.id}</span> : <span className="text-xs text-ink-3">{u.pct}%</span>}</div>
                        {!u.doc && !u.error && <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white"><div className="h-full bg-brand-500 transition-[width]" style={{ width: `${u.pct}%` }} /></div>}
                        {u.error && <p role="alert" className="mt-1 text-xs text-rose-700">{u.error}</p>}
                        {u.doc && <p className="mt-1 text-xs text-ink-3">{u.doc.docType.replace(/_/g, " ").toLowerCase()}{u.doc.warnings[0] ? ` · ${u.doc.warnings[0]}` : ""}</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : step === 4 && review ? (
                <div className="space-y-4 text-sm">
                  <ul className="space-y-1.5">
                    {review.checklist.map((c) => (
                      <li key={c.key} className="flex items-start gap-2.5 rounded-xl bg-canvas px-3 py-2.5">
                        {c.status === "DONE" ? <Check size={16} className="mt-0.5 shrink-0 text-emerald-600" /> : c.status === "WARNING" ? <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-500" /> : <CircleDashed size={16} className="mt-0.5 shrink-0 text-ink-4" />}
                        <span><b className="font-medium text-ink">{c.label}.</b> <span className="text-ink-2">{c.detail}</span></span>
                      </li>
                    ))}
                  </ul>
                  {review.discrepancies.length > 0 && (
                    <div>
                      <p className={label}>Where documents disagree with what you entered</p>
                      <ul className="space-y-1.5">
                        {review.discrepancies.map((d, i) => (
                          <li key={i} className="rounded-xl bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                            <b className="font-medium">{d.field.replace(/_/g, " ")}</b>: {d.kind === "NEW" ? `not entered; ${d.fileName} says ${d.documentValue}` : `you entered ${d.draftValue}, ${d.fileName} says ${d.documentValue}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {review.warnings.map((w) => <p key={w} className="rounded-xl bg-amber-50/70 px-3 py-2 text-xs text-amber-900">{w}</p>)}
                  <div>
                    <p className={label}>Relationships</p>
                    <p className="text-xs text-ink-2">
                      {review.relationships.rm ? `Covered by ${review.relationships.rm.name}. ` : "No relationship manager assigned. "}
                      {review.relationships.accounts.length ? `Accounts: ${review.relationships.accounts.map((a) => a.strategy).join(", ")}. ` : "No account linked. "}
                      {review.relationships.possibleLinks.length > 0 && `Possibly related (not linked): ${review.relationships.possibleLinks.map((l) => `${l.name} (${l.why})`).join("; ")}.`}
                    </p>
                  </div>
                  {review.blockers.length > 0 && <ul className="space-y-1.5">{review.blockers.map((b) => <li key={b} className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800">{b}</li>)}</ul>}
                </div>
              ) : step === 5 ? (
                <div className="space-y-3 text-sm text-ink-2">
                  <p><b className="font-medium text-ink">{draft?.name}</b> will be created as <b className="font-medium text-ink">{draft?.investorId}</b> with {review?.checklist.filter((c) => c.status === "DONE").length ?? 0} of {review?.checklist.length ?? 0} checklist items complete.</p>
                  <p>Activation needs approval from a relationship manager or Compliance. The person who requests it cannot approve it. Until then nothing is added to the Twin.</p>
                  {review && review.discrepancies.length > 0 && <p className="text-amber-800">{review.discrepancies.length} discrepancy(ies) with the documents are included in the request.</p>}
                </div>
              ) : (
                <p className="flex items-center gap-2 text-sm text-ink-3"><Loader2 size={15} className="animate-spin" /> Loading…</p>
              )}
              {error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
            </div>

            <div className="mt-6 flex justify-between">
              <Button variant="ghost" disabled={busy} onClick={() => (result || step === 0 ? onClose() : (setError(null), setStep(step - 1)))}>{result || step === 0 ? "Close" : "Back"}</Button>
              {!result && (
                <Button disabled={busy || uploading || (step === 4 && !review?.readyToActivate)} onClick={next}>
                  {busy && <Loader2 size={15} className="animate-spin" />}
                  {last ? "Request activation" : step === 3 ? "Review" : step < 3 ? "Save and continue" : "Continue"}
                </Button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
