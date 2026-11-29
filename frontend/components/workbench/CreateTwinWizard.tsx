"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, FileUp, Loader2, UserPlus, X } from "lucide-react";
import { Button, Bar } from "./Parts";
import { cn } from "@/lib/utils";

const STEPS = [
  { title: "Create investor", desc: "Start from a CRM or PMS record, or upload investor details." },
  { title: "Collect financial data", desc: "Pull authorised accounts, portfolios, holdings and transactions." },
  { title: "Upload documents", desc: "Add statements, investment reports and supporting files." },
  { title: "Extract and validate", desc: "Read the documents, identify entities and flag discrepancies." },
  { title: "Build relationships", desc: "Connect the investor to accounts, portfolios, securities and goals." },
  { title: "Generate the Twin", desc: "Create the connected representation with source references and timestamps." },
  { title: "Review and activate", desc: "Resolve open items, then switch the Twin on." },
];

const AUTO = new Set([1, 3, 4, 5]);

export default function CreateTwinWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [progress, setProgress] = useState(0);
  const [source, setSource] = useState<"crm" | "upload">("crm");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (open) {
      setStep(0);
      setProgress(0);
      setDone(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !AUTO.has(step)) return;
    setProgress(0);
    const t = setInterval(() => setProgress((p) => Math.min(p + 8, 100)), 120);
    return () => clearInterval(t);
  }, [step, open]);

  const running = AUTO.has(step) && progress < 100;
  const last = step === STEPS.length - 1;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 grid place-items-center bg-ink/20 p-4 backdrop-blur-sm"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Create a Financial Twin"
            initial={{ y: 16, scale: 0.98 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: 8, opacity: 0 }}
            className="w-full max-w-[640px] rounded-[28px] bg-white p-6 shadow-float"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-brand-600">
                  {done ? "Complete" : `Step ${step + 1} of ${STEPS.length}`}
                </p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight text-ink">
                  {done ? "Financial Twin is live" : STEPS[step].title}
                </h2>
                <p className="mt-1 text-sm text-ink-3">
                  {done ? "It is ready to answer questions in Ask SECUREA." : STEPS[step].desc}
                </p>
              </div>
              <button onClick={onClose} aria-label="Close" className="focus-ring grid h-9 w-9 place-items-center rounded-full hover:bg-canvas">
                <X size={17} />
              </button>
            </div>

            <ol className="mt-5 flex gap-1.5" aria-label="Progress">
              {STEPS.map((s, i) => (
                <li key={s.title} className={cn("h-1.5 flex-1 rounded-full", i <= step || done ? "bg-brand-500" : "bg-canvas")} />
              ))}
            </ol>

            <div className="mt-6 min-h-[200px]">
              {done ? (
                <div className="grid place-items-center py-8 text-center">
                  <span className="grid h-14 w-14 place-items-center rounded-full bg-emerald-50 text-emerald-600">
                    <Check size={28} />
                  </span>
                  <p className="mt-4 text-sm text-ink-2">1 investor · 3 accounts · 1 portfolio · 7 holdings · 4 documents</p>
                  <p className="mt-1 text-xs text-ink-3">Every value carries its source and timestamp.</p>
                </div>
              ) : step === 0 ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  {[
                    { id: "crm" as const, icon: UserPlus, t: "Connect existing record", d: "Pick a client from Salesforce CRM or the PMS" },
                    { id: "upload" as const, icon: FileUp, t: "Upload details", d: "KYC form, spreadsheet or PDF" },
                  ].map((o) => (
                    <button
                      key={o.id}
                      onClick={() => setSource(o.id)}
                      className={cn(
                        "focus-ring rounded-2xl border p-4 text-left transition",
                        source === o.id ? "border-brand-400 bg-brand-50/50 ring-2 ring-brand-100" : "border-line hover:border-brand-200",
                      )}
                    >
                      <o.icon size={20} className="text-brand-600" />
                      <p className="mt-3 text-sm font-semibold text-ink">{o.t}</p>
                      <p className="mt-1 text-xs text-ink-3">{o.d}</p>
                    </button>
                  ))}
                </div>
              ) : step === 2 ? (
                <div className="rounded-2xl border-2 border-dashed border-brand-200 bg-brand-50/30 p-8 text-center">
                  <FileUp className="mx-auto text-brand-500" />
                  <p className="mt-3 text-sm font-medium text-ink">Drop PDF or Excel files here</p>
                  <p className="mt-1 text-xs text-ink-3">For this demo, a CAMS statement and a holdings sheet are added for you.</p>
                </div>
              ) : step === 6 ? (
                <ul className="space-y-2 text-sm">
                  {[
                    { t: "Nippon Mid Cap units differ by 18 (statement vs PMS)", tone: "amber" },
                    { t: "PAN differs by one character between CRM and KYC document", tone: "amber" },
                    { t: "All other 41 values agree across sources", tone: "green" },
                  ].map((r) => (
                    <li key={r.t} className="flex items-start gap-2.5 rounded-xl bg-canvas px-3 py-2.5 text-ink-2">
                      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", r.tone === "green" ? "bg-emerald-500" : "bg-amber-400")} />
                      {r.t}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="rounded-2xl bg-canvas p-5">
                  <div className="mb-3 flex items-center gap-2 text-sm text-ink-2">
                    {running ? <Loader2 size={15} className="animate-spin text-brand-600" /> : <Check size={15} className="text-emerald-600" />}
                    {running ? "Working…" : "Done"}
                  </div>
                  <Bar value={progress} />
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-between">
              <Button variant="ghost" onClick={() => (done || step === 0 ? onClose() : setStep(step - 1))}>
                {step === 0 || done ? "Close" : "Back"}
              </Button>
              {!done && (
                <Button disabled={running} onClick={() => (last ? setDone(true) : setStep(step + 1))}>
                  {last ? "Activate Twin" : "Continue"}
                </Button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
