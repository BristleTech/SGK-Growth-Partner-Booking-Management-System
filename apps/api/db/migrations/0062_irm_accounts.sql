-- IRM (Layer 3, investor portal), part 2 of 4: investor accounts and their money records.
-- Approved by Bhargav on 19 Dec 2026 (IRM PRD v1.1, Architecture v1.1). Investments, stages and returns stay in prm;
-- this schema keeps the person (one per PAN), their holdings and what SGK pays them.
-- Money tables are append-only for the application role: corrections are new rows, never edits.

CREATE SCHEMA irm;
GRANT USAGE ON SCHEMA irm TO sgk_app_role;

-- Investor sessions sit beside staff and partner sessions (7 days, like partners: gp_session_days).
ALTER TABLE identity.sessions DROP CONSTRAINT sessions_subject_type;
ALTER TABLE identity.sessions ADD CONSTRAINT sessions_subject_type CHECK (subject_type IN ('GROWTH_PARTNER', 'STAFF', 'INVESTOR'));

-- ---------- the person ----------
-- One account per PAN (BR-ACC-01). Created when a GPI's Advance is recorded, from the accepted co-investor row.
-- Mobile is the login ID; codes go only to the email (proven by the acceptance code).
CREATE TABLE irm.investors (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  pan_number       varchar(10)   NOT NULL UNIQUE,
  full_name        varchar(120)  NOT NULL,
  mobile_e164      varchar(16)   NOT NULL UNIQUE,
  email            varchar(254)  NOT NULL,
  status           varchar(12)   NOT NULL DEFAULT 'ACTIVE',
  whatsapp_opt_in  boolean       NOT NULL DEFAULT false,
  welcome_sent_at  timestamptz,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  updated_at       timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT inv_status CHECK (status IN ('ACTIVE', 'DEACTIVATED')),
  CONSTRAINT inv_pan    CHECK (pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  CONSTRAINT inv_mobile CHECK (mobile_e164 ~ '^\+91[6-9][0-9]{9}$'),
  CONSTRAINT inv_email  CHECK (position('@' IN email) > 1)
);
GRANT SELECT, INSERT, UPDATE ON irm.investors TO sgk_app_role;

-- One investor in one GPI (one co-investor row). Share and commitment are copied at creation for the record;
-- money rules always read the live PRM stage and return rows.
CREATE TABLE irm.holdings (
  id                uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id       uuid           NOT NULL REFERENCES irm.investors(id),
  deal_id           uuid           NOT NULL REFERENCES prm.deals(id),
  co_investor_id    uuid           NOT NULL UNIQUE REFERENCES prm.co_investors(id),
  share_percent     numeric(5, 2)  NOT NULL,
  committed_amount  numeric(14, 2) NOT NULL,
  status            varchar(12)    NOT NULL DEFAULT 'ACTIVE',
  started_at        timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT hold_status CHECK (status IN ('ACTIVE', 'COMPLETED', 'EXITED', 'TRANSFERRED', 'REFUNDING', 'REFUNDED')),
  CONSTRAINT hold_share  CHECK (share_percent > 0 AND share_percent <= 100)
);
CREATE INDEX ix_irm_holdings_investor ON irm.holdings (investor_id);
CREATE INDEX ix_irm_holdings_deal ON irm.holdings (deal_id);
GRANT SELECT, INSERT, UPDATE ON irm.holdings TO sgk_app_role;

-- IRM's own files (key prefix irm/, same encrypted store, scanner and 5-minute links as KYC).
CREATE TABLE irm.files (
  id                 uuid                PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id        uuid                REFERENCES irm.investors(id),
  kind               varchar(20)         NOT NULL,
  storage_key        varchar(255)        NOT NULL UNIQUE,
  mime_type          varchar(100)        NOT NULL,
  original_filename  varchar(255)        NOT NULL,
  size_bytes         integer             NOT NULL,
  sha256             char(64)            NOT NULL,
  uploaded_by_type   identity.actor_type NOT NULL,
  uploaded_by_id     uuid                NOT NULL,
  created_at         timestamptz         NOT NULL DEFAULT now(),
  CONSTRAINT irm_files_kind CHECK (kind IN ('BANK_PROOF', 'PAYOUT_RECEIPT')),
  CONSTRAINT irm_files_size CHECK (size_bytes > 0)
);
GRANT SELECT, INSERT ON irm.files TO sgk_app_role;

-- ---------- bank account for returns ----------
-- The account number is stored encrypted (AES-256-GCM); screens get the last 4 digits only, except staff with
-- irm.bank.verify. A change sets the status back to PENDING and adds a history row.
CREATE TABLE irm.investor_bank (
  investor_id         uuid          PRIMARY KEY REFERENCES irm.investors(id),
  holder_name         varchar(120)  NOT NULL,
  account_number_enc  bytea         NOT NULL,
  account_last4       char(4)       NOT NULL,
  ifsc                varchar(11)   NOT NULL,
  bank_name           varchar(120),
  proof_file_id       uuid          NOT NULL REFERENCES irm.files(id),
  status              varchar(10)   NOT NULL DEFAULT 'PENDING',
  reject_reason       varchar(300),
  submitted_at        timestamptz   NOT NULL DEFAULT now(),
  verified_by         uuid          REFERENCES identity.staff_users(id),
  verified_at         timestamptz,
  CONSTRAINT ibank_status CHECK (status IN ('PENDING', 'VERIFIED', 'REJECTED')),
  CONSTRAINT ibank_ifsc   CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  CONSTRAINT ibank_last4  CHECK (account_last4 ~ '^[0-9]{4}$'),
  CONSTRAINT ibank_reject CHECK (status <> 'REJECTED' OR reject_reason IS NOT NULL)
);
GRANT SELECT, INSERT, UPDATE ON irm.investor_bank TO sgk_app_role;

CREATE TABLE irm.investor_bank_history (
  id              uuid                PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id     uuid                NOT NULL REFERENCES irm.investors(id),
  snapshot        jsonb               NOT NULL,          -- holder, last 4, IFSC, status: never the full number
  changed_by_type identity.actor_type NOT NULL,
  changed_by_id   uuid,
  changed_at      timestamptz         NOT NULL DEFAULT now()
);
CREATE INDEX ix_irm_bank_history ON irm.investor_bank_history (investor_id, changed_at DESC);
GRANT SELECT, INSERT ON irm.investor_bank_history TO sgk_app_role;

-- Admin changes an investor's mobile or email (FR-ACC-06): a code goes to the new email and the change applies
-- once that code is typed in.
CREATE TABLE irm.contact_changes (
  id            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id   uuid          NOT NULL REFERENCES irm.investors(id),
  new_mobile    varchar(16)   NOT NULL,
  new_email     varchar(254)  NOT NULL,
  reason        varchar(300)  NOT NULL,
  challenge_id  uuid          NOT NULL,
  requested_by  uuid          NOT NULL REFERENCES identity.staff_users(id),
  requested_at  timestamptz   NOT NULL DEFAULT now(),
  applied_at    timestamptz
);
GRANT SELECT, INSERT, UPDATE ON irm.contact_changes TO sgk_app_role;

-- ---------- money SGK pays the investor ----------
-- One row per payout against one return row of one holding. A correction is a REVERSAL row pointing at the payout
-- it cancels (same amounts, counted as minus). The bank details used are copied onto the row.
CREATE TABLE irm.payouts (
  id             uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  holding_id     uuid           NOT NULL REFERENCES irm.holdings(id),
  return_id      uuid           NOT NULL REFERENCES prm.investment_returns(id),
  kind           varchar(10)    NOT NULL DEFAULT 'PAYOUT',
  reverses_id    uuid           UNIQUE REFERENCES irm.payouts(id),
  gross          numeric(14, 2) NOT NULL,
  tds_percent    numeric(5, 2)  NOT NULL,
  tds_amount     numeric(14, 2) NOT NULL,
  net            numeric(14, 2) NOT NULL,
  paid_on        date           NOT NULL,
  mode           varchar(10)    NOT NULL,
  utr            varchar(40)    NOT NULL,
  bank_snapshot  jsonb          NOT NULL,
  receipt_file_id uuid          REFERENCES irm.files(id),
  reason         varchar(500),
  recorded_by    uuid           NOT NULL REFERENCES identity.staff_users(id),
  created_at     timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT payout_kind    CHECK (kind IN ('PAYOUT', 'REVERSAL')),
  CONSTRAINT payout_rev     CHECK ((kind = 'REVERSAL') = (reverses_id IS NOT NULL) AND (kind = 'PAYOUT' OR reason IS NOT NULL)),
  CONSTRAINT payout_amounts CHECK (gross > 0 AND tds_amount >= 0 AND net > 0 AND tds_percent >= 0 AND tds_percent <= 100 AND net + tds_amount = gross),
  CONSTRAINT payout_mode    CHECK (mode IN ('CASH', 'CHEQUE', 'DD', 'NEFT', 'RTGS', 'IMPS', 'UPI', 'OTHER'))
);
CREATE INDEX ix_irm_payouts_holding ON irm.payouts (holding_id, return_id);
GRANT SELECT, INSERT ON irm.payouts TO sgk_app_role;

-- ---------- Admin decisions on one investor's stage or return (append-only; the latest row wins) ----------
-- Extend the last date or mark Defaulted (BR-PAY-05, needs irm.dates.change / irm.payment.record).
CREATE TABLE irm.stage_overrides (
  id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  holding_id     uuid          NOT NULL REFERENCES irm.holdings(id),
  stage_no       smallint      NOT NULL,
  new_end_date   date,
  defaulted      boolean       NOT NULL DEFAULT false,
  reason         varchar(500)  NOT NULL,
  decided_by     uuid          NOT NULL REFERENCES identity.staff_users(id),
  decided_at     timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT sover_what CHECK (defaulted OR new_end_date IS NOT NULL)
);
CREATE INDEX ix_irm_stage_overrides ON irm.stage_overrides (holding_id, stage_no, decided_at DESC);
GRANT SELECT, INSERT ON irm.stage_overrides TO sgk_app_role;

-- Admin puts a return On hold with a reason shown to the investor, or releases it (BR-RET-03).
CREATE TABLE irm.return_holds (
  id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  holding_id  uuid          NOT NULL REFERENCES irm.holdings(id),
  return_id   uuid          NOT NULL REFERENCES prm.investment_returns(id),
  on_hold     boolean       NOT NULL,
  reason      varchar(300)  NOT NULL,
  decided_by  uuid          NOT NULL REFERENCES identity.staff_users(id),
  decided_at  timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX ix_irm_return_holds ON irm.return_holds (holding_id, return_id, decided_at DESC);
GRANT SELECT, INSERT ON irm.return_holds TO sgk_app_role;

-- Every reminder sent, so a job run twice never sends it twice (used from Phase 4).
CREATE TABLE irm.reminders_sent (
  holding_id    uuid         NOT NULL REFERENCES irm.holdings(id),
  row_ref       varchar(60)  NOT NULL,
  reminder_key  varchar(40)  NOT NULL,
  sent_on       date         NOT NULL,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY (holding_id, row_ref, reminder_key, sent_on)
);
GRANT SELECT, INSERT ON irm.reminders_sent TO sgk_app_role;
