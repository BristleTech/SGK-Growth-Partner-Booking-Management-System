-- GP PRM: every investor on a GPI investment names a nominee (bug notes of 18 Dec 2026): name, relation, mobile, and the
-- nominee's KYC — photo, Aadhaar (last 4 digits typed) and PAN card. Required before the investment is sent to SGK.
-- The nominee's files sit on the investor's row (prm.files.co_investor_id) with their own kinds.

ALTER TYPE prm.file_kind ADD VALUE 'NOMINEE_PHOTO';
ALTER TYPE prm.file_kind ADD VALUE 'NOMINEE_AADHAAR';
ALTER TYPE prm.file_kind ADD VALUE 'NOMINEE_PAN';

ALTER TABLE prm.co_investors
  ADD COLUMN nominee_name         varchar(120),
  ADD COLUMN nominee_relation     varchar(60),
  ADD COLUMN nominee_mobile_e164  varchar(16),
  ADD CONSTRAINT coinv_nominee_mobile CHECK (nominee_mobile_e164 IS NULL OR nominee_mobile_e164 ~ '^\+91[6-9][0-9]{9}$');

-- Aadhaar files carry the last 4 digits; the nominee's Aadhaar too. (Compared as text: a new enum value cannot be used
-- in the transaction that adds it.)
ALTER TABLE prm.files DROP CONSTRAINT prm_files_aadhaar_last4;
ALTER TABLE prm.files ADD CONSTRAINT prm_files_aadhaar_last4 CHECK (
  (kind::text IN ('OWNER_AADHAAR', 'CO_INVESTOR_AADHAAR', 'NOMINEE_AADHAAR')) = (aadhaar_last4 IS NOT NULL)
  AND (aadhaar_last4 IS NULL OR aadhaar_last4 ~ '^[0-9]{4}$'));
