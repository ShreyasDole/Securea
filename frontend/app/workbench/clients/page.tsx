"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight, Briefcase, Plus, Search, ShieldAlert, Users } from "lucide-react";
import { Button } from "@/components/workbench/Parts";
import CreateTwinWizard from "@/components/workbench/CreateTwinWizard";
import { Card, Chip, Empty, HealthRing, Meter, Segmented } from "@/components/workbench/ui";
import { clientViews } from "@/lib/nav";
import { useUser } from "@/lib/user-context";
import { crore, useApi } from "@/lib/use-api";
import { HEALTH_LABEL, HEALTH_TONE, pct, pp, type ClientSummary } from "@/lib/clients";
import { cn } from "@/lib/utils";

interface PortfolioRow {
  portfolioId: string; name: string; description: string; assetClass: string; benchmark: string | null; pmName: string | null; clients: number; accounts: number; aum: number;
  cashPct: number; positions: number; returns: Record<string, { returnPct: number; excessPct: number | null }>; mandate: { breach: number; near: number; pass: number };
}
type Ret = Record<string, { returnPct: number; excessPct: number | null } | undefined>;

function Returns({ r }: { r: Ret }) {
  return (
    <div className="grid grid-cols-3 divide-x divide-line/70 rounded-xl bg-canvas/70 py-2 text-center">
      {(["1M", "1Y", "SI"] as const).map((k) => (
        <div key={k} className="px-2">
          <p className="text-[10px] uppercase tracking-wide text-ink-4">{k === "SI" ? "Since start" : k === "1Y" ? "1 year" : "1 month"}</p>
          <p className="mt-0.5 text-[14px] font-semibold tracking-tight text-ink">{pct(r[k]?.returnPct, 1)}</p>
          <p className={cn("text-[10.5px] font-medium", (r[k]?.excessPct ?? 0) >= 0 ? "text-emerald-600" : "text-rose-600")}>{pp(r[k]?.excessPct)}</p>
        </div>
      ))}
    </div>
  );
}

function PortfolioCards({ query }: { query: string }) {
  const { data, error, loading } = useApi<PortfolioRow[]>("/api/portfolios");
  const rows = (data ?? []).filter((p) => !query || `${p.name} ${p.portfolioId} ${p.pmName}`.toLowerCase().includes(query.toLowerCase()));
  if (loading) return <p className="py-16 text-center text-sm text-ink-3">Reading the portfolios…</p>;
  if (error) return <p className="py-16 text-center text-sm text-rose-600">{error}</p>;
  if (!rows.length) return <Empty>No portfolios match.</Empty>;
  const total = rows.reduce((s, p) => s + p.aum, 0);
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {rows.map((p, i) => (
        <motion.div key={p.portfolioId} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.035 }}>
          <Link href={`/workbench/portfolios/${p.portfolioId}`} className="focus-ring group block h-full rounded-2xl">
            <Card className="h-full transition-shadow group-hover:shadow-float" pad="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold text-ink">{p.name}</p>
                  <p className="truncate text-[11.5px] text-ink-3">{p.portfolioId} · {p.assetClass.toLowerCase()} · PM {p.pmName ?? "unassigned"}</p>
                </div>
                {p.mandate.breach > 0 ? <Chip tone="red"><ShieldAlert size={10} />{p.mandate.breach} breach{p.mandate.breach > 1 ? "es" : ""}</Chip> : p.mandate.near > 0 ? <Chip tone="amber">{p.mandate.near} near</Chip> : <Chip tone="green">In mandate</Chip>}
              </div>
              <div className="mt-3 flex items-end justify-between">
                <div><p className="text-[22px] font-semibold leading-none tracking-tight text-ink">{crore(p.aum)}</p><p className="mt-1 text-[11.5px] text-ink-3">{p.clients} client{p.clients === 1 ? "" : "s"} · {p.positions} positions</p></div>
                <ArrowRight size={15} className="mb-1 text-ink-4 transition-transform group-hover:translate-x-0.5 group-hover:text-brand-600" />
              </div>
              <div className="mt-2"><Meter value={total ? (p.aum / total) * 100 : 0} /></div>
              <div className="mt-3"><Returns r={p.returns} /></div>
              <p className="mt-2.5 truncate text-[11px] text-ink-4">vs {p.benchmark ?? "no benchmark"}</p>
            </Card>
          </Link>
        </motion.div>
      ))}
    </div>
  );
}

const FILTERS = ["all", "attention", "breach", "kyc"] as const;
type Filter = (typeof FILTERS)[number];

function ClientCards({ query }: { query: string }) {
  const { data, error, loading } = useApi<ClientSummary[]>("/api/clients");
  const [filter, setFilter] = useState<Filter>("all");
  const all = data ?? [];
  const match = (p: ClientSummary, f: Filter) =>
    f === "all" ? true : f === "attention" ? !!p.healthLabel && p.healthLabel !== "HEALTHY" : f === "breach" ? (p.mandate?.breach ?? 0) > 0 : !!p.kycStatus && p.kycStatus !== "VERIFIED";
  const rows = useMemo(
    () => all.filter((p) => match(p, filter) && (!query || `${p.name} ${p.investorId} ${(p.strategies ?? []).join(" ")}`.toLowerCase().includes(query.toLowerCase()))),
    [all, filter, query],
  );
  if (loading) return <p className="py-16 text-center text-sm text-ink-3">Reading the twins…</p>;
  if (error) return <p className="py-16 text-center text-sm text-rose-600">{error}</p>;
  if (!all.length) return <Empty>No clients are visible to this user.</Empty>;

  const counts = { HEALTHY: 0, WATCH: 0, AT_RISK: 0 } as Record<string, number>;
  all.forEach((c) => c.healthLabel && (counts[c.healthLabel] += 1));
  const aum = all.reduce((s, c) => s + (c.nav ?? 0), 0);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={filter}
          onChange={setFilter}
          options={[
            { key: "all", label: "All", count: all.length },
            { key: "attention", label: "Needs attention", count: all.filter((p) => match(p, "attention")).length },
            { key: "breach", label: "Mandate breach", count: all.filter((p) => match(p, "breach")).length },
            { key: "kyc", label: "KYC issue", count: all.filter((p) => match(p, "kyc")).length },
          ]}
        />
        <p className="text-[12px] text-ink-3">{crore(aum)} managed · <span className="text-emerald-600">{counts.HEALTHY} healthy</span> · <span className="text-amber-600">{counts.WATCH} watch</span> · <span className="text-rose-600">{counts.AT_RISK} at risk</span></p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((p, i) => (
          <motion.div key={p.investorId} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 9) * 0.03 }}>
            <Link href={`/workbench/clients/${p.investorId}`} className="focus-ring group block h-full rounded-2xl">
              <Card className="h-full transition-shadow group-hover:shadow-float" pad="p-4">
                {p.pending || p.health == null ? (
                  <div><p className="text-[15px] font-semibold text-ink">{p.name ?? p.investorId}</p><p className="mt-2 text-[12px] text-ink-3">The first reading is still being taken.</p></div>
                ) : (
                  <>
                    <div className="flex items-start gap-3">
                      <HealthRing score={p.health} label={p.healthLabel!} name={p.name ?? "?"} size={50} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-semibold text-ink">{p.name}</p>
                        <p className="truncate text-[11.5px] text-ink-3">{p.investorId} · {p.classification}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <Chip tone={HEALTH_TONE[p.healthLabel!]}>{HEALTH_LABEL[p.healthLabel!]}</Chip>
                          {p.kycStatus && p.kycStatus !== "VERIFIED" && <Chip tone="red">KYC {p.kycStatus.toLowerCase()}</Chip>}
                          {p.mandate && p.mandate.breach > 0 && <Chip tone="red"><ShieldAlert size={10} />{p.mandate.breach} breach{p.mandate.breach > 1 ? "es" : ""}</Chip>}
                          {p.scope === "partial" && <Chip>{p.accountsVisible}/{p.accountsTotal} accounts</Chip>}
                        </div>
                      </div>
                      <ArrowRight size={15} className="mt-1 text-ink-4 transition-transform group-hover:translate-x-0.5 group-hover:text-brand-600" />
                    </div>
                    <div className="mt-3 flex items-baseline justify-between">
                      <p className="text-[18px] font-semibold tracking-tight text-ink">{crore(p.nav ?? 0)}</p>
                      <p className="truncate pl-3 text-[11.5px] text-ink-3">{(p.strategies ?? []).join(" · ")}</p>
                    </div>
                    <div className="mt-3"><Returns r={p.returns ?? {}} /></div>
                    <p className="mt-2.5 truncate text-[11px] text-ink-4">{p.concern ? `Biggest drag: ${p.concern.name}` : "No open concerns"}</p>
                  </>
                )}
              </Card>
            </Link>
          </motion.div>
        ))}
      </div>
      {!rows.length && <Empty>{query ? `No client matches “${query}”.` : "No client in this view."}</Empty>}
    </>
  );
}

export default function ClientsPage() {
  const { me } = useUser();
  const [view, setView] = useState<"clients" | "portfolios">("clients");
  const [query, setQuery] = useState("");
  const [wizard, setWizard] = useState(false);

  const views = clientViews(me?.role);
  useEffect(() => {
    if (!me) return;
    const asked = new URLSearchParams(window.location.search).get("view");
    const want = asked === "portfolios" || asked === "clients" ? asked : views.default;
    setView(want === "clients" && !views.clients ? "portfolios" : want === "portfolios" && !views.portfolios ? "clients" : want);
  }, [me, views.default, views.clients, views.portfolios]);
  const switchView = (v: "clients" | "portfolios") => {
    setView(v);
    window.history.replaceState(null, "", v === "portfolios" ? "?view=portfolios" : window.location.pathname);
  };
  const canCreate = !!me?.capabilities.includes("ACTIVATE_TWIN");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <h1 className="text-[24px] font-semibold tracking-tight text-ink">{views.clients && views.portfolios ? "Clients & Portfolios" : views.portfolios ? "Portfolios" : "Clients"}</h1>
          {views.clients && views.portfolios && <div role="tablist" aria-label="View" className="inline-flex rounded-full border border-line bg-white p-1 shadow-chip">
            {([["clients", "Clients", Users], ["portfolios", "Portfolios", Briefcase]] as const).map(([k, label, Icon]) => (
              <button key={k} role="tab" aria-selected={view === k} onClick={() => switchView(k)}
                className={cn("focus-ring flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors", view === k ? "bg-brand-500 text-white shadow-glow" : "text-ink-3 hover:text-ink")}>
                <Icon size={14} /> {label}
              </button>
            ))}
          </div>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={view === "clients" ? "Find a client" : "Find a portfolio"} aria-label="Search"
              className="focus-ring w-52 rounded-full border border-line bg-white py-2 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4" />
          </label>
          {canCreate && <Button onClick={() => setWizard(true)}><Plus size={15} /> New client twin</Button>}
        </div>
      </div>

      {view === "clients" ? <ClientCards query={query} /> : <PortfolioCards query={query} />}
      <CreateTwinWizard open={wizard} onClose={() => setWizard(false)} />
    </div>
  );
}
