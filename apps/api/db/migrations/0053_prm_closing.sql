-- GP PRM Phase 3 (PRM screen designs; user decisions 17 Dec 2026): final approval and go-ahead, the partner's Confirm,
-- the office visit (SGK office from PRM settings, or a Sub-Registrar office by name only), Advance / Registration /
-- Agreement in order, account entry and close, commission with TDS and payout, and the partner's bank details.

ALTER TABLE prm.deals
  ADD COLUMN go_ahead_at          timestamptz,
  ADD COLUMN go_ahead_message     varchar(2000),
  ADD COLUMN go_ahead_reminders   smallint      NOT NULL DEFAULT 0,   -- reminders sent while waiting for Confirm (days 7, 14)
  ADD COLUMN confirmed_at         timestamptz,
  ADD COLUMN final_amount         numeric(14, 2),                     -- GPL: final agreed land price; GPI: investment amount
  ADD COLUMN account_entry_ref    varchar(80),
  ADD COLUMN closed_at            timestamptz;

-- Office visits. The partner sees the next one as a banner (date, place, contact, map for an SGK office).
CREATE TABLE prm.appointments (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id             uuid          NOT NULL REFERENCES prm.deals(id),
  purpose             varchar(20)   NOT NULL,
  place_type          varchar(20)   NOT NULL,
  office_id           uuid          REFERENCES prm.offices(id),
  sub_registrar_name  varchar(160),
  contact_name        varchar(120),
  contact_phone       varchar(20),
  visit_at            timestamptz   NOT NULL,
  note                varchar(500),
  created_by          uuid          NOT NULL REFERENCES identity.staff_users(id),
  created_at          timestamptz   NOT NULL DEFAULT now(),
  cancelled_at        timestamptz,
  CONSTRAINT appt_purpose CHECK (purpose IN ('ADVANCE', 'REGISTRATION', 'AGREEMENT', 'OTHER')),
  CONSTRAINT appt_place   CHECK (
    (place_type = 'SGK_OFFICE' AND office_id IS NOT NULL AND sub_registrar_name IS NULL)
    OR (place_type = 'SUB_REGISTRAR' AND office_id IS NULL AND length(trim(coalesce(sub_registrar_name, ''))) > 0))
);
CREATE INDEX ix_prm_appointments_deal ON prm.appointments (deal_id, visit_at);
GRANT SELECT, INSERT, UPDATE ON prm.appointments TO sgk_app_role;

-- Every money event of a deal in one shape (amount, date, mode, reference) — Layer 3 prep.
CREATE TABLE prm.money_events (
  id                uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id           uuid           NOT NULL REFERENCES prm.deals(id),
  kind              varchar(20)    NOT NULL,
  stage_no          smallint,                                   -- GPI payment stage 1–4
  return_id         uuid,                                       -- GPI return paid (Phase 4)
  amount            numeric(14, 2) NOT NULL,
  paid_on           date           NOT NULL,
  mode              varchar(10)    NOT NULL,
  reference         varchar(80),                                -- receipt no. / UTR / cheque no.
  receipt_file_id   uuid           REFERENCES prm.files(id),
  note              varchar(500),
  recorded_by       uuid           NOT NULL REFERENCES identity.staff_users(id),
  created_at        timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT money_kind   CHECK (kind IN ('ADVANCE', 'STAGE_PAYMENT', 'COMMISSION_PAYOUT', 'RETURN_PAYOUT')),
  CONSTRAINT money_mode   CHECK (mode IN ('CASH', 'CHEQUE', 'DD', 'NEFT', 'RTGS', 'IMPS', 'UPI', 'OTHER')),
  CONSTRAINT money_amount CHECK (amount > 0)
);
CREATE INDEX ix_prm_money_deal ON prm.money_events (deal_id, paid_on);
GRANT SELECT, INSERT ON prm.money_events TO sgk_app_role;

-- Registration and Agreement, recorded in order after the Advance.
CREATE TABLE prm.milestones (
  deal_id      uuid          NOT NULL REFERENCES prm.deals(id),
  step         varchar(20)   NOT NULL,
  done_on      date          NOT NULL,
  reference    varchar(80),                                    -- registration number
  file_id      uuid          REFERENCES prm.files(id),
  recorded_by  uuid          NOT NULL REFERENCES identity.staff_users(id),
  created_at   timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, step),
  CONSTRAINT milestone_step CHECK (step IN ('REGISTRATION', 'AGREEMENT'))
);
GRANT SELECT, INSERT ON prm.milestones TO sgk_app_role;

-- Commission of a closed deal: slab rate on the final amount, TDS from PRM settings, paid to the partner's bank account.
CREATE TABLE prm.commissions (
  deal_id        uuid           PRIMARY KEY REFERENCES prm.deals(id),
  base_amount    numeric(14, 2) NOT NULL,
  rate_percent   numeric(5, 2)  NOT NULL,
  gross          numeric(14, 2) NOT NULL,
  tds_percent    numeric(5, 2)  NOT NULL,
  tds_amount     numeric(14, 2) NOT NULL,
  net            numeric(14, 2) NOT NULL,
  status         varchar(10)    NOT NULL DEFAULT 'DUE',
  paid_on        date,
  utr            varchar(40),
  paid_by        uuid           REFERENCES identity.staff_users(id),
  bank_snapshot  jsonb,                                        -- the account it was paid to (holder, IFSC, last 4)
  created_at     timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT commission_status CHECK (status IN ('DUE', 'PAID')),
  CONSTRAINT commission_paid   CHECK ((status = 'PAID') = (paid_on IS NOT NULL AND utr IS NOT NULL)),
  CONSTRAINT commission_math   CHECK (net = gross - tds_amount AND gross >= 0 AND tds_amount >= 0)
);
GRANT SELECT, INSERT, UPDATE ON prm.commissions TO sgk_app_role;

-- The partner's bank account for commission (plan: partner records gain account no., IFSC, holder name).
CREATE TABLE prm.partner_bank (
  growth_partner_id  uuid          PRIMARY KEY REFERENCES partner.growth_partners(id),
  holder_name        varchar(120)  NOT NULL,
  account_number     varchar(20)   NOT NULL,
  ifsc               char(11)      NOT NULL,
  bank_name          varchar(120),
  updated_at         timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT bank_account CHECK (account_number ~ '^[0-9]{9,18}$'),
  CONSTRAINT bank_ifsc    CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$')
);
GRANT SELECT, INSERT, UPDATE ON prm.partner_bank TO sgk_app_role;
