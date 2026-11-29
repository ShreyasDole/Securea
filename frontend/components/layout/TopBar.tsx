"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <span
      className="grid place-items-center rounded-[9px] bg-gradient-to-br from-brand-400 to-brand-700 text-white shadow-glow"
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none">
        <path d="M12 2.5 4.5 5.8v5.6c0 4.4 3 8.4 7.5 10.1 4.5-1.7 7.5-5.7 7.5-10.1V5.8L12 2.5Z" fill="white" fillOpacity=".95" />
        <path d="M15.2 9.3c-.7-.9-1.8-1.4-3.2-1.4-1.9 0-3 .9-3 2.2 0 3.1 6.2 1.6 6.2 4.4 0 1.4-1.3 2.3-3.2 2.3-1.5 0-2.7-.6-3.4-1.6" stroke="#1F55E6" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export default function TopBar() {
  const pathname = usePathname();
  const inWorkbench = pathname.startsWith("/workbench");

  return (
    <header className="fixed inset-x-0 top-0 z-40">
      <div className="mx-auto flex h-14 max-w-[1400px] items-center justify-between px-6">
        <Link href="/" className="focus-ring flex items-center gap-2.5 rounded-lg" aria-label="SECUREA home">
          <LogoMark size={26} />
          <span className="text-[13.5px] font-semibold tracking-[0.16em] text-ink">SECUREA</span>
        </Link>

        <nav aria-label="Primary" className="flex items-center gap-1 rounded-full border border-line bg-white/85 p-1 shadow-chip backdrop-blur">
          {[
            { href: "/", label: "Ask SECUREA", on: !inWorkbench },
            { href: "/workbench/twin", label: "Workbench", on: inWorkbench },
          ].map((t) => (
            <Link
              key={t.href}
              href={t.href}
              aria-current={t.on ? "page" : undefined}
              className={cn(
                "focus-ring rounded-full px-4 py-1.5 text-[13px] font-medium transition-colors",
                t.on ? "bg-brand-500 text-white shadow-glow" : "text-ink-2 hover:bg-canvas",
              )}
            >
              {t.label}
            </Link>
          ))}
        </nav>

        <UserMenu />
      </div>
    </header>
  );
}

function UserMenu() {
  const { users, userId, me, setUserId } = useUser();
  const [open, setOpen] = useState(false);
  const name = me?.name ?? "…";
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="focus-ring flex items-center gap-2.5 rounded-full py-1 pl-3 pr-1 text-right hover:bg-white/70"
      >
        <span className="hidden leading-tight sm:block">
          <span className="block text-[12px] font-medium text-ink">{name}</span>
          <span className="block text-[10.5px] text-ink-3">{me?.roleName ?? ""}</span>
        </span>
        <span className="grid h-8 w-8 place-items-center rounded-full bg-brand-100 text-xs font-semibold text-brand-700">
          {name.split(" ").map((n) => n[0]).slice(0, 2).join("")}
        </span>
        <ChevronDown size={13} className="mr-1 text-ink-3" />
      </button>
      {open && (
        <>
          <button aria-label="Close menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
          <ul role="listbox" className="absolute right-0 z-50 mt-2 w-72 rounded-2xl border border-line bg-white p-1.5 shadow-float">
            <li className="px-3 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">View SECUREA as</li>
            {users.map((u) => (
              <li key={u.user_id}>
                <button
                  role="option"
                  aria-selected={u.user_id === userId}
                  onClick={() => { setUserId(u.user_id); setOpen(false); }}
                  className="focus-ring flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-brand-50"
                >
                  <span className="flex-1">
                    <span className="block text-[12.5px] font-medium text-ink">{u.full_name}</span>
                    <span className="block text-[11px] text-ink-3">{u.role_name}</span>
                  </span>
                  {u.user_id === userId && <Check size={14} className="text-brand-600" />}
                </button>
              </li>
            ))}
            {users.length === 0 && <li className="px-3 py-2 text-[12px] text-ink-3">Backend not reachable.</li>}
          </ul>
        </>
      )}
    </div>
  );
}
