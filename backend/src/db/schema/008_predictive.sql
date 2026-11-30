-- 008: predictive one-stop shop (docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md, DF-01..DF-15 plus NBA and alerts).
-- Shared contract between Yash's prediction layer and Shreyas's ingestion/signals/workflows. Append-only: change via 009+.
-- investor_id / account_id refer to the CSV-backed public tables; they are not foreign keys because load.ts rebuilds
-- public from scratch while this schema survives.

-- DF-01 product catalog ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.product_catalog (
  product_id      text PRIMARY KEY,
  name            text NOT NULL,
  category        text NOT NULL CHECK (category IN ('MF_SIP','MF_LUMPSUM','STP','SWP','PMS','AIF','BOND','NCD','GSEC','SGB','FD',
                                                     'TERM_INSURANCE','HEALTH_INSURANCE','NPS','LAS','TAX_SERVICE','ETF','INTERNATIONAL','ESTATE')),
  risk_class      smallint NOT NULL CHECK (risk_class BETWEEN 1 AND 5),
  min_ticket_inr  numeric(18,2) NOT NULL DEFAULT 0,
  lock_in_days    integer NOT NULL DEFAULT 0,
  fee_note        text,
  annual_fee_pct  numeric(8,4),            -- revenue assumption used by lifetime value (ML-15)
  licence         text NOT NULL CHECK (licence IN ('SEBI_PMS','AMFI_ARN','IRDAI','PFRDA','SEBI_IA','NONE')),
  partner         text,                    -- distribution partner when the firm does not hold the licence itself
  suitability     jsonb NOT NULL DEFAULT '{}'::jsonb,  -- machine-readable rules, see predict/catalog.ts
  description     text,
  active          boolean NOT NULL DEFAULT true,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- DF-02 every product a client holds, in-house and held away -------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.client_products (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investor_id        text NOT NULL,
  product_id         text NOT NULL REFERENCES app.product_catalog(product_id),
  provider           text,
  folio_or_policy_no text,
  held_away          boolean NOT NULL DEFAULT false,
  units              numeric(20,6),
  value_inr          numeric(18,2),
  cost_inr           numeric(18,2),
  start_date         date,
  maturity_date      date,
  sum_assured_inr    numeric(18,2),
  premium_inr        numeric(18,2),
  rate_pct           numeric(8,4),
  nominee_status     text CHECK (nominee_status IN ('REGISTERED','MISSING','OPTED_OUT','UNKNOWN')),
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','MATURED','CLOSED','LAPSED','REDEEMED')),
  source_type        text NOT NULL DEFAULT 'TWIN' CHECK (source_type IN ('TWIN','DOCUMENT','MANUAL','SYNC','SYNTHETIC')),
  source_ref         text,
  as_of              date NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_products_investor_idx ON app.client_products (investor_id);
CREATE INDEX IF NOT EXISTS client_products_maturity_idx ON app.client_products (maturity_date) WHERE maturity_date IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS client_products_natural_uq ON app.client_products (investor_id, product_id, COALESCE(folio_or_policy_no, ''), as_of);

-- DF-03 / DF-04 SIPs and their instalments --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.sip_registry (
  sip_id          text PRIMARY KEY,
  investor_id     text NOT NULL,
  product_id      text NOT NULL REFERENCES app.product_catalog(product_id),
  scheme_name     text NOT NULL,
  amount_inr      numeric(18,2) NOT NULL CHECK (amount_inr > 0),
  frequency       text NOT NULL DEFAULT 'MONTHLY' CHECK (frequency IN ('MONTHLY','QUARTERLY','WEEKLY')),
  debit_day       smallint NOT NULL CHECK (debit_day BETWEEN 1 AND 28),
  start_date      date NOT NULL,
  end_date        date,
  mandate_status  text NOT NULL DEFAULT 'ACTIVE' CHECK (mandate_status IN ('ACTIVE','EXPIRING','EXPIRED','CANCELLED')),
  mandate_expiry  date,
  step_up_pct     numeric(6,2) NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAUSED','STOPPED','COMPLETED')),
  stopped_on      date,
  held_away       boolean NOT NULL DEFAULT false,
  source_type     text NOT NULL DEFAULT 'SYNTHETIC' CHECK (source_type IN ('TWIN','DOCUMENT','MANUAL','SYNC','SYNTHETIC')),
  source_ref      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sip_registry_investor_idx ON app.sip_registry (investor_id);

CREATE TABLE IF NOT EXISTS app.sip_instalments (
  sip_id         text NOT NULL REFERENCES app.sip_registry(sip_id) ON DELETE CASCADE,
  due_date       date NOT NULL,
  paid_date      date,
  amount_inr     numeric(18,2) NOT NULL,
  status         text NOT NULL CHECK (status IN ('PAID','BOUNCED','SKIPPED','PENDING')),
  bounce_reason  text,
  PRIMARY KEY (sip_id, due_date)
);
CREATE INDEX IF NOT EXISTS sip_instalments_due_idx ON app.sip_instalments (due_date);

-- DF-05 cash-flow events (salary, bonus, EMI, ...) ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.cashflow_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investor_id   text NOT NULL,
  event_date    date NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('SALARY','BONUS','LARGE_CREDIT','LARGE_DEBIT','EMI','DIVIDEND','MATURITY_PROCEEDS')),
  amount_inr    numeric(18,2) NOT NULL,
  counterparty  text,
  source_type   text NOT NULL DEFAULT 'SYNTHETIC' CHECK (source_type IN ('TWIN','DOCUMENT','MANUAL','SYNC','SYNTHETIC')),
  source_ref    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cashflow_events_investor_date_idx ON app.cashflow_events (investor_id, event_date);

-- DF-06 life events ---------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.life_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investor_id   text NOT NULL,
  event_type    text NOT NULL CHECK (event_type IN ('MARRIAGE','CHILD','JOB_CHANGE','RETIREMENT','PROPERTY','EDUCATION','BEREAVEMENT')),
  event_date    date,
  confidence    numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence      jsonb NOT NULL DEFAULT '{}'::jsonb,
  source        text NOT NULL,
  status        text NOT NULL DEFAULT 'DETECTED' CHECK (status IN ('DETECTED','CONFIRMED','DISMISSED')),
  confirmed_by  text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS life_events_investor_idx ON app.life_events (investor_id);

-- DF-07 interactions (CRM calls, meetings, emails, logins, complaints, service requests) ----------------------------
CREATE TABLE IF NOT EXISTS app.interactions (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investor_id     text NOT NULL,
  ts              timestamptz NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('CALL','MEETING','EMAIL','WHATSAPP','PORTAL_LOGIN','BRANCH','OTHER')),
  direction       text NOT NULL CHECK (direction IN ('INBOUND','OUTBOUND','SYSTEM')),
  kind            text NOT NULL CHECK (kind IN ('CONTACT','COMPLAINT','SERVICE_REQUEST','LOGIN','STATEMENT_REQUEST','TRANSFER_REQUEST','REVIEW')),
  rm_user_id      text,
  summary         text,
  sentiment       numeric(4,3) CHECK (sentiment BETWEEN -1 AND 1),
  topics          text[] NOT NULL DEFAULT '{}',
  resolved        boolean,
  source          text NOT NULL DEFAULT 'SYNTHETIC',
  source_ref      text
);
CREATE INDEX IF NOT EXISTS interactions_investor_ts_idx ON app.interactions (investor_id, ts);

-- DF-08 opportunity signals (deterministic detectors; written through predict/signals.ts upsertSignal) -------------
CREATE TABLE IF NOT EXISTS app.opportunity_signals (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investor_id  text NOT NULL,
  signal_type  text NOT NULL CHECK (signal_type IN ('MATURITY','REINVESTMENT','IDLE_CASH','TAX_LOSS_HARVEST','LTCG_HARVEST','TAX_SAVING_HEADROOM',
                                                     'PROTECTION_GAP','NOMINATION_GAP','PMS_ELIGIBLE','AIF_ELIGIBLE','LIFE_EVENT','SIP_TENURE_END',
                                                     'MANDATE_EXPIRY','RISK_PROFILE_DUE','CONCENTRATION')),
  product_id   text,
  amount_inr   numeric(18,2),
  due_date     date,
  evidence     jsonb NOT NULL DEFAULT '{}'::jsonb,
  source       text NOT NULL,
  detected_at  timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz,
  dedupe_key   text NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS opportunity_signals_investor_idx ON app.opportunity_signals (investor_id);

-- DF-09 / DF-10 offers and outcomes ---------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS app.offer_seq;
CREATE TABLE IF NOT EXISTS app.offers (
  offer_id     text PRIMARY KEY DEFAULT ('OF' || lpad(nextval('app.offer_seq')::text, 7, '0')),
  investor_id  text NOT NULL,
  product_id   text,
  action_type  text NOT NULL,
  nba_id       text,
  decision_id  text,
  campaign_id  text,
  channel      text NOT NULL DEFAULT 'RM' CHECK (channel IN ('RM','EMAIL','WHATSAPP','PORTAL','CALL','BRANCH')),
  holdout      boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'DRAFTED' CHECK (status IN ('DRAFTED','SENT','ACCEPTED','DECLINED','IGNORED','EXPIRED')),
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offers_investor_idx ON app.offers (investor_id, created_at);
CREATE INDEX IF NOT EXISTS offers_campaign_idx ON app.offers (campaign_id) WHERE campaign_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS app.offer_outcomes (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  offer_id  text NOT NULL REFERENCES app.offers(offer_id) ON DELETE CASCADE,
  status    text NOT NULL CHECK (status IN ('DRAFTED','SENT','ACCEPTED','DECLINED','IGNORED','EXPIRED')),
  at        timestamptz NOT NULL DEFAULT now(),
  reason    text,
  actor     text
);
CREATE INDEX IF NOT EXISTS offer_outcomes_offer_idx ON app.offer_outcomes (offer_id, at);

-- DF-11 consent and contact policy (DPDP Act 2023) ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.contact_policy (
  investor_id             text PRIMARY KEY,
  consent_marketing       boolean NOT NULL DEFAULT true,
  consent_profiling       boolean NOT NULL DEFAULT true,
  channels                text[] NOT NULL DEFAULT '{RM,EMAIL}',
  quiet_hours             text NOT NULL DEFAULT '21:00-09:00',
  max_offers_per_month    smallint NOT NULL DEFAULT 2 CHECK (max_offers_per_month BETWEEN 0 AND 31),
  do_not_contact_until    date,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              text
);

-- DF-12 model registry ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.model_registry (
  model_id       text NOT NULL,              -- e.g. ML-01, ML-06, ML-11:MF_SIP
  version        integer NOT NULL,
  target         text NOT NULL,              -- predict/types.ts PredictionTarget
  method         text NOT NULL CHECK (method IN ('logistic','hazard','survival','rules','composite','tlearner','formula','cf_blend')),
  horizon_days   integer,
  features       jsonb NOT NULL DEFAULT '[]'::jsonb,
  params         jsonb NOT NULL DEFAULT '{}'::jsonb,   -- coefficients, standardisation, calibration map
  trained_from   date,
  trained_to     date,
  test_from      date,
  metrics        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- auc, brier, logLoss, precisionAt5, lift, calibration, n, positives
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','RETIRED')),
  card           jsonb NOT NULL DEFAULT '{}'::jsonb,   -- ME-11 model card
  created_at     timestamptz NOT NULL DEFAULT now(),
  activated_at   timestamptz,
  activated_by   text,
  PRIMARY KEY (model_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS model_registry_one_active ON app.model_registry (model_id) WHERE status = 'ACTIVE';

-- DF-13 / DF-14 predictions and their observed outcomes -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.predictions (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investor_id    text NOT NULL,
  subject_type   text NOT NULL DEFAULT 'INVESTOR' CHECK (subject_type IN ('INVESTOR','SIP','PRODUCT','ACCOUNT')),
  subject_id     text NOT NULL,              -- investor_id, sip_id, product category or account_id
  target         text NOT NULL,
  model_id       text NOT NULL,
  version        integer NOT NULL,
  as_of          date NOT NULL,
  horizon_days   integer,
  probability    double precision CHECK (probability IS NULL OR (probability >= 0 AND probability <= 1)),
  value          double precision,           -- for value targets (money at risk, LTV, health score, step-up amount)
  label          text,                       -- for categorical targets (best channel, recommended debit day)
  band           text CHECK (band IN ('HIGH','MEDIUM','LOW')),
  drivers        jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{feature,label,value,contribution}]
  method         text NOT NULL DEFAULT 'model' CHECK (method IN ('model','rules')),
  control_group  boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     date
);
CREATE UNIQUE INDEX IF NOT EXISTS predictions_natural_uq ON app.predictions (target, subject_type, subject_id, as_of, model_id, version);
CREATE INDEX IF NOT EXISTS predictions_investor_idx ON app.predictions (investor_id, target, as_of DESC);

CREATE TABLE IF NOT EXISTS app.prediction_outcomes (
  prediction_id  bigint PRIMARY KEY REFERENCES app.predictions(id) ON DELETE CASCADE,
  observed       boolean,
  observed_value double precision,
  observed_at    date,
  recorded_at    timestamptz NOT NULL DEFAULT now()
);

-- DF-15 point-in-time feature snapshots (ME-01) ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app.feature_snapshots (
  investor_id   text NOT NULL,
  subject_id    text NOT NULL,               -- investor_id or sip_id
  feature_set   text NOT NULL,               -- e.g. sip, retention, growth
  as_of         date NOT NULL,
  features      jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (feature_set, subject_id, as_of)
);
CREATE INDEX IF NOT EXISTS feature_snapshots_investor_idx ON app.feature_snapshots (investor_id, as_of);

-- Next-best actions (NB-11..NB-13) ----------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS app.nba_seq;
CREATE TABLE IF NOT EXISTS app.nba_actions (
  nba_id         text PRIMARY KEY DEFAULT ('NBA' || lpad(nextval('app.nba_seq')::text, 7, '0')),
  investor_id    text NOT NULL,
  action_type    text NOT NULL CHECK (action_type IN ('SIP_STEP_UP','SIP_DATE_CHANGE','SIP_RENEWAL','RETENTION_CALL','PRODUCT_PROPOSAL',
                                                       'REINVESTMENT','TAX_ACTION','PROTECTION_REVIEW','NOMINATION_UPDATE',
                                                       'KYC_OR_RISK_REFRESH','LAS_INSTEAD_OF_REDEMPTION')),
  product_id     text,
  subject_id     text,                       -- sip_id / signal id the action is about
  score          double precision NOT NULL,
  propensity     double precision,
  value_inr      double precision,
  uplift         double precision,
  confidence     double precision,
  reasons        jsonb NOT NULL DEFAULT '[]'::jsonb,
  gates          jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{name,passed,detail}]
  proposal       jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {decisionType, payload}
  alternatives   jsonb NOT NULL DEFAULT '[]'::jsonb,   -- NB-14 rejected candidates with reason
  model_version  text,
  control_group  boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SNOOZED','DISMISSED','ACTED','EXPIRED')),
  snooze_until   date,
  dismiss_reason text,
  acted_by       text,
  dedupe_key     text NOT NULL,
  as_of          date NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     date
);
CREATE UNIQUE INDEX IF NOT EXISTS nba_actions_dedupe_uq ON app.nba_actions (dedupe_key);
CREATE INDEX IF NOT EXISTS nba_actions_investor_idx ON app.nba_actions (investor_id, status, score DESC);

-- Proactive alerts (UI-24..UI-26) -----------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS app.alert_seq;
CREATE TABLE IF NOT EXISTS app.alerts (
  alert_id     text PRIMARY KEY DEFAULT ('AL' || lpad(nextval('app.alert_seq')::text, 7, '0')),
  rule         text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('HIGH','MEDIUM','LOW')),
  investor_id  text,
  account_id   text,
  title        text NOT NULL,
  detail       text,
  evidence     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACK','DISMISSED','RESOLVED')),
  dedupe_key   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text
);
CREATE INDEX IF NOT EXISTS alerts_status_idx ON app.alerts (status, severity, created_at DESC);
CREATE INDEX IF NOT EXISTS alerts_investor_idx ON app.alerts (investor_id);
