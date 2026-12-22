-- Deactivate a Growth Partner (decision of 17 Dec 2026): only once everything is finished — no cabin booking still open,
-- no PRM deal still running, no commission due and no investment return still to be paid. Checked in the API before the
-- change; a deactivated partner is signed out and cannot sign in. Admin can reactivate.
ALTER TYPE partner.gp_status ADD VALUE IF NOT EXISTS 'DEACTIVATED';

ALTER TABLE partner.growth_partners
  ADD COLUMN deactivated_at      timestamptz,
  ADD COLUMN deactivated_by      uuid REFERENCES identity.staff_users(id),
  ADD COLUMN deactivation_reason varchar(1000);
