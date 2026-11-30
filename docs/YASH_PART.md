# SECUREA: Yash's part

Feature IDs refer to `docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md`. Shreyas builds his part in parallel; the interfaces he depends on are listed at the end. Ship those first as stubs with final signatures.

**Ownership:**
- You own the platform core (write layer, approvals, audit, auth, conversations, LLM budget) and the predictive brain (product catalog, behaviour data, models, next-best-action engine) plus their screens.
- Your files: `twin/`, `approvals/`, `audit/`, `auth/`, `llm/`, `predict/`, `conversations/`, `alerts/`, and their routes and tools.
- Your migration numbers are 008–019.

---

## 1. Shared contracts (first, so Shreyas is never blocked)
| ID | Task |
|---|---|
| DF-01 – DF-15 | Migration 008: `product_catalog`, `client_products`, `sip_registry`, `sip_instalments`, `cashflow_events`, `life_events`, `interactions`, `opportunity_signals`, `offers`, `offer_outcomes`, `contact_policy`, `model_registry`, `predictions`, `prediction_outcomes`, `feature_snapshots` |
| — | Stubs with final signatures: `predict/nba.ts` `nextBestActions()`, `predict/offers.ts` `createOffer()` / `recordOfferOutcome()`, `predict/signals.ts` `upsertSignal()` |
| — | Endpoint stubs: `GET /api/predictions`, `GET /api/predictions/models`, `GET /api/nba` |
| — | Frontend component stubs: `<SipOutlook investorId sipId />`, `<PredictionCard investorId />` |

## 2. Platform core
| ID | Task |
|---|---|
| PF-01 | Merge Shreyas's stand-in write layer (`documents/write-layer.ts`, `app.local_*`) into `twin/changes.ts`: one lineage, one change history, one audit trail. His file becomes re-exports with the same signatures. Migrate the existing `app.local_*` rows. |
| PF-02 | Race-safe approvals: transaction plus row lock when deciding; a change set is applied exactly once; replay in true time order |
| PF-03 | Change-set and approval IDs from sequences, never "highest ID + 1" |
| PF-04 | Real authentication: login issues a signed token, hashed passwords, no default user, no user ID in URLs, demo user switching only in demo mode, and a CLIENT role for the portal |
| PF-05 | Permission checks across all core and workbench routes (shared auth layer) |
| PF-06 | Conversation persistence: saved chats, search, auto-titles, restoring a thread with its blocks, feedback; the history drawer uses the API |
| PF-08 | Budget: `recordLlmUsage` accepts a grounding-call cost; usage summary per purpose; background LLM jobs off by default |

## 3. Product catalog and behaviour data
| ID | Task |
|---|---|
| PR-00 | Product catalog: risk class, minimum ticket, lock-in, fees, licence, machine-readable suitability rules |
| PR-01 – PR-16 | Catalog entries and suitability rules for every product: SIP, lump sum, STP/SWP, PMS, AIF, bonds/NCDs, G-secs/SGB, FD, term, health, NPS, LAS, tax services, ETFs, international, estate |
| SD-01 | Behaviour generator: deterministic and seeded; 24 months of SIP histories, cash flows, interactions and outcomes for every investor |
| SD-02 | Planted stories:
  - 40+ healthy SIPs with 11 or more clean months
  - 6 SIPs that bounce twice and then stop
  - 3 clients who redeem after underperformance plus negative notes
  - 2 bonus-driven top-ups
  - a salary date moving from the 1st to the 7th
  - a transfer-out request
  - Ravi and Meera, as in the demo
  The investor IDs match Shreyas's document generator. |
| SD-04 | `expected_predictions.csv` (answer key) |
| SD-05 | Integrity checks; existing answer keys untouched |
| DF-07 | Interactions enrichment: direction, channel, sentiment and topics detected |

## 4. Prediction models
| ID | Task |
|---|---|
| ML-01 | Next-instalment continuation (discrete-time hazard) |
| ML-02 | SIP stop or pause risk over 90 days (survival model) |
| ML-03 | Bounce prediction, plus a recommended debit date |
| ML-04 | Step-up propensity, plus an affordable step-up amount |
| ML-05 | SIP renewal |
| ML-06 | Redemption or attrition risk over 90 days |
| ML-07 | Money at risk (probability × AUM) |
| ML-08 | Transfer-out risk |
| ML-09 | Complaint risk |
| ML-10 | Relationship health score (0–100 with trend) |
| ML-11 | Product propensity, one model per catalog category (including similar-client behaviour) |
| ML-12 | Lump-sum propensity |
| ML-13 | PMS upgrade propensity |
| ML-14 | Goal-gap closure (additional SIP needed) |
| ML-15 | Lifetime value |
| ML-16 | Uplift model (contact only clients the contact actually changes) |
| ML-17 | Channel and timing |
| ML-18 | Contact fatigue |

## 5. Model engineering
| ID | Task |
|---|---|
| ME-01 | Point-in-time feature store, built from the monitor snapshots, with no future data |
| ME-02 | Time-based train/test split |
| ME-03 | Calibration (Platt or isotonic) |
| ME-04 | Metrics: AUC, Brier, precision@k, lift, calibration curve |
| ME-05 | Model registry: versioned, with DRAFT / ACTIVE / RETIRED status; every prediction stores its version |
| ME-06 | Explanations: top 3 reasons in plain words, with values |
| ME-07 | Rules fallback when positive cases are too few |
| ME-08 | Drift monitoring and alerts |
| ME-09 | Outcome loop and scheduled retraining |
| ME-10 | Fairness: no protected attributes, group outcome comparisons |
| ME-11 | Model cards |

## 6. Next-best-action engine
| ID | Task |
|---|---|
| NB-01 | Candidates from Shreyas's signals, your predictions and the product catalog |
| NB-02 | Scoring: propensity × value × uplift × confidence − fatigue penalty |
| NB-03 – NB-10 | Hard gates: suitability, KYC, mandate and restrictions, affordability, eligibility, licence, consent and contact, conflict |
| NB-11 | Output in the agreed NBA shape, including the prepared proposal payload |
| NB-12 | Action types: SIP_STEP_UP, SIP_DATE_CHANGE, SIP_RENEWAL, RETENTION_CALL, PRODUCT_PROPOSAL, REINVESTMENT, TAX_ACTION, PROTECTION_REVIEW, NOMINATION_UPDATE, KYC_OR_RISK_REFRESH, LAS_INSTEAD_OF_REDEMPTION |
| NB-13 | Daily refresh, plus a refresh on relevant events; expiry |
| NB-14 | Explanation endpoint: why this, why now, why not the alternatives |
| — | Replaces the stubs without changing their signatures |

## 7. Screens, Ask tools and alerts
| ID | Task |
|---|---|
| UI-01 – UI-06 | Pre-sales desk: today's opportunities, clients at risk, money moving, open proposal (calls Shreyas's `from-nba`), snooze or dismiss with reason feeding the models, filters |
| UI-07 | Client 360: relationship health and trend |
| UI-08 | Client 360: "likely next" card (`<PredictionCard>`) |
| — | `<SipOutlook>`: continuation probability and step-up suggestion, embedded in Shreyas's SIP tab |
| UI-14 | Ask tool `predict_next_actions` |
| UI-15 | Ask tool `sip_outlook` |
| UI-16 | Ask tool `who_is_at_risk` |
| UI-17 | Ask tool `next_best_product` |
| UI-21 | Ask tool `explain_prediction` |
| UI-23 | Prediction block (chart or card with probability, band, reasons and an action button) |
| UI-24 | Daily briefing per RM |
| UI-25 | Real-time alerts: band jumps, predicted bounce, maturity due |
| UI-26 | Alerts go into the monitor events and the queue, without duplicates |
| UI-27 | Suggested questions in Ask from open alerts |
| UI-48 | Model registry and model cards page |
| UI-49 | Backtest page ("would have flagged X of Y leavers, N weeks early") |
| UI-50 | Calibration and lift charts |
| UI-51 | Prediction vs outcome browser |

## 8. Measurement, governance and quality
| ID | Task |
|---|---|
| MS-02 | Global control group (never receives NBA-driven contact) |
| MS-03 | Backtests at past dates |
| MS-04 | Outcome capture linking offers, SIP events and redemptions back to predictions |
| GV-22 | Consent and profiling opt-out enforced in the NBA engine (DPDP Act 2023) |
| GV-23 | Explanations on every score and action |
| GV-24 | Fairness checks in model reports |
| GV-25 | Audit of predictions and NBAs |
| GV-26 | Model governance: approval to activate a version, and rollback |
| GV-29 | LLM boundaries: the LLM writes explanations and drafts only; all calls go through the budget |
| NF-01 | NBA list per investor in under 2 seconds; full daily refresh in under 5 minutes |
| NF-02 | Deterministic scores for a given snapshot and model version |
| NF-03 | Every feature works offline |
| NF-04 | Total Gemini spend under the $10 cap |
| NF-05 | Permission tests for every endpoint you own |
| NF-06 | Migrations are append-only and rebuild from a clean clone |

---

## Interfaces Shreyas depends on (ship these first)
- **Tables:** migration 008 (section 1)
- **`nextBestActions(p, { investorId?, limit? }) → NBA[]`**
  - An NBA contains `nbaId, investorId, actionType, productId?, score, propensity, valueInr, uplift, confidence, reasons[], gates[{name, passed, detail}], proposal{decisionType, payload}, modelVersion, expiresAt`.
- **Offers:**
  - `createOffer(p, { nbaId, decisionId?, channel, campaignId?, holdout }) → offerId`
  - `recordOfferOutcome(offerId, status, reason?)`
- **Signals:** `upsertSignal({ investorId, signalType, productId?, amountInr?, dueDate?, evidence, source, expiresAt?, dedupeKey })`
- **Write layer:** the merged write layer, with `documents/write-layer.ts` turned into re-exports (same signatures)
- **CLIENT role:** for the portal login
- **Frontend components:** `<SipOutlook>`, `<PredictionCard>`
- **Endpoints:** `GET /api/predictions?investorId=`, `GET /api/predictions/models`, `GET /api/nba?investorId=`

## What you consume from Shreyas
- **Opportunity signals** in `opportunity_signals`: input to the NBA engine
- **Held-away products, SIPs and cash flows** in `client_products`, `sip_registry`, `sip_instalments` and `cashflow_events`: model features
- **Life events** in `life_events`: model features and NBA triggers
- **`POST /api/decisions/from-nba`:** the pre-sales desk's "Open proposal" button
- **Offer outcomes** recorded by his decision stages: the outcome loop and uplift
