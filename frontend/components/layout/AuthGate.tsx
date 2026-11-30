"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useUser } from "@/lib/user-context";

/** Sends visitors who are not signed in to /login, and signed-in visitors away from it. */
export default function AuthGate({ children }: { children: React.ReactNode }) {
  const { ready, signedIn } = useUser();
  const pathname = usePathname();
  const router = useRouter();
  const onLogin = pathname === "/login";

  useEffect(() => {
    if (!ready) return;
    if (!signedIn && !onLogin) router.replace("/login");
    if (signedIn && onLogin) router.replace("/");
  }, [ready, signedIn, onLogin, router]);

  // Hold the page back until we know who is looking at it, so private screens never flash.
  if (!ready || (!signedIn && !onLogin)) return <div className="min-h-screen" aria-busy="true" />;
  return <>{children}</>;
}
