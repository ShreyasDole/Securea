# SECUREA: Shreyas's part

Feature IDs refer to `docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md`. Yash builds his part in parallel; the interfaces you depend on are listed at the end.

**Ownership:**
- You own documents, held-away products, cash flows, life events, opportunity signals, proposal workflows, campaigns, the leadership dashboard, the client portal and evaluation.
- Don't edit Yash's areas: `twin/`, `approvals/`, `audit/`, `auth/`, `llm/`, `predict/`, `conversations/`, `alerts/`, and their routes and tools.
- Your migration numbers are 020–039.

---

## 1. Fixes in your own modules
| ID | Task |
|---|---|
| PF-05 | Add capability and investor-scope checks to `/api/twins/lookup`, `/api/twins/options`, `/api/clients/:id/events` and `/api/clients/:id/refresh` |
| PF-03 | Create Twin: generate account and permission IDs at activation, inside a transaction, using a sequence or lock. Refuse to activate a draft that isn't in DRAFT status. |
| PF-07 | Every capability the decisions and Create Twin flows check must exist in `role_capabilities.csv` (through the data generator). Document them. |
| PF-08 | Default `TWIN_MONITOR` and `MONITOR_MARKET` to off. `monitor/market.ts` re-checks `llmAllowed()` before every call and records the Google Search grounding cost through `recordLlmUsage`. |
| PF-09 | Make the dataset fetchable from a clean clone (script plus README) |
| PF-10 | Validate inputs on every route you own: bad input returns 400, never 500 (e.g. `?limit=abc`) |

## 2. Whole wallet: holdings at other firms and cash flows
| ID | Task |
|---|---|
| DI-21 | CAS extraction v2: MF folios, SIP registrations and instalment history, and bonds/NCDs/SGB held elsewhere. Written to `client_products`, `sip_registry` and `sip_instalments` through the write layer with approval. |
| DI-22 | Bank statement extraction: salary, bonus, EMI, large credits and debits, FD maturity proceeds, dividends. Written to `cashflow_events`. |
| DI-23 | Insurance policy extraction: insurer, type, sum assured, premium, renewal date, nominee, members |
| DI-24 | FD receipt extraction: bank, principal, rate, start and maturity, payout mode |
| DI-25 | Whole-wallet reconciliation: remove duplicates between in-house and held-away records, and flag conflicts with the Twin |
| DI-26 | Freshness tracking: every held-away value shows its source document and as-of date, and goes stale after a configured age |
| SD-03 | Document generator v2: CAS with SIPs, bank statements, insurance policies and FD receipts, consistent with Yash's behaviour data (same investor IDs and stories) |
| SD-04 | `expected_document_extractions_v2.csv` and `expected_signals.csv` (answer keys) |
| UI-09 | Client 360: whole-wallet tab (every product by category, with source and as-of date) |
| UI-10 | Client 360: SIP tab (instalment calendar, bounces, streaks). It embeds Yash's `<SipOutlook>` component. |
| UI-19 | Ask tools `get_client_products`, `get_sip_status` and `get_cashflows`, each with a block and an offline route |

## 3. Opportunity signals
| ID | Task |
|---|---|
| SG-01 | MATURITY: bond, NCD, FD or SGB maturing within 45 days |
| SG-02 | REINVESTMENT: maturity or dividend proceeds landing in cash |
| SG-03 | IDLE_CASH: cash above ₹5L or above 10% of NAV for 30 days or more |
| SG-04 | TAX_LOSS_HARVEST: harvestable losses, seasonal (January–March) |
| SG-05 | LTCG_HARVEST: unused long-term-gains exemption headroom (threshold in config) |
| SG-06 | TAX_SAVING_HEADROOM: unused 80C or 80CCD(1B) headroom (limits in config) |
| SG-07 | PROTECTION_GAP: term cover below 10× annual income, or no health cover |
| SG-08 | NOMINATION_GAP: missing nominee on any product, or on accounts above ₹1 Cr |
| SG-09 | PMS_ELIGIBLE: MF plus liquid assets at or above ₹50L and no PMS |
| SG-10 | AIF_ELIGIBLE: above the configured threshold |
| SG-11 | LIFE_EVENT: from CRM notes, documents, relationships, salary-payer change or a large debit. Carries a confidence and needs RM confirmation. |
| SG-12 | SIP_TENURE_END: SIP ends within 60 days |
| SG-13 | MANDATE_EXPIRY: SIP auto-debit mandate expiring soon |
| SG-14 | RISK_PROFILE_DUE: risk profile or KYC expires within 60 days |
| SG-15 | CONCENTRATION: single stock or sector above the comfort threshold |
| — | All signals are written through `upsertSignal()` with dedupe, expiry and evidence. They run at startup, through `POST /api/signals/run` (Ops or Admin), and inside the monitor cycle when it is on. Each is tested against `expected_signals.csv`. |
| UI-11 | Client 360: product gaps (eligible and suitable categories the client doesn't hold) |
| UI-13 | Client 360: life events, with confirm or dismiss |
| UI-18 | Ask tool `maturities_coming` |
| UI-20 | Ask tool `get_opportunities` |

## 4. Proposal workflows (decisions pipeline)
| ID | Task |
|---|---|
| WF-01 | New decision types: PRODUCT_PROPOSAL, SIP_STEP_UP, SIP_DATE_CHANGE, SIP_RENEWAL, REINVESTMENT, TAX_ACTION, PROTECTION_REVIEW, NOMINATION_UPDATE, RETENTION_CALL, LAS_PROPOSAL |
| WF-02 | Stage rules per type. RETENTION_CALL is an RM task only. Insurance, AIF and LAS need compliance. Above the CIO threshold, the CIO approves. Every client-facing proposal needs client consent. |
| WF-03 | `POST /api/decisions/from-nba { nbaId }` turns an NBA into a draft decision and calls `createOffer()` |
| WF-04 | Suitability report PDF (a new report type) on every proposal. It contains the risk profile and its date, the product risk class, gate results, reasons, model version and confidence, and the statement "a proposal for the client's decision". |
| WF-05 | Offer tracking: stage changes call `recordOfferOutcome()` (SENT, ACCEPTED, DECLINED, EXPIRED) |
| WF-06 | Client consent capture (timestamp, channel, the offer shown, identity), audited |
| WF-07 | Execution hand-off to operations or partner (simulated) |
| WF-08 | Verification: the Twin reflects the new product or SIP amount through reconciliation |
| WF-09 | Save-desk playbook: retention call, performance explanation pack, alternatives (STP or LAS instead of redemption), outcome logged |
| WF-10 | Win-back flow: exit reason captured, follow-up after a cooling period, consent permitting |
| UI-12 | Client 360: offers timeline |
| UI-22 | Ask tool `draft_proposal` (creates a draft decision only, never sends) |
| — | The decision pages render the new types (step-up old vs new amount with an affordability check, reinvestment ladder table), plus an "Open proposal" action on Yash's pre-sales desk cards |

## 5. Campaigns
| ID | Task |
|---|---|
| DF-16 | `campaigns` table |
| UI-28 | Segment builder: filter on predictions, NBAs, signals, products, RM and value |
| UI-29 | Deterministic 10% holdout (hash of investor_id + campaign_id); holdout clients are never contacted |
| UI-30 | Personalised draft messages: Gemini within budget, template fallback when offline |
| UI-31 | Bulk compliance approval |
| UI-32 | Simulated send that respects consent, quiet hours and the max offers per month |
| UI-33 | Results: conversion for contacted vs holdout, uplift with a confidence interval (two-proportion z-test), AUM and revenue impact |
| MS-01 | Holdout per campaign |
| GV-27 | Contact limits enforced on send |

## 6. Leadership dashboard
| ID | Task |
|---|---|
| UI-34 | AUM at risk, retained and won |
| UI-35 | Funnel: signals, then NBAs, then offers, then accepted |
| UI-36 | Conversion by product, RM and action type |
| UI-37 | Campaign uplift vs holdout |
| UI-38 | Model accuracy and calibration over time (reads Yash's `/api/predictions/models`) |
| UI-39 | Data confidence and freshness of held-away data |
| UI-40 | Export to CSV or XLSX |
| MS-05 | KPIs: SIP continuation rate, step-up conversion, attrition rate, AUM retained, products per client, wallet share, revenue per client, RM productivity |

## 7. Client portal
| ID | Task |
|---|---|
| UI-41 | Client login (uses Yash's CLIENT role); only the client's own data, ever, and a test proving it |
| UI-42 | Whole wallet |
| UI-43 | Goals and progress |
| UI-44 | SIPs with the upcoming debit calendar |
| UI-45 | Document upload (CAS, bank statement, policy, FD receipt) |
| UI-46 | "Proposals for you": suitability summary and one-tap accept or decline, which records consent and the offer outcome |
| UI-47 | Preferences and consent: channels, quiet hours, profiling opt-out |

## 8. Evaluation, governance and quality
| ID | Task |
|---|---|
| MS-06 | 30+ new golden questions (wallet, signals, maturities, tax, protection, proposals), scored like the existing 93 |
| GV-19 | No automatic selling: every proposal is reviewed by a human, approved where needed, and consented to |
| GV-20 | Suitability report kept with every decision |
| GV-21 | Distribution licence shown on every proposal; products offered only through a licence or partner |
| GV-25 | Audit of offers, consent and campaign sends |
| GV-28 | Retention and deletion for uploaded documents and held-away data |
| GV-30 | Prompt-injection safety for the new document types |
| NF-03 | Every feature works offline (no Gemini key) |
| NF-04 | Total Gemini spend under the $10 cap |
| NF-05 | Permission and input-validation tests for every endpoint you own |
| NF-06 | Migrations are append-only and rebuild from a clean clone |

---

## Interfaces you depend on (Yash ships these as stubs first, with final signatures)
- **Tables** (Yash's migration 008): `product_catalog`, `client_products`, `sip_registry`, `sip_instalments`, `cashflow_events`, `life_events`, `interactions`, `opportunity_signals`, `offers`, `offer_outcomes`, `contact_policy`, `model_registry`, `predictions`, `prediction_outcomes`, `feature_snapshots`
- **`nextBestActions(p, { investorId?, limit? }) → NBA[]`**
  - An NBA contains `nbaId, investorId, actionType, productId?, score, propensity, valueInr, uplift, confidence, reasons[], gates[{name, passed, detail}], proposal{decisionType, payload}, modelVersion, expiresAt`.
- **Offers:**
  - `createOffer(p, { nbaId, decisionId?, channel, campaignId?, holdout }) → offerId`
  - `recordOfferOutcome(offerId, status, reason?)`
- **Signals:** `upsertSignal({ investorId, signalType, productId?, amountInr?, dueDate?, evidence, source, expiresAt?, dedupeKey })`
- **Write layer and approvals:** the merged `twin/changes.ts` and approvals. Your `documents/write-layer.ts` becomes re-exports of them, with the same signatures.
- **Frontend:** `<SipOutlook investorId sipId />` and `<PredictionCard investorId />`
- **Endpoints:** `GET /api/predictions?investorId=`, `GET /api/predictions/models`, `GET /api/nba?investorId=`

If a stub isn't merged yet, create a local `*.stub.ts` with the same signature, and tell Yash.
