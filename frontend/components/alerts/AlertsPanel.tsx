"use client";

// Alerts bell with a dropdown panel (UI-26): open alerts for the signed-in user's clients, with acknowledge,
// dismiss and an "Investigate" link that opens Ask SECUREA with the alert as the question.
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { api } from "@/lib/api";
import { send } from "@/lib/api-write";
import { useUser } from "@/lib/user-context";
import { cn } from "@/lib/utils";

interface AlertRow {
  alertId: string;
  rule: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  investorId: string | null;
  title: string;
  detail: string | null;
  status: string;
  createdAt: string;
}

const SEV_CLS: Record<AlertRow["severity"], string> = {
  HIGH: "bg-red-50 text-red-700 border-red-200",
  MEDIUM: "bg-amber-50 text-amber-700 border-amber-200",
  LOW: "bg-slate-50 text-slate-600 border-slate-200",
};

export function AlertsBell() {
  const { userId, signedIn } = useUser();
  const [open, setOpen] = useState(false);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ alerts: AlertRow[] }>("/api/alerts?status=OPEN&limit=30", userId)
      .then((r) => { setAlerts(r.alerts); setError(null); })
      .catch(() => { setAlerts([]); setError("Alerts are not available for your role."); });
  }, [userId]);

  useEffect(() => {
    if (!signedIn) return;
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [signedIn, load]);

  const act = async (id: string, action: "ack" | "dismiss") => {
    try {
      await send("POST", `/api/alerts/${id}/${action}`, userId);
      setAlerts((xs) => xs.filter((a) => a.alertId !== id));
    } catch {
      setError("Could not update the alert. Try again.");
    }
  };

  if (!signedIn) return null;
  const high = alerts.filter((a) => a.severity === "HIGH").length;

  return (
    <div className="relative">
      <button
        type="button"
        aria-label={`Alerts, ${alerts.length} open`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="focus-ring relative flex h-9 w-9 items-center justify-center rounded-full border border-line bg-white/85 shadow-chip"
      >
        <Bell className="h-4 w-4 text-ink-2" />
        {alerts.length > 0 && (
          <span className={cn("absolute -right-1 -top-1 min-w-[18px] rounded-full px-1 text-center text-[10px] font-semibold leading-[18px] text-white", high ? "bg-red-600" : "bg-brand-500")}>
            {alerts.length > 99 ? "99+" : alerts.length}
          </span>
        )}
      </button>
      {open && (
        <div role="dialog" aria-label="Alerts" className="absolute right-0 top-11 z-50 w-[380px] max-w-[calc(100vw-32px)] rounded-2xl border border-line bg-white p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between px-1">
            <p className="text-[13px] font-semibold text-ink">Alerts</p>
            <button type="button" onClick={load} className="focus-ring rounded text-[12px] text-ink-2 hover:underline">Refresh</button>
          </div>
          {error && <p className="px-1 py-2 text-[12px] text-red-700">{error}</p>}
          {!error && alerts.length === 0 && <p className="px-1 py-4 text-[12px] text-ink-2">No open alerts for your clients.</p>}
          <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
            {alerts.map((a) => (
              <li key={a.alertId} className="rounded-xl border border-line p-2.5">
                <div className="flex items-start gap-2">
                  <span className={cn("shrink-0 rounded border px-1.5 text-[10px] font-semibold", SEV_CLS[a.severity])}>{a.severity}</span>
                  <p className="text-[12.5px] font-medium text-ink">{a.title}</p>
                </div>
                {a.detail && <p className="mt-1 text-[11.5px] text-ink-2">{a.detail}</p>}
                <div className="mt-2 flex gap-3 text-[12px]">
                  <Link href={`/?ask=${encodeURIComponent(`Investigate: ${a.title}`)}`} onClick={() => setOpen(false)} className="focus-ring rounded font-medium text-brand-600 hover:underline">
                    Investigate
                  </Link>
                  <button type="button" onClick={() => act(a.alertId, "ack")} className="focus-ring rounded text-ink-2 hover:underline">Acknowledge</button>
                  <button type="button" onClick={() => act(a.alertId, "dismiss")} className="focus-ring rounded text-ink-2 hover:underline">Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
