"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Maximize2, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface GraphData {
  investor: { id: string; name: string };
  accounts: { account_id: string; account_name: string; portfolio_id: string }[];
  relationships: { related_party_name: string; relationship_type: string }[];
  topHoldings: { account_id: string; symbol: string; instrument_name: string }[];
}

const KIND_STYLE: Record<string, string> = {
  Investor: "#1F55E6",
  Account: "#7C5CFF",
  Instrument: "#F59E0B",
  Related: "#EC4899",
};

type Node = { id: string; label: string; kind: string; x: number; y: number };

function spread(n: number, from = 12, to = 88) {
  return Array.from({ length: n }, (_, i) => (n === 1 ? 50 : from + ((to - from) * i) / (n - 1)));
}

/** Investor, their accounts, linked parties and the largest holdings per account. Built from live Twin data. */
function GraphCanvas({ data, expanded }: { data: GraphData; expanded?: boolean }) {
  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = [{ id: "inv", label: data.investor.name, kind: "Investor", x: 50, y: 10 }];
    const edges: [string, string][] = [];
    const ax = spread(data.accounts.length, 16, 84);
    data.accounts.forEach((a, i) => {
      nodes.push({ id: a.account_id, label: `${a.account_id} · ${a.portfolio_id}`, kind: "Account", x: ax[i], y: 42 });
      edges.push(["inv", a.account_id]);
    });
    const rx = spread(Math.max(data.relationships.length, 1), 10, 90);
    data.relationships.slice(0, 4).forEach((r, i) => {
      nodes.push({ id: `rel${i}`, label: `${r.related_party_name} (${r.relationship_type.toLowerCase().replace(/_/g, " ")})`, kind: "Related", x: i % 2 === 0 ? 12 : 88, y: 10 + Math.floor(i / 2) * 14 });
      edges.push(["inv", `rel${i}`]);
      void rx;
    });
    const hx = spread(data.topHoldings.length, 8, 92);
    data.topHoldings.forEach((h, i) => {
      nodes.push({ id: `h${i}`, label: h.symbol, kind: "Instrument", x: hx[i], y: i % 2 === 0 ? 86 : 74 });
      edges.push([h.account_id, `h${i}`]);
    });
    return { nodes, edges };
  }, [data]);

  const [active, setActive] = useState("inv");
  const linked = new Set(edges.filter(([a, b]) => a === active || b === active).flat());
  const pos = (id: string) => nodes.find((n) => n.id === id)!;

  return (
    <div>
      <div className={cn("relative overflow-hidden rounded-2xl bg-[radial-gradient(#DCE9FF_1px,transparent_1px)] [background-size:16px_16px]", expanded ? "h-[min(68vh,560px)]" : "h-[320px]")}>
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {edges.map(([a, b]) => {
            const hot = a === active || b === active;
            return <line key={a + b} x1={pos(a).x} y1={pos(a).y} x2={pos(b).x} y2={pos(b).y} stroke={hot ? "#2F6BFF" : "#C9D3E6"} vectorEffect="non-scaling-stroke" style={{ strokeWidth: hot ? 2 : 1 }} />;
          })}
        </svg>
        {nodes.map((n) => (
          <button
            key={n.id}
            onClick={() => setActive(n.id)}
            aria-pressed={active === n.id}
            className={cn(
              "focus-ring absolute max-w-[46%] -translate-y-1/2 truncate whitespace-nowrap rounded-full border bg-white px-2.5 py-1 text-[11px] font-medium text-ink shadow-chip transition",
              active === n.id ? "border-brand-400 ring-4 ring-brand-100" : linked.has(n.id) ? "border-brand-200" : "border-line opacity-80",
            )}
            style={{
              left: `${n.x < 20 ? Math.max(n.x - 8, 1) : n.x > 80 ? Math.min(n.x + 8, 99) : n.x}%`,
              top: `${n.y}%`,
              transform: `translate(${n.x < 20 ? "0" : n.x > 80 ? "-100%" : "-50%"}, -50%)`,
            }}
          >
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: KIND_STYLE[n.kind] }} />
            {n.label}
          </button>
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-3 text-[11px] text-ink-3">
        {Object.entries(KIND_STYLE).map(([k, c]) => (
          <li key={k} className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: c }} />{k}</li>
        ))}
      </ul>
    </div>
  );
}

/** Inline preview with an expand button that opens the graph in a blurred-backdrop modal. */
export default function RelationshipGraph({ data }: { data: GraphData }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [open]);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(true)}
        aria-label="Expand relationship graph"
        className="focus-ring absolute right-2 top-2 z-10 inline-flex items-center gap-1.5 rounded-full border border-line bg-white/90 px-3 py-1.5 text-[11px] font-medium text-ink-2 shadow-chip backdrop-blur transition hover:bg-white hover:text-brand-600"
      >
        <Maximize2 size={12} /> Expand
      </button>
      <GraphCanvas data={data} />
      {mounted && createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              className="fixed inset-0 z-[100] grid place-items-center p-4 sm:p-8"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
            >
              <div className="absolute inset-0 bg-ink/30 backdrop-blur-md" onClick={() => setOpen(false)} />
              <motion.div
                role="dialog" aria-modal="true" aria-label="Relationship graph"
                className="relative w-full max-w-5xl rounded-[28px] bg-white p-5 shadow-float sm:p-6"
                initial={{ opacity: 0, scale: 0.94, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 8 }}
                transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              >
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h2 className="text-[15px] font-semibold text-ink">Relationships</h2>
                    <p className="text-xs text-ink-3">{data.investor.name} · click a node to highlight its links</p>
                  </div>
                  <button onClick={() => setOpen(false)} aria-label="Close" className="focus-ring grid h-8 w-8 place-items-center rounded-full border border-line text-ink-3 transition hover:bg-canvas hover:text-ink">
                    <X size={15} />
                  </button>
                </div>
                <GraphCanvas data={data} expanded />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}
