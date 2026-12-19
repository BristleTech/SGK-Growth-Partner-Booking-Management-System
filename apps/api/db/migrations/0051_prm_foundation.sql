-- GP PRM (Layer 2), Phase 1 "Foundation", part 2 of 2 (part 1, 0050, adds the role names).
-- Source: "SGK GP PRM (Layer 2) understanding and build plan" (16 Dec 2026), the PRM screen designs and the founder's
-- answers of 17 Dec 2026. PRM lives in its own schema (prm) so the booking tables are not touched.
--
-- 1. Staff: three PRM roles (Internal team, Legal, Accounts) and one permission per PRM action. Admin gives each
--    PRM staff member only the actions they are fit for (identity.staff_user_permissions). Final approval and the
--    go-ahead stay with Admin and Sub Admin only; MD, CEO and BDM see PRM read-only.
-- 2. Partners: sign-in lasts 7 days (was 30), for the whole partner panel including cabin booking.
-- 3. prm schema: deals with one status list and GPL-/GPI- numbering, PRM files (land documents, owner and co-investor
--    KYC, site photo, selfie, receipts, agreements), suggestion lists, office addresses, commission slabs, and the
--    partner's one-time WhatsApp choice.

-- ---------- 1. roles and permissions ----------
INSERT INTO identity.roles (id, code, label) VALUES
  (7, 'INTERNAL', 'Internal team'), (8, 'LEGAL', 'Legal'), (9, 'ACCOUNTS', 'Accounts');

-- Which permissions Admin may give to one PRM staff member (ticks on the Staff page). The rest come only with a role.
ALTER TABLE identity.permissions ADD COLUMN grantable_to_staff boolean NOT NULL DEFAULT false;

INSERT INTO identity.permissions (id, code, description, grantable_to_staff) VALUES
  (26, 'prm.view',                  'See Projects (PRM)',                                          false),
  (27, 'prm.review.internal',       'Internal review of deals',                                    true),
  (28, 'prm.kyc.verify',            'Verify owner and co-investor KYC (opens the full Aadhaar)',   true),
  (29, 'prm.legal.checklist',       'Legal checklist',                                             true),
  (30, 'prm.final_approve',         'Final approval and go-ahead (Admin and Sub Admin only)',      false),
  (31, 'prm.appointment.book',      'Book the office visit',                                       true),
  (32, 'prm.record.payments',       'Record Advance and payments',                                 true),
  (33, 'prm.record.registration',   'Record Registration and Agreement',                           true),
  (34, 'prm.close',                 'Account entry and close deal',                                true),
  (35, 'prm.commission.payout',     'Record commission payout',                                    true),
  (36, 'prm.projects.publish',      'Publish investment projects',                                 true),
  (37, 'prm.schedule.manage',       'Set payment-stage dates and return schedules',                true),
  (38, 'prm.reports',               'PRM reports and Excel',                                       true),
  (39, 'prm.settings',              'PRM settings (lists, offices, commission slabs, TDS)',        false);

-- Admin: every PRM action. Sub Admin: every PRM action except PRM settings (same line as booking settings, 0047).
-- MD, CEO, BDM and the three PRM roles: view only by role; the PRM roles get their actions per person.
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r JOIN identity.permissions p ON p.code LIKE 'prm.%'
 WHERE r.code = 'ADMIN'
    OR (r.code = 'SUB_ADMIN' AND p.code <> 'prm.settings')
    OR (r.code IN ('MD', 'CEO', 'BDM', 'INTERNAL', 'LEGAL', 'ACCOUNTS') AND p.code = 'prm.view');

-- Per-person PRM actions. Only for staff whose role is INTERNAL, LEGAL or ACCOUNTS, and only grantable permissions
-- (checked in StaffService). Removing an action deletes its row; the change is in the audit log.
CREATE TABLE identity.staff_user_permissions (
  staff_user_id  uuid        NOT NULL REFERENCES identity.staff_users(id),
  permission_id  smallint    NOT NULL REFERENCES identity.permissions(id),
  granted_by     uuid        NOT NULL REFERENCES identity.staff_users(id),
  granted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_user_id, permission_id)
);
GRANT SELECT, INSERT, DELETE ON identity.staff_user_permissions TO sgk_app_role;

-- PRM staff handle KYC and money: they set up the authenticator app like Admin and the leaders.
UPDATE platform.system_settings
   SET value = value || '["INTERNAL", "LEGAL", "ACCOUNTS"]'::jsonb, updated_at = now()
 WHERE key = 'staff_second_factor_roles' AND NOT value ? 'INTERNAL';

-- ---------- 2. partner sign-in: 7 days (decision 1, 16 Dec 2026) ----------
UPDATE platform.system_settings SET value = '7', updated_at = now() WHERE key = 'gp_session_days';
-- Partner sessions already open end at most 7 days after they started, so the new rule applies to everyone at once.
UPDATE identity.sessions SET expires_at = created_at + interval '7 days'
 WHERE subject_type = 'GROWTH_PARTNER' AND revoked_at IS NULL AND expires_at > created_at + interval '7 days';

-- ---------- 3. prm schema ----------
CREATE SCHEMA IF NOT EXISTS prm;
GRANT USAGE ON SCHEMA prm TO sgk_app_role;

CREATE TYPE prm.deal_type AS ENUM ('GPL', 'GPI');

-- The one status list (decision 8), drafted from the Workflow document's statuses plus "Final approval".
-- GPL: SUBMITTED → INTERNAL_REVIEW → LEGAL_REVIEW → AWAITING_FINAL_APPROVAL → GO_AHEAD_SENT → PARTNER_CONFIRMED
--      → ADVANCE_DONE → REGISTRATION_DONE → AGREEMENT_DONE → CLOSED → COMMISSION_PAID.
-- GPI: same, without LEGAL_REVIEW (the project's checklist is verified before it is published) and without
--      REGISTRATION_DONE (decision 10). The Advance is the first payment stage.
-- Side paths: CHANGES_REQUESTED → RESUBMITTED (same ID), REJECTED, WITHDRAWN. DRAFT is the partner's unsent form.
CREATE TYPE prm.deal_status AS ENUM (
  'DRAFT', 'SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL',
  'GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE', 'CLOSED',
  'COMMISSION_PAID', 'REJECTED', 'WITHDRAWN'
);

-- Deal IDs: GPL-0001 / GPI-0001, four digits at least and longer when needed (no limit at 999 or 9999).
CREATE SEQUENCE prm.gpl_number_seq START 1 NO CYCLE;
CREATE SEQUENCE prm.gpi_number_seq START 1 NO CYCLE;
GRANT USAGE ON SEQUENCE prm.gpl_number_seq, prm.gpi_number_seq TO sgk_app_role;

-- The next ID for a deal type. Called once, when the deal is first submitted, so drafts never use up a number.
CREATE FUNCTION prm.next_deal_code(t prm.deal_type) RETURNS varchar LANGUAGE sql VOLATILE AS $$
  SELECT t::text || '-' || lpad((CASE WHEN t = 'GPL' THEN nextval('prm.gpl_number_seq') ELSE nextval('prm.gpi_number_seq') END)::text, 4, '0');
$$;
GRANT EXECUTE ON FUNCTION prm.next_deal_code(prm.deal_type) TO sgk_app_role;

-- One row per land deal or investment. The GPL and GPI details are added with their forms (Phases 2 and 4).
CREATE TABLE prm.deals (
  id                 uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_type          prm.deal_type    NOT NULL,
  deal_code          varchar(20)      UNIQUE,                      -- set on first submission
  growth_partner_id  uuid             NOT NULL REFERENCES partner.growth_partners(id),
  title              varchar(160)     NOT NULL,
  status             prm.deal_status  NOT NULL DEFAULT 'DRAFT',
  whatsapp_updates   boolean          NOT NULL DEFAULT true,       -- per-deal toggle; only used if the partner opted in
  submitted_at       timestamptz,
  status_changed_at  timestamptz      NOT NULL DEFAULT now(),
  created_at         timestamptz      NOT NULL DEFAULT now(),
  updated_at         timestamptz      NOT NULL DEFAULT now(),
  CONSTRAINT deals_code_format   CHECK (deal_code IS NULL OR deal_code ~ '^(GPL|GPI)-[0-9]{4,}$'),
  CONSTRAINT deals_code_type     CHECK (deal_code IS NULL OR left(deal_code, 3) = deal_type::text),
  CONSTRAINT deals_code_when_sent CHECK ((status = 'DRAFT') OR deal_code IS NOT NULL)
);
CREATE INDEX ix_prm_deals_partner ON prm.deals (growth_partner_id, created_at DESC);
CREATE INDEX ix_prm_deals_status ON prm.deals (status, status_changed_at);
GRANT SELECT, INSERT, UPDATE ON prm.deals TO sgk_app_role;
GRANT DELETE ON prm.deals TO sgk_app_role;   -- only drafts are deleted (checked in code)

-- PRM files, kept in the same encrypted private store as partner KYC (virus-scanned, content-type checked).
CREATE TYPE prm.file_kind AS ENUM (
  'LAND_DOCUMENT', 'OWNER_PHOTO', 'OWNER_AADHAAR', 'OWNER_PAN', 'SITE_PHOTO', 'SELFIE',
  'CO_INVESTOR_PHOTO', 'CO_INVESTOR_AADHAAR', 'CO_INVESTOR_PAN',
  'RECEIPT', 'REGISTRATION_DOCUMENT', 'AGREEMENT', 'REVIEW_ATTACHMENT', 'PROJECT_DOCUMENT'
);
CREATE TABLE prm.files (
  id                  uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id             uuid           REFERENCES prm.deals(id),
  growth_partner_id   uuid           REFERENCES partner.growth_partners(id),  -- the partner who uploaded it, if any
  kind                prm.file_kind  NOT NULL,
  storage_key         varchar(255)   NOT NULL UNIQUE,
  mime_type           varchar(100)   NOT NULL,
  original_filename   varchar(255)   NOT NULL,
  size_bytes          integer        NOT NULL,
  sha256              char(64)       NOT NULL,                 -- also used by the "project already exists" check
  aadhaar_last4       char(4),                                 -- typed by the uploader; shown instead of the image
  captured_at         timestamptz,                             -- site photo / selfie: time from the camera
  latitude            numeric(9, 6),
  longitude           numeric(9, 6),
  accuracy_m          numeric(8, 1),
  is_live_capture     boolean,                                 -- false = picked from the gallery ("not live")
  uploaded_by_type    identity.actor_type NOT NULL,
  uploaded_by_id      uuid           NOT NULL,
  created_at          timestamptz    NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  CONSTRAINT prm_files_size CHECK (size_bytes > 0),
  CONSTRAINT prm_files_aadhaar_last4 CHECK (
    (kind IN ('OWNER_AADHAAR', 'CO_INVESTOR_AADHAAR')) = (aadhaar_last4 IS NOT NULL) AND (aadhaar_last4 IS NULL OR aadhaar_last4 ~ '^[0-9]{4}$')),
  CONSTRAINT prm_files_gps CHECK ((latitude IS NULL) = (longitude IS NULL))
);
CREATE INDEX ix_prm_files_deal ON prm.files (deal_id) WHERE removed_at IS NULL;
CREATE INDEX ix_prm_files_sha ON prm.files (sha256) WHERE removed_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON prm.files TO sgk_app_role;

-- Suggestion lists for the GPL form (decision 6). The partner may also type their own value.
CREATE TABLE prm.suggestion_options (
  id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  list_key    varchar(30)  NOT NULL,
  label       varchar(80)  NOT NULL,
  sort_order  smallint     NOT NULL DEFAULT 0,
  is_active   boolean      NOT NULL DEFAULT true,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  updated_at  timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT suggestion_list_key CHECK (list_key IN ('PROJECT_STAGE', 'DEAL_TYPE'))
);
CREATE UNIQUE INDEX ux_prm_suggestion_label ON prm.suggestion_options (list_key, lower(label));
GRANT SELECT, INSERT, UPDATE ON prm.suggestion_options TO sgk_app_role;

-- SGK office addresses for the office-visit banner. A Sub-Registrar office is typed by name only when booking.
CREATE TABLE prm.offices (
  id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  name           varchar(120)  NOT NULL,
  address        varchar(400)  NOT NULL,
  contact_phone  varchar(20),
  map_url        varchar(500),
  is_active      boolean       NOT NULL DEFAULT true,
  created_at     timestamptz   NOT NULL DEFAULT now(),
  updated_at     timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT offices_map_url CHECK (map_url IS NULL OR map_url ~ '^https://')
);
CREATE UNIQUE INDEX ux_prm_office_name ON prm.offices (lower(name));
GRANT SELECT, INSERT, UPDATE ON prm.offices TO sgk_app_role;

-- Commission slabs, separate for GPL (base: final agreed land price) and GPI (base: investment amount) (decision 7).
-- A slab covers amounts above min_amount up to and including max_amount (no max = and above).
CREATE TABLE prm.commission_slabs (
  id            uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_type     prm.deal_type  NOT NULL,
  min_amount    numeric(14, 2) NOT NULL DEFAULT 0,
  max_amount    numeric(14, 2),
  rate_percent  numeric(5, 2)  NOT NULL,
  created_at    timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT slabs_range CHECK (min_amount >= 0 AND (max_amount IS NULL OR max_amount > min_amount)),
  CONSTRAINT slabs_rate  CHECK (rate_percent > 0 AND rate_percent <= 100)
);
GRANT SELECT, INSERT, DELETE ON prm.commission_slabs TO sgk_app_role;   -- saved as a whole set per deal type
-- Starting values from the PRM screen designs; Admin confirms or changes them in PRM settings.
INSERT INTO prm.commission_slabs (deal_type, min_amount, max_amount, rate_percent) VALUES
  ('GPL', 0, 30000000, 3), ('GPL', 30000000, NULL, 4),
  ('GPI', 0, 30000000, 1.5), ('GPI', 30000000, NULL, 2);

-- The partner's one-time "Send me WhatsApp updates" choice (Meta needs the partner's opt-in).
CREATE TABLE prm.partner_preferences (
  growth_partner_id  uuid        PRIMARY KEY REFERENCES partner.growth_partners(id),
  whatsapp_opt_in    boolean     NOT NULL,
  answered_at        timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON prm.partner_preferences TO sgk_app_role;

-- PRM settings (Admin, PRM settings page). TDS rate comes from SGK's CA; 5% is the value shown in the designs.
INSERT INTO platform.system_settings (key, value) VALUES
  ('prm_tds_percent',              '5'),
  ('prm_land_doc_max_bytes',       '20971520'),   -- 20 MB per land document
  ('prm_land_doc_max_files',       '10'),
  ('prm_kyc_max_bytes',            '5242880'),    -- owner / co-investor photo, Aadhaar, PAN: 5 MB, like partner KYC
  ('prm_go_ahead_reminder_days',   '[7, 14]'),    -- decision 14
  ('prm_go_ahead_withdraw_day',    '15');
