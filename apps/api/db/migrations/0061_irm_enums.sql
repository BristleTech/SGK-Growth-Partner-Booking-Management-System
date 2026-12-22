-- IRM (Layer 3, investor portal), part 1 of 4: new enum values only.
-- PostgreSQL cannot use an enum value in the transaction that adds it, so these sit in their own file
-- (same pattern as 0046 for Sub Admin). 0062 onwards use them.
--   INVESTOR on identity.actor_type: investor sessions, investor-written audit rows and investor uploads.
--   INVESTOR_LOGIN: the investor's sign-in code (mobile → code to the verified email).
--   INVESTOR_STEP_UP: a fresh code inside a session (bank change), and the code that confirms a new email.
--   INVESTOR on platform.recipient_type: the investor's in-app notifications.
ALTER TYPE identity.actor_type ADD VALUE IF NOT EXISTS 'INVESTOR';
ALTER TYPE identity.otp_purpose ADD VALUE IF NOT EXISTS 'INVESTOR_LOGIN';
ALTER TYPE identity.otp_purpose ADD VALUE IF NOT EXISTS 'INVESTOR_STEP_UP';
ALTER TYPE platform.recipient_type ADD VALUE IF NOT EXISTS 'INVESTOR';
