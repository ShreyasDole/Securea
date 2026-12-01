"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Inbox, Users, Scale, PlugZap, History, FileText, Target, Brain, type LucideIcon } from "lucide-react";
import Dots from "@/components/ui/Dots";
import { allowedPath, homeFor, tabsFor, type NavKey } from "@/lib/nav";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

const ICON: Record<NavKey, LucideIcon> = { queue: Inbox, desk: Target, clients: Users, decisions: Scale, models: Brain, controls: PlugZap, activity: History, reports: FileText };

export default function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { me } = useUser();
  const role = me?.role ?? null;
  const tabs = tabsFor(role);
  const idx = Math.max(0, tabs.findIndex((t) => [t.href, ...(t.also ?? [])].some((h) => pathname.startsWith(h))));
  const prev = useRef(idx);
  const dir = idx >= prev.current ? 1 : -1;
  prev.current = idx;

  // A role that opens a screen it does not work in (an old link, a typed address) is sent to its own home.
  const allowed = !me || pathname === "/workbench" || allowedPath(role, pathname);
  useEffect(() => {
    if (me && !allowed) router.replace(homeFor(role));
  }, [me, allowed, role, router]);

  return (
    <div className="relative overflow-x-clip">
      <Dots side="left" cols={9} rows={18} className="absolute left-0 top-10 hidden opacity-60 xl:block" />
      <Dots side="right" cols={9} rows={18} className="absolute right-0 top-10 hidden opacity-60 xl:block" />
      <Dots side="left" cols={9} rows={18} className="absolute bottom-10 left-0 hidden rotate-180 opacity-60 xl:block" />
      <Dots side="right" cols={9} rows={18} className="absolute bottom-10 right-0 hidden rotate-180 opacity-60 xl:block" />
      <div className="relative mx-auto max-w-[1240px] px-6 pb-16 pt-4">
        <nav aria-label="Workbench" className="mb-6 flex justify-center">
          <div className="flex flex-wrap gap-1 rounded-full border border-line bg-white p-1 shadow-chip">
            {me ? tabs.map((t, i) => {
              const on = i === idx;
              const Icon = ICON[t.key];
              return (
                <Link
                  key={t.href}
                  href={t.href}
                  aria-current={on ? "page" : undefined}
                  className={cn("focus-ring relative flex items-center gap-2 rounded-full px-4 py-1.5 text-[12px] font-medium transition-colors", on ? "text-brand-700" : "text-ink-3 hover:text-ink")}
                >
                  {on && <motion.span layoutId="wb-pill" className="absolute inset-0 rounded-full bg-brand-50" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                  <span className="relative flex items-center gap-2"><Icon size={14} /> {t.label}</span>
                </Link>
              );
            }) : <span className="px-4 py-1.5 text-[12px] text-ink-4">Loading…</span>}
          </div>
        </nav>
        {allowed && (
          <motion.div key={pathname} initial={{ opacity: 0, x: dir * 48 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}>
            {children}
          </motion.div>
        )}
      </div>
    </div>
  );
}
