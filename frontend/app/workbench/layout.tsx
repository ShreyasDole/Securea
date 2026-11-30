"use client";

import { useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "framer-motion";
import { Network, PlugZap, History, Radar } from "lucide-react";
import Dots from "@/components/ui/Dots";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/workbench/twins", label: "Financial Twins", icon: Radar },
  { href: "/workbench/twin", label: "Twin Records", icon: Network },
  { href: "/workbench/connections", label: "Data & Connections", icon: PlugZap },
  { href: "/workbench/activity", label: "Activity & History", icon: History },
];

export default function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const idx = Math.max(0, TABS.findIndex((t) => pathname.startsWith(t.href)));
  const prev = useRef(idx);
  const dir = idx >= prev.current ? 1 : -1;
  prev.current = idx;

  return (
    <div className="relative overflow-x-clip">
      <Dots side="left" cols={9} rows={18} className="absolute left-0 top-10 hidden opacity-60 xl:block" />
      <Dots side="right" cols={9} rows={18} className="absolute right-0 top-10 hidden opacity-60 xl:block" />
      <div className="relative mx-auto max-w-[1100px] px-6 pb-16 pt-4">
        <nav aria-label="Workbench" className="mb-6 flex justify-center">
          <div className="flex flex-wrap gap-1 rounded-full border border-line bg-white p-1 shadow-chip">
            {TABS.map(({ href, label, icon: Icon }, i) => {
              const on = i === idx;
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={on ? "page" : undefined}
                  className={cn(
                    "focus-ring relative flex items-center gap-2 rounded-full px-4 py-1.5 text-[12px] font-medium transition-colors",
                    on ? "text-brand-700" : "text-ink-3 hover:text-ink",
                  )}
                >
                  {on && (
                    <motion.span
                      layoutId="wb-pill"
                      className="absolute inset-0 rounded-full bg-brand-50"
                      transition={{ type: "spring", stiffness: 420, damping: 34 }}
                    />
                  )}
                  <span className="relative flex items-center gap-2"><Icon size={14} /> {label}</span>
                </Link>
              );
            })}
          </div>
        </nav>
        <motion.div
          key={pathname}
          initial={{ opacity: 0, x: dir * 48 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
}
