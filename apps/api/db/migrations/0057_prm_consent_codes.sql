-- PRM: the landowner and every investor accept by an email code (decisions of 18 Dec 2026).
-- 1. The landowner's email, and the price SGK and the landowner agreed in person ("accepted price"). The partner sends
--    the landowner a code and types it in; when it matches, the landowner has accepted that price. The Advance can be
--    recorded only after that.
-- 2. Each investor (co-investor) has an email and accepts the amount and their share the same way, before the partner
--    can submit the investment. A changed amount, share or email clears the acceptance.
-- 3. BDM coordinates: writes notes on a deal and sends it to a team (Internal, Legal, Accounts) with a message.

ALTER TABLE prm.gpl_details
  ADD COLUMN owner_email            varchar(254),
  ADD COLUMN accepted_price         numeric(14, 2),
  ADD COLUMN accepted_price_note    varchar(500),
  ADD COLUMN accepted_price_by      uuid REFERENCES identity.staff_users(id),
  ADD COLUMN accepted_price_at      timestamptz,
  ADD COLUMN price_accepted_at      timestamptz,           -- the landowner's code matched
  ADD COLUMN price_accepted_email   varchar(254),
  ADD CONSTRAINT gpl_accepted_price CHECK (accepted_price IS NULL OR accepted_price > 0);

ALTER TABLE prm.co_investors
  ADD COLUMN email            varchar(254),
  ADD COLUMN accepted_at      timestamptz,                 -- the investor's code matched
  ADD COLUMN accepted_amount  numeric(14, 2),              -- what they accepted (their part of the investment)
  ADD COLUMN accepted_share   numeric(5, 2),
  ADD COLUMN accepted_email   varchar(254);

-- One row per code sent. The code itself is never stored, only its keyed hash. subject = 'LANDOWNER' or the
-- co-investor's id. terms = what the person is accepting (shown in the email and kept for the record).
CREATE TABLE prm.consent_codes (
  id           uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id      uuid          NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  subject      varchar(40)   NOT NULL,
  email        varchar(254)  NOT NULL,
  code_hash    varchar(128)  NOT NULL,
  terms        jsonb         NOT NULL,
  attempts     smallint      NOT NULL DEFAULT 0,
  expires_at   timestamptz   NOT NULL,
  consumed_at  timestamptz,
  created_at   timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX ix_prm_consent_codes ON prm.consent_codes (deal_id, subject, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON prm.consent_codes TO sgk_app_role;

INSERT INTO identity.permissions (id, code, description, grantable_to_staff) VALUES
  (40, 'prm.coordinate', 'Coordinate deals: internal notes and send a deal to a team (BDM)', false);
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, 40 FROM identity.roles r WHERE r.code IN ('ADMIN', 'SUB_ADMIN', 'BDM');
