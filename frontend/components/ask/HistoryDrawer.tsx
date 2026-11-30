"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MessageSquare, Search, SquarePen, Trash2, X } from "lucide-react";
import { api, apiSend, type ConversationSummary } from "@/lib/api";

/** Groups by recency of the last message: Today, Yesterday, This week, Older. */
function groupOf(iso: string): string {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days < 1 && new Date().getDate() === d.getDate()) return "Today";
  if (days < 2) return "Yesterday";
  if (days < 7) return "This week";
  return "Older";
}

export default function HistoryDrawer({
  open, onClose, onPick, onNew, userId, activeId,
}: { open: boolean; onClose: () => void; onPick: (id: string) => void; onNew: () => void; userId: string; activeId?: string | null }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);

  // Server-side search (titles and message text), debounced while typing.
  useEffect(() => {
    if (!open || !userId) return;
    const t = setTimeout(() => {
      setLoading(true);
      api<ConversationSummary[]>(`/api/conversations?limit=50${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`, userId)
        .then((rows) => { setItems(rows); setError(null); })
        .catch((e) => setError(e.message))
        .finally(() => setLoading(false));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [open, q, userId, reload]);

  const remove = async (id: string) => {
    try {
      await apiSend(`/api/conversations/${encodeURIComponent(id)}`, userId, "DELETE");
      if (id === activeId) onNew();
      setReload((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const groups = [...new Set(items.map((i) => groupOf(i.updated_at)))];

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
              {error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-[12px] text-rose-700" role="alert">{error}</p>}
              {groups.map((g) => (
                <div key={g}>
                  <p className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">{g}</p>
                  <ul className="space-y-1">
                    {items.filter((i) => groupOf(i.updated_at) === g).map((i) => (
                      <li key={i.id} className="group flex items-start gap-1">
                        <button onClick={() => onPick(i.id)} aria-current={i.id === activeId} className="focus-ring flex min-w-0 flex-1 items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-brand-50">
                          <MessageSquare size={16} className="mt-0.5 shrink-0 text-brand-500" />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-ink">{i.title}</span>
                            <span className="block text-xs text-ink-3">{i.investor_id ?? "No investor"} · {i.message_count} messages</span>
                          </span>
                        </button>
                        <button onClick={() => remove(i.id)} aria-label={`Delete ${i.title}`} className="focus-ring mt-1.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-4 opacity-0 hover:bg-canvas hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"><Trash2 size={14} /></button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {!loading && !error && items.length === 0 && <p className="px-1 text-sm text-ink-3">{q ? <>No conversations match “{q}”.</> : "No conversations yet."}</p>}
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
