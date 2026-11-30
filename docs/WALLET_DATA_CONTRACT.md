# Whole-wallet data contract (for Yash)

The whole-wallet code (documents, views, Ask tools, client-page tabs) reads **four CSV-backed `public` tables**. They are written only through the write layer, so each has a key column in the `WRITABLE` list in `backend/src/documents/write-layer.ts` (added with Shreyas's approval; `twin/changes.ts` allows any public table, so nothing changes when the layers merge).

Until your behaviour-data generator ships these files, `npm run data:wallet` (`backend/src/wallet/generate.ts`) writes stand-ins into `backend/data`, plus six documents and two answer keys. **If your generator produces files with the same names and columns, drop them in; nothing else changes.** Then run `npm run load`.

| Table | Key | Columns |
|---|---|---|
| `client_products` | `product_id` | investor_id, category (`MUTUAL_FUND` `BOND` `NCD` `SGB` `FD` `INSURANCE`), product_name, held_at, identifier (folio, ISIN, policy no or FD receipt no), isin, units, value_inr, invested_inr, interest_rate_pct, start_date, maturity_date, sum_assured_inr, premium_inr, nominee, status, source_doc_id, source_id, as_of_date |
| `sip_registry` | `sip_id` | investor_id, product_id, scheme_name, folio, amount_inr, frequency, debit_day, start_date, end_date, mandate_ref, mandate_expiry, status, source_doc_id, source_id, as_of_date |
| `sip_instalments` | `instalment_id` | sip_id, due_date, amount_inr, status (`SUCCESS` `BOUNCED` `PENDING`), reason, units_allotted, source_doc_id, source_id, as_of_date |
| `cashflow_events` | `event_id` | investor_id, event_date, kind (`SALARY` `BONUS` `EMI` `FD_MATURITY` `DIVIDEND` `LARGE_CREDIT` `LARGE_DEBIT`), direction (`CREDIT` `DEBIT`), amount_inr, counterparty, narration, account_ref, source_doc_id, source_id, as_of_date |

Rules the code relies on:
- `load.ts` skips an empty CSV, so each file needs at least one row.
- Money columns end in `_inr`, dates are `YYYY-MM-DD`, identifiers must not be all digits (they would be read as numbers).
- `source_doc_id` is empty for declared records (`source_id` `SRC_CRM`) and holds the document id for anything accepted from an uploaded document (`SRC_UPLOAD`). `as_of_date` drives staleness.
- Ids written by the code are `CP0001`, `SP0001`, `SI00001`, `CF00001`, numbered after the largest id in the table or in a waiting change set.

**Interfaces I code against but do not own** (not on any branch yet): `nextBestActions`, `createOffer`, `recordOfferOutcome`, `upsertSignal`. None is used by section 2. `<SipOutlook investorId sipId />` is stubbed locally in `frontend/components/workbench/WalletTabs.tsx` with the same props; replace the stub with your component.

Settings: `WALLET_STALE_DAYS` (JSON, per category; defaults MF/SIP 35, bond/NCD/SGB 120, FD 90, insurance 400) and `WALLET_LARGE_MOVEMENT_INR` (default 500000) in `backend/src/wallet/settings.ts`.
