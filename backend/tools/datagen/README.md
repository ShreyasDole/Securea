# datagen: how backend/data is generated

All generators are stdlib Python and deterministic (seeded with `common.rng(tag)`). Run from the repo root:

```
python -I backend/tools/datagen/run_all.py     # build everything into backend/data
python -I backend/tools/datagen/verify.py      # integrity checks (FKs, dates, weights, dictionary)
cd backend && npm run db:init && npm run load  # load into PostgreSQL (schema public; schema app survives)
```

## Pipeline (run_all.py)
1. `gen_base.py` (only when `data/account_master.csv` is missing): the fictional investor / platform layer that the original
   source drop (`data_raw/`, not in git) used to provide. Writes users, roles, role_capabilities, user_permissions,
   investor_master, investor_risk_profile, investor_financial_profile, investor_goals, investor_preferences,
   investor_relationships, account_master, account_holders, portfolio_master, portfolio_mandate_rules, source_systems,
   source_priority, field_mappings, action_permissions, approval_policies and bank LEDGER rows of cash_balances.
   Ids follow `realdata/template/txn_template.csv` (ACC001-ACC020 on PF01-PF05, INV001-INV015, funding banks BNK001-BNK015);
   INV016 is the planted duplicate of INV003 (same PAN), INV017-INV022 are bank-only prospects (BNK016-BNK022).
2. `realdata/build.py`: real market layer (calendar, instruments, issuers, prices, benchmarks, corporate actions) and the
   ledger re-priced at real closes (transactions, holdings_pms, custodian_holdings_raw, PMS/custodian cash), plus
   `realdata/base/` (answer key EX001-EX021, dictionary, manifest). When `data_raw/` is absent, `common.PRISTINE` falls
   back to `realdata/base`.
3. `gen_reference.py`, `gen_events.py`, `gen_docs.py`, `gen_platform.py`, `gen_eval.py`, `gen_finalize.py`: issuer
   financials, fund look-through, rates/yield curve, news, CRM notes, documents, approvals, audit/activity logs, sync runs,
   conversations, evaluation questions, the full expected_exceptions answer key, dictionary and manifest.

## Access facts the tests rely on (gen_base.py)
- Roles: ROLE_RM, ROLE_PM, ROLE_ANALYST, ROLE_COMPLIANCE, ROLE_CIO, ROLE_OPS, ROLE_ADMIN; role_capabilities is the full
  role x capability matrix (Y/N) over every capability the backend checks.
- U001 PM (PF01, PF04, PF05), U002 PM (PF02, PF03); RMs U003 (INV001-005, 016, 020), U004 (INV006-010, 017, 018, 021),
  U005 (INV011-015, 019, 022). U004 cannot see INV001. U006 analyst: all portfolios, no PII. U007 Compliance, U008/U009
  Ops, U011 CIO. U010 admin has no ASK_SECUREA.
- Mandate rules are tuned so exactly the 8 HARD breaches EX014-EX021 exist at 2026-11-27 (build.py asserts this).

## Planted facts kept from the original drop
INV003/INV016 duplicate PAN (EX001), INV005 CRM vs upload net-worth conflict (EX002), INV013 missing DOB (EX003), GL012 goal
without a date (EX004), INV007 stale risk profile (EX006), INV008 expired KYC and restricted ACC010/ACC011 (EX007),
INV010 tobacco exclusion vs ITC (EX012), INV015 AGGRESSIVE -> CONSERVATIVE on 2026-03-16 (EX013).

## Readiness marker
After a successful load the dataset agent writes `backend/data/.base_ready` (ISO timestamp) for other jobs to poll.
