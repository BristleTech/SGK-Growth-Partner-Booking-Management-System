-- Admin can delete a staff account (founder request, 2026-12-11). Staff are referenced by bookings, decisions,
-- check-ins, blocks, audit events and more, so a delete never removes the row: it marks it deleted, signs the person
-- out for good, clears their sign-in details (email replaced by a placeholder, mobile and authenticator cleared) so
-- the same email and mobile can be used for a new account, and keeps their name so history still reads correctly.
-- The original details are kept in the STAFF_DELETED audit event. Deleted accounts no longer appear on the Staff page.
ALTER TABLE identity.staff_users
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by uuid REFERENCES identity.staff_users (id);
