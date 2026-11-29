"use client";

import { cn } from "@/lib/utils";

export function Panel({ title, action, children, className }: { title?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-3xl border border-white bg-white p-5 shadow-card", className)}>
      {(title || action) && (
        <div className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="text-[13.5px] font-semibold text-ink">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Pill({ tone, children }: { tone: "green" | "amber" | "red" | "blue" | "gray"; children: React.ReactNode }) {
  const map = {
    green: "bg-emerald-50 text-emerald-700",
    amber: "bg-amber-50 text-amber-700",
    red: "bg-rose-50 text-rose-700",
    blue: "bg-brand-50 text-brand-700",
    gray: "bg-canvas text-ink-3",
  } as const;
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold", map[tone])}>{children}</span>;
}

export function Button({
  variant = "primary", className, ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" }) {
  return (
    <button
      {...props}
      className={cn(
        "focus-ring inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition disabled:opacity-60",
        variant === "primary" ? "bg-brand-500 text-white shadow-glow hover:bg-brand-600" : "border border-line bg-white text-ink-2 hover:bg-canvas",
        className,
      )}
    />
  );
}

export function Bar({ value, tone = "brand" }: { value: number; tone?: "brand" | "amber" | "rose" }) {
  return (
    <span className="block h-2 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <span
        className={cn("block h-full rounded-full", tone === "brand" ? "bg-brand-500" : tone === "amber" ? "bg-amber-400" : "bg-rose-500")}
        style={{ width: `${value}%` }}
      />
    </span>
  );
}
