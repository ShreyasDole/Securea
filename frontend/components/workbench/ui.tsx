"use client";

// Shared building blocks for the Workbench: compact cards, stat tiles, the health ring, a donut, tabs and clamped text.
import { useId, useState } from "react";
import { motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const HEALTH_COLOR = { HEALTHY: "#22B573", WATCH: "#F59E0B", AT_RISK: "#F43F5E" } as const;
export const PALETTE = ["#2F6BFF", "#7C5CFF", "#22B573", "#F59E0B", "#F43F5E", "#06B6D4", "#94A3B8"];

export function Card({ children, className, pad = "p-5" }: { children: React.ReactNode; className?: string; pad?: string }) {
  return <section className={cn("rounded-2xl border border-line/80 bg-white shadow-chip", pad, className)}>{children}</section>;
}

export function CardTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <h2 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-ink-3">{children}</h2>
      {right}
    </div>
  );
}

const TILE_TONE = {
  blue: "bg-brand-50 text-brand-600",
  green: "bg-emerald-50 text-emerald-600",
  amber: "bg-amber-50 text-amber-600",
  red: "bg-rose-50 text-rose-600",
  violet: "bg-violet-50 text-violet-600",
  gray: "bg-canvas text-ink-3",
} as const;
export type Tone = keyof typeof TILE_TONE;

/** A headline number with an icon chip: the unit of every summary strip. */
export function Tile({ label, value, sub, tone = "blue", icon: Icon, subTone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: Tone; icon?: LucideIcon; subTone?: "good" | "bad" }) {
  return (
    <Card className="flex items-start gap-3" pad="p-3.5">
      {Icon && <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-xl", TILE_TONE[tone])}><Icon size={17} /></span>}
      <div className="min-w-0">
        <p className="truncate text-[11.5px] text-ink-3">{label}</p>
        <p className="mt-0.5 truncate text-[20px] font-semibold leading-tight tracking-tight text-ink">{value}</p>
        {sub != null && <p className={cn("mt-0.5 truncate text-[11.5px]", subTone === "good" ? "text-emerald-600" : subTone === "bad" ? "text-rose-600" : "text-ink-3")}>{sub}</p>}
      </div>
    </Card>
  );
}

export function Chip({ tone = "gray", children, className }: { tone?: "green" | "amber" | "red" | "blue" | "gray" | "violet"; children: React.ReactNode; className?: string }) {
  const map = { green: "bg-emerald-50 text-emerald-700", amber: "bg-amber-50 text-amber-700", red: "bg-rose-50 text-rose-700", blue: "bg-brand-50 text-brand-700", violet: "bg-violet-50 text-violet-700", gray: "bg-canvas text-ink-3" } as const;
  return <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold", map[tone], className)}>{children}</span>;
}

export function initialsOf(name?: string) {
  return (name ?? "?").split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase();
}

/** Health score as a ring around the person's initials. */
export function HealthRing({ score, label, name, size = 56 }: { score: number; label: keyof typeof HEALTH_COLOR; name: string; size?: number }) {
  const R = 26, C = 2 * Math.PI * R;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 64 64" className="-rotate-90" width={size} height={size} role="img" aria-label={`${name}: health ${score} out of 100`}>
        <circle cx="32" cy="32" r={R} fill="none" stroke="#EEF0F4" strokeWidth="6" />
        <motion.circle cx="32" cy="32" r={R} fill="none" stroke={HEALTH_COLOR[label]} strokeWidth="6" strokeLinecap="round" strokeDasharray={C}
          initial={{ strokeDashoffset: C }} animate={{ strokeDashoffset: C * (1 - score / 100) }} transition={{ duration: 0.8, ease: "easeOut" }} />
      </svg>
      <span className="absolute inset-0 grid place-items-center">
        <span className="font-semibold leading-none text-ink" style={{ fontSize: size * 0.3 }}>{score}</span>
      </span>
    </div>
  );
}

export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand-100 to-brand-50 font-semibold text-brand-700" style={{ width: size, height: size, fontSize: size * 0.36 }}>
      {initialsOf(name)}
    </span>
  );
}

/** Underline tabs; the moving underline needs a unique id per tab bar. */
export function Tabs<T extends string>({ tabs, value, onChange, counts }: { tabs: readonly T[]; value: T; onChange: (t: T) => void; counts?: Partial<Record<T, number>> }) {
  const id = useId();
  return (
    <div role="tablist" className="scroll-thin flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button key={t} role="tab" aria-selected={value === t} onClick={() => onChange(t)}
          className={cn("focus-ring relative shrink-0 rounded-t-lg px-3.5 py-2.5 text-[13px] font-medium transition-colors", value === t ? "text-brand-700" : "text-ink-3 hover:text-ink")}>
          {t}
          {counts?.[t] ? <span className="ml-1.5 rounded-full bg-canvas px-1.5 py-0.5 text-[10px] font-semibold text-ink-3">{counts[t]}</span> : null}
          {value === t && <motion.span layoutId={`tab-${id}`} className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-brand-500" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
        </button>
      ))}
    </div>
  );
}

/** A pill-style filter group. */
export function Segmented<T extends string>({ options, value, onChange }: { options: readonly { key: T; label: string; count?: number }[]; value: T; onChange: (k: T) => void }) {
  return (
    <div role="tablist" className="scroll-thin flex gap-1.5 overflow-x-auto">
      {options.map((o) => (
        <button key={o.key} role="tab" aria-selected={value === o.key} onClick={() => onChange(o.key)}
          className={cn("focus-ring shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors", value === o.key ? "border-brand-200 bg-brand-50 text-brand-700" : "border-line bg-white text-ink-3 hover:text-ink")}>
          {o.label}{o.count != null && <span className={cn("ml-1.5 tabular-nums", value === o.key ? "text-brand-500" : "text-ink-4")}>{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Long text shown as two lines with a "more" toggle, so a paragraph never pushes the page down. */
export function Clamp({ children, lines = 2, className }: { children: string; lines?: number; className?: string }) {
  const [open, setOpen] = useState(false);
  const long = children.length > 170;
  return (
    <div className={className}>
      <p className={cn("text-[13px] leading-relaxed text-ink-2", !open && long && (lines === 2 ? "line-clamp-2" : "line-clamp-3"))}>{children}</p>
      {long && <button onClick={() => setOpen((o) => !o)} className="focus-ring mt-0.5 rounded text-[11.5px] font-medium text-brand-700 hover:underline">{open ? "Show less" : "Read more"}</button>}
    </div>
  );
}

export interface Slice { name: string; weight: number }
/** Allocation donut with a legend. Slices beyond the first five are folded into "Other". */
export function Donut({ slices, size = 132 }: { slices: Slice[]; size?: number }) {
  const top = slices.slice(0, 5);
  const rest = slices.slice(5).reduce((s, x) => s + x.weight, 0);
  const all = rest > 0.05 ? [...top, { name: "Other", weight: rest }] : top;
  const total = all.reduce((s, x) => s + x.weight, 0) || 1;
  const R = 42, C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 100 100" width={size} height={size} className="-rotate-90 shrink-0" role="img" aria-label="Allocation">
        <circle cx="50" cy="50" r={R} fill="none" stroke="#EEF0F4" strokeWidth="14" />
        {all.map((s, i) => {
          const len = (s.weight / total) * C;
          const el = <circle key={s.name} cx="50" cy="50" r={R} fill="none" stroke={PALETTE[i % PALETTE.length]} strokeWidth="14" strokeDasharray={`${Math.max(0, len - 1.2)} ${C}`} strokeDashoffset={-acc} />;
          acc += len;
          return el;
        })}
      </svg>
      <ul className="min-w-0 flex-1 space-y-1.5">
        {all.map((s, i) => (
          <li key={s.name} className="flex items-center justify-between gap-2 text-[12px]">
            <span className="flex min-w-0 items-center gap-2 text-ink-2"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} /><span className="truncate">{s.name}</span></span>
            <span className="shrink-0 font-medium tabular-nums text-ink">{s.weight.toFixed(1)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A thin horizontal meter with an optional limit marker (for mandate usage). */
export function Meter({ value, tone = "brand", mark }: { value: number; tone?: "brand" | "amber" | "rose" | "green"; mark?: number }) {
  const bg = { brand: "bg-brand-500", amber: "bg-amber-400", rose: "bg-rose-500", green: "bg-emerald-500" }[tone];
  return (
    <span className="relative block h-1.5 overflow-hidden rounded-full bg-canvas">
      <span className={cn("block h-full rounded-full", bg)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      {mark != null && <span className="absolute inset-y-0 w-px bg-ink/40" style={{ left: `${Math.min(100, mark)}%` }} />}
    </span>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl bg-canvas px-4 py-6 text-center text-[12.5px] text-ink-3">{children}</p>;
}
