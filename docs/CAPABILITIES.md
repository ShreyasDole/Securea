# Capabilities used by decisions, Create Twin, approvals and reports

Source of truth for who holds what is `backend/data/role_capabilities.csv` (produced by the data generator). The role lists below are read from it. Add a new capability check in code only after adding it to the CSV for **all seven roles** and to this page: `backend/test/pf-fixes.test.ts` fails if a flow checks a capability that is not listed, or if the CSV has no row for any role.

Capabilities say what a role may do. They are never enough on their own: reading client data also needs the investor or portfolio to be in the caller's scope (`accessibleAccounts`, `accessibleInvestors`), and every approval enforces maker-checker.


## Decisions (rebalances, exceptions)

| Capability | What it allows | Roles that have it | Checked in |
|---|---|---|---|
| `PREPARE_PROPOSAL` | Draft a decision, edit or withdraw one's own draft. Also decides whether a recommendation shows a Draft button. | PM | decisions/engine.ts createDraft, actionsFor; recommendations/engine.ts |
| `REVIEW_PROPOSAL` | Compliance review stage: approve or send back. | COMPLIANCE | decisions/engine.ts actionsFor, act |
| `APPROVE_DECISION` | CIO approval stage, when a decision is above the delegated limit or is an exception. | CIO | decisions/engine.ts actionsFor, act |
| `RECORD_CONSENT` | Record a client's consent (the relationship manager). | RM | decisions/engine.ts actionsFor, act |
| `BOOK_EXECUTION` | Record the execution, and (a second person) confirm reconciliation. | OPS | decisions/engine.ts actionsFor, act |

## Create Twin and approvals

| Capability | What it allows | Roles that have it | Checked in |
|---|---|---|---|
| `UPLOAD_DATA` | Create a Twin draft and attach documents. Create Twin and the twin lookup/options also accept ACTIVATE_TWIN. | RM, OPS | twins/create.ts requireCreator; routes/twin-create.ts |
| `ACTIVATE_TWIN` | Create a Twin draft; decide a TWIN_ACTIVATION approval. | RM, COMPLIANCE | twins/create.ts; documents/write-layer.ts |
| `APPROVE_DOCUMENT_EXTRACTION` | Decide an approval for values extracted from a document; open drafts. | COMPLIANCE, OPS | twins/create.ts; documents/write-layer.ts |
| `APPROVE_REQUESTS` | Default capability to decide an approval (for example external report release). See approvals queue. | COMPLIANCE | documents/write-layer.ts; reports/sharing.ts |
| `REQUEST_APPROVAL` | Raise an approval request of any kind. | PM, RM, ANALYST, COMPLIANCE, OPS | documents/write-layer.ts requestApproval |

## Reading and reporting

| Capability | What it allows | Roles that have it | Checked in |
|---|---|---|---|
| `VIEW_PORTFOLIO_DATA` | Read portfolios, holdings, mandate and the client twin. Everything account-level starts here. | PM, RM, ANALYST, COMPLIANCE, CIO, OPS | routes/client-twins.ts; routes/recommendations.ts; auth/principal.ts accessibleAccounts |
| `VIEW_INVESTOR_PII` | See named clients: client twin, events, refresh, twin lookup, documents. | PM, RM, COMPLIANCE, CIO, OPS | routes/client-twins.ts; routes/twin-create.ts |
| `RUN_ANALYSIS` | Run analysis tools; a market read from a client page (spends Gemini budget). | PM, RM, ANALYST, COMPLIANCE, CIO | routes/client-twins.ts; tools |
| `GENERATE_REPORT` | Generate a report and share it with colleagues. | PM, RM, ANALYST, COMPLIANCE, CIO | routes/report-sharing.ts; tools/reports.ts |
| `EXPORT_FILES` | Download a report as PDF or Excel, or export a table. Every attempt is audited. | PM, RM, ANALYST, COMPLIANCE, CIO | reports/service.ts requireExport |

## Not capabilities

Who may request or decide a particular approval comes from `approval_policies.csv` (requester and approver roles, for example AP01 Twin activation, AP06 external report release, AP10 investment decision), on top of the capability above. Whether an action needs a human approval at all comes from `action_permissions.csv`.
