"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { ChevronDown, LogIn, LogOut } from "lucide-react";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";
import { AlertsBell } from "@/components/alerts/AlertsPanel";

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/logo.png"
      alt="SECUREA"
      className="w-auto object-contain"
      style={{ height: size }}
    />
  );
}

export default function TopBar() {
  const pathname = usePathname();
  const inWorkbench = pathname.startsWith("/workbench");
  if (pathname === "/login") return null; // the login page has its own full-screen layout

  return (
    <header className="fixed inset-x-0 top-0 z-40">
      <div className="mx-auto flex h-20 max-w-[1400px] items-center justify-between px-6">
        <Link href="/" className="focus-ring flex items-center gap-2.5 rounded-lg" aria-label="SECUREA home">
          <LogoMark size={46} />
        </Link>

        <nav aria-label="Primary" className="flex items-center gap-1 rounded-full border border-line bg-white/85 p-1 shadow-chip backdrop-blur">
          {[
            { href: "/", label: "Ask SECUREA", on: !inWorkbench },
            { href: "/workbench", label: "Workbench", on: inWorkbench },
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

        <div className="flex items-center gap-2">
          <AlertsBell />
          <UserMenu />
        </div>
      </div>
    </header>
  );
}

function UserMenu() {
  const { me, signedIn, ready, signOut } = useUser();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  if (!ready) return <div className="h-8 w-24" aria-hidden />;
  if (!signedIn) {
    return (
      <Link
        href="/login"
        className="focus-ring flex items-center gap-2 rounded-full bg-brand-500 px-4 py-2 text-[13px] font-semibold text-white shadow-glow transition hover:bg-brand-600"
      >
        <LogIn size={14} /> Log in
      </Link>
    );
  }

  const name = me?.name ?? "…";
  const logOut = () => {
    setOpen(false);
    signOut();
    router.replace("/login");
  };
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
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
          <div role="menu" className="absolute right-0 z-50 mt-2 w-64 rounded-2xl border border-line bg-white p-1.5 shadow-float">
            <div className="px-3 pb-2 pt-2.5">
              <p className="text-[13px] font-medium text-ink">{name}</p>
              <p className="text-[11px] text-ink-3">{me?.roleName ?? ""}</p>
            </div>
            <div className="my-1 h-px bg-line" />
            <button role="menuitem" onClick={logOut} className="focus-ring flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[12.5px] font-medium text-ink-2 hover:bg-brand-50">
              <LogOut size={14} className="text-ink-3" /> Sign out
            </button>
          </div>
        </>
      )}
    </div>
  );
}
