-- Phase 2 seed — roles and permissions exactly as Schema V1.2 §14.2, and the login settings
-- approved by the founder (P2-2, P2-3, P2-4, C11). Other settings arrive with their own phases.

INSERT INTO identity.roles (id, code, label) VALUES
  (1, 'ADMIN', 'Admin'), (2, 'RECEPTION', 'Reception'), (3, 'MD', 'MD'), (4, 'CEO', 'CEO'), (5, 'BDM', 'BDM');

INSERT INTO identity.permissions (id, code, description) VALUES
  (1,  'partner.view',          'View Growth Partners'),
  (2,  'partner.activate',      'Activate a Growth Partner'),
  (3,  'partner.reject',        'Reject a Growth Partner registration'),
  (4,  'kyc.view',              'View KYC documents'),
  (5,  'booking.view.all',      'View all bookings'),
  (6,  'booking.view.routed',   'View bookings routed to own leadership role'),
  (7,  'booking.route',         'Send a request to the requested leader'),
  (8,  'booking.create',        'Create a manual booking (rules: C05)'),
  (9,  'booking.modify',        'Modify a booking (scope: C18)'),
  (10, 'booking.confirm',       'Operational confirmation'),
  (11, 'booking.reject',        'Operational rejection'),
  (12, 'booking.cancel',        'Cancel a booking'),
  (13, 'booking.override',      'Override booking restrictions (separate grant)'),
  (14, 'cabin.block',           'Block and unblock cabin slots'),
  (15, 'checkin.create',        'Check a visitor in'),
  (16, 'meeting.complete',      'Record meeting completion (assignment: C17)'),
  (17, 'booking.no_show',       'Mark a no-show (assignment: C17)'),
  (18, 'leadership.md.decide',  'Decide MD requests'),
  (19, 'leadership.ceo.decide', 'Decide CEO requests'),
  (20, 'leadership.bdm.decide', 'Decide BDM requests'),
  (21, 'guest.view.all',        'View the guest directory'),
  (22, 'settings.manage',       'Change settings'),
  (23, 'audit.view',            'View the audit log'),
  (24, 'reports.view',          'View reports'),
  (25, 'staff.manage',          'Manage staff accounts and roles');

-- Schema V1.2 §14.2. Not granted to any role yet: booking.override (separate grant),
-- meeting.complete and booking.no_show (C17), Reception booking.create (C04),
-- Reception "operational view" and "via booking search" (defined when Reception is built, Phase 10).
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r JOIN identity.permissions p ON (r.code, p.code) IN (
  ('ADMIN', 'partner.view'), ('ADMIN', 'partner.activate'), ('ADMIN', 'partner.reject'), ('ADMIN', 'kyc.view'),
  ('ADMIN', 'booking.view.all'), ('ADMIN', 'booking.route'), ('ADMIN', 'booking.create'), ('ADMIN', 'booking.modify'),
  ('ADMIN', 'booking.confirm'), ('ADMIN', 'booking.reject'), ('ADMIN', 'booking.cancel'), ('ADMIN', 'cabin.block'),
  ('ADMIN', 'checkin.create'), ('ADMIN', 'guest.view.all'), ('ADMIN', 'settings.manage'), ('ADMIN', 'audit.view'),
  ('ADMIN', 'reports.view'), ('ADMIN', 'staff.manage'),
  ('RECEPTION', 'checkin.create'),
  ('MD', 'booking.view.routed'), ('MD', 'leadership.md.decide'),
  ('CEO', 'booking.view.routed'), ('CEO', 'leadership.ceo.decide'),
  ('BDM', 'booking.view.routed'), ('BDM', 'leadership.bdm.decide')
);

INSERT INTO platform.system_settings (key, value) VALUES
  ('otp_ttl_seconds',               '300'),
  ('otp_max_attempts',              '5'),
  ('otp_resend_cooldown_seconds',   '60'),
  ('otp_lockout_minutes',           '30'),
  ('gp_session_days',               '30'),
  ('staff_session_hours',           '12'),
  ('staff_inactivity_minutes',      '30'),
  ('staff_password_min_length',     '12'),
  ('staff_max_failed_logins',       '5'),
  ('staff_lockout_minutes',         '30'),
  ('staff_second_factor_roles',     '["ADMIN", "MD", "CEO", "BDM"]');
