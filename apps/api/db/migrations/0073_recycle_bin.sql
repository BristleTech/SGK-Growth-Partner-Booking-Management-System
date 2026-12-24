-- Recycle bin for Growth Partners and Guests (Bhargav, 24 Dec 2026).
-- * Only the Admin role may delete (permission records.delete; not Sub Admin). A deleted partner or guest leaves every
--   list at once and waits in the recycle bin for 7 days, where Admin can restore it. After 7 days it is erased for good.
-- * Erasing removes the person, not the history: name, mobile, email, KYC, registration, bank and nominee details, files,
--   sessions and notifications go. Finished bookings stay (reports, audit) and read "Deleted partner" / "Deleted guest".
-- * A deleted partner is held as DEACTIVATED, so every existing sign-in, booking and report check already excludes them;
--   status_before_delete is put back on restore.
-- * The application role still has no DELETE on partner records: erasing is done only by the two functions below, and they
--   check the 7 days themselves.

INSERT INTO identity.permissions (id, code, description, grantable_to_staff)
SELECT max(id) + 1, 'records.delete', 'Delete and restore Growth Partners and guests (Admin only)', false FROM identity.permissions;
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r, identity.permissions p WHERE r.code = 'ADMIN' AND p.code = 'records.delete';

ALTER TABLE partner.growth_partners
  ADD COLUMN deleted_at            timestamptz,
  ADD COLUMN deleted_by            uuid REFERENCES identity.staff_users(id),
  ADD COLUMN status_before_delete  partner.gp_status,
  ADD COLUMN purged_at             timestamptz,
  ADD CONSTRAINT gp_deleted_complete CHECK ((deleted_at IS NULL) = (status_before_delete IS NULL)),
  ADD CONSTRAINT gp_deleted_signed_out CHECK (deleted_at IS NULL OR status = 'DEACTIVATED'),
  ADD CONSTRAINT gp_purged_was_deleted CHECK (purged_at IS NULL OR deleted_at IS NOT NULL),
  DROP CONSTRAINT gp_mobile_format,
  ADD CONSTRAINT gp_mobile_format CHECK (purged_at IS NOT NULL OR mobile_e164 ~ '^\+91[6-9][0-9]{9}$');
CREATE INDEX ix_growth_partners_bin ON partner.growth_partners (deleted_at) WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

ALTER TABLE guest.guests
  ADD COLUMN deleted_at  timestamptz,
  ADD COLUMN deleted_by  uuid REFERENCES identity.staff_users(id),
  ADD COLUMN purged_at   timestamptz,
  ADD CONSTRAINT guest_purged_was_deleted CHECK (purged_at IS NULL OR deleted_at IS NOT NULL),
  DROP CONSTRAINT guest_mobile_format,
  ADD CONSTRAINT guest_mobile_format CHECK (purged_at IS NOT NULL OR mobile_e164 ~ '^\+91[6-9][0-9]{9}$');
CREATE INDEX ix_guests_bin ON guest.guests (deleted_at) WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

-- Erases one partner whose 7 days are over. Returns false (and changes nothing) for anyone else.
CREATE FUNCTION partner.purge_deleted_partner(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_mobile varchar;
  v_drafts uuid[];
BEGIN
  SELECT mobile_e164 INTO v_mobile FROM partner.growth_partners
   WHERE id = p_id AND purged_at IS NULL AND deleted_at <= now() - interval '7 days' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- A partner with a project sent to SGK is never deleted (checked before it enters the bin); checked again here.
  IF EXISTS (SELECT 1 FROM prm.deals WHERE growth_partner_id = p_id AND status <> 'DRAFT') THEN
    RAISE EXCEPTION 'partner has PRM projects on record';
  END IF;

  v_drafts := ARRAY(SELECT id FROM prm.deals WHERE growth_partner_id = p_id);
  DELETE FROM platform.notification_attempts WHERE notification_id IN (
    SELECT id FROM platform.notifications WHERE partner_id = p_id OR (recipient_type = 'GROWTH_PARTNER' AND recipient_id = p_id)
       OR prm_deal_id = ANY(v_drafts) OR booking_id IN (SELECT id FROM booking.bookings WHERE growth_partner_id = p_id));
  DELETE FROM platform.notifications WHERE partner_id = p_id OR (recipient_type = 'GROWTH_PARTNER' AND recipient_id = p_id)
       OR prm_deal_id = ANY(v_drafts) OR booking_id IN (SELECT id FROM booking.bookings WHERE growth_partner_id = p_id);
  DELETE FROM prm.deal_events WHERE deal_id = ANY(v_drafts);
  DELETE FROM prm.kyc_checks WHERE deal_id = ANY(v_drafts);
  DELETE FROM prm.stage_marks WHERE deal_id = ANY(v_drafts);
  DELETE FROM prm.partner_nominee WHERE growth_partner_id = p_id;
  DELETE FROM prm.partner_bank WHERE growth_partner_id = p_id;
  DELETE FROM prm.partner_preferences WHERE growth_partner_id = p_id;
  DELETE FROM prm.files WHERE growth_partner_id = p_id OR deal_id = ANY(v_drafts);
  DELETE FROM prm.deals WHERE id = ANY(v_drafts);
  DELETE FROM partner.kyc_documents WHERE growth_partner_id = p_id;
  DELETE FROM partner.registration_details WHERE growth_partner_id = p_id;
  DELETE FROM identity.sessions WHERE subject_type = 'GROWTH_PARTNER' AND subject_id = p_id;
  DELETE FROM identity.otp_challenges WHERE mobile_e164 = v_mobile;

  -- What is left is a nameless row that old bookings point to. The GP ID stays used, so it is never given to someone else.
  UPDATE partner.growth_partners
     SET full_name = 'Deleted partner', mobile_e164 = 'DEL-' || right(replace(id::text, '-', ''), 12),
         email = 'deleted-' || id || '@deleted.invalid', email_verified_at = NULL, age = 0, gender = 'PREFER_NOT_TO_SAY',
         category_other = CASE WHEN category_other IS NULL THEN NULL ELSE 'Deleted' END, profile_image_key = 'deleted',
         company = NULL, designation = NULL, location = NULL, consent_given_at = NULL, consent_text = NULL,
         rejection_reason = CASE WHEN rejection_reason IS NULL THEN NULL ELSE 'Deleted' END, deactivation_reason = NULL,
         purged_at = now(), updated_at = now()
   WHERE id = p_id;
  RETURN true;
END $$;

-- Erases one guest whose 7 days are over, on the guest list and on the old bookings.
CREATE FUNCTION guest.purge_deleted_guest(g_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM 1 FROM guest.guests WHERE id = g_id AND purged_at IS NULL AND deleted_at <= now() - interval '7 days' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE booking.booking_guests SET name_as_entered = 'Deleted guest', email_as_entered = NULL, name_differs = false WHERE guest_id = g_id;
  UPDATE guest.guests
     SET full_name = 'Deleted guest', mobile_e164 = 'DEL-' || right(replace(id::text, '-', ''), 12), email = NULL,
         name_history = '[]'::jsonb, purged_at = now()
   WHERE id = g_id;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION partner.purge_deleted_partner(uuid), guest.purge_deleted_guest(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION partner.purge_deleted_partner(uuid), guest.purge_deleted_guest(uuid) TO sgk_app_role;
