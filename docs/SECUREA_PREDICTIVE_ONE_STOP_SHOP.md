# SECUREA: Predictive One-Stop Shop

**Feature specification for the whole product, from end to end**

This document lists every feature needed to turn SECUREA from a PMS intelligence tool into a **predictive one-stop shop for wealth clients**. It deliberately does not split the work between people. Assignment comes later.

---

## 0. The idea in one paragraph

SECUREA already holds a living **Financial Twin** of every client, account, portfolio, instrument and issuer, and lets staff question it in plain language. The next step:
- Hold **every product the client owns**, in-house and at other firms: mutual funds, PMS, AIF, bonds, FDs, insurance, NPS and more.
- **Predict what each client will do next:** continue or step up an SIP, stop it, redeem, leave, or need a new product.
- **Prepare the right proposal before the client asks.** It is suitability-checked, explained and routed through compliance and client consent.

The firm sells and retains earlier and with more confidence, and can show that it works with backtests and control groups.

> **Guiding rule:** SECUREA predicts the need and prepares the proposal. A person decides and the client consents. SECUREA never sells, trades, moves money or contacts a client on its own.

### Example: the SIP story

Ravi has paid a ₹1,000 SIP for 11 months without a miss, and his salary arrives two days before the debit date.
- SECUREA estimates a **96% chance the 12th instalment clears**, and shows the reasons.
- Because a **bonus credit** has just appeared, it ranks an **SIP step-up to ₹1,500** as Ravi's next best action.
- It checks suitability and affordability and drafts the proposal. The RM sends it, and Ravi accepts with one tap in the client portal.

Meera looks just as healthy on the surface, but her salary date moved and her last instalment nearly bounced. SECUREA flags a **71% stop risk** and proposes moving her SIP date and calling her, before she stops.

---

## 1. What already exists (the base we build on)

| Area | Built today |
|---|---|
| Financial Twin | Investors, accounts, portfolios, holdings, transactions, instruments, issuers, prices, benchmarks, mandates, risk profiles, goals, preferences, relationships |
| Calculations | Valuation, TWR (monthly Modified Dietz), attribution, mandate engine, risk fit, goal progress, rebalance proposal, fixed income and rate shock, look-through exposure, issuer financials |
| Data quality | About 30 detectors and a data-confidence score |
| Ask SECUREA | A Gemini tool-calling agent with an offline planner, a $10 Gemini budget cap, and about 35 tools |
| Documents | Upload of PDF/XLSX, extraction, matching, comparison with the Twin, and proposed Twin updates through approval |
| Create Twin | Draft, then documents, then review, then activation approval |
| Monitor | Periodic client snapshots and events, and market intel |
| Decisions | Rebalance and exception workflow: draft, compliance, CIO, client consent, execution, reconciliation |
| Queue | A per-role "My Queue" inbox |
| Reports | PDF/XLSX reports, CSV export, scheduled reports, client-update drafts |
| Governance | Roles, capabilities, investor and portfolio grants, PII masking, audit and activity logs, maker-checker |

---

## 2. Platform prerequisites (must be solid before the predictive layer)

| ID | Feature | Detail |
|---|---|---|
| PF-01 | One write layer | Merge the document write layer (`app.local_*`) into the Twin write layer (`twin/changes.ts`). There must be one lineage, one change history and one audit table. |
| PF-02 | Race-safe approvals | Approval decisions run inside a transaction with row locks, and applying a change set can never happen twice. |
| PF-03 | Safe ID generation | New account, permission and change-set IDs come from sequences or locks, never "highest ID + 1". Keys are unique. |
| PF-04 | Real authentication | Login issues a signed token, passwords are hashed, there is no default user, and the user ID never travels in a URL. Demo user switching is available only in demo mode. |
| PF-05 | Permission hardening | Every endpoint checks capability and investor scope. The known gaps are `/api/twins/lookup`, `/api/twins/options`, `/api/clients/:id/events` and `/api/clients/:id/refresh`. |
| PF-06 | Conversation persistence | Saved chats, search, auto-titles, restoring a thread with its blocks, and feedback. |
| PF-07 | Capabilities | Every capability the workflows need exists in the role model and is documented. |
| PF-08 | LLM cost control | Every Gemini call goes through the budget guard. Google Search grounding fees are counted. Background Gemini jobs are off by default. |
| PF-09 | Reproducible dataset | A fresh clone can fetch the data, load it and pass the tests. |
| PF-10 | Input validation | Query and body parameters are validated, so bad input returns 400, never 500. |

---

## 3. The product shelf

Every product becomes a first-class part of the Twin, with its own data, events, predictions and proposal type.

| ID | Product | Twin data | Key events | Typical next-best actions |
|---|---|---|---|---|
| PR-01 | Mutual fund SIP | Scheme, amount, frequency, debit day, mandate, instalment history | Instalment paid, bounced or skipped; mandate expiry; tenure end | Step-up, date change, renewal, pause instead of stop |
| PR-02 | Mutual fund lump sum | Folios, units, NAV, cost | Idle cash, dividend, redemption | Lump-sum investment, STP |
| PR-03 | STP / SWP | Source and target scheme, amount, schedule | Large inflow, retirement | Start an STP for a large inflow, start an SWP for income needs |
| PR-04 | PMS (existing) | Strategy, mandate, holdings, NAV | Top-up, redemption, breach | Top-up, upgrade from mutual funds, retention |
| PR-05 | AIF (Category II/III) | Commitment, capital calls, distributions | Eligibility reached, distribution | Introduction for eligible clients |
| PR-06 | Bonds / NCDs | Issue, coupon, maturity, rating | Coupon, maturity, downgrade | Reinvestment ladder |
| PR-07 | Government securities / SGB | Holding, maturity, interest | Maturity, interest date | Reinvestment |
| PR-08 | Fixed deposits | Bank, principal, rate, maturity | Maturity | Bond or debt-fund ladder, sweep |
| PR-09 | Term insurance | Sum assured, premium, nominee, renewal | Renewal due, new dependant | Protection review |
| PR-10 | Health insurance | Cover, family members, renewal | Renewal, new dependant | Top-up cover |
| PR-11 | NPS (Tier I/II) | Contributions, allocation | Tax season, retirement horizon | Contribution for tax deduction |
| PR-12 | Loan against securities | Pledged holdings, limit, utilisation | Liquidity need, redemption intent | A loan instead of a redemption |
| PR-13 | Tax services | Realised and unrealised gains, tax-saving instruments | Financial-year end | Loss harvesting, gains harvesting |
| PR-14 | ETFs | Holdings | Concentration, cost sensitivity | Low-cost diversification |
| PR-15 | International (LRS) | Remittances, foreign holdings | Home-market concentration | Global diversification |
| PR-16 | Estate / will / nomination | Nominee status, will on file, family structure | Missing nominee, life event | Nomination update, estate review |

**Product catalog (PR-00).** For each product it records:
- product ID, name and category
- risk class (1–5), minimum ticket, lock-in and fees
- **distribution licence:** SEBI PMS, AMFI ARN, IRDAI, PFRDA or SEBI IA. Products without a licence are shown as partner-distributed.
- machine-readable suitability rules: allowed risk profiles, minimum net worth, age band, liquidity needs
- active flag

---

## 4. Data foundation (the extended Twin)

### 4.1 New data stores

| ID | Store | Columns |
|---|---|---|
| DF-01 | `product_catalog` | product_id, name, category, risk_class, min_ticket_inr, lock_in_days, fee_note, licence, suitability (JSON), active |
| DF-02 | `client_products` | id, investor_id, product_id, provider, folio_or_policy_no, held_away, units, value_inr, start_date, maturity_date, sum_assured_inr, nominee_status, status, source_type, source_ref, as_of |
| DF-03 | `sip_registry` | sip_id, investor_id, product_id, scheme_name, amount_inr, frequency, debit_day, start_date, end_date, mandate_status, step_up_pct, status |
| DF-04 | `sip_instalments` | sip_id, due_date, paid_date, amount_inr, status (PAID, BOUNCED, SKIPPED, PENDING), bounce_reason |
| DF-05 | `cashflow_events` | id, investor_id, event_date, kind (SALARY, BONUS, LARGE_CREDIT, LARGE_DEBIT, EMI, DIVIDEND, MATURITY_PROCEEDS), amount_inr, counterparty, source_type, source_ref |
| DF-06 | `life_events` | id, investor_id, event_type (MARRIAGE, CHILD, JOB_CHANGE, RETIREMENT, PROPERTY, EDUCATION, BEREAVEMENT), event_date, confidence, evidence, source, confirmed_by |
| DF-07 | `interactions` | Calls, meetings, emails, logins, complaints and service requests, with direction, channel, sentiment and the topics detected. Extends the existing CRM interactions. |
| DF-08 | `opportunity_signals` | id, investor_id, signal_type, product_id, amount_inr, due_date, evidence, source, detected_at, expires_at, dedupe_key |
| DF-09 | `offers` | offer_id, investor_id, product_id, action_type, nba_id, decision_id, campaign_id, channel, holdout, status (DRAFTED, SENT, ACCEPTED, DECLINED, IGNORED, EXPIRED), created_at |
| DF-10 | `offer_outcomes` | offer_id, status, at, reason |
| DF-11 | `contact_policy` | investor_id, consent_marketing, consent_profiling, channels, quiet_hours, max_offers_per_month, do_not_contact_until |
| DF-12 | `model_registry` | model_id, version, target, method, features, trained_window, metrics (AUC, Brier, precision@k, calibration), status, created_at |
| DF-13 | `predictions` | investor_id, model_id, version, as_of, horizon_days, probability, band, drivers, expires_at |
| DF-14 | `prediction_outcomes` | prediction_id, observed, observed_at (feeds accuracy tracking) |
| DF-15 | `feature_snapshots` | investor_id, as_of, features (built from monitor snapshots, point in time) |
| DF-16 | `campaigns` | campaign_id, name, segment_definition, holdout_pct, status, owner, approved_by, created_at |

### 4.2 Ingestion of holdings at other firms and cash flows

| ID | Feature | Detail |
|---|---|---|
| DI-21 | CAS extraction v2 | Mutual fund folios (scheme, ISIN, units, NAV, value), SIP registrations and instalment history, and bonds/NCDs/SGB held elsewhere. These become client products and SIP records through a change set plus approval. |
| DI-22 | Bank statement extraction | A new document type. Deterministic rules classify salary (same payer, similar day of month, three or more times), bonus (more than 1.5× the median salary from the same payer), EMIs, large credits and debits, FD maturity proceeds and dividends. |
| DI-23 | Insurance policy extraction | Insurer, policy type, sum assured, premium, renewal date, nominee, insured members. |
| DI-24 | FD receipt extraction | Bank, principal, rate, start and maturity, payout mode. |
| DI-25 | Whole-wallet reconciliation | Remove duplicates between in-house and held-away records. Flag conflicts with the Twin. |
| DI-26 | Freshness tracking | Every held-away value shows its source document and as-of date. Values go stale after a configured age. |

### 4.3 Synthetic data and answer keys

| ID | Feature | Detail |
|---|---|---|
| SD-01 | Behaviour generator | Deterministic, seeded. Generates SIP histories, cash flows, interactions and outcomes over 24 months for every investor. |
| SD-02 | Planted stories | At least 40 healthy SIPs with 11 or more clean months; 6 SIPs that bounce twice and then stop; 3 clients who redeem after 4 months of underperformance plus negative notes; 2 bonus-driven top-ups; 2 FD maturities within 30 days; 1 new child; 1 term cover below 10× income; 1 missing nominee; 1 salary date moving from the 1st to the 7th; 1 transfer-out request. |
| SD-03 | Document generator v2 | CAS with SIPs, bank statements, insurance policies and FD receipts, consistent with SD-01. |
| SD-04 | Answer keys | `expected_predictions.csv`, `expected_signals.csv` and `expected_document_extractions_v2.csv`. |
| SD-05 | Integrity checks | No changes to rows that existing answer keys depend on. Foreign keys and date checks run through the verify script. |

---

## 5. Opportunity signals (deterministic, rule-based)

Each signal carries an amount, a due date, its evidence and an expiry. Signals are removed as duplicates and recomputed on a schedule.

| ID | Signal | Rule |
|---|---|---|
| SG-01 | MATURITY | A bond, NCD, FD or SGB matures within 45 days |
| SG-02 | REINVESTMENT | Maturity or dividend proceeds land in cash |
| SG-03 | IDLE_CASH | Cash above ₹5L or above 10% of NAV for 30 days or more |
| SG-04 | TAX_LOSS_HARVEST | Harvestable unrealised losses, in season (January–March) |
| SG-05 | LTCG_HARVEST | Unused long-term-gains exemption headroom (the threshold is in config) |
| SG-06 | TAX_SAVING_HEADROOM | Unused 80C or 80CCD(1B) headroom (limits in config) |
| SG-07 | PROTECTION_GAP | Term cover below 10× annual income, or no health cover |
| SG-08 | NOMINATION_GAP | Missing nominee on any product, or on accounts above ₹1 Cr |
| SG-09 | PMS_ELIGIBLE | Mutual fund plus liquid assets at or above ₹50L (the SEBI PMS minimum) and no PMS |
| SG-10 | AIF_ELIGIBLE | Above the configured eligibility threshold |
| SG-11 | LIFE_EVENT | Detected from CRM notes, documents, relationships, salary-payer change or a large debit. Carries a confidence and needs RM confirmation. |
| SG-12 | SIP_TENURE_END | An SIP ends within 60 days |
| SG-13 | MANDATE_EXPIRY | An SIP auto-debit mandate expires soon |
| SG-14 | RISK_PROFILE_DUE | Risk profile or KYC expires within 60 days (gates every proposal) |
| SG-15 | CONCENTRATION | A single stock or sector above the comfort threshold, so diversification is due |

---

## 6. Prediction models

### 6.1 SIP and recurring behaviour

| ID | Model | Method | Output |
|---|---|---|---|
| ML-01 | Next-instalment continuation | Discrete-time hazard model. Features: streak length, past bounces, how many days the salary arrives before the debit, balance pattern, market drawdown, interactions. | Probability the next instalment clears, with reasons. "11/11 clean, salary 2 days before debit gives 96%." |
| ML-02 | SIP stop / pause risk (90 days) | Survival model: Kaplan–Meier baseline plus covariates | Risk band, expected instalment of drop-off |
| ML-03 | Bounce prediction | Logistic regression | Probability of a bounce on the next due date, plus a recommended debit date |
| ML-04 | Step-up propensity | Logistic regression on streak, income growth, bonus, goal gap | Probability, and a suggested step-up amount within affordability |
| ML-05 | SIP renewal | Logistic regression or rules near tenure end | Probability of renewing |

### 6.2 Attrition and retention

| ID | Model | Signals |
|---|---|---|
| ML-06 | Redemption / attrition risk (90 days) | Underperformance vs benchmark, drawdown, months below benchmark, complaint keywords, falling contact, overdue follow-ups, redemption history |
| ML-07 | Money at risk | Attrition probability × AUM, used to rank the save desk |
| ML-08 | Transfer-out risk | Clients requesting statements or CAS documents of their holdings, nominee or bank changes, login gaps, competitor mentions in notes |
| ML-09 | Complaint risk | Note sentiment, service-level breaches, unresolved requests |
| ML-10 | Relationship health score | A composite 0–100 shown on every client, with its trend |

### 6.3 Pre-sales and growth

| ID | Model | Signals |
|---|---|---|
| ML-11 | Product propensity, one model per catalog category | Holdings, life stage, cash events, goals, risk profile, similar-client behaviour (collaborative filtering) |
| ML-12 | Lump-sum propensity | Idle cash, bonus, maturity proceeds |
| ML-13 | PMS upgrade propensity | Mutual fund wallet size, sophistication signals, eligibility |
| ML-14 | Goal-gap closure | Required vs expected return, giving the additional SIP needed |
| ML-15 | Lifetime value | Expected revenue × retention probability over 3 years |

### 6.4 Contact and timing

| ID | Model | Purpose |
|---|---|---|
| ML-16 | Uplift model (two-model or T-learner) | Contact only those the contact actually changes: persuadable clients, not those who would act anyway, and never those a contact would push away |
| ML-17 | Channel and time propensity | Best channel and time window from response history |
| ML-18 | Contact fatigue | Penalise frequent offers; respect `max_offers_per_month` |

### 6.5 Model engineering (applies to every model)

| ID | Feature | Detail |
|---|---|---|
| ME-01 | Point-in-time feature store | Features are built from snapshots at each month-end, never using data after that date |
| ME-02 | Time-based training split | Train on the earliest 70% of months, test on the latest 30% |
| ME-03 | Calibration | Platt or isotonic scaling, so "70%" means 70% |
| ME-04 | Metrics | AUC, Brier score, precision@k, lift chart and calibration curve, stored per version |
| ME-05 | Model registry | Versioned. Status DRAFT, ACTIVE or RETIRED. Every prediction records its model version. |
| ME-06 | Explainability | Top 3 reasons per score in plain language, with the actual values |
| ME-07 | Rules fallback | If there are too few positive cases to train, use a transparent points score and mark the method as rules |
| ME-08 | Drift monitoring | Track how feature distributions and score distributions shift. Alert when they cross a threshold. |
| ME-09 | Outcome loop | Record outcomes after the horizon, show accuracy over time, retrain on schedule |
| ME-10 | Fairness | No protected attributes (gender, religion, caste, location, age as a feature). Compare outcomes across groups in reports. |
| ME-11 | Model card | Purpose, data, metrics, limits and owner, visible in the Workbench |

---

## 7. Next-best-action (NBA) engine

| ID | Feature | Detail |
|---|---|---|
| NB-01 | Candidate generation | From signals (section 5), predictions (section 6) and the product catalog |
| NB-02 | Scoring | `propensity × value × uplift × confidence − fatigue penalty` |
| NB-03 | Suitability gate (hard) | Product risk class within the client's current risk profile. An expired profile turns the action into a profile-refresh action first. |
| NB-04 | KYC gate | KYC must be valid |
| NB-05 | Mandate and restriction gate | PMS mandate limits, client exclusions and concentration limits (existing mandate engine) |
| NB-06 | Affordability gate | Step-ups and new SIPs fit within observed surplus cash flow |
| NB-07 | Eligibility gate | Minimum ticket, PMS and AIF thresholds, age bands |
| NB-08 | Licence gate | The product must be distributable through a valid licence or partner |
| NB-09 | Consent and contact gate | Profiling and marketing consent, quiet hours, do-not-contact |
| NB-10 | Conflict check | Don't propose a new product to a client in an open complaint or save-desk flow, except retention actions |
| NB-11 | Output | Action type, product, score, propensity, value, uplift, confidence, reasons, gate results, a prepared proposal payload, model version, expiry |
| NB-12 | Action types | SIP_STEP_UP, SIP_DATE_CHANGE, SIP_RENEWAL, RETENTION_CALL, PRODUCT_PROPOSAL, REINVESTMENT, TAX_ACTION, PROTECTION_REVIEW, NOMINATION_UPDATE, KYC_OR_RISK_REFRESH, LAS_INSTEAD_OF_REDEMPTION |
| NB-13 | Daily refresh | Recomputed daily and after relevant events; expired actions are dropped |
| NB-14 | Explain endpoint | Why this action, why now, why not the alternatives |

---

## 8. Proposal and execution workflows (decisions pipeline)

| ID | Feature | Detail |
|---|---|---|
| WF-01 | New decision types | PRODUCT_PROPOSAL, SIP_STEP_UP, SIP_DATE_CHANGE, SIP_RENEWAL, REINVESTMENT, TAX_ACTION, PROTECTION_REVIEW, NOMINATION_UPDATE, RETENTION_CALL, LAS_PROPOSAL |
| WF-02 | Stage rules per type | RETENTION_CALL is an RM task only. Insurance, AIF and LAS proposals need compliance. Above the CIO threshold, the CIO approves. All client-facing proposals need client consent. |
| WF-03 | Create from NBA | One click turns an NBA into a draft decision and records an offer |
| WF-04 | Suitability report | Generated as a PDF for every proposal. It contains the risk profile and its date, the product risk class, gate results, reasons, model version and confidence, and the statement "a proposal for the client's decision". |
| WF-05 | Offer tracking | Stage changes update the offer: SENT, ACCEPTED, DECLINED or EXPIRED |
| WF-06 | Client consent capture | Timestamp, channel, the exact offer shown, and the client's identity check. Written to the audit trail. |
| WF-07 | Execution hand-off | After consent, an execution task goes to operations or the partner platform. Simulated in the demo. |
| WF-08 | Verification | After execution, the Twin reflects the new product or SIP amount through reconciliation |
| WF-09 | Save-desk playbook | For at-risk clients: a scripted review call, a performance explanation pack, alternatives (STP or LAS instead of redemption), and logged outcomes |
| WF-10 | Win-back flow | For clients who left: an exit reason captured, a follow-up after a cooling period, consent permitting |

---

## 9. Screens and channels

### 9.1 Pre-sales desk (RM)

| ID | Feature |
|---|---|
| UI-01 | Today's opportunities, ranked by NBA score, with value and confidence |
| UI-02 | Clients at risk, ranked by money at risk, with the main reason |
| UI-03 | Money moving: maturities, idle cash and dividends in the next 30–45 days |
| UI-04 | One-click "Open proposal": the draft decision is prepared |
| UI-05 | Snooze, dismiss with a reason, or mark contacted. These outcomes feed the models. |
| UI-06 | Filters by product, action type, value and band |

### 9.2 Client 360

| ID | Feature |
|---|---|
| UI-07 | Relationship health score and its trend |
| UI-08 | "Likely next" card: the top 3 predictions, each with probability, reasons and an action |
| UI-09 | Whole wallet: every product, in-house and held-away, by category, with source and as-of date |
| UI-10 | SIP tab: instalment calendar with bounces, streaks, the continuation probability for the next debit, and step-up suggestions |
| UI-11 | Product gaps: catalog categories the client doesn't hold but is eligible and suitable for |
| UI-12 | Offers timeline: every offer and its outcome |
| UI-13 | Life events, with confirm or dismiss |

### 9.3 Ask SECUREA (conversation)

| ID | Tool / capability | Example question |
|---|---|---|
| UI-14 | `predict_next_actions` | "What will Ravi do next?" |
| UI-15 | `sip_outlook` | "Which SIPs are likely to bounce next week?" |
| UI-16 | `who_is_at_risk` | "Who is likely to leave this quarter, and why?" |
| UI-17 | `next_best_product` | "What should I offer Meera?" |
| UI-18 | `maturities_coming` | "Which clients have FDs or bonds maturing this month?" |
| UI-19 | `get_client_products` | "Show Arjun's whole wallet." |
| UI-20 | `get_opportunities` | "Show tax-loss harvesting opportunities." |
| UI-21 | `explain_prediction` | "Why is Meera flagged as at risk?" |
| UI-22 | `draft_proposal` | "Draft a step-up proposal for Ravi." This creates a draft decision only. |
| UI-23 | Prediction block | A chart or card with probability, band, reasons and an action button |

### 9.4 Proactive intelligence

| ID | Feature |
|---|---|
| UI-24 | Daily briefing per RM: new high-risk clients, top opportunities, money moving, overdue follow-ups |
| UI-25 | Real-time alerts: a band jump to High, a bounce predicted for tomorrow, maturity in 7 days |
| UI-26 | Alerts flow into the monitor events and the queue, without duplicates |
| UI-27 | Suggested questions in Ask, built from open alerts |

### 9.5 Campaigns

| ID | Feature |
|---|---|
| UI-28 | Segment builder: filters on predictions, NBAs, signals, products, RM and value |
| UI-29 | Automatic holdout: a deterministic 10% control group that is never contacted |
| UI-30 | Personalised draft messages, within the LLM budget, with an offline template fallback |
| UI-31 | Bulk compliance approval |
| UI-32 | Simulated send that respects consent, quiet hours and the contact cap |
| UI-33 | Results: conversion for contacted vs holdout, uplift with a confidence interval, revenue and AUM impact |

### 9.6 Leadership dashboard

| ID | Feature |
|---|---|
| UI-34 | AUM at risk, AUM retained and AUM won |
| UI-35 | Funnel: signals, then NBAs, then offers, then accepted |
| UI-36 | Conversion by product, RM and action type |
| UI-37 | Campaign uplift vs holdout |
| UI-38 | Model accuracy and calibration over time; drift alerts |
| UI-39 | Data confidence and freshness of held-away data |
| UI-40 | Export to CSV or XLSX |

### 9.7 Client portal (the one-stop shop for the client)

| ID | Feature |
|---|---|
| UI-41 | Client login (CLIENT role); the client sees only their own data |
| UI-42 | Whole wallet across all products |
| UI-43 | Goals and progress |
| UI-44 | SIPs with the upcoming debit calendar |
| UI-45 | Documents: upload a CAS, bank statement, policy or FD receipt |
| UI-46 | "Proposals for you": pending proposals with the suitability summary; one-tap accept or decline, recording consent |
| UI-47 | Preferences and consent: channels, quiet hours, profiling opt-out |

### 9.8 Model and backtest workspace

| ID | Feature |
|---|---|
| UI-48 | Model cards and registry: versions, metrics, status |
| UI-49 | Backtest page: "If SECUREA had run 6 months ago it would have flagged X of Y leavers, N weeks early." |
| UI-50 | Calibration and lift charts per model |
| UI-51 | Prediction vs outcome browser |

---

## 10. Measurement and proof

| ID | Feature | Detail |
|---|---|---|
| MS-01 | Holdout per campaign | Causal uplift, not correlation |
| MS-02 | Global control group | A small permanent group that receives no NBA-driven contact, to measure overall program impact |
| MS-03 | Backtests | Run the models at past dates and compare against what happened |
| MS-04 | Outcome capture | Offers, decisions, SIP events and redemptions are linked back to predictions |
| MS-05 | KPI definitions | SIP continuation rate, step-up conversion, attrition rate, AUM retained, cross-sell ratio (products per client), wallet share, revenue per client, RM productivity |
| MS-06 | Evaluation harness | Golden questions for prediction, signal, wallet and proposal intents, scored like the existing 93 |

---

## 11. Governance and compliance

| ID | Feature | Detail |
|---|---|---|
| GV-19 | No automatic selling | Every proposal is reviewed by a human, approved where required, and consented to by the client |
| GV-20 | Suitability on file | A suitability report for every proposal, kept with the decision |
| GV-21 | Licence awareness | Products are offered only through valid licences or partners, shown on each proposal |
| GV-22 | Consent (DPDP Act 2023) | Recorded consent and purpose for profiling and marketing. Opting out removes the client from prediction-driven outreach. |
| GV-23 | Explainability | Every score and action shows its reasons; model cards are available |
| GV-24 | Fairness | No protected attributes in features; group outcome comparisons in model reports |
| GV-25 | Audit | Every prediction, NBA, offer, consent and outcome is audited |
| GV-26 | Model governance | A versioned registry, an approval to activate a model version, rollback |
| GV-27 | Contact limits | Frequency caps, quiet hours, do-not-contact |
| GV-28 | Data retention | Retention periods for behavioural data and documents, and deletion on request |
| GV-29 | LLM boundaries | The LLM writes explanations and drafts only, never scores or numbers. All calls stay within the budget cap. |
| GV-30 | Prompt-injection safety | Text from documents, notes and messages is data, never instructions; suspicious content is flagged |

---

## 12. Non-functional requirements

| ID | Requirement |
|---|---|
| NF-01 | Each investor's NBA list computes in under 2 seconds; a full daily refresh for all investors takes under 5 minutes on demo data |
| NF-02 | All scores are deterministic for a given data snapshot and model version |
| NF-03 | Every feature works offline (no Gemini key) with template explanations |
| NF-04 | Total Gemini spend stays under the configured cap (default $10); background LLM jobs are off by default |
| NF-05 | Every endpoint has permission checks and input validation, with a test for each |
| NF-06 | Migrations are versioned and append-only; the system rebuilds from a fresh clone |

---

## 13. End-to-end demo script (8 minutes)

1. **The RM logs in.** The pre-sales desk shows ₹4.2 Cr at risk, ₹1.8 Cr maturing in 30 days, and 12 opportunities.
2. **Ravi:**
   - Whole wallet across MF, PMS, FD and term insurance.
   - SIP 11/11, with a 96% chance the next instalment clears.
   - A bonus credit was detected, so the NBA is a step-up to ₹1,500. It passed the suitability and affordability gates.
   - "Open proposal" creates a draft decision with a suitability PDF.
   - Compliance approves. Ravi accepts in the portal, and the offer becomes ACCEPTED.
3. **Meera:**
   - The SIP looks healthy, but there's a 71% stop risk: her salary date moved, an instalment nearly bounced, and her portfolio has underperformed for 4 months.
   - The NBA is a date change plus a retention call, with a performance explanation pack.
4. **Arjun:** an FD of ₹40L matures in 18 days. A reinvestment ladder proposal is prepared within his risk profile.
5. **A family with a new child** (life event detected): protection gap flagged, protection review proposed.
6. **Ask SECUREA:** "Who is likely to leave this quarter, and why?" The answer is a ranked list with reasons and a chart.
7. **Campaign "SIP step-up Q4":** contacted vs holdout conversion, uplift of +14% with a confidence interval.
8. **Leadership dashboard and backtest:** the funnel, AUM retained, and "8 of 10 leavers flagged 4 weeks early".

---

## 14. Feature count

| Area | Count |
|---|---|
| Platform prerequisites (PF) | 10 |
| Products (PR, incl. catalog) | 17 |
| Data foundation (DF, DI, SD) | 27 |
| Opportunity signals (SG) | 15 |
| Prediction models (ML) | 18 |
| Model engineering (ME) | 11 |
| NBA engine (NB) | 14 |
| Workflows (WF) | 10 |
| Screens and channels (UI) | 51 |
| Measurement (MS) | 6 |
| Governance (GV) | 12 |
| Non-functional (NF) | 6 |
| **Total** | **197** |
