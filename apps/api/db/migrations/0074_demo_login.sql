-- Demo login for app store reviewers (Bhargav, 2 Jan 2027). Google Play's reviewer must be able to open the app, but
-- login codes go to a private email. One demo Growth Partner may sign in with a code that stays the same while the
-- demo login is on. It is OFF until Admin turns it on (Booking settings), turns itself off after 30 days, can only look
-- around, and never sees a real project. Only a keyed hash of the code is stored.
ALTER TABLE partner.growth_partners ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX ux_growth_partners_demo ON partner.growth_partners (is_demo) WHERE is_demo;

CREATE TABLE identity.demo_login (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  partner_id  uuid NOT NULL REFERENCES partner.growth_partners(id),
  code_hash   text,
  expires_at  timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid NOT NULL REFERENCES identity.staff_users(id),
  CONSTRAINT demo_login_on_complete CHECK ((code_hash IS NULL) = (expires_at IS NULL))
);
GRANT SELECT, INSERT, UPDATE ON identity.demo_login TO sgk_app_role;
