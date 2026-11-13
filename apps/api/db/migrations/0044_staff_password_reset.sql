-- Staff "Forgot password": a 6-digit code is emailed to the staff member's own sign-in address, and the code plus a
-- new password resets it. Codes are stored only as keyed hashes (HMAC); valid 15 minutes; 5 wrong tries use one up.
CREATE TABLE identity.staff_password_resets (
  id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id  uuid          NOT NULL REFERENCES identity.staff_users (id) ON DELETE CASCADE,
  code_hash      varchar(128)  NOT NULL,
  expires_at     timestamptz   NOT NULL,
  attempts       smallint      NOT NULL DEFAULT 0,
  consumed_at    timestamptz,
  request_ip     inet,
  created_at     timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX ix_staff_password_resets_recent ON identity.staff_password_resets (staff_user_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON identity.staff_password_resets TO sgk_app_role;
