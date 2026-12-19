-- GP PRM follow-ups (user decisions 17 Dec 2026):
--   * Physical stages show ✓ / ✗ / on-hold. ✓ comes from recording the step; staff may mark the current step Failed or On hold
--     with a note and an optional proof image (prm.stage_marks). Recording the step clears the mark.
--   * Money is not moved inside the panel: each recorded investment payment or return carries a status — Success, Failed or
--     On hold — with proof of the transaction (receipt / status image). Only Success counts as paid.
--   * Nominee: the partner names a nominee with their own consent. It is used only after SGK records the partner's death
--     (with proof); then commission is paid to the nominee's account.

CREATE TABLE prm.stage_marks (
  deal_id        uuid          NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  step           varchar(16)   NOT NULL,
  mark           varchar(8)    NOT NULL,
  note           varchar(500)  NOT NULL,
  proof_file_id  uuid          REFERENCES prm.files(id),
  marked_by      uuid          NOT NULL REFERENCES identity.staff_users(id),
  marked_at      timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, step),
  CONSTRAINT stage_mark_step CHECK (step IN ('ADVANCE', 'REGISTRATION', 'AGREEMENT', 'CLOSE', 'PAYOUT')),
  CONSTRAINT stage_mark_mark CHECK (mark IN ('FAILED', 'HOLD'))
);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.stage_marks TO sgk_app_role;

ALTER TABLE prm.money_events
  ADD COLUMN status            varchar(8)  NOT NULL DEFAULT 'SUCCESS',
  ADD COLUMN status_changed_at timestamptz,
  ADD CONSTRAINT money_status CHECK (status IN ('SUCCESS', 'FAILED', 'HOLD'));
-- A Failed / On-hold stage payment or return is updated in place when it is later settled.
GRANT UPDATE ON prm.money_events TO sgk_app_role;

CREATE TABLE prm.partner_nominee (
  growth_partner_id    uuid          PRIMARY KEY REFERENCES partner.growth_partners(id),
  full_name            varchar(120)  NOT NULL,
  relation             varchar(60)   NOT NULL,
  mobile_e164          varchar(16),
  holder_name          varchar(120),
  account_number       varchar(18),
  ifsc                 varchar(11),
  bank_name            varchar(120),
  consent_at           timestamptz   NOT NULL,                 -- the primary partner's own consent
  updated_at           timestamptz   NOT NULL DEFAULT now(),
  death_recorded_at    timestamptz,
  death_recorded_by    uuid          REFERENCES identity.staff_users(id),
  death_proof_file_id  uuid          REFERENCES prm.files(id),
  death_note           varchar(500),
  CONSTRAINT nominee_mobile  CHECK (mobile_e164 IS NULL OR mobile_e164 ~ '^\+91[6-9][0-9]{9}$'),
  CONSTRAINT nominee_account CHECK (account_number IS NULL OR account_number ~ '^[0-9]{9,18}$'),
  CONSTRAINT nominee_ifsc    CHECK (ifsc IS NULL OR ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  CONSTRAINT nominee_bank    CHECK ((account_number IS NULL) = (ifsc IS NULL) AND (account_number IS NULL) = (holder_name IS NULL)),
  CONSTRAINT nominee_death   CHECK ((death_recorded_at IS NULL) = (death_proof_file_id IS NULL))
);
GRANT SELECT, INSERT, UPDATE ON prm.partner_nominee TO sgk_app_role;

-- The death certificate behind "Record partner's death" (Admin / Sub Admin only).
ALTER TYPE prm.file_kind ADD VALUE 'DEATH_CERTIFICATE';
