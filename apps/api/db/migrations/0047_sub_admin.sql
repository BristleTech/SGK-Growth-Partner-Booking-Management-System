-- Sub Admin, part 2 of 2 (part 1, 0046, adds the role name).
-- Sub Admin (founder request, Dec 2026). Same day-to-day access as Admin, without the sensitive Admin-only controls:
--   staff.manage    — creating staff, deactivating them, changing roles, giving or removing Sub Admin access
--   settings.manage — booking settings, holidays, notification templates
--   audit.view      — audit log, notification log, system health (Admin keeps oversight of what Sub Admins do)
-- booking.override stays granted to no one, as before.
--
-- Two ways to be a Sub Admin, both set only by an Admin at /admin/staff:
--   1. Role SUB_ADMIN — a staff member whose only job in the system is the admin work.
--   2. "Sub Admin access" ticked on an MD, CEO or BDM account — they keep deciding their own leadership
--      requests AND get the Sub Admin permissions. Their role (and so the leadership routing) does not change.
-- Every Sub Admin must have a mobile number (it is their login ID) and an authenticator app (second factor).

INSERT INTO identity.roles (id, code, label) VALUES (6, 'SUB_ADMIN', 'Sub Admin');

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT 6, rp.permission_id
  FROM identity.role_permissions rp
  JOIN identity.roles r ON r.id = rp.role_id
  JOIN identity.permissions p ON p.id = rp.permission_id
 WHERE r.code = 'ADMIN' AND p.code NOT IN ('staff.manage', 'settings.manage', 'audit.view', 'booking.override');

ALTER TABLE identity.staff_users ADD COLUMN sub_admin_access boolean NOT NULL DEFAULT false;

UPDATE platform.system_settings
   SET value = value || '["SUB_ADMIN"]'::jsonb, updated_at = now()
 WHERE key = 'staff_second_factor_roles' AND NOT value ? 'SUB_ADMIN';
