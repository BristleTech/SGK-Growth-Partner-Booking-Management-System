-- Phase 5 — reusable Guest records (Schema V1.2 §7.1; C14, C27). One record per +91 mobile.
CREATE SCHEMA IF NOT EXISTS guest;

CREATE TABLE guest.guests (
  id             uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile_e164    varchar(16)  NOT NULL UNIQUE,
  full_name      varchar(120) NOT NULL,                 -- canonical name; never overwritten automatically (P5-5)
  email          varchar(254),
  first_seen_at  timestamptz  NOT NULL DEFAULT now(),
  last_seen_at   timestamptz  NOT NULL DEFAULT now(),
  name_history   jsonb        NOT NULL DEFAULT '[]'::jsonb, -- different names entered for this mobile (P5-5), for Admin later
  CONSTRAINT guest_mobile_format CHECK (mobile_e164 ~ '^\+91[6-9][0-9]{9}$')
);

GRANT USAGE ON SCHEMA guest TO sgk_app_role;
GRANT SELECT, INSERT, UPDATE ON guest.guests TO sgk_app_role;
