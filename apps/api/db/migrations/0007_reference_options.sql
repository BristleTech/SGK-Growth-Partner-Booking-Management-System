-- Phase 3 — option lists (Schema V1.2 §4.5). Seeded ONLY with the KYC rejection reasons (P3-3 = A, P3-19).
-- Other lists (meeting purposes, outcomes, special requirements, ...) are added in their own phases.

CREATE TYPE master.reference_list_key AS ENUM (
  'MEETING_PURPOSE', 'MEETING_OUTCOME', 'REJECTION_REASON', 'CANCELLATION_REASON',
  'BLOCK_REASON', 'KYC_REJECTION_REASON', 'SPECIAL_REQUIREMENT'
);

CREATE TABLE master.reference_options (
  id                            uuid                       PRIMARY KEY DEFAULT gen_random_uuid(),
  list_key                      master.reference_list_key  NOT NULL,
  code                          varchar(40)                NOT NULL,
  label                         varchar(80)                NOT NULL,
  requires_text                 boolean                    NOT NULL DEFAULT false,
  requires_presentation_screen  boolean                    NOT NULL DEFAULT false,
  display_order                 smallint                   NOT NULL DEFAULT 0,
  is_active                     boolean                    NOT NULL DEFAULT true,
  created_at                    timestamptz                NOT NULL DEFAULT now(),
  UNIQUE (list_key, code)
);

INSERT INTO master.reference_options (list_key, code, label, display_order) VALUES
  ('KYC_REJECTION_REASON', 'DOCUMENT_UNCLEAR',              'Document unclear or unreadable', 1),
  ('KYC_REJECTION_REASON', 'DETAILS_DO_NOT_MATCH',          'Details do not match',           2),
  ('KYC_REJECTION_REASON', 'PROFILE_PICTURE_NOT_ACCEPTABLE','Profile picture not acceptable', 3),
  ('KYC_REJECTION_REASON', 'OTHER',                         'Other',                          4);

GRANT SELECT ON master.reference_options TO sgk_app_role;
