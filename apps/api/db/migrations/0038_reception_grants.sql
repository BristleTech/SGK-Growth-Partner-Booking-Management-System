-- Phase 10 (C17, R2 = A): existing permissions booking.no_show and meeting.complete granted to Admin and Reception.
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r JOIN identity.permissions p ON (r.code, p.code) IN (
  ('ADMIN', 'booking.no_show'), ('ADMIN', 'meeting.complete'), ('RECEPTION', 'booking.no_show'), ('RECEPTION', 'meeting.complete'));
