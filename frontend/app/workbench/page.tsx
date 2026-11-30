"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { homeFor } from "@/lib/nav";
import { useUser } from "@/lib/user-context";

/** The Workbench opens on each role's own home screen. */
export default function WorkbenchIndex() {
  const { me } = useUser();
  const router = useRouter();
  useEffect(() => {
    if (me) router.replace(homeFor(me.role));
  }, [me, router]);
  return <p className="py-20 text-center text-sm text-ink-3">Opening your workbench…</p>;
}
