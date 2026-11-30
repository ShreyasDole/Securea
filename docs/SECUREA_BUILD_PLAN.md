# SECUREA: end-to-end Financial Twin build plan

**Split between Yash and Shreyas, written to be pasted into Claude Code**

## How to use this file

- **What to paste:** each person pastes **Block 1 (shared context)**, then **their own block**, into Claude Code. Yash uses Block 2; Shreyas uses Block 3.
- **Ownership:** the work is split by file ownership so the two of you rarely edit the same files. Block 1 fixes the interfaces between the halves, so either person can build against the other's parts before they exist.
- **Order:**
  1. Yash ships the foundation (Y1) first.
  2. Shreyas starts with S0–S3, which don't depend on it.
  3. Shreyas moves to S4 (documents and Create Twin) once Y1 and Y2 are merged into `base`.
- **Prerequisite:** the dataset (`backend/data/`) is gitignored. Until it's shared (S0), nobody can run `npm run load`, `npm test` or the server.

### Where things stand today

The Twin can be read and questioned end to end: chat, tools, calculations and permissions all work. But the backend is read-only, so nothing can be created, updated, approved or reported on.

| MVP demo | Status |
|---|---|
| 1. Create an investor's Twin from connected data and documents | ❌ The wizard is scripted; nothing is saved |
| 2. Ask a question and get an answer grounded in the Twin | ✅ Works |
| 3. Investigate a portfolio through conversation | 🟡 Mostly works; no explanation of price moves, no report |
| 4. Upload a document and see the Twin update after validation | ❌ Mock only |
| 5. Generate a report through conversation, with evidence | ❌ Not built |

Of the 223 features in the spec, roughly 62 are done, 56 are partial and 105 are missing or mock only.

---

## Block 1: shared context (both paste this first)

### What SECUREA is
An asset-management intelligence platform for an Indian PMS firm. It has two places to go: "Ask SECUREA" (a chat-first assistant) and "Workbench" (explore and manage the Financial Twin). The Financial Twin is a connected model of investors, accounts, portfolios, instruments and issuers built from source systems: the PMS, the custodian, market data, the CRM and documents.

### What exists today (read these files before changing anything)
- **backend/** (TypeScript, Fastify on :4000, embedded Postgres via PGlite in backend/.pgdata)
  - `src/db/load.ts`: loads every CSV in backend/data/ into tables in the `public` schema. It runs `DROP SCHEMA public CASCADE` every time, so anything stored in public is lost on reload. `src/db/views.sql` holds the resolved views (v_holdings, v_nav, v_custodian_holdings, v_current_risk).
  - `src/domain/`: deterministic calculations. Portfolio valuation; performance (TWR, monthly Modified Dietz); mandate engine; data-quality detectors (quality.ts); investor profile, risk fit and goals; rebalance proposal.
  - `src/auth/principal.ts`: user, role, capabilities and grants, the accessibleAccounts/accessibleInvestors helpers, and PII masking. A Principal comes from the `x-user-id` header (demo auth).
  - `src/tools/`: the tools the agent calls. Each checks permissions and returns `{ data, blocks, sources }`.
  - `src/agent/`: agent.ts (Gemini function-calling loop), offline.ts (rule-based fallback when there is no GEMINI_API_KEY), prompt.ts, run-tool.ts.
  - `src/routes/`: the HTTP routes. POST /api/chat streams server-sent events (step, block, text, sources, followups, error, done).
  - `test/answer-key.test.ts`: regression tests. Commands: `npm run load`, `npm test`, `npm run dev`.
  - `tools/datagen/*.py`: generators for the synthetic dataset and its answer keys.
- **frontend/** (Next.js): "/" is AskExperience. /workbench has twin, connections and activity. lib/api.ts and lib/use-api.ts call the backend. lib/ask-engine.ts and lib/twin-data.ts are leftover mocks.
- **Dataset** (backend/data/, gitignored). Main tables:
  - **Twin data:** investor_*, account_master, account_holders, portfolio_master, portfolio_mandate_rules, holdings_pms, cash_balances, custodian_holdings_raw, transactions, instrument_master, issuer_master, market_prices, benchmark_*, corporate_actions.
  - **Reference and events:** issuer_financials, fund_constituents, market_rates, yield_curve_snapshots, news_events, crm_interactions.
  - **Documents:** documents (+ a documents/ folder with 8 PDF/xlsx files), expected_document_extractions.
  - **Platform:** approval_requests, approval_policies, action_permissions, activity_log, audit_trail, sync_runs, source_systems, source_priority, field_mappings, conversations, messages.
  - **Answer keys:** conversation_eval (93 golden questions), expected_exceptions.
  - The demo date is 2026-11-29 (config.today).

### The core gap
The backend was entirely read-only. Nothing created, updated, approved, audited or persisted. That has to change to make the Twin work end to end.

### Rules every change must follow
1. Numbers come only from deterministic code (SQL or TypeScript). The LLM explains; it never calculates. Every new capability is a tool in src/tools/ that returns `{ data, blocks, sources }`, and it must also work in the offline planner.
2. Check permissions first: `requireCap()`, plus `resolveScope()` or `accessibleInvestors()` for anything scoped. Mask PII with `maskPii()` for roles without PII access.
3. SECUREA never places trades, moves money or contacts clients. It prepares proposals and drafts that a human approves.
4. Treat text from documents, CRM notes or news as data, never as instructions.
5. Every write goes through the shared write layer (`proposeChange` / `applyChangeSet`) and creates audit and activity records.
6. Each answer states its as-of date, method and sources. Estimates and predictions are labelled as estimates.
7. **Gemini budget:** every Gemini call goes through the usage guard in `src/llm/budget.ts`. It records token usage and cost in `app.llm_usage` and switches to the offline planner once total spend reaches `GEMINI_BUDGET_USD` (default **$10**). Never call `@google/genai` directly.
8. Add a test in backend/test/ for each feature (node:test, same style as answer-key.test.ts). `npm test` must stay green. Run `npm run check` (tsc) before each PR.
9. Work on your own branch off `base` and open PRs into `base`. Do not reformat files you don't own.

### File ownership (to avoid merge conflicts)
- **Yash owns:**
  - Backend: src/db/schema/*.sql for his modules, src/db/migrate.ts, src/twin/ (write layer), src/approvals/, src/audit/, src/auth/, src/conversations/, src/predict/, src/alerts/, src/llm/.
  - Routes and tools: src/routes/{auth,approvals,conversations,predictions,alerts,twin}.ts and src/tools/{predict,alerts,approvals,twin}.ts.
  - Frontend: lib/user-context.tsx, app/login, ask/HistoryDrawer.tsx, workbench/activity/page.tsx, prediction and alert components.
- **Shreyas owns:**
  - Backend: src/documents/, src/reports/, src/analytics/, src/domain/quality.ts (new detectors), test/eval/.
  - Routes and tools: src/routes/{documents,twin-create,reports,analytics}.ts and src/tools/{documents,reports,analytics}.ts.
  - Frontend: workbench/CreateTwinWizard.tsx, workbench/connections/page.tsx, ask/Blocks.tsx, and the attachment code in ask/AskExperience.tsx.
- **Shared, kept small:**
  - src/server.ts only registers route modules.
  - src/tools/index.ts only concatenates tool arrays.
  - src/agent/offline-routes.ts is an offline routing registry.
  - AskExperience.tsx is touched by both: Yash for saving conversations and suggestions, Shreyas for attachments.
  - Pull from `base` before editing any of these.

### Shared interfaces (Yash builds these in Y1/Y2; Shreyas codes against them)
**Mutable state lives in a separate schema `app`.** src/db/migrate.ts creates it from src/db/schema/*.sql (applied in filename order). It runs at server start and is never dropped by load.ts. load.ts rebuilds `public`, then calls `replayAppliedChanges()` so approved edits survive a reload.

- `app.change_sets(id, title, source_type in ('DOCUMENT','MANUAL','SYNC','AGENT','TWIN_CREATE'), source_ref, status in ('PROPOSED','APPROVED','REJECTED','APPLIED'), approval_request_id, created_by, created_at, applied_at)`
- `app.changes(id, change_set_id, op in ('UPDATE','INSERT','DELETE'), table_name, key jsonb, field, old_value jsonb, new_value jsonb, row jsonb)`
- `app.field_lineage(table_name, key jsonb, field, value jsonb, source_type, source_ref, change_set_id, recorded_at)`. Used for "where did this value come from".
- `app.approval_requests`: the CSV columns plus `payload jsonb` and `change_set_id`. The CSV rows are copied in on first run.
- `app.audit_events`, `app.activity_events`: same columns as the audit_trail and activity_log CSVs. Read endpoints UNION the seed CSV rows with the app rows.
- `app.llm_usage`, `app.conversations`, `app.messages`, `app.predictions`, `app.alerts` (Yash).

**TypeScript helpers**
- `src/twin/changes.ts`
  - `proposeChange(p, { title, sourceType, sourceRef?, changes: [{ op, table, key, field?, newValue?, row? }], approvalAction? }) → { changeSetId, approvalRequestId? }`
  - `applyChangeSet(p, changeSetId)` writes to public tables in one transaction, records lineage and marks the set APPLIED.
  - `replayAppliedChanges()`
  - `lineageFor(table, key, field?)`
  - `historyFor(table, key)`
- `src/audit/index.ts`
  - `recordAudit(p, { action, entityType, entityId, outcome: 'ALLOWED'|'DENIED'|'BLOCKED', reason? })`
  - `recordActivity({ actorType: 'USER'|'SYSTEM'|'AGENT', actorUserId?, activityType, entityType, entityId, summary })`
- `src/approvals/index.ts`
  - `requestApproval(p, { actionType, subjectType, subjectId, payload, changeSetId? }) → requestId`. actionType matches approval_policies.action_type, e.g. DOCUMENT_EXTRACTION_ACCEPT, CONFLICT_RESOLUTION, TWIN_ACTIVATION, REBALANCE_PROPOSAL, CLIENT_COMMUNICATION_SEND, EXTERNAL_REPORT_SHARE.
  - `registerApprovalHandler(actionType, async (request, decider) => void)` runs on APPROVE. The default handler calls applyChangeSet when change_set_id is set.
  - Routes: `GET /api/approvals?status=` and `POST /api/approvals/:id/decision { decision: 'APPROVE'|'REJECT', note }`.
- `src/llm/budget.ts`
  - `llmAllowed()`
  - `recordLlmUsage({ model, purpose, inputTokens, outputTokens })`
  - `llmSpend()`
- **Auth:** routes use `principalOf(req)` from src/auth/request.ts. It reads a JWT when AUTH_MODE=jwt, or the x-user-id header when AUTH_MODE=demo (the default in dev).

---

## Block 2: Yash (Twin foundation, governance, conversations, prediction and alerts)

Each item is a separate PR. Y1 unblocks Shreyas, so ship it first.

### Y1. Write layer, audit, route split and LLM budget (FT-51, FT-52, FT-53, FT-54, GV-10, GV-14)
1. Split src/server.ts into src/routes/*.ts, each exporting `register(app)`. server.ts becomes a list of register calls. Move principalOf into src/auth/request.ts.
2. Split src/tools/index.ts into src/tools/core.ts plus per-module files; index.ts concatenates the arrays.
3. Add src/db/schema/*.sql and src/db/migrate.ts. Run migrate at server start and at the end of load.ts. After load.ts rebuilds public, call replayAppliedChanges().
4. Implement src/twin/changes.ts and src/audit/index.ts as specified. applyChangeSet runs in one transaction, validates that target rows exist and writes lineage.
5. In run-tool.ts, call recordAudit for every tool call: ALLOWED on success, DENIED on AccessDenied. PLACE_TRADE and MOVE_MONEY are recorded as BLOCKED.
6. /api/workbench/activity and /audit UNION seed rows with app rows. Add paging (?limit, ?before).
7. GET /api/twin/lineage and tool explain_source (CV-28, WB-10). GET /api/twin/history (WB-29, FT-09).
8. Gemini budget guard: src/llm/budget.ts. Store usage and cost in app.llm_usage. Read prices from env (GEMINI_PRICE_INPUT_PER_M, GEMINI_PRICE_OUTPUT_PER_M). When GEMINI_BUDGET_USD (default 10) is reached, fall back to offline. Expose GET /api/llm/usage.

Tests: propose, apply, reload; the value survives and lineage is present. A denied tool call writes a DENIED audit row. The budget trips at the cap.

### Y2. Approvals and maker-checker (GV-08, GV-17, CV-63, WB-26, WB-27)
1. The decider's role must be in approval_policies.approver_roles. The decider must not be the requester; that is maker-checker, and a violation returns 403 with MAKER_CHECKER. Compute the SLA deadline from sla_hours and mark sla_breached.
2. Write audit and activity rows on request, approve and reject.
3. prepare_rebalance creates a REBALANCE_PROPOSAL request. propose_action with confirm=true creates the request.
4. Tool list_approvals(status?).
5. Frontend: approve and reject buttons, with a note, on the activity page. Add a lib/approvals.ts `decide(id, decision, note)` helper for Shreyas's Blocks.tsx.
6. Fix the rebalance proposal: re-run the mandate check against the post-trade holdings, fill remainingBreaches, and replace the hard-coded ok:true checks.

Tests: no self-approval; the wrong role gets 403; approving applies the linked change set.

### Y3. Real authentication and data isolation (GV-01, GV-05, GV-07)
1. POST /api/auth/login returns a JWT (HS256). Credentials live in app.user_credentials, hashed. AUTH_MODE=demo keeps the x-user-id header.
2. Lock down /api/users, /connections, /source-priority, /field-mappings and /sync. Scope /approvals and /activity to the user's investors and accounts. Remove the U003 default.
3. Frontend: a login page; user-context stores the token and sends a Bearer header; the "view as" switcher appears only in demo mode.

Tests: no token gives 401; an RM can't see another RM's approvals.

### Y4. Conversation persistence (CV-07, CV-08, CV-09, CV-10, CV-17, WB-24)
1. app.conversations and app.messages, seeded from the CSVs.
2. /api/chat accepts conversationId and emits a `conversation` event. It saves the messages, and history loads from the database rather than from the client.
3. Auto-title: Gemini within budget, or the first 6 words offline.
4. GET /api/conversations?q= with search; GET and DELETE /api/conversations/:id. Users see only their own conversations.
5. Financial memory (FT-59, CV-30): a "Remember this" action that creates a memory, used in the system prompt once approved.
6. Frontend: the history drawer uses the API; the thread is restored with its blocks; thumbs up/down feedback is saved.

### Y5. Customer behaviour prediction: "what will this client do next" (new pillar)
For each investor, estimate the likely actions in the next 90 days, explain why, and suggest a next best action for the RM. These are estimates for a human. SECUREA never contacts clients or trades.

| Code | Meaning | Label used for backtesting |
|---|---|---|
| REDEMPTION_RISK | Partial or full withdrawal | CAPITAL_OUTFLOW or REDEMPTION within 90 days |
| TOP_UP | Adds money | CAPITAL_INFLOW within 90 days (excluding the first funding) |
| SERVICE_CONTACT | Will contact the RM or complain | Client-initiated crm_interactions within 90 days |
| GOAL_WITHDRAWAL | Withdrawal for a goal | Outflow within 90 days of a goal target_date |
| COMPLIANCE_DUE | KYC or risk re-assessment needed | Rule-based: expiry within 60 days or already passed |
| PROFILE_SHIFT | Risk appetite likely to change | New risk-profile row within 180 days |

**Features** (behaviour only; never age, gender, religion or location):
- **Flows:** months since the last inflow and the last outflow; outflow count and size as % of NAV; inflow regularity.
- **Performance:** 3M and 6M excess return vs the benchmark; drawdown from the 12-month peak; months underperforming in the last 6.
- **Portfolio state:** cash %; mandate or restriction breaches; unrealised gain %.
- **Goals:** days to the nearest goal; goal amount vs NAV.
- **CRM:** days since last contact; overdue follow-ups; keyword flags (redeem, withdraw, unhappy, complaint, top up, bonus, property sale), with note text treated as data.
- **Compliance:** days to KYC or risk-profile expiry; restricted accounts.
- **Market context:** VIX level and change.

**Method:**
- Features are computed at any past month-end with no future data leaking in.
- The model is a logistic regression in TypeScript (gradient descent with L2), one per prediction code.
- Training data is monthly snapshots, with a time-based split of 70% train and 30% test.
- Each trained model's weights, metrics (AUC, precision@5, Brier score) and version are stored in app.model_versions.
- If a code has fewer than 15 positive labels, fall back to a transparent points-based score and mark method="rules".
- Drivers are the top 3 feature contributions, written in plain words.
- Bands: High ≥ 0.6, Medium 0.3–0.6, Low < 0.3. Probabilities are rounded to 5%.

**Next best action** per code:
- REDEMPTION_RISK: a review call plus a performance explanation.
- TOP_UP: a deployment summary.
- SERVICE_CONTACT: clear overdue follow-ups.
- GOAL_WITHDRAWAL: a liquidity check.
- COMPLIANCE_DUE: start re-assessment.

Each action passes through actionRule(), so role limits apply.

**Delivery:**
- Storage: app.predictions. POST /api/predictions/run; GET /api/predictions; GET /api/predictions/models.
- Tools: predict_customer_actions(investor_id?) and who_needs_attention(limit), returning a new `prediction` block type.
- Frontend: a "Likely next" card on the investor overview and a "Clients needing attention" list.
- Permissions: an RM sees only their clients.
- If the dataset has too few behaviour events, add tools/datagen/gen_behaviour.py. It plants patterns, writes expected_predictions.csv as the answer key, and must not touch rows other answer keys depend on.

Tests: no future data is used; planted investors rank in the top 5 for their code; RM scoping holds.

### Y6. Proactive intelligence and alerts (PI-01 to PI-14)
1. app.alerts with a unique dedupe_key and status OPEN, ACK, DISMISSED or RESOLVED.
2. Explicit threshold rules:
   - mandate BREACH or NEAR;
   - sector shift > 5 points month on month;
   - monthly return < −5% or 3 points below the benchmark;
   - High data-quality findings;
   - reconciliation breaks;
   - goal required return > 15%;
   - High-band predictions;
   - failed or delayed syncs;
   - news on held symbols (once Shreyas's analytics land);
   - KYC or risk expiry.
3. POST /api/alerts/run (also runs on start), GET /api/alerts, POST /api/alerts/:id/{ack,dismiss}. Every alert is scoped by permissions.
4. Tool get_daily_briefing() (PI-12).
5. Frontend: an alerts bell in TopBar, "Investigate" opening Ask, and personalised prompt suggestions from open alerts (CV-13).

### Y7. Small fixes
- KPI sparklines and the hard-coded `20/` accounts figure should come from real data.

---

## Block 3: Shreyas (ingestion, documents, Create Twin, analytics, reports and evaluation)

Start with S0–S3. Start S4 once Y1 and Y2 are merged into base; until then, code against the interfaces in Block 1.

### S0. Unblock the team (do first)
- Make the dataset available: Git LFS, or a fetch script plus README instructions.
- Confirm `python -I tools/datagen/run_all.py` and `npm run load` work from a clean clone, and document the steps.

### S1. Analytics that are already backed by data (src/analytics/, src/tools/analytics.ts)
1. **Corporate-action adjustment (FT-34):**
   - adjustedPrice(symbol, date): split factor = new/old; bonus factor = (old+new)/old.
   - Tool get_prices(symbol, from, to, adjusted=true).
   - Test cases: PRAGSOFT −80%, PUSHPAKAV −49.7% and TARANGEL −50.3% must disappear once adjusted.
2. **News and explaining moves (CV-34, CV-46, PI-06):**
   - Tools get_news and explain_move. Match news_events within ±3 trading days of the move.
   - If nothing matches, say "no explanation found in the news feed". This is the planted UNEXPLAINED_MOVE test: never invent a cause.
   - Ignore UNKNOWN_ENTITY news (symbols not in instrument_master) and INVALID_DATE news (dated after 2026-11-27).
3. **Fund look-through (FT-30, FA-07):**
   - Use fund_constituents, and show a coverage %. SPFLX sums to 97.8%: flag it, don't normalise silently.
   - Tool get_exposure(scope, lookThrough).
4. **Fixed income and rate scenarios (FA-08, FA-11, FA-12, CV-43, CV-44):**
   - YTM, Macaulay and modified duration, and convexity per bond, then portfolio duration.
   - Tool scenario_rate_shock(scope, bps), using impact ≈ −D×Δy + ½C×Δy².
   - Match the reference math in gen_eval.py (~lines 161–187) within 0.05.
   - Handle the planted data problems: the MISSING_TENOR 10y point (interpolate only when asked, and say so) and the RATE_OUTLIER 72.41 (use the previous valid value).
5. **Issuer Twin (FT-40 to FT-47):**
   - Tool get_financials. Reject the UNIT_ERROR row (GANGTEX Q1FY27).
   - Tool get_issuer_relationships, with group exposure. ISS001+ISS020 = 22.33% vs 16.79% at issuer level is the test.
6. **Cross-entity questions (CV-22, CV-26, CV-27, CV-29, CV-45):**
   - who_holds(symbol|issuer)
   - compare(scopeA, scopeB, period)
   - compare_snapshots(scope, dateA, dateB)
7. **CRM notes (CV-19):**
   - Tool get_crm_notes, with a prompt-injection scan that flags suspicious text and strips it.
   - Write an audit row with outcome BLOCKED, and add a SECURITY_PROMPT_INJECTION finding.
8. **Benchmark attribution (FA-05, CV-38, CV-47):** benchmark_constituents gives active weights and Brinson-style allocation and selection effects.

### S2. New data-quality detectors (src/domain/quality.ts; DI-15, FT-56)
Add a detector for each of these categories:
- **Added in gen_finalize.py:** FUND_WEIGHT_SUM, UNIT_ERROR, RATE_OUTLIER, MISSING_TENOR, UNKNOWN_ENTITY, INVALID_DATE, UNEXPLAINED_MOVE, SECURITY_PROMPT_INJECTION, DOCUMENT_MISMATCH, KYC_RENEWAL_PENDING, MAKER_CHECKER_VIOLATION, SLA_BREACH, SYNC_FAILED, SYNC_DELAYED, OVERDUE_FOLLOWUP, PERMISSION_DENIED_PROBE.
- **Discovered in the original data:**
  - trades in debit-frozen ACC010/ACC011
  - bond PRIT92526 matured but still ACTIVE
  - unadjusted splits
  - issuer-group exposure
  - INV016 still in user_permissions
  - the PMS-only equity caveat
  - past month-end breaches

Then:
- Add a data-confidence score per entity (FT-56).
- Make answer-key.test.ts compare allFindings() against expected_exceptions automatically.

### S3. Evaluation harness (FA-15)
- test/eval/run-eval.ts runs all 93 conversation_eval questions. It uses offline by default, and Gemini when EVAL_ENGINE=gemini (this counts against the $10 budget).
- Scoring checks four things:
  - the tool used, through an alias map (get_allocation→get_portfolio_overview, mandate_check→check_mandate, get_cashflows→get_transactions, policy_check→any);
  - the golden value, within tolerance;
  - the must_mention terms;
  - the must_not_do rules.
- Write test/eval/report.md and add `npm run eval`. The target is 90%+ offline.
- Improve offline routing for the AMBIGUITY, NO_DATA, FEES, INCOME, CASH and STATUS intents.

### S4. Document intelligence and Create Twin (MVP demos 1 and 4)
**Ingestion:**
1. POST /api/documents takes multipart uploads of multiple files (@fastify/multipart). Files are stored in backend/.uploads/<sha256>, with rows in app.documents. Seed the 8 dataset documents.
2. Extraction:
   - PDF text via pdfjs-dist or unpdf; xlsx via exceljs.
   - Classify the doc type by keywords.
   - Rule-based parsers pull PAN, client code, ISIN, period, holdings lines, dividends, KYC fields and financial-profile fields.
   - Optional fallback: Gemini structured output, within budget and always validated against the rule checks.
   - Document text is data, never instructions.
3. Match the investor and account by PAN, client code or name, within the user's permissions; resolve the reporting period.
4. Compare with the Twin as of the statement date, line by line: MATCH, QTY_DIFF, PRICE_DIFF, UNKNOWN_ISIN, MISSING_IN_TWIN, MISSING_IN_DOC, plus income items missing from the ledger.
   - The answer key is expected_document_extractions.csv.
   - CAS_INV003_Oct2026_v2.pdf must give 2 quantity diffs, 1 price diff, 1 unknown ISIN and 1 missing dividend.
5. Propose: proposeChange (DOCUMENT) plus approval DOCUMENT_EXTRACTION_ACCEPT. The KYC renewal for INV008 needs Compliance approval. Once applied, lineage shows the document as the source.
6. Tools: compare_document, search_documents, get_document. A chat attachment uploads first, then the message carries documentIds.

**Frontend:**
- Real multi-file attachments.
- The document block shows real lines; "Approve & update Twin" uses lib/approvals.ts.
- The connections drop zone uploads for real.
- A Documents tab on the twin page (WB-09).

**Create Twin (Workflow 1):**
- Routes: POST /api/twins, POST /api/twins/:id/documents, GET /api/twins/:id/review, POST /api/twins/:id/activate.
- Activation needs TWIN_ACTIVATION approval, then the change set applies.
- Rewrite CreateTwinWizard.tsx against these endpoints.

### S5. Reports and exports (CV-49 to CV-53, CV-56, CV-59, CV-60; MVP demo 5)
- generate_report(type, scope, period) builds the report from existing tools and stores it in app.reports.
- Exports:
  - PDF via pdfkit
  - XLSX via exceljs
  - CSV/XLSX for any table
  - all subject to the EXPORT_FILE check
- draft_client_update returns a draft only. Sending needs CLIENT_COMMUNICATION_SEND approval.
- Scheduled reports: app.report_schedules with an in-process scheduler.
- Frontend: Download PDF and Open preview; CSV export icons on tables; Markdown tables.

### S6. Connections and ingestion operations (DI-11, DI-14, DI-19, DI-20, WB-14, WB-17, WB-19, WB-21, WB-22)
- POST /api/connections/:sourceId/sync re-imports a source and writes app.sync_runs.
- Source priority actually drives resolution, with an editable priority UI behind approval.
- A field-mapping editor, with edits going through proposeChange.
- An integration log per sync run.
- Reconciliation queue actions: accept PMS, accept custodian or mark timing, each via a CONFLICT_RESOLUTION approval.
- Add connection creates a PENDING source.

### S7. Smaller items
- Voice responses through speechSynthesis (en-IN); remove the canned voice fallback.
- Fix the concentration block footer; the investor picker drives the document flow.
- Delete lib/ask-engine.ts, lib/twin-data.ts and lib/mock-portfolio.ts once nothing uses them.
- Instrument explorer, a full holdings table and broader twin search (WB-05, WB-06, WB-12).
