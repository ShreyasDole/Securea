"use client";

import { useEffect, useId, useState } from "react";
import { animate, motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type KpiVariant = "spark" | "progress" | "donut" | "trend" | "segments";

const TONES = {
  blue: { main: "#2F6BFF", soft: "#EFF5FF", text: "text-brand-600" },
  green: { main: "#34C37E", soft: "#E8F8F0", text: "text-emerald-600" },
  orange: { main: "#F97316", soft: "#FFF1E6", text: "text-orange-600" },
  violet: { main: "#7C5CFF", soft: "#F1EDFF", text: "text-violet-600" },
  amber: { main: "#FBBF24", soft: "#FEF7E0", text: "text-amber-600" },
} as const;
export type KpiTone = keyof typeof TONES;

function CountUp({ to }: { to: number }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const c = animate(0, to, { duration: 1.1, ease: [0.22, 1, 0.36, 1], onUpdate: (n) => setV(Math.round(n)) });
    return () => c.stop();
  }, [to]);
  return <>{v.toLocaleString("en-IN")}</>;
}

const SERIES = {
  spark: [30, 34, 31, 40, 38, 47, 44, 52, 50, 58, 55, 66],
  trend: [22, 30, 36, 34, 33, 31, 38, 46, 58],
};

function Line({ data, color }: { data: number[]; color: string }) {
  const id = useId();
  const W = 220, H = 56, max = Math.max(...data), min = Math.min(...data);
  const pts = data.map((d, i) => [(i / (data.length - 1)) * W, H - 6 - ((d - min) / (max - min || 1)) * (H - 14)] as const);
  const path = pts.reduce((a, [x, y], i) => {
    if (i === 0) return `M${x},${y}`;
    const [px, py] = pts[i - 1], cx = (px + x) / 2;
    return `${a} C${cx},${py} ${cx},${y} ${x},${y}`;
  }, "");
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-14 w-full overflow-visible" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".22" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <motion.path d={`${path} L${W},${H} L0,${H} Z`} fill={`url(#${id})`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.5, duration: 0.6 }} />
      <motion.path d={path} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" vectorEffect="non-scaling-stroke"
        initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.1, ease: "easeOut" }} />
      <circle cx={lx} cy={ly} r="3.6" fill={color} stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

function Donut({ color }: { color: string }) {
  const parts = [0.52, 0.2, 0.14, 0.09, 0.05];
  const cols = [color, "#34C37E", "#FBBF24", "#22D3EE", "#C7D6FB"];
  const R = 22, C = 2 * Math.PI * R;
  let off = 0;
  return (
    <svg viewBox="0 0 64 64" className="h-14 w-14 -rotate-90" aria-hidden>
      {parts.map((p, i) => {
        const len = Math.max(C * p - 3, 1), o = off;
        off += C * p;
        return (
          <motion.circle key={i} cx="32" cy="32" r={R} fill="none" stroke={cols[i]} strokeWidth="8" strokeLinecap="round"
            strokeDasharray={`${len} ${C}`} strokeDashoffset={-o}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.15 * i + 0.2 }} />
        );
      })}
    </svg>
  );
}

function Segments({ color }: { color: string }) {
  const n = 16, on = 11;
  return (
    <div className="flex h-9 items-end gap-[3px]" aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <motion.span key={i} className="w-full rounded-full"
          style={{ background: i < on ? color : "#EEF0F4", opacity: i < on ? 0.35 + (i / on) * 0.65 : 1 }}
          initial={{ height: 4 }} animate={{ height: 10 + (i % 5) * 5 }} transition={{ delay: i * 0.035, type: "spring", stiffness: 260, damping: 22 }} />
      ))}
    </div>
  );
}

export default function KpiCard({
  label, value, hint, icon: Icon, tone = "blue", variant, progress = 70, delta, index = 0,
}: {
  label: string; value: number; hint: string; icon: LucideIcon;
  tone?: KpiTone; variant: KpiVariant; progress?: number; delta?: string; index?: number;
}) {
  const t = TONES[tone];
  return (
    <motion.article
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.06, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      whileHover={{ y: -3 }}
      className="relative flex flex-col justify-between overflow-hidden rounded-[26px] border border-line/70 bg-white p-4 shadow-card transition-shadow duration-300 hover:shadow-float"
    >
      <div className="flex items-start justify-between">
        <p className="text-[12.5px] font-medium text-ink-3">{label}</p>
        <span className="grid h-7 w-7 place-items-center rounded-lg" style={{ background: t.soft }}>
          <Icon size={15} className={t.text} />
        </span>
      </div>

      <div className="mt-3 flex items-stretch gap-3">
        {variant === "progress" && <span className="w-[3px] rounded-full" style={{ background: t.main }} />}
        <div className="min-w-0">
          <p className="text-[28px] font-semibold leading-none tracking-tight text-ink"><CountUp to={value} /></p>
          <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-3">
            {hint}
            {delta && <span className={cn("rounded-full px-1.5 py-px text-[10px] font-semibold", t.text)} style={{ background: t.soft }}>{delta}</span>}
          </p>
        </div>
        {variant === "donut" && <div className="ml-auto"><Donut color={t.main} /></div>}
      </div>

      <div className="mt-3">
        {(variant === "spark" || variant === "trend") && <Line data={SERIES[variant]} color={t.main} />}
        {variant === "progress" && (
          <span className="block h-2.5 overflow-hidden rounded-full bg-[#F1F3F6]">
            <motion.span className="block h-full rounded-full" style={{ background: t.main }}
              initial={{ width: 0 }} animate={{ width: `${progress}%` }} transition={{ duration: 1, delay: 0.3, ease: [0.22, 1, 0.36, 1] }} />
          </span>
        )}
        {variant === "segments" && <Segments color={t.main} />}
        {variant === "donut" && <div className="h-2" />}
      </div>
    </motion.article>
  );
}
