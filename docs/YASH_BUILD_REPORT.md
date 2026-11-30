# Yash build report (predictive layer, branch yash/predictive)

Written for the demo. Everything below was re-run on the final code (tsc both sides, 130 unit tests, pipeline, demo:check, API smoke). Where something was not verified, it says so.

## 1. What was built (by feature ID from docs/YASH_PART.md)

Status key: done = works and was exercised; partial = works but with a known gap; not done.

| IDs | Status | One line |
|---|---|---|
| Shared contracts (DF-01..15, stubs) | done | Migration 008 tables, `nextBestActions()`, `createOffer()`/`recordOfferOutcome()`, `/api/predictions`, `/api/nba`, `<SipOutlook>`, `<PredictionCard>` are real, not stubs. |
| PF-01, PF-02 | partial | Write layer merged into the twin change history and approvals made race-safe; not stress-tested under real concurrency. |
| PF-03 | partial | Approval/change-set IDs fixed; Create Twin id generation is still MAX+1 (security item M8, sequences not done). |
| PF-04 | done | Signed-token login, hashed passwords, lockout, demo user switching only in `AUTH_MODE=demo`. |
| PF-05 | done (API) | Role checks across core, workbench, predictions routes; CLIENT gets 403 on the desk and on other clients' wallets (smoke-tested). No browser role-gating test was run. |
| PF-06 | done | Saved conversations, restore with blocks. |
| PF-08 | done | Budget accepts grounding cost; background LLM jobs off by default (`GEMINI_BUDGET_USD=0` works fully offline). |
| PR-00, PR-01..16, SD-01, SD-02, SD-04, SD-05, DF-07 | done | Catalog with suitability rules, seeded behaviour generator (24 months of SIPs, cash flows, interactions), planted stories incl. Ravi and Meera, answer key, integrity checks. Data is synthetic. |
| ML-01..05 (SIP) | done | Continuation, stop, bounce (+ debit date), step-up (+ affordable amount) are trained logistic models; renewal (ML-05) is rules only (no positives). |
| ML-06, ML-08, ML-09 | done / weak | Attrition trained (AUC 0.70); transfer-out is a rules blend; complaint barely above chance (0.52). |
| ML-07, ML-10, ML-14, ML-15, ML-17, ML-18 | done (formula) | Money at risk, health score, goal gap, LTV, best channel, contact fatigue are documented formulas, not trained. They carry model cards and appear in the registry. |
| ML-11, ML-12, ML-13 | partial | Trained, but weak (0.57, 0.56, 0.50); PMS upgrade has no positives so it is effectively a no-signal model. |
| ML-16 | done | T-learner uplift vs the 10% holdout; AUC 0.588; uplift@30% about 25% vs 8% in the holdout. |
| ME-01..07, ME-10, ME-11 | done | Point-in-time features, time split, Platt calibration, AUC/Brier/precision@k, registry with DRAFT/ACTIVE/RETIRED, top-3 explanations, rules fallback, fairness guard (protected attributes blocked), model cards. |
| ME-08 | partial | Drift check exists but `MODEL_DRIFT` alert emits nothing yet. |
| ME-09 | partial | Outcome loop code exists; outcome resolvers are not registered, so there is no live outcome tracking (pipeline step shows "skipped"). |
| NB-01..14 | done | Candidates, score = propensity x value x uplift x confidence minus fatigue, 8 hard gates recorded on every action, all action types, daily refresh (352 investors, 334 active NBAs), explanation endpoint. |
| UI-01..06 (desk) | partial | Desk page with opportunities, at-risk, money moving, snooze. "Open proposal" is disabled until `POST /api/decisions/from-nba` exists (Shreyas). |
| UI-07, UI-08 | done | Client 360 health and trend, "likely next" card. |
| UI-14, 15, 16, 17, 21, 23 | done | Ask tools `predict_next_actions`, `sip_outlook`, `who_is_at_risk`, `next_best_product`, `explain_prediction`, prediction block. Chat tested offline (engine "offline"). |
| UI-24..27 | partial | Alerts (31 evaluated, de-duplicated) and daily briefing exist; suggested questions from alerts not re-verified in the browser. |
| UI-48 | done | Models page + model card page (CIO login sees all 18 models; `/api/models` returns 200). |
| UI-49, UI-50, UI-51 | partial / not verified | Backtest is a line in demo:check using the rules scorer; calibration/lift charts and prediction-vs-outcome browser were not re-verified in a browser. |
| MS-02, MS-03 | partial | Control group flag present on predictions; backtest at a past date works for attrition (rules scorer). |
| MS-04 | not done | Outcome capture not wired (see ME-09). |
| GV-22..25, GV-29, NF-01..04, NF-06 | done | Consent gate in NBA, explanations on every score, audit rows, LLM boundary, offline operation, migrations append-only (020 applied cleanly). |
| GV-26 | done (this session) | Registry only auto-activates a new version when no ACTIVE exists or its AUC is within 0.02 of the live one; otherwise it stays DRAFT. |
| NF-05 | partial | Permission smoke on 5 endpoints by role; no exhaustive per-endpoint permission test suite. |

## 2. How to run the demo

### Database
- Sandbox Postgres (used for all verification): `127.0.0.1:5433`, user `postgres`, no password, database `Securea`. Already loaded and trained.
- Your real DB: `127.0.0.1:5432`, user `postgres`, set `PG_PASSWORD` in `backend/.env`.

PowerShell, from `backend/` (sandbox values; drop them to use `.env`):

```
$env:PG_HOST='127.0.0.1'; $env:PG_PORT='5433'; $env:PG_USER='postgres'; $env:PG_DB_NAME='Securea'
$env:GEMINI_BUDGET_USD='0'; $env:TWIN_MONITOR='off'; $env:MONITOR_MARKET='off'
```

### Commands in order (fresh DB only; the sandbox is already done)
1. `npm run db:init` (schema + migrations)
2. `npm run load` (base real-data set). WARNING: this deletes the synthetic retail clients.
3. `npm run load:behaviour` (creates RET0001, RET0002 and the other synthetic retail clients; if `load` was run on an existing DB use `npm run load:behaviour -- --reload`)
4. `npm run pipeline` (migrate, SIP, retention, growth, outcomes (skipped), NBA, alerts; about 12 seconds)
5. `npm run demo:check` (must end with "All demo invariants hold.")
6. Backend: `$env:PORT='4300'; $env:AUTH_MODE='demo'; npm run dev`
7. Frontend (`frontend/.env.local`):
   ```
   NEXT_PUBLIC_API_URL=http://127.0.0.1:4300
   NEXT_PUBLIC_DEMO=1
   ```
   then `npm run dev` in `frontend/` and open http://localhost:3000/login.

If you change migrations after step 1 run `npm run db:migrate` (020_security_fixes.sql is already applied in the sandbox).

### Logins (all passwords `demo@123`)
| User | Role | Use for |
|---|---|---|
| U004 Rohan Kulkarni | RM | Ravi Kumar's RM (RET0001) |
| U005 Sneha Iyer | RM | Meera Nair's RM (RET0002) |
| U003 Priya Menon | RM | other RM |
| U011 Sunita Kapoor | CIO | models page, model cards |
| U010 Amit Joshi | ADMIN | admin |
| U007 Farah Qureshi | COMPLIANCE | compliance |
| U008 Rajesh Bhatia, U009 Deepa Nair | OPS | ops |
| U001, U002 | PM | portfolio managers |
| U006 Karthik Subramanian | ANALYST | analyst |
| CL-INV001..CL-INV003 | CLIENT | client portal login (sees only its own data) |

Note: which RM sees which clients depends on the seeded RM mapping; the desk showed 118 clients in scope for U004. If Meera does not show on U004's desk, log in as U005.

### Keep these facts straight
- "Today" in the demo world is 2026-11-29.
- Ravi = RET0001, Meera = RET0002 (synthetic, not real clients).

## 3. The 8-minute demo script (real numbers from demo:check and the API smoke)

1. (0:00) Login as U004 (RM). Say: "One page tells the RM who to call and why. Everything is an estimate and a human decides."
2. (0:30) Desk (`/workbench/desk`). Real numbers from the API for U004: 118 clients in scope, 106 opportunities worth about Rs 1.84 crore, 115 clients with about Rs 2.30 crore money at risk, 3 money movements (about Rs 19.5 lakh in the next 45 days). Point out the counts are computed, not generated by the LLM.
3. (1:30) Ravi Kumar, Client 360 (`/workbench/clients/RET0001`). Health 90 (FLAT, steady climb from 66 in May). Top NBA: SIP step-up, 80% (HIGH) likelihood, Rs 500 a month on the Nifty 50 Index Fund (now Rs 1,000), NBA value Rs 18,000. Reasons: 11 instalments in a row, bonus in the last 90 days, surplus cash flow. Mention 8 of 8 gates passed (suitability, KYC, mandate, affordability, consent, and so on). SIP continuation 98%, bounce 1%, stop 2%.
4. (3:00) Ask (chat): "what will Ravi Kumar do next". Real answer (offline engine, tool `predict_next_actions`): next instalment clears 98%, accepts step-up 80%, uplift from an RM contact 22% (LOW), top action SIP_STEP_UP. Then ask "why is that the top action" (tool `explain_prediction`).
5. (4:00) Switch to Meera Nair (RET0002; login U005 or open her client page). Health trend DOWN: 63 in July to 55 now (47 in May, peak 63). SIP stop risk 57% (MEDIUM), next-debit bounce 33% (MEDIUM), step-up only 8%. Top NBAs: retention call Rs 4.60 lakh at risk (65% attrition in 90 days, 8 of 8 gates), retention call on her SIP (57% stop, Rs 1.8 lakh), SIP date change: move debit from day 5 to day 8, after her salary credit (Rs 60,000). Drivers: debit falls 2 days before salary, 4 complaints in 90 days, 3 late payments.
6. (5:30) Ask: "who is at risk" (`who_is_at_risk`). Top money-at-risk clients (demo:check, all INV-set clients): INV001 Rs 85.6 lakh (11%), INV012 Rs 70.9 lakh (5%), INV006 Rs 51.1 lakh (6%), INV008 Rs 42.1 lakh (7%), INV010 Rs 31.7 lakh (6%). Explain money at risk = attrition probability x AUM (a formula, not trained).
7. (6:30) Log in as CIO U011, Models page (`/workbench/models`). Walk the table (all 18 models), open one model card. Honest metrics:

   | Model | Target | Method | AUC |
   |---|---|---|---|
   | ML-01 | SIP next instalment | logistic | 0.90 |
   | ML-02 | SIP stop 90d | logistic | 0.886 |
   | ML-03 | SIP bounce | logistic | 0.923 |
   | ML-04 | SIP step-up | logistic with rules blend | 0.651 |
   | ML-06 | Attrition 90d | logistic | 0.696 |
   | ML-08 | Transfer-out | rules | 0.708 |
   | ML-09 | Complaint | logistic | 0.522 |
   | ML-11 | Product propensity | logistic | 0.573 |
   | ML-12 | Lump sum | logistic | 0.557 |
   | ML-16 | Uplift | T-learner | 0.588 (uplift 25% vs 8% holdout) |
   | ML-05, 13 | renewal, PMS upgrade | rules / no positives | 0.50 |
   | ML-07, 10, 14, 15, 17, 18 | formulas | no AUC | n/a |

   Say plainly: strong where the signal is real (SIP behaviour), weak elsewhere, and the registry keeps the weak ones visible instead of hiding them.
8. (7:30) Close: retention backtest at 2026-09-30 (rules scorer) ranked the 3 planted redeemers at 2, 3 and 79 of 352 clients. Mention registry governance (a worse retrain stays DRAFT), fairness guard (no age, gender, location features), audit of predictions, and that it runs fully offline with a Gemini budget of 0.

Chat questions that work: "what will Ravi Kumar do next", "which SIPs are likely to bounce", "who is at risk this month", "what product suits Ravi Kumar next", "why is the retention call the top action for Meera Nair".

## 4. Honest limitations (say these before anyone asks)

- Weak models: complaint (0.52), product propensity (0.57), lump sum (0.56), uplift (0.59). Too few positive cases in 24 months of synthetic data. PMS upgrade has zero positives, so it has no skill. Renewal is rules only for the same reason.
- Rules vs trained: ML-04 shows a rules blend on the demo SIP; ML-08 is rules; Ravi's step-up 80% is labelled `[rules]`, Meera's step-up 8% is `[model]`. ML-07/10/14/15/17/18 are formulas.
- All retail data is synthetic. Ravi and Meera are synthetic clients RET0001 and RET0002; the real-data clients are INV###.
- The backtest line uses the transparent rules scorer, not the trained attrition model.
- Outcome resolvers are not registered, so there is no live outcome tracking and the pipeline's outcomes step is "skipped".
- The `MODEL_DRIFT` alert emits nothing yet.
- "Open proposal" on the desk is disabled until `POST /api/decisions/from-nba` exists (Shreyas).
- Create Twin id generation is still MAX+1 (M8, sequences not done).
- About 91 old tests under `backend/test/*.test.ts` (11 files) assert the old fictional dataset and need rebaselining to the real-data set. They were not repaired and were not run in the gate.
- Base `npm run load` deletes the synthetic retail clients; re-run `npm run load:behaviour -- --reload` afterwards.
- No browser test and no UI role-gating test was run. All checks were API-level.
- Disk space incident earlier in the build; about 8.7 GB were free at the end of this gate.
- Sandbox DB on 5433 has all models trained to registry version 7 (SIP) and 3 (others); a fresh DB will show lower version numbers.

## 5. What Shreyas's part plugs into

- `upsertSignal` (opportunity signals): the `opportunity_signals` table is currently empty, so NBA derives maturities, protection gaps and nominee gaps from `client_products` directly. When signals arrive they feed the same candidate generator.
- `createOffer` / `recordOfferOutcome` in `predict/offers.ts`: used for the 10% holdout and the uplift model; his proposal flow should call them so outcomes train ML-16.
- `POST /api/decisions/from-nba`: needed to enable "Open proposal" on the desk (prepared proposal payload is already in each NBA).
- CLIENT role portal: client logins exist (CL-INV001..3), permission checks already return 403 on staff pages and on other clients' data; his portal pages build on `/api/clients/:id/wallet` and similar.
- Document generator investor IDs match the behaviour data.

## 6. Security review summary

Fixed:
- Authentication and role checks on the predictions, NBA, desk, models, chat and client routes (RM, CIO, CLIENT all verified on the final code; no token gives 401).
- Client isolation: a CLIENT login gets 403 on the desk and on any other investor's data (smoke test: CL-INV001 got 403 on `/api/desk/summary` and on INV002's wallet, 200 on its own wallet).
- Migration 020_security_fixes.sql applied (dismiss/refresh roles, registry draft logic).
- M4, model registry integrity: callers of `registerModel` now respect the returned `{version, activated}`. If the new version stays DRAFT the trainer and ML-16 do not write predictions under the draft id; formula-model helpers return the ACTIVE version. SIP rules models now register through `registerModel` instead of inserting ACTIVE directly, and rules predictions are written only under an ACTIVE rules version.
- M5, fairness: SIP feature names now pass through `assertNoProtected`, like the trainer, growth and retention models.
- Login hardening: hashed passwords, attempt lockout, timing equalisation for unknown users, demo-only user switching with a loud startup warning.

Remaining:
- M8: id generation for Create Twin is still MAX+1 (race possible); sequences not done.
- When a retrain stays DRAFT the trainer skips scoring instead of scoring with the old ACTIVE model; the existing ACTIVE-version predictions stay in force. Nothing is lost, but a draft is not auto-evaluated on live data.
- `AUTH_MODE=demo` trusts the `x-user-id` header and seeds `demo@123` passwords; never use outside local development (use `AUTH_MODE=jwt` and `AUTH_SECRET`).
- No exhaustive per-endpoint permission test suite (NF-05 partial) and no browser-level role-gating test.
- Outcome loop and `MODEL_DRIFT` not live, so a degrading model would not alert on its own.

## 7. Gate results (final code)

- Backend `npx tsc --noEmit --singleThreaded`: exit 0.
- Frontend `npx tsc --noEmit`: exit 0.
- Unit tests (`test/unit/**/*.test.ts`, serial): 130 tests, 34 suites, 130 pass, 0 fail.
- `npm run db:migrate`: 020_security_fixes.sql applied. `npm run pipeline`: all steps ok (outcomes skipped), 36,315 predictions, 334 active NBAs, 31 alerts. `npm run demo:check`: all invariants hold.
- API smoke on port 4300: RM U004 200 on desk summary, NBA list, predictions; chat 200 (tool `predict_next_actions`); CIO U011 200 on `/api/models`; no token 401; CLIENT 403 on desk summary, 200 own wallet, 403 other client's wallet.
