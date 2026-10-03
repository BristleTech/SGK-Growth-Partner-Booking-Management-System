-- Phase 3 — consent record (founder decision P3-4 = A). The exact wording shown is stored with the time it was given.
-- Partners created before Phase 3 (development test partners) have no consent record.

ALTER TABLE partner.growth_partners
  ADD COLUMN consent_given_at timestamptz,
  ADD COLUMN consent_text     text,
  ADD CONSTRAINT gp_consent_complete CHECK ((consent_given_at IS NULL) = (consent_text IS NULL));
