"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { AlertTriangle, FileStack, Landmark, LineChart, PieChart, Plus, Search, Sparkles, Users } from "lucide-react";
import KpiCard from "@/components/workbench/KpiCard";
import { Bar, Button, Panel, Pill } from "@/components/workbench/Parts";
import RelationshipGraph, { type GraphData } from "@/components/workbench/RelationshipGraph";
import CreateTwinWizard from "@/components/workbench/CreateTwinWizard";
import DocumentsTab from "@/components/workbench/DocumentsTab";
import { useUser } from "@/lib/user-context";
import { crore, useApi } from "@/lib/use-api";
import { cn } from "@/lib/utils";

interface DataConfidence { score: number; penalty: number; findings: number; penaltyByGroup: Record<string, number> }
interface Summary {
  asOf: string;
  counts: { investors: number; accounts: number; portfolios: number; instruments: number };
  aum: number;
  positions: number;
  findings: { high: number; medium: number; low: number };
  dataConfidence: DataConfidence;
}
interface InvestorRow { investor_id: string; investor_name: string; investor_classification: string; kyc_status: string; rm_user_id: string; nav: number }
interface Profile {
  investor: any;
  risk: any | null;
  riskStale: boolean;
  financial: any | null;
  goals: any[];
  accounts: any[];
  flags: string[];
  dataConfidence: DataConfidence;
}
interface Portfolio {
  asOf: string;
  nav: number;
  unrealisedGainPct: number;
  top: { symbol: string; name: string; value: number; weight: number; gainPct: number; sector: string | null }[];
}
interface Finding { category: string; key: string; severity: "high" | "medium" | "low"; summary: string }
interface TimelineRow { date: string; kind: string; what: string; amount: number | null }

const confidenceTone = (score: number) => (score >= 80 ? "green" : score >= 50 ? "amber" : "red") as "green" | "amber" | "red";
const GROUP_LABEL: Record<string, string> = { TWIN: "Twin integrity", DATA_ERROR: "Feed errors", PROCESS: "Process", DISCOVERED: "Discovered" };
const CATEGORY_LABEL: Record<string, string> = {
  RECON_BREAK_QUANTITY: "Reconciliation break: quantity",
  RECON_BREAK_CASH: "Reconciliation break: cash",
  RECON_BREAK_MISSING_POSITION: "Reconciliation break: missing position",
  RISK_FIT_PARTIAL_VIEW: "Risk fit: partial view (PMS only)",
  FUND_WEIGHT_SUM: "Fund weights do not sum to 100%",
  UNIT_ERROR: "Unit error in financials",
  RATE_OUTLIER: "Market-rate outlier",
  MISSING_TENOR: "Yield-curve tenor missing",
  UNKNOWN_ENTITY: "News about an unknown symbol",
  INVALID_DATE: "News dated after the data cut-off",
  UNEXPLAINED_MOVE: "Price move with no news",
  MAKER_CHECKER_VIOLATION: "Maker-checker violation",
  SLA_BREACH: "Approval SLA breach",
  SYNC_FAILED: "Sync failed",
  SYNC_DELAYED: "Sync delayed",
  OVERDUE_FOLLOWUP: "Overdue RM follow-up",
  PERMISSION_DENIED_PROBE: "Denied access attempt",
  SECURITY_PROMPT_INJECTION: "Prompt injection in a CRM note",
  KYC_RENEWAL_PENDING: "KYC renewal awaiting review",
  UNADJUSTED_SPLIT: "Unadjusted split or bonus",
  FROZEN_ACCOUNT_TRADE: "Trade in a debit-frozen account",
  MATURED_BOND_ACTIVE: "Matured bond still active",
  DUPLICATE_RECORD_PERMISSION: "Permission on a duplicate record",
  NET_WORTH_ROUNDING: "Net worth rounding difference",
  HISTORICAL_MANDATE_BREACH: "Past mandate breach",
};
const categoryLabel = (c: string) => CATEGORY_LABEL[c] ?? c.toLowerCase().replace(/_/g, " ").replace(/^./, (m) => m.toUpperCase());

const TABS = ["Overview", "Holdings", "Relationships", "Timeline", "Documents"] as const;

export default function TwinPage() {
  const [wizard, setWizard] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Overview");
  const [dir, setDir] = useState(1);
  const [q, setQ] = useState("");
  const { me } = useUser();

  const switchTab = (x: (typeof TABS)[number]) => {
    setDir(TABS.indexOf(x) >= TABS.indexOf(tab) ? 1 : -1);
    setTab(x);
  };

  const summary = useApi<Summary>("/api/workbench/summary");
  const investors = useApi<InvestorRow[]>("/api/workbench/investors");
  const findings = useApi<Finding[]>("/api/workbench/findings");

  useEffect(() => {
    if (investors.data && (!selected || !investors.data.some((i) => i.investor_id === selected))) setSelected(investors.data[0]?.investor_id ?? null);
  }, [investors.data, selected]);

  const profile = useApi<Profile>(selected ? `/api/workbench/investors/${selected}` : null);
  const portfolio = useApi<Portfolio>(selected ? `/api/workbench/investors/${selected}/portfolio` : null);
  const timeline = useApi<TimelineRow[]>(selected && tab === "Timeline" ? `/api/workbench/investors/${selected}/timeline` : null);
  const graph = useApi<GraphData>(selected && tab === "Relationships" ? `/api/workbench/investors/${selected}/graph` : null);

  const s = summary.data;
  const inv = investors.data?.find((i) => i.investor_id === selected);
  const list = (investors.data ?? []).filter((i) => (i.investor_name + i.investor_id).toLowerCase().includes(q.toLowerCase()));
  const byCat = new Map<string, number>();
  (findings.data ?? []).forEach((f) => byCat.set(f.category, (byCat.get(f.category) ?? 0) + 1));
  const totalFindings = s ? s.findings.high + s.findings.medium + s.findings.low : 0;

  if (investors.error && !investors.data) {
    return (
      <Panel>
        <p className="text-[13px] text-rose-700" role="alert">{investors.error}</p>
        <p className="mt-1 text-xs text-ink-3">If the backend is down, start it with <code>npm run dev</code> in <code>backend/</code>.</p>
      </Panel>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[21px] font-semibold tracking-tight text-ink">My Financial Twin</h1>
          <p className="mt-1 text-sm text-ink-3">
            Everything SECUREA knows, with where it came from.{s ? ` Firm AUM ${crore(s.aum)} as of ${s.asOf}. Demo data.` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/" className="focus-ring inline-flex items-center gap-2 rounded-full border border-line bg-white px-4 py-2 text-sm font-medium text-ink-2 hover:bg-canvas">
            <Sparkles size={15} className="text-brand-500" /> Ask about this
          </Link>
          <Button onClick={() => setWizard(true)}><Plus size={15} /> Create Financial Twin</Button>
        </div>
      </div>

      {s && (
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <KpiCard index={0} label="Investors" value={s.counts.investors} hint="In the Twin" icon={Users} tone="blue" variant="spark" />
          <KpiCard index={1} label="Accounts" value={s.counts.accounts} hint="PMS and bank" icon={Landmark} tone="green" variant="progress" progress={Math.round((20 / Math.max(s.counts.accounts, 1)) * 100)} />
          <KpiCard index={2} label="Strategies" value={s.counts.portfolios} hint="PMS strategies" icon={PieChart} tone="violet" variant="donut" />
          <KpiCard index={3} label="Instruments" value={s.counts.instruments} hint="Equity, debt, funds" icon={LineChart} tone="orange" variant="trend" />
          <KpiCard index={4} label="Open findings" value={totalFindings} hint={`${s.findings.high} high severity`} icon={FileStack} tone="amber" variant="segments" />
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
        <Panel>
          <div className="flex flex-col gap-4 md:flex-row">
            <div className="md:w-60 md:shrink-0">
              <div className="flex items-center gap-2 rounded-full border border-line bg-canvas px-3.5 py-2 focus-within:border-brand-400">
                <Search size={15} className="text-ink-3" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the Twin" aria-label="Search the Twin" className="w-full bg-transparent text-sm outline-none placeholder:text-ink-4" />
              </div>
              <ul className="scroll-thin mt-3 max-h-[440px] space-y-1 overflow-y-auto">
                {list.map((i) => (
                  <li key={i.investor_id}>
                    <button
                      onClick={() => { setSelected(i.investor_id); setTab("Overview"); }}
                      aria-pressed={i.investor_id === selected}
                      className={cn("focus-ring flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition", i.investor_id === selected ? "bg-brand-50" : "hover:bg-canvas")}
                    >
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-100 text-xs font-semibold text-brand-700">{i.investor_name.split(" ").map((n) => n[0]).slice(0, 2).join("")}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium text-ink">{i.investor_name}</span>
                        <span className="block text-[11px] text-ink-3">{i.investor_id} · {i.nav ? crore(i.nav) : "no PMS account"}</span>
                      </span>
                      {i.kyc_status !== "VERIFIED" && <AlertTriangle size={13} className="shrink-0 text-amber-500" aria-label="KYC issue" />}
                    </button>
                  </li>
                ))}
                {investors.loading && <li className="px-2 py-3 text-sm text-ink-3">Loading…</li>}
                {!investors.loading && list.length === 0 && <li className="px-2 py-3 text-sm text-ink-3">No matches.</li>}
              </ul>
            </div>

            <div className="min-w-0 flex-1">
              {inv && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-lg font-semibold text-ink">{inv.investor_name}</p>
                      <p className="text-xs text-ink-3">{inv.investor_classification} · RM {inv.rm_user_id}</p>
                    </div>
                    <div className="flex gap-1.5">
                      {profile.data?.dataConfidence && <Pill tone={confidenceTone(profile.data.dataConfidence.score)}>Data confidence {profile.data.dataConfidence.score}</Pill>}
                      <Pill tone={inv.kyc_status === "VERIFIED" ? "green" : "red"}>KYC {inv.kyc_status.toLowerCase()}</Pill>
                      {profile.data?.risk && <Pill tone={profile.data.riskStale ? "amber" : "blue"}>{profile.data.risk.risk_category.toLowerCase().replace(/_/g, " ")}</Pill>}
                    </div>
                  </div>

                  <div role="tablist" className="mt-4 grid grid-cols-5 border-b border-line">
                    {TABS.map((x) => (
                      <button key={x} role="tab" aria-selected={tab === x} onClick={() => switchTab(x)}
                        className={cn("relative rounded-t-lg px-2 py-2.5 text-center text-sm font-medium outline-none transition-colors focus-visible:bg-brand-50", tab === x ? "text-brand-700" : "text-ink-3 hover:text-ink")}>
                        {x}
                        {tab === x && (
                          <motion.span layoutId="twin-tab-underline" className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-brand-500"
                            transition={{ type: "spring", stiffness: 420, damping: 34 }} />
                        )}
                      </button>
                    ))}
                  </div>

                  <div className="relative mt-4 min-h-[340px] overflow-x-clip">
                    <motion.div key={tab + selected} initial={{ opacity: 0, x: dir * 40 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}>
                      {tab === "Overview" && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                            <div className="rounded-2xl bg-canvas p-3"><p className="text-[10.5px] text-ink-3">PMS value</p><p className="mt-1 text-lg font-semibold text-ink">{portfolio.data ? crore(portfolio.data.nav) : "…"}</p></div>
                            <div className="rounded-2xl bg-canvas p-3"><p className="text-[10.5px] text-ink-3">Gain on cost</p><p className={cn("mt-1 text-lg font-semibold", (portfolio.data?.unrealisedGainPct ?? 0) >= 0 ? "text-emerald-600" : "text-rose-600")}>{portfolio.data ? `${portfolio.data.unrealisedGainPct.toFixed(1)}%` : "…"}</p></div>
                            <div className="rounded-2xl bg-canvas p-3"><p className="text-[10.5px] text-ink-3">Net worth (CRM)</p><p className="mt-1 text-lg font-semibold text-ink">{profile.data?.financial?.net_worth_inr ? crore(profile.data.financial.net_worth_inr) : "n/a"}</p></div>
                            <div className="rounded-2xl bg-canvas p-3"><p className="text-[10.5px] text-ink-3">Max equity</p><p className="mt-1 text-lg font-semibold text-ink">{profile.data?.risk?.max_equity_allocation_pct != null ? `${profile.data.risk.max_equity_allocation_pct}%` : "n/a"}</p></div>
                          </div>

                          {profile.data && profile.data.flags.length > 0 && (
                            <ul className="space-y-1.5 rounded-2xl bg-amber-50/70 p-3.5">
                              {profile.data.flags.map((f) => (
                                <li key={f} className="flex items-start gap-2 text-[12px] text-amber-900"><AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-500" />{f}</li>
                              ))}
                            </ul>
                          )}

                          <div>
                            <p className="text-xs font-semibold uppercase tracking-wider text-ink-3">Goals</p>
                            <ul className="mt-2 flex flex-wrap gap-2">
                              {(profile.data?.goals ?? []).map((g) => (
                                <li key={g.goal_id} className="rounded-full bg-canvas px-3 py-1 text-[12px] text-ink-2">
                                  {g.goal_name}{g.target_amount_inr ? ` · ${crore(g.target_amount_inr)}` : ""}{g.target_date ? ` by ${String(g.target_date).slice(0, 4)}` : " · no date"}
                                </li>
                              ))}
                              {profile.data && profile.data.goals.length === 0 && <li className="text-[12px] text-ink-3">No goals on file.</li>}
                            </ul>
                          </div>

                          <div>
                            <p className="text-xs font-semibold uppercase tracking-wider text-ink-3">Accounts</p>
                            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                              {(profile.data?.accounts ?? []).map((a) => (
                                <li key={a.account_id} className="rounded-xl border border-line px-3 py-2 text-[12px]">
                                  <span className="flex items-center justify-between"><b className="font-medium text-ink">{a.account_id}</b><Pill tone={a.status === "ACTIVE" ? "green" : "red"}>{String(a.status).toLowerCase()}</Pill></span>
                                  <span className="text-ink-3">{a.account_name}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      )}

                      {tab === "Holdings" && (
                        <div className="overflow-x-auto">
                          {portfolio.error ? (
                            <p className="text-sm text-ink-3">{portfolio.error}</p>
                          ) : (
                            <table className="w-full min-w-[480px] text-left text-[12px]">
                              <thead className="text-[10.5px] uppercase tracking-wider text-ink-3">
                                <tr><th className="pb-2 font-medium">Instrument</th><th className="pb-2 font-medium">Sector</th><th className="pb-2 font-medium">Value</th><th className="pb-2 font-medium">Gain</th><th className="pb-2 text-right font-medium">% NAV</th></tr>
                              </thead>
                              <tbody>
                                {(portfolio.data?.top ?? []).slice(0, 12).map((h) => (
                                  <tr key={h.symbol} className="border-t border-line">
                                    <td className="py-2 pr-3"><p className="font-medium text-ink">{h.name}</p><p className="text-[11px] text-ink-3">{h.symbol}</p></td>
                                    <td className="py-2 pr-3 text-ink-2">{h.sector ?? "—"}</td>
                                    <td className="py-2 pr-3 text-ink-2">{crore(h.value)}</td>
                                    <td className={cn("py-2 pr-3", h.gainPct >= 0 ? "text-emerald-600" : "text-rose-600")}>{h.gainPct.toFixed(1)}%</td>
                                    <td className="py-2 text-right font-medium text-ink">{h.weight.toFixed(1)}%</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      )}

                      {tab === "Relationships" && (graph.data ? <RelationshipGraph key={selected} data={graph.data} /> : <p className="text-sm text-ink-3">{graph.error ?? "Loading…"}</p>)}

                      {tab === "Documents" && selected && <DocumentsTab key={selected} investorId={selected} canUpload={!!me?.capabilities.includes("UPLOAD_DATA")} />}

                      {tab === "Timeline" && (
                        <ol className="relative space-y-4 border-l border-line pl-5">
                          {(timeline.data ?? []).map((e, i) => (
                            <li key={i} className="relative">
                              <span className="absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-brand-500 shadow" />
                              <p className="text-[12.5px] text-ink">{e.what}{e.amount != null ? ` · ${crore(Math.abs(e.amount))}` : ""}</p>
                              <p className="text-[11px] text-ink-3">{e.date} · {e.kind.toLowerCase().replace(/_/g, " ")}</p>
                            </li>
                          ))}
                          {timeline.loading && <li className="text-sm text-ink-3">Loading…</li>}
                        </ol>
                      )}
                    </motion.div>
                  </div>
                </>
              )}
            </div>
          </div>
        </Panel>

        <Panel title="Twin health">
          {s?.dataConfidence && (
            <div className="mb-4 rounded-2xl bg-canvas p-3.5">
              <div className="flex items-baseline justify-between">
                <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">Data confidence</p>
                <p className={cn("text-2xl font-semibold", s.dataConfidence.score >= 80 ? "text-emerald-600" : s.dataConfidence.score >= 50 ? "text-amber-600" : "text-rose-600")}>
                  {s.dataConfidence.score}<span className="text-xs font-medium text-ink-3"> / 100</span>
                </p>
              </div>
              <div className="mt-2">
                <Bar value={s.dataConfidence.score} tone={s.dataConfidence.score >= 80 ? "brand" : s.dataConfidence.score >= 50 ? "amber" : "rose"} />
              </div>
              <p className="mt-2 text-[11px] text-ink-3">
                100 minus the weighted open findings ({s.dataConfidence.penalty} points from {s.dataConfidence.findings}).
              </p>
              <ul className="mt-2 space-y-1">
                {Object.entries(s.dataConfidence.penaltyByGroup).sort((a, b) => b[1] - a[1]).map(([g, p]) => (
                  <li key={g} className="flex justify-between text-[11px] text-ink-2"><span>{GROUP_LABEL[g] ?? g}</span><span className="font-medium">−{p}</span></li>
                ))}
              </ul>
            </div>
          )}
          {s && (
            <div className="grid grid-cols-3 gap-2 text-center">
              {([["High", s.findings.high, "text-rose-600"], ["Medium", s.findings.medium, "text-amber-600"], ["Low", s.findings.low, "text-ink-2"]] as const).map(([l, n, c]) => (
                <div key={l} className="rounded-2xl bg-canvas py-3"><p className={cn("text-xl font-semibold", c)}>{n}</p><p className="text-[10.5px] text-ink-3">{l}</p></div>
              ))}
            </div>
          )}
          <ul className="scroll-thin mt-4 max-h-72 space-y-2 overflow-y-auto pr-1">
            {[...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => (
              <li key={c} className="flex items-center justify-between text-[12px]">
                <span className="text-ink-2">{categoryLabel(c)}</span>
                <span className="font-medium text-ink">{n}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[11px] text-ink-3">From the Twin's detectors: record integrity, feed errors, approval and sync process, and issues discovered in the data.</p>
          <Link href="/workbench/connections" className="mt-3 inline-block text-[12px] font-semibold text-brand-700 underline underline-offset-2">Open the queue</Link>
        </Panel>
      </div>

      <CreateTwinWizard open={wizard} onClose={() => setWizard(false)} />
    </div>
  );
}
