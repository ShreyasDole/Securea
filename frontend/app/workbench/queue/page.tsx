"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowRight, Briefcase, Check, ClipboardCheck, Database, FileCheck2, Flame, Gauge, Newspaper, PieChart, Scale, ShieldAlert, Sparkles, Target, TrendingDown, Users, UserX, X, type LucideIcon } from "lucide-react";
import { Avatar, Card, CardTitle, Chip, Empty, HealthRing, Segmented, Tile } from "@/components/workbench/ui";
import { decide } from "@/lib/approvals";
import { HEALTH_LABEL, pp, type ClientSummary } from "@/lib/clients";
import { crore } from "@/lib/use-api";
import { STAGE_TONE, type DecisionRow } from "@/lib/decisions";
import { useUser } from "@/lib/user-context";
import { useApi } from "@/lib/use-api";
import { cn } from "@/lib/utils";

type Sev = "high" | "medium" | "low";
type Group = "Decide" | "Controls" | "Portfolio" | "Client" | "Data";
interface Item {
  id: string; kind: string; group: Group; severity: Sev; title: string; detail: string;
  entity: { type: string; id: string; name?: string }; href: string;
  approval?: { id: string; canDecide: boolean; slaBreached: boolean; requestedBy: string; requestedAt: string };
}
interface PortfolioBrief { portfolioId: string; name: string; aum: number; clients: number; returns: Record<string, { returnPct: number; excessPct: number | null }>; mandate: { breach: number; near: number } }
interface Queue {
  role: string; roleName: string; userName: string; asOf: string; clientsInScope: number; canSeeClients: boolean; canDecide: boolean;
  counts: { total: number; high: number; medium: number; low: number; toDecide: number };
  items: Item[];
}

const ORDER: Group[] = ["Decide", "Controls", "Portfolio", "Client", "Data"];
const KIND_ICON: Record<string, LucideIcon> = {
  MANDATE_BREACH: ShieldAlert, UNDERPERFORMING: TrendingDown, MARKET_ALERT: Newspaper, KYC: UserX, RISK_FIT: Gauge, RISK_REVIEW: ClipboardCheck,
  GOAL_OFF_TRACK: Target, CONCENTRATION: PieChart, APPROVAL: FileCheck2, DECISION: Scale, DATA_FINDING: Database,
};
const SEV_STYLE: Record<Sev, { chip: string; bar: string }> = {
  high: { chip: "bg-rose-50 text-rose-600", bar: "bg-rose-500" },
  medium: { chip: "bg-amber-50 text-amber-600", bar: "bg-amber-400" },
  low: { chip: "bg-canvas text-ink-3", bar: "bg-ink-4/50" },
};
const FOCUS: Record<string, string> = {
  ROLE_PM: "Your portfolios: breaches, performance and market events.",
  ROLE_RM: "Your clients: suitability, goals and KYC.",
  ROLE_ANALYST: "Where performance and market news are moving the portfolios.",
  ROLE_COMPLIANCE: "Hard breaches, KYC, access and approvals across the firm.",
  ROLE_OPS: "Data quality, reconciliation breaks and source syncs.",
  ROLE_CIO: "Investment decisions above the delegated limit, plus the biggest risks.",
  ROLE_ADMIN: "Data and connection health.",
};

function ApprovalActions({ item, onDone }: { item: Item; onDone: () => void }) {
  const { userId } = useUser();
  const [busy, setBusy] = useState<"APPROVE" | "REJECT" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function go(d: "APPROVE" | "REJECT") {
    setBusy(d);
    setErr(null);
    try {
      await decide(item.approval!.id, d, undefined, userId);
      onDone();
    } catch (e: any) {
      setErr(e.body?.reason === "MAKER_CHECKER" ? "You raised this, so someone else decides." : e.message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-1.5">
        <button onClick={() => go("REJECT")} disabled={!!busy} className="focus-ring inline-flex items-center gap-1 rounded-full border border-line bg-white px-2.5 py-1 text-[11.5px] font-medium text-ink-2 hover:bg-canvas disabled:opacity-60"><X size={12} /> Reject</button>
        <button onClick={() => go("APPROVE")} disabled={!!busy} className="focus-ring inline-flex items-center gap-1 rounded-full bg-brand-500 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-brand-600 disabled:opacity-60"><Check size={12} /> Approve</button>
      </div>
      {err && <p className="max-w-[200px] text-right text-[10.5px] text-rose-600" role="alert">{err}</p>}
    </div>
  );
}

function Row({ item, onDone }: { item: Item; onDone: () => void }) {
  const Icon = KIND_ICON[item.kind] ?? AlertTriangle;
  const s = SEV_STYLE[item.severity];
  const inline = !!item.approval?.canDecide;
  const body = (
    <div className="group relative flex items-center gap-3 py-3 pl-4 pr-3">
      <span className={cn("absolute inset-y-2.5 left-0 w-[3px] rounded-full", s.bar)} aria-hidden />
      <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-xl", s.chip)}><Icon size={16} /></span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-ink">{item.title}</p>
        <p className="truncate text-[12px] text-ink-3">{item.detail}</p>
      </div>
      {inline ? <ApprovalActions item={item} onDone={onDone} /> : <ArrowRight size={15} className="shrink-0 text-ink-4 transition-transform group-hover:translate-x-0.5 group-hover:text-brand-600" />}
    </div>
  );
  return inline ? <li className="hover:bg-canvas/50">{body}</li> : <li><Link href={item.href} className="focus-ring block rounded-xl hover:bg-canvas/60">{body}</Link></li>;
}

function PortfolioRail() {
  const { data, loading } = useApi<PortfolioBrief[]>("/api/portfolios");
  const rows = [...(data ?? [])].sort((a, b) => (a.returns["1Y"]?.excessPct ?? 0) - (b.returns["1Y"]?.excessPct ?? 0));
  return (
    <Card>
      <CardTitle right={<Link href="/workbench/clients?view=portfolios" className="text-[11.5px] font-medium text-brand-700 hover:underline">All portfolios</Link>}>Portfolio watch</CardTitle>
      <ul className="divide-y divide-line/70">
        {rows.map((p) => {
          const ex = p.returns["1Y"]?.excessPct ?? null;
          return (
            <li key={p.portfolioId}>
              <Link href={`/workbench/portfolios/${p.portfolioId}`} className="focus-ring group flex items-center gap-3 rounded-lg py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium text-ink">{p.name}</span>
                  <span className="block text-[11px] text-ink-3">{crore(p.aum)} · 1 year <b className={cn("font-semibold", (ex ?? 0) >= 0 ? "text-emerald-600" : "text-rose-600")}>{pp(ex)}</b> vs benchmark</span>
                </span>
                {p.mandate.breach > 0 ? <Chip tone="red">{p.mandate.breach} breach</Chip> : p.mandate.near > 0 ? <Chip tone="amber">{p.mandate.near} near</Chip> : <Chip tone="green">ok</Chip>}
              </Link>
            </li>
          );
        })}
        {!rows.length && <li className="py-2 text-[12px] text-ink-3">{loading ? "Reading…" : "No portfolios in view."}</li>}
      </ul>
    </Card>
  );
}

function AttentionRail({ canSeeClients, canDecide }: { canSeeClients: boolean; canDecide: boolean }) {
  const clients = useApi<ClientSummary[]>(canSeeClients ? "/api/clients" : null);
  const decisions = useApi<DecisionRow[]>(canDecide ? "/api/decisions?scope=open" : null);
  const worst = (clients.data ?? []).filter((c) => c.health != null && c.healthLabel !== "HEALTHY").slice(0, 5);
  const counts = { HEALTHY: 0, WATCH: 0, AT_RISK: 0 } as Record<string, number>;
  (clients.data ?? []).forEach((c) => c.healthLabel && (counts[c.healthLabel] += 1));
  const total = counts.HEALTHY + counts.WATCH + counts.AT_RISK;
  const open = (decisions.data ?? []).slice(0, 4);

  return (
    <div className="space-y-4 lg:sticky lg:top-24 lg:self-start">
      {canSeeClients ? (
        <Card>
          <CardTitle right={<Link href="/workbench/clients" className="text-[11.5px] font-medium text-brand-700 hover:underline">All clients</Link>}>Client health</CardTitle>
          {total > 0 ? (
            <>
              <div className="flex h-2 overflow-hidden rounded-full bg-canvas">
                <span className="bg-emerald-500" style={{ width: `${(counts.HEALTHY / total) * 100}%` }} />
                <span className="bg-amber-400" style={{ width: `${(counts.WATCH / total) * 100}%` }} />
                <span className="bg-rose-500" style={{ width: `${(counts.AT_RISK / total) * 100}%` }} />
              </div>
              <div className="mt-2 flex justify-between text-[11.5px] text-ink-3">
                <span><b className="text-ink">{counts.HEALTHY}</b> healthy</span><span><b className="text-ink">{counts.WATCH}</b> watch</span><span><b className="text-ink">{counts.AT_RISK}</b> at risk</span>
              </div>
              <ul className="mt-3 divide-y divide-line/70">
                {worst.map((c) => (
                  <li key={c.investorId}>
                    <Link href={`/workbench/clients/${c.investorId}`} className="focus-ring group flex items-center gap-3 rounded-lg py-2.5">
                      <HealthRing score={c.health!} label={c.healthLabel!} name={c.name ?? ""} size={38} />
                      <span className="min-w-0 flex-1"><span className="block truncate text-[12.5px] font-medium text-ink">{c.name}</span><span className="block truncate text-[11px] text-ink-3">{c.concern?.name ?? HEALTH_LABEL[c.healthLabel!]}</span></span>
                      <ArrowRight size={13} className="text-ink-4 group-hover:text-brand-600" />
                    </Link>
                  </li>
                ))}
                {!worst.length && <li className="py-2 text-[12px] text-ink-3">Everyone you cover is in good shape.</li>}
              </ul>
            </>
          ) : <p className="text-[12px] text-ink-3">{clients.loading ? "Reading…" : "No clients in your scope."}</p>}
        </Card>
      ) : <PortfolioRail />}

      {canDecide && (
        <Card>
          <CardTitle right={<Link href="/workbench/decisions" className="text-[11.5px] font-medium text-brand-700 hover:underline">All decisions</Link>}>Decisions in flight</CardTitle>
          {open.length ? (
            <ul className="space-y-2.5">
              {open.map((d) => (
                <li key={d.id}>
                  <Link href={`/workbench/decisions/${d.id}`} className="focus-ring block rounded-lg">
                    <p className="truncate text-[12.5px] font-medium text-ink">{d.title}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-3"><Chip tone={STAGE_TONE[d.stage]}>{d.stageLabel}</Chip>{d.yourMove && <Chip tone="blue">Your move</Chip>}</p>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-[12px] text-ink-3">{decisions.loading ? "Reading…" : "Nothing in flight."}</p>}
        </Card>
      )}
    </div>
  );
}

export default function QueuePage() {
  const { me } = useUser();
  const { data, error, loading, reload } = useApi<Queue>("/api/queue");
  const portfolios = useApi<PortfolioBrief[]>(data && !data.canSeeClients ? "/api/portfolios" : null);
  const [filter, setFilter] = useState<"all" | "high" | Group>("all");

  const shown = useMemo(() => (data?.items ?? []).filter((i) => (filter === "all" ? true : filter === "high" ? i.severity === "high" : i.group === filter)), [data, filter]);
  const groups = ORDER.filter((g) => shown.some((i) => i.group === g));
  const options = useMemo(() => {
    const items = data?.items ?? [];
    return [
      { key: "all" as const, label: "Everything", count: items.length },
      { key: "high" as const, label: "Urgent", count: items.filter((i) => i.severity === "high").length },
      ...ORDER.filter((g) => items.some((i) => i.group === g)).map((g) => ({ key: g, label: g, count: items.filter((i) => i.group === g).length })),
    ];
  }, [data]);

  if (loading && !data) return <p className="py-20 text-center text-sm text-ink-3">Building your queue…</p>;
  if (error || !data) return <p className="py-20 text-center text-sm text-rose-600">{error ?? "Could not load the queue."}</p>;

  const first = (me?.name ?? data.userName).split(" ")[0];
  const c = data.counts;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="flex items-center gap-1.5 text-[12px] font-medium text-brand-600"><Sparkles size={13} /> {data.roleName}</p>
          <h1 className="mt-0.5 text-[26px] font-semibold leading-tight tracking-tight text-ink">{greeting}, {first}.</h1>
          <p className="mt-1 text-[13px] text-ink-3">{c.total ? `${c.total} item${c.total === 1 ? "" : "s"} need${c.total === 1 ? "s" : ""} you${c.high ? `, ${c.high} urgent` : ""}. ` : "Nothing needs you right now. "}{FOCUS[data.role] ?? ""}</p>
        </div>
        <p className="text-[11.5px] text-ink-4">Data as of {data.asOf}</p>
      </div>

      <div className={cn("grid grid-cols-2 gap-3", data.canDecide ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
        {data.canDecide && <Tile label="To decide" value={c.toDecide} sub={c.toDecide ? "waiting on you" : "all clear"} tone="violet" icon={Scale} />}
        <Tile label="Urgent" value={c.high} sub="act today" tone="red" icon={Flame} subTone={c.high ? "bad" : undefined} />
        <Tile label="Needs attention" value={c.medium} sub="this week" tone="amber" icon={AlertTriangle} />
        {data.canSeeClients ? <Tile label="Clients in scope" value={data.clientsInScope} sub="you can see" tone="blue" icon={Users} /> : <Tile label="Portfolios in view" value={portfolios.data?.length ?? "…"} sub="read-only" tone="blue" icon={Briefcase} />}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
        <div className="space-y-3">
          {c.total > 0 && <Segmented options={options} value={filter} onChange={setFilter} />}
          {groups.map((g, gi) => (
            <motion.div key={g} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: gi * 0.04 }}>
              <Card pad="p-0" className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-line/70 bg-canvas/50 px-4 py-2">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">{g}</p>
                  <p className="text-[11px] text-ink-4">{shown.filter((i) => i.group === g).length}</p>
                </div>
                <ul className="divide-y divide-line/60">
                  {shown.filter((i) => i.group === g).map((i) => <Row key={i.id} item={i} onDone={reload} />)}
                </ul>
              </Card>
            </motion.div>
          ))}
          {!shown.length && <Empty>{c.total ? "Nothing matches this filter." : `You are clear. Data as of ${data.asOf}.`}</Empty>}
        </div>
        <AttentionRail canSeeClients={data.canSeeClients} canDecide={data.canDecide} />
      </div>
    </div>
  );
}
