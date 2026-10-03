-- Phase 3 — KYC documents (Schema V1.2 §6.1; founder decisions C35, P3-2 = A, D04, D05 = A).
-- No document-number column: KYC document numbers are not collected (D05 = A).
-- No per-document rejection reason: Admin decides on the whole application (P3-2 = A).

CREATE TYPE partner.kyc_document_type       AS ENUM ('AADHAAR', 'PAN', 'DRIVING_LICENCE', 'VOTER_ID');
CREATE TYPE partner.kyc_verification_status AS ENUM ('UPLOADED', 'VERIFIED', 'REJECTED');

CREATE TABLE partner.kyc_documents (
  id                   uuid                            PRIMARY KEY DEFAULT gen_random_uuid(),
  growth_partner_id    uuid                            NOT NULL REFERENCES partner.growth_partners(id),
  document_type        partner.kyc_document_type       NOT NULL,
  storage_key          varchar(255)                    NOT NULL UNIQUE,   -- private storage only; never a public URL
  original_filename    varchar(255)                    NOT NULL,
  mime_type            varchar(80)                     NOT NULL,
  file_size_bytes      integer                         NOT NULL,
  sha256               char(64)                        NOT NULL,
  verification_status  partner.kyc_verification_status NOT NULL DEFAULT 'UPLOADED',
  is_current           boolean                         NOT NULL DEFAULT true,  -- false once replaced or removed (kept for audit)
  uploaded_at          timestamptz                     NOT NULL DEFAULT now(),
  verified_at          timestamptz,
  verified_by          uuid                            REFERENCES identity.staff_users(id),
  replaced_at          timestamptz,
  CONSTRAINT kyc_mime_allowed  CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  CONSTRAINT kyc_size_positive CHECK (file_size_bytes > 0),
  CONSTRAINT kyc_verified_has_actor CHECK (verification_status <> 'VERIFIED' OR verified_at IS NOT NULL)
);
-- At most one current document of each type per partner.
CREATE UNIQUE INDEX ux_kyc_current_type ON partner.kyc_documents (growth_partner_id, document_type) WHERE is_current;
CREATE INDEX ix_kyc_partner ON partner.kyc_documents (growth_partner_id);

GRANT SELECT, INSERT, UPDATE ON partner.kyc_documents TO sgk_app_role;
