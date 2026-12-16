-- GP PRM (Partner Relationship Management, Layer 2), Phase 1: Foundation. Approved by the founder on 2026-12-16
-- ("SGK GP PRM: Phase 1 plan"). Growth Partners will submit land deals (GPL) and investments (GPI); SGK staff take each
-- deal from submission to close. This migration adds only the base: no partner can create a deal yet (Phase 2).
--
-- 1. Partner sign-in lasts 7 days for the whole partner panel (was 30). Partner sessions that are already open are
--    cut to 7 days from when they started, so the rule is the same for everyone from release day.
-- 2. PRM permissions. Admin has all of them. Sub Admin has all except PRM settings. MD, CEO and BDM can only view.
--    KYC files (owner and co-investor Aadhaar, PAN, photo) open clear for anyone with prm.kyc.verify (Admin, Sub Admin
--    and staff given "Verify KYC", founder decision 2026-12-16); everyone else, the partner included, sees them masked. Other staff get PRM actions one by one, ticked by an Admin
--    (identity.staff_user_permissions); only permissions marked staff_grantable can be ticked.
-- 3. The `prm` schema: deals with the single 16-status list and the allowed moves between statuses (enforced by
--    PostgreSQL), deal IDs (GPL-0001, GPI-0001; never reused), PRM settings (suggestion lists, offices, commission
--    slabs) and the partner's WhatsApp updates opt-in. TDS rate is a system setting, unset until SGK's CA gives it.

-- 1. Partner sign-in: 7 days ------------------------------------------------------------------------------------------
UPDATE platform.system_settings SET value = '7'::jsonb, updated_at = now() WHERE key = 'gp_session_days';
UPDATE identity.sessions
   SET expires_at = created_at + interval '7 days'
 WHERE subject_type = 'GROWTH_PARTNER' AND revoked_at IS NULL AND expires_at > created_at + interval '7 days';

-- 2. PRM permissions ----------------------------------------------------------------------------------------------------
ALTER TABLE identity.permissions ADD COLUMN staff_grantable boolean NOT NULL DEFAULT false;

INSERT INTO identity.permissions (id, code, description, staff_grantable) VALUES
  (26, 'prm.view',            'View PRM deals, queue and reports',                         true),
  (27, 'prm.kyc.verify',      'Open clear KYC files; verify or reject them',               true),
  (28, 'prm.review.internal', 'Internal review: approve to legal, request changes, reject', true),
  (29, 'prm.review.legal',    'Legal checklist and legal comments',                        true),
  (30, 'prm.approve',         'Final approval and sending the go-ahead',                   false),
  (31, 'prm.appointment',     'Book the office visit',                                     true),
  (32, 'prm.payment.record',  'Record Advance and GPI payment stages',                     true),
  (33, 'prm.stage.record',    'Record Registration and Agreement',                         true),
  (34, 'prm.close',           'Account entry, close and commission payout',               true),
  (35, 'prm.publish',         'Publish projects for investment',                           true),
  (36, 'prm.settings',        'PRM settings: suggestion lists, offices, slabs, TDS',       false);

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r JOIN identity.permissions p ON p.id BETWEEN 26 AND 36
 WHERE r.code = 'ADMIN'
    OR (r.code = 'SUB_ADMIN' AND p.code <> 'prm.settings')
    OR (r.code IN ('MD', 'CEO', 'BDM') AND p.code = 'prm.view');

-- Per-person grants, on top of the role's own permissions. Changing them takes effect on the person's next request.
CREATE TABLE identity.staff_user_permissions (
  staff_user_id  uuid        NOT NULL REFERENCES identity.staff_users (id),
  permission_id  smallint    NOT NULL REFERENCES identity.permissions (id),
  granted_by     uuid        NOT NULL REFERENCES identity.staff_users (id),
  granted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_user_id, permission_id)
);

CREATE FUNCTION identity.only_grantable_permissions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM identity.permissions WHERE id = NEW.permission_id AND staff_grantable) THEN
    RAISE EXCEPTION 'PERMISSION_NOT_GRANTABLE: permission % cannot be given to a person', NEW.permission_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER staff_user_permissions_grantable BEFORE INSERT OR UPDATE ON identity.staff_user_permissions
  FOR EACH ROW EXECUTE FUNCTION identity.only_grantable_permissions();

GRANT SELECT, INSERT, DELETE ON identity.staff_user_permissions TO sgk_app_role;

-- 3. The prm schema -----------------------------------------------------------------------------------------------------
CREATE SCHEMA prm;
GRANT USAGE ON SCHEMA prm TO sgk_app_role;

CREATE TYPE prm.deal_type AS ENUM ('GPL', 'GPI');
CREATE TYPE prm.deal_status AS ENUM (
  'DRAFT', 'SUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'RESUBMITTED', 'LEGAL_REVIEW',
  'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE',
  'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID', 'REJECTED', 'WITHDRAWN'
);

-- The only moves allowed between statuses. deal_type NULL = both GPL and GPI.
CREATE TABLE prm.status_transitions (
  from_status  prm.deal_status NOT NULL,
  to_status    prm.deal_status NOT NULL,
  deal_type    prm.deal_type,
  UNIQUE NULLS NOT DISTINCT (from_status, to_status, deal_type)
);
INSERT INTO prm.status_transitions (from_status, to_status, deal_type) VALUES
  ('DRAFT', 'SUBMITTED', NULL),
  ('DRAFT', 'WITHDRAWN', NULL),
  ('SUBMITTED', 'INTERNAL_REVIEW', NULL),
  ('INTERNAL_REVIEW', 'LEGAL_REVIEW', NULL),
  ('INTERNAL_REVIEW', 'CHANGES_REQUESTED', NULL),
  ('INTERNAL_REVIEW', 'REJECTED', NULL),
  -- A GPI whose project's legal checklist is already fully verified skips a second legal review.
  ('INTERNAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GPI'),
  ('CHANGES_REQUESTED', 'RESUBMITTED', NULL),
  ('RESUBMITTED', 'INTERNAL_REVIEW', NULL),
  ('LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL', NULL),
  ('LEGAL_REVIEW', 'CHANGES_REQUESTED', NULL),
  ('LEGAL_REVIEW', 'REJECTED', NULL),
  ('AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', NULL),
  ('AWAITING_FINAL_APPROVAL', 'REJECTED', NULL),
  ('GO_AHEAD_SENT', 'PARTNER_CONFIRMED', NULL),
  ('PARTNER_CONFIRMED', 'ADVANCE_DONE', NULL),
  -- Registration is for land deals only; for an investment the Advance is the first 25% payment stage.
  ('ADVANCE_DONE', 'REGISTRATION_DONE', 'GPL'),
  ('REGISTRATION_DONE', 'AGREEMENT_DONE', 'GPL'),
  ('ADVANCE_DONE', 'AGREEMENT_DONE', 'GPI'),
  ('AGREEMENT_DONE', 'CLOSED', NULL),
  ('CLOSED', 'COMMISSION_PAID', NULL);
-- Withdraw (partner or Admin, with a reason) is possible at any open status before the Advance.
INSERT INTO prm.status_transitions (from_status, to_status, deal_type)
SELECT s::prm.deal_status, 'WITHDRAWN', NULL
  FROM unnest(ARRAY['SUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'RESUBMITTED', 'LEGAL_REVIEW',
                    'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', 'PARTNER_CONFIRMED']) AS s;

-- Deal numbers: one counter per type, taken inside the submit transaction, so a number is never reused.
CREATE TABLE prm.deal_counters (
  deal_type    prm.deal_type PRIMARY KEY,
  last_number  integer       NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);
INSERT INTO prm.deal_counters (deal_type) VALUES ('GPL'), ('GPI');

CREATE FUNCTION prm.next_deal_code(t prm.deal_type) RETURNS varchar LANGUAGE sql AS $$
  UPDATE prm.deal_counters SET last_number = last_number + 1 WHERE deal_type = t
  RETURNING t::text || '-' || CASE WHEN last_number < 10000 THEN lpad(last_number::text, 4, '0') ELSE last_number::text END;
$$;

CREATE TABLE prm.deals (
  id                 uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  code               varchar(16)     UNIQUE,
  deal_type          prm.deal_type   NOT NULL,
  growth_partner_id  uuid            NOT NULL REFERENCES partner.growth_partners (id),
  name               varchar(100),
  status             prm.deal_status NOT NULL DEFAULT 'DRAFT',
  status_changed_at  timestamptz     NOT NULL DEFAULT now(),
  -- The partner's WhatsApp/SMS switch for this deal. In-app notices are always sent.
  whatsapp_updates   boolean         NOT NULL DEFAULT true,
  submitted_at       timestamptz,
  created_at         timestamptz     NOT NULL DEFAULT now(),
  updated_at         timestamptz     NOT NULL DEFAULT now(),
  -- Deals are never deleted (BR-20); archived_at hides them.
  archived_at        timestamptz,
  CONSTRAINT deal_code_once_submitted CHECK (code IS NOT NULL OR status IN ('DRAFT', 'WITHDRAWN')),
  CONSTRAINT deal_code_matches_type CHECK (code IS NULL OR code LIKE deal_type::text || '-%')
);
CREATE INDEX deals_partner_idx ON prm.deals (growth_partner_id, created_at DESC);
CREATE INDEX deals_status_idx ON prm.deals (status, status_changed_at);

CREATE FUNCTION prm.check_deal_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('DRAFT', 'SUBMITTED') THEN
      RAISE EXCEPTION 'PRM_INVALID_STATUS_MOVE: a new deal starts as DRAFT or SUBMITTED, not %', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM prm.status_transitions t
                    WHERE t.from_status = OLD.status AND t.to_status = NEW.status
                      AND (t.deal_type IS NULL OR t.deal_type = NEW.deal_type)) THEN
      RAISE EXCEPTION 'PRM_INVALID_STATUS_MOVE: % deal cannot move from % to %', NEW.deal_type, OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.status_changed_at := now();
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.deal_type IS DISTINCT FROM OLD.deal_type THEN
    RAISE EXCEPTION 'PRM_DEAL_TYPE_FIXED: a deal cannot change between GPL and GPI' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deals_status_rules BEFORE INSERT OR UPDATE ON prm.deals
  FOR EACH ROW EXECUTE FUNCTION prm.check_deal_status();

-- Suggestion lists that Admin fills project by project (GPL form "Project stage" and "Deal type").
CREATE TYPE prm.suggestion_list AS ENUM ('PROJECT_STAGE', 'DEAL_TYPE');
CREATE TABLE prm.suggestion_options (
  id          uuid                PRIMARY KEY DEFAULT gen_random_uuid(),
  list_key    prm.suggestion_list NOT NULL,
  label       varchar(80)         NOT NULL CHECK (length(trim(label)) > 0),
  sort_order  integer             NOT NULL DEFAULT 0,
  is_active   boolean             NOT NULL DEFAULT true,
  created_by  uuid                REFERENCES identity.staff_users (id),
  created_at  timestamptz         NOT NULL DEFAULT now(),
  updated_at  timestamptz         NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX suggestion_options_label_uq ON prm.suggestion_options (list_key, lower(label));

-- SGK office addresses for the office-visit appointment.
CREATE TABLE prm.offices (
  id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(80)  NOT NULL CHECK (length(trim(name)) > 0),
  address     varchar(300) NOT NULL CHECK (length(trim(address)) >= 10),
  is_active   boolean      NOT NULL DEFAULT true,
  created_by  uuid         REFERENCES identity.staff_users (id),
  created_at  timestamptz  NOT NULL DEFAULT now(),
  updated_at  timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX offices_name_uq ON prm.offices (lower(name));

-- Commission slabs, one table per deal type. Base: final agreed land price (GPL) or the investment amount (GPI).
-- Amounts in whole rupees. max_value_rupees NULL = no upper limit. Active slabs of one type must not overlap
-- (checked by the API, which can say which slab clashes).
CREATE TABLE prm.commission_slabs (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_type         prm.deal_type NOT NULL,
  min_value_rupees  bigint        NOT NULL CHECK (min_value_rupees >= 0),
  max_value_rupees  bigint,
  percent           numeric(5,2)  NOT NULL CHECK (percent > 0 AND percent <= 100),
  is_active         boolean       NOT NULL DEFAULT true,
  created_by        uuid          REFERENCES identity.staff_users (id),
  created_at        timestamptz   NOT NULL DEFAULT now(),
  updated_at        timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT slab_range CHECK (max_value_rupees IS NULL OR max_value_rupees > min_value_rupees)
);

-- The partner's answer to "Send me WhatsApp updates" (Meta requires an opt-in). Asked once, on first opening PRM.
CREATE TABLE prm.partner_preferences (
  growth_partner_id  uuid         PRIMARY KEY REFERENCES partner.growth_partners (id),
  whatsapp_opt_in    boolean      NOT NULL,
  consent_text       varchar(500) NOT NULL,
  answered_at        timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now()
);

GRANT SELECT ON prm.status_transitions TO sgk_app_role;
GRANT SELECT, UPDATE ON prm.deal_counters TO sgk_app_role;
GRANT SELECT, INSERT, UPDATE ON prm.deals, prm.suggestion_options, prm.offices, prm.commission_slabs,
  prm.partner_preferences TO sgk_app_role;

-- TDS on commission payouts: percent from SGK's CA. null = not set yet (payouts will be refused until it is).
INSERT INTO platform.system_settings (key, value) VALUES ('prm_tds_percent', 'null'::jsonb);
