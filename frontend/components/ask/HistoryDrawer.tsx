"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MessageSquare, Search, SquarePen, X } from "lucide-react";
import { history } from "@/lib/twin-data";

export default function HistoryDrawer({
  open, onClose, onPick, onNew,
}: { open: boolean; onClose: () => void; onPick: (title: string) => void; onNew: () => void }) {
  const [q, setQ] = useState("");
  const items = history.filter((h) => h.title.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(items.map((i) => i.when))];

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-40 bg-ink/10 backdrop-blur-[2px]" />
          <motion.aside
            role="dialog"
            aria-label="Conversation history"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 260, damping: 32 }}
            className="fixed bottom-3 right-3 top-3 z-50 flex w-[min(380px,calc(100vw-24px))] flex-col rounded-3xl border border-line bg-white p-5 shadow-float"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-ink">History</h2>
              <button onClick={onClose} aria-label="Close history" className="focus-ring grid h-9 w-9 place-items-center rounded-full hover:bg-canvas"><X size={17} /></button>
            </div>
            <div className="mt-4 flex items-center gap-2 rounded-full border border-line bg-canvas px-3.5 py-2 focus-within:border-brand-400">
              <Search size={15} className="text-ink-3" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search conversations" aria-label="Search conversations" className="flex-1 bg-transparent text-sm outline-none placeholder:text-ink-4" />
            </div>
            <button onClick={onNew} className="focus-ring mt-3 flex items-center gap-2 rounded-full bg-brand-500 px-4 py-2.5 text-sm font-medium text-white shadow-glow hover:bg-brand-600">
              <SquarePen size={15} /> New conversation
            </button>
            <div className="scroll-thin mt-4 flex-1 space-y-4 overflow-y-auto">
              {groups.map((g) => (
                <div key={g}>
                  <p className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">{g}</p>
                  <ul className="space-y-1">
                    {items.filter((i) => i.when === g).map((i) => (
                      <li key={i.id}>
                        <button onClick={() => onPick(i.title)} className="focus-ring flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-brand-50">
                          <MessageSquare size={16} className="mt-0.5 shrink-0 text-brand-500" />
                          <span>
                            <span className="block text-sm font-medium text-ink">{i.title}</span>
                            <span className="block text-xs text-ink-3">{i.investor}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {items.length === 0 && <p className="px-1 text-sm text-ink-3">No conversations match “{q}”.</p>}
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
