-- Registration form V2 (Bhargav's design, 2026-12-08): the two-step "Register as a Growth Partner" form.
--
-- 1. Two more document kinds are uploaded at registration: the bank proof for commission payout (cancelled cheque,
--    passbook first page or bank statement) and the partner's signature. They live in partner.kyc_documents with the
--    same private, encrypted storage, content checks, virus scan and audited view-only links as identity documents.
--    They are NOT identity documents: the "at least N identity documents" rule counts only AADHAAR, PAN,
--    DRIVING_LICENCE and VOTER_ID.
ALTER TYPE partner.kyc_document_type ADD VALUE IF NOT EXISTS 'BANK_PROOF';
ALTER TYPE partner.kyc_document_type ADD VALUE IF NOT EXISTS 'SIGNATURE';

-- 2. The extra registration details, one row per partner registered with the V2 form. Partners registered earlier
--    have no row. This replaces founder decision D05 = A for new registrations: the form now asks for the PAN number
--    and the LAST 4 digits of Aadhaar only (never the full Aadhaar number).
CREATE TABLE partner.registration_details (
  growth_partner_id    uuid          PRIMARY KEY REFERENCES partner.growth_partners(id),
  father_name          varchar(120)  NOT NULL,
  date_of_birth        date          NOT NULL,
  alt_mobile_e164      varchar(16),
  address_line         varchar(300)  NOT NULL,
  city                 varchar(80)   NOT NULL,
  district             varchar(80)   NOT NULL,
  state                varchar(80)   NOT NULL,
  pin_code             char(6)       NOT NULL,
  linkedin             varchar(300),
  website              varchar(300),
  qualification        varchar(120)  NOT NULL,
  organisation         varchar(120)  NOT NULL,
  designation          varchar(120)  NOT NULL,
  industry             varchar(120)  NOT NULL,
  experience           varchar(120)  NOT NULL,
  pan_number           char(10)      NOT NULL,
  aadhaar_last4        char(4)       NOT NULL,
  nominee_name         varchar(120)  NOT NULL,
  nominee_relation     varchar(20)   NOT NULL,
  nominee_mobile_e164  varchar(16)   NOT NULL,
  -- What the partner ticked, and when. The exact wording is in growth_partners.consent_text; agreement_version names
  -- the Terms and NDA summary shown on the form.
  bank_declared_at     timestamptz   NOT NULL,
  terms_accepted_at    timestamptz   NOT NULL,
  nda_accepted_at      timestamptz   NOT NULL,
  declared_at          timestamptz   NOT NULL,
  agreement_version    varchar(40)   NOT NULL,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  updated_at           timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT rd_pan_format      CHECK (pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  CONSTRAINT rd_aadhaar4_format CHECK (aadhaar_last4 ~ '^[0-9]{4}$'),
  CONSTRAINT rd_pin_format      CHECK (pin_code ~ '^[1-9][0-9]{5}$'),
  CONSTRAINT rd_alt_mobile      CHECK (alt_mobile_e164 IS NULL OR alt_mobile_e164 ~ '^\+91[6-9][0-9]{9}$'),
  CONSTRAINT rd_nominee_mobile  CHECK (nominee_mobile_e164 ~ '^\+91[6-9][0-9]{9}$')
);

GRANT SELECT, INSERT, UPDATE ON partner.registration_details TO sgk_app_role;
