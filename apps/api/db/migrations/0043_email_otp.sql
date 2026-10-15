-- Phase 13 — email OTP delivery (SGK decision: email first; WhatsApp and SMS later).
--
-- 1. A Growth Partner's email address becomes VERIFIED when they prove they control it: at registration the one-time
--    code is emailed to the address they entered, and registration succeeds only with that code. Login codes are
--    emailed only to a verified address. Existing rows stay unverified (nothing proves those addresses).
ALTER TABLE partner.growth_partners ADD COLUMN email_verified_at timestamptz;

-- 2. A registration challenge is bound to the email address its code was sent to, so the code cannot be used to
--    register (and "verify") a different address. Stored as a keyed hash (HMAC), never as the address itself.
--    NULL for login challenges (the destination is the partner's own verified address).
ALTER TABLE identity.otp_challenges ADD COLUMN delivery_target_hash varchar(128);

-- The application role already has SELECT / INSERT / UPDATE on both tables (0004); new columns are covered.

-- Phase 13: the resend wait also applies per destination address (lookup by the binding hash).
CREATE INDEX ix_otp_challenges_target_recent ON identity.otp_challenges (delivery_target_hash, created_at DESC)
  WHERE delivery_target_hash IS NOT NULL;
