-- Phase 2 — identity (Schema V1.2 §14) and Growth Partner records (§5.1, founder decision P2-1 = A).
-- growth_partners is created now so partner OTP login can be tested with test partners;
-- registration, KYC and activation (which fill it) arrive in Phase 3.

CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS partner;

-- ---------- enums ----------
CREATE TYPE identity.staff_role  AS ENUM ('ADMIN', 'RECEPTION', 'MD', 'CEO', 'BDM');
CREATE TYPE identity.actor_type  AS ENUM ('GROWTH_PARTNER', 'STAFF', 'SYSTEM_JOB', 'PUBLIC');
-- STAFF_SECOND_FACTOR is not used: C11 chose an authenticator app (TOTP), not SMS codes.
CREATE TYPE identity.otp_purpose AS ENUM ('GP_LOGIN', 'GP_REGISTRATION');

CREATE TYPE partner.gp_status     AS ENUM ('PENDING_ACTIVATION', 'ACTIVE', 'REJECTED');
CREATE TYPE partner.gp_kyc_status AS ENUM ('SUBMITTED_AWAITING_REVIEW', 'RESUBMITTED_AWAITING_REVIEW', 'VERIFIED', 'REJECTED');
CREATE TYPE partner.gender        AS ENUM ('MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY');

-- ---------- §14.1 staff_users ----------
CREATE TABLE identity.staff_users (
  id                      uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name               varchar(120) NOT NULL,
  email                   varchar(254) NOT NULL,
  mobile_e164             varchar(16)  UNIQUE,
  password_hash           varchar(255) NOT NULL,
  second_factor_required  boolean      NOT NULL DEFAULT false,
  totp_secret_encrypted   bytea,
  totp_confirmed_at       timestamptz,               -- technical: set when authenticator enrolment is confirmed (C11)
  is_active               boolean      NOT NULL DEFAULT true,
  failed_login_count      smallint     NOT NULL DEFAULT 0,
  locked_until            timestamptz,
  last_login_at           timestamptz,
  created_at              timestamptz  NOT NULL DEFAULT now(),
  updated_at              timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT staff_mobile_format CHECK (mobile_e164 IS NULL OR mobile_e164 ~ '^\+91[6-9][0-9]{9}$'),
  CONSTRAINT staff_password_is_argon2id CHECK (password_hash LIKE '$argon2id$%')
);
CREATE UNIQUE INDEX ux_staff_users_email ON identity.staff_users (lower(email));

-- ---------- §14.2 roles and permissions ----------
CREATE TABLE identity.roles (
  id     smallint             PRIMARY KEY,
  code   identity.staff_role  NOT NULL UNIQUE,
  label  varchar(40)          NOT NULL
);

CREATE TABLE identity.permissions (
  id           smallint     PRIMARY KEY,
  code         varchar(60)  NOT NULL UNIQUE,
  description  varchar(200) NOT NULL
);

CREATE TABLE identity.role_permissions (
  role_id        smallint NOT NULL REFERENCES identity.roles(id),
  permission_id  smallint NOT NULL REFERENCES identity.permissions(id),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE identity.staff_user_roles (
  staff_user_id  uuid        NOT NULL REFERENCES identity.staff_users(id),
  role_id        smallint    NOT NULL REFERENCES identity.roles(id),
  granted_by     uuid        REFERENCES identity.staff_users(id),   -- null only for the first-Admin setup command
  granted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_user_id, role_id)
);
-- C41: one staff person holds exactly one role.
CREATE UNIQUE INDEX ux_staff_user_roles_one_role ON identity.staff_user_roles (staff_user_id);

-- ---------- §14.3 otp_challenges ----------
CREATE TABLE identity.otp_challenges (
  id           uuid                  PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile_e164  varchar(16)           NOT NULL,
  purpose      identity.otp_purpose  NOT NULL,
  code_hash    varchar(128)          NOT NULL,   -- HMAC-SHA256; the code itself is never stored
  expires_at   timestamptz           NOT NULL,
  attempts     smallint              NOT NULL DEFAULT 0,
  consumed_at  timestamptz,
  request_ip   inet,
  created_at   timestamptz           NOT NULL DEFAULT now(),
  CONSTRAINT otp_mobile_format CHECK (mobile_e164 ~ '^\+91[6-9][0-9]{9}$')
);
CREATE INDEX ix_otp_challenges_mobile_recent ON identity.otp_challenges (mobile_e164, created_at DESC);

-- ---------- §14.4 sessions ----------
CREATE TABLE identity.sessions (
  id                  uuid                 PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type        identity.actor_type  NOT NULL,
  subject_id          uuid                 NOT NULL,
  refresh_token_hash  varchar(128)         NOT NULL UNIQUE,
  created_at          timestamptz          NOT NULL DEFAULT now(),
  last_used_at        timestamptz          NOT NULL DEFAULT now(),
  expires_at          timestamptz          NOT NULL,
  revoked_at          timestamptz,
  revoke_reason       varchar(40),
  ip_address          inet,
  user_agent          text,
  CONSTRAINT sessions_subject_type CHECK (subject_type IN ('GROWTH_PARTNER', 'STAFF'))
);
CREATE INDEX ix_sessions_subject ON identity.sessions (subject_type, subject_id) WHERE revoked_at IS NULL;

-- ---------- §5.1 growth_partners (P2-1 = A) ----------
CREATE SEQUENCE partner.gp_number_seq START 1 NO CYCLE;   -- §17: used only at activation (Phase 3, C21)

CREATE TABLE partner.growth_partners (
  id                  uuid                   PRIMARY KEY DEFAULT gen_random_uuid(),
  gp_number           bigint                 UNIQUE,
  gp_id               varchar(20)            UNIQUE,
  full_name           varchar(120)           NOT NULL,
  mobile_e164         varchar(16)            NOT NULL UNIQUE,
  email               varchar(254)           NOT NULL,
  age                 smallint               NOT NULL,
  gender              partner.gender         NOT NULL,
  category_id         smallint               NOT NULL REFERENCES master.categories(id),
  category_other      varchar(120),
  profile_image_key   varchar(255)           NOT NULL,
  company             varchar(120),
  designation         varchar(120),
  location            varchar(200),
  status              partner.gp_status      NOT NULL DEFAULT 'PENDING_ACTIVATION',
  kyc_status          partner.gp_kyc_status  NOT NULL DEFAULT 'SUBMITTED_AWAITING_REVIEW',
  registered_at       timestamptz            NOT NULL DEFAULT now(),
  activated_at        timestamptz,
  activated_by        uuid                   REFERENCES identity.staff_users(id),
  rejected_at         timestamptz,
  rejected_by         uuid                   REFERENCES identity.staff_users(id),
  rejection_reason    text,
  resubmission_count  smallint               NOT NULL DEFAULT 0,
  application_ref     varchar(30)            UNIQUE,          -- only if C26 = yes
  created_at          timestamptz            NOT NULL DEFAULT now(),
  updated_at          timestamptz            NOT NULL DEFAULT now(),
  CONSTRAINT gp_mobile_format     CHECK (mobile_e164 ~ '^\+91[6-9][0-9]{9}$'),
  CONSTRAINT gp_id_only_after_activation CHECK ((gp_id IS NULL) = (activated_at IS NULL)),
  CONSTRAINT gp_active_has_id     CHECK (status <> 'ACTIVE' OR gp_id IS NOT NULL),
  CONSTRAINT gp_id_format         CHECK (gp_id IS NULL OR gp_id = 'SGP-GP-' || lpad(gp_number::text, 6, '0')),
  CONSTRAINT gp_other_needs_text  CHECK (category_id <> 29 OR category_other IS NOT NULL),
  CONSTRAINT gp_rejected_reason   CHECK (status <> 'REJECTED' OR rejection_reason IS NOT NULL)
);
CREATE UNIQUE INDEX ux_growth_partners_email ON partner.growth_partners (lower(email));
CREATE INDEX ix_growth_partners_status ON partner.growth_partners (status);
CREATE INDEX ix_growth_partners_category ON partner.growth_partners (category_id);
