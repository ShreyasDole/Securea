"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Card, CardTitle, Chip, Meter } from "@/components/workbench/ui";
import { pct, type AccountState } from "@/lib/clients";
import { crore, useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import type { WalletView } from "@/lib/wallet";

/**
 * One answer to "where is this client invested?": first the portfolios they hold with us and how each is doing,
 * then everything they hold elsewhere. Stock-level detail lives on the portfolio page, which is the Portfolio Manager's view.
 */
export default function InvestmentMap({ investorId, accounts, onOpenWallet }: { investorId: string; accounts: AccountState[]; onOpenWallet: () => void }) {
  const { me } = useUser();
  const canOpenPortfolio = !!me?.capabilities.includes("VIEW_PORTFOLIO_DATA");
  const wallet = useApi<WalletView>(`/api/clients/${investorId}/wallet-view`);
  const away = wallet.data?.heldAway;

  return (
    <Card>
      <CardTitle>Where they are invested</CardTitle>

      <p className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">In our portfolios</p>
      <ul className="divide-y divide-line/70">
        {accounts.map((a) => {
          const row = (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 truncate text-[13px] font-medium text-ink">
                  {a.strategy}
                  {a.status === "RESTRICTED" && <Chip tone="amber">Restricted</Chip>}
                  {canOpenPortfolio && <ArrowRight size={12} className="text-ink-4" />}
                </p>
                <p className="text-[11.5px] text-ink-3">{a.accountId} · since start {pct(a.returnSincePct)} vs {pct(a.benchmarkSincePct)} benchmark</p>
              </div>
              <div className="text-right">
                <p className="text-[13px] font-semibold tabular-nums text-ink">{crore(a.nav)}</p>
                <p className="text-[11px] text-ink-3">{a.sharePct}% of what they hold with us</p>
              </div>
            </div>
          );
          return (
            <li key={a.accountId} className="py-3 first:pt-0 last:pb-0">
              {canOpenPortfolio ? <Link href={`/workbench/portfolios/${a.portfolioId}`} className="focus-ring block rounded-lg hover:bg-canvas/60">{row}</Link> : row}
              <div className="mt-2"><Meter value={a.sharePct} /></div>
            </li>
          );
        })}
      </ul>

      <div className="mt-4 border-t border-line pt-3">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-3">Invested elsewhere</p>
          {away && <span className="text-[12px] font-semibold tabular-nums text-ink">{crore(away.totalInr)}</span>}
        </div>
        {wallet.loading && !wallet.data && <p className="text-[12px] text-ink-4">Reading…</p>}
        {wallet.error && <p className="text-[12px] text-ink-4">Outside holdings are not available right now.</p>}
        {away && away.categories.length === 0 && <p className="text-[12px] text-ink-3">Nothing held elsewhere is on record for this client.</p>}
        {away && away.categories.length > 0 && (
          <ul className="space-y-1.5">
            {away.categories.map((c) => (
              <li key={c.category} className="flex items-center justify-between gap-3 text-[12.5px]">
                <span className="text-ink-2">{c.label} <span className="text-ink-4">· {c.count} product{c.count === 1 ? "" : "s"}</span></span>
                <span className="font-medium tabular-nums text-ink">{crore(c.totalInr)}</span>
              </li>
            ))}
          </ul>
        )}
        {away && away.categories.length > 0 && (
          <button type="button" onClick={onOpenWallet} className="focus-ring mt-2 rounded text-[12px] font-medium text-brand-700 hover:underline">See the whole wallet</button>
        )}
      </div>
    </Card>
  );
}
