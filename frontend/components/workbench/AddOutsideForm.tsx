"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Card, CardTitle } from "@/components/workbench/ui";
import { send } from "@/lib/api-write";
import { useApi } from "@/lib/use-api";
import { useUser } from "@/lib/user-context";
import type { Product } from "@/lib/predict";
import { cn } from "@/lib/utils";

const field = "focus-ring w-full rounded-lg border border-line bg-white px-3 py-2 text-[13px] text-ink outline-none placeholder:text-ink-4";
const label = "mb-1 block text-[11.5px] font-medium text-ink-3";
const OTHER = ["MF_LUMPSUM", "ETF", "BOND", "NCD", "GSEC", "SGB", "FD", "TERM_INSURANCE", "HEALTH_INSURANCE", "NPS"];
const NICE: Record<string, string> = { MF_LUMPSUM: "Mutual fund (lump sum)", ETF: "ETF", BOND: "Bond", NCD: "NCD", GSEC: "Government security", SGB: "Sovereign gold bond", FD: "Fixed deposit", TERM_INSURANCE: "Term insurance", HEALTH_INSURANCE: "Health insurance", NPS: "NPS" };

/** Add something the client holds elsewhere by hand: a SIP in another fund, or a bond, FD, fund, policy. Needs the upload right; the server checks it. */
export default function AddOutsideForm({ investorId, mode, onSaved }: { investorId: string; mode: "sip" | "any"; onSaved: () => void }) {
  const { userId, me } = useUser();
  const allowed = !!me?.capabilities.includes("UPLOAD_DATA");
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"sip" | "product">(mode === "sip" ? "sip" : "product");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState<Record<string, string>>({ debitDay: "5" });
  const products = useApi<{ items: Product[] }>(open ? "/api/products?active=true" : null);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  if (!allowed) return null;

  const list = (products.data?.items ?? []).filter((p) => (kind === "sip" ? p.category === "MF_SIP" : OTHER.includes(p.category)));
  const picked = list.find((p) => p.productId === f.productId);
  const insurance = picked?.category === "TERM_INSURANCE" || picked?.category === "HEALTH_INSURANCE";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const body: Record<string, unknown> = kind === "sip"
        ? { productId: f.productId, amountInr: f.amountInr, debitDay: f.debitDay, startDate: f.startDate, schemeName: f.schemeName }
        : { productId: f.productId, provider: f.provider, folio: f.folio, valueInr: f.valueInr, costInr: f.costInr, maturityDate: f.maturityDate, ratePct: f.ratePct, sumAssuredInr: f.sumAssuredInr, premiumInr: f.premiumInr };
      await send("POST", `/api/clients/${encodeURIComponent(investorId)}/outside/${kind === "sip" ? "sip" : "product"}`, userId, body);
      setOpen(false);
      setF({ debitDay: "5" });
      onSaved();
    } catch (e2: any) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-3.5 py-1.5 text-[12px] font-medium text-ink-2 hover:bg-canvas">
        <Plus size={13} /> {mode === "sip" ? "Add a SIP" : "Add outside investment"}
      </button>
    );
  }

  return (
    <Card>
      <CardTitle right={<button onClick={() => setOpen(false)} aria-label="Close" className="text-ink-3 hover:text-ink"><X size={15} /></button>}>{mode === "sip" ? "Add a SIP held elsewhere" : "Add an outside investment"}</CardTitle>
      {mode === "any" && (
        <div className="mb-3 inline-flex rounded-full border border-line bg-white p-1" role="tablist">
          {([["product", "Fund, bond, FD, policy"], ["sip", "SIP"]] as const).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => { setKind(k); setF({ debitDay: "5" }); }} className={cn("rounded-full px-3.5 py-1 text-[12px] font-medium", kind === k ? "bg-brand-500 text-white" : "text-ink-2 hover:bg-canvas")}>{l}</button>
          ))}
        </div>
      )}
      <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={label}>{kind === "sip" ? "Fund" : "What is it"}</label>
          <select required className={field} value={f.productId ?? ""} onChange={set("productId")}>
            <option value="">Choose…</option>
            {list.map((p) => <option key={p.productId} value={p.productId}>{p.name}{kind === "product" ? ` · ${NICE[p.category] ?? p.category}` : ""}</option>)}
          </select>
        </div>

        {kind === "sip" ? (
          <>
            <div><label className={label}>Monthly amount (₹)</label><input required type="number" min={1} step="any" className={field} value={f.amountInr ?? ""} onChange={set("amountInr")} placeholder="10000" /></div>
            <div><label className={label}>Debit day (1 to 28)</label><input required type="number" min={1} max={28} className={field} value={f.debitDay ?? ""} onChange={set("debitDay")} /></div>
            <div><label className={label}>Started on</label><input required type="date" className={field} value={f.startDate ?? ""} onChange={set("startDate")} /></div>
            <div><label className={label}>Scheme name (optional)</label><input className={field} value={f.schemeName ?? ""} onChange={set("schemeName")} placeholder="As on the statement" /></div>
          </>
        ) : (
          <>
            <div><label className={label}>Held at</label><input required className={field} value={f.provider ?? ""} onChange={set("provider")} placeholder="Bank, fund house or insurer" /></div>
            <div><label className={label}>Folio / policy / FD number (optional)</label><input className={field} value={f.folio ?? ""} onChange={set("folio")} /></div>
            {insurance ? (
              <>
                <div><label className={label}>Cover amount (₹)</label><input required type="number" min={0} step="any" className={field} value={f.sumAssuredInr ?? ""} onChange={set("sumAssuredInr")} /></div>
                <div><label className={label}>Yearly premium (₹, optional)</label><input type="number" min={0} step="any" className={field} value={f.premiumInr ?? ""} onChange={set("premiumInr")} /></div>
              </>
            ) : (
              <>
                <div><label className={label}>Current value (₹)</label><input required type="number" min={0} step="any" className={field} value={f.valueInr ?? ""} onChange={set("valueInr")} /></div>
                <div><label className={label}>Amount invested (₹, optional)</label><input type="number" min={0} step="any" className={field} value={f.costInr ?? ""} onChange={set("costInr")} /></div>
                <div><label className={label}>Interest rate % (optional)</label><input type="number" min={0} max={100} step="any" className={field} value={f.ratePct ?? ""} onChange={set("ratePct")} /></div>
              </>
            )}
            <div><label className={label}>Matures on (optional)</label><input type="date" className={field} value={f.maturityDate ?? ""} onChange={set("maturityDate")} /></div>
          </>
        )}

        {err && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-[12.5px] text-rose-800 sm:col-span-2">{err}</p>}
        <div className="flex items-center justify-between gap-3 sm:col-span-2">
          <p className="text-[11px] text-ink-4">Saved as entered by you and marked manual. A statement upload can replace it later.</p>
          <button disabled={busy} className="focus-ring rounded-full bg-brand-500 px-4 py-2 text-[12.5px] font-semibold text-white shadow-glow hover:bg-brand-600 disabled:opacity-60">{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Card>
  );
}
