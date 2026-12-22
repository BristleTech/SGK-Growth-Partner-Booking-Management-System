-- IRM (Layer 3), part 4 of 4: staff permissions, investor notices and settings.

-- ---------- permissions ----------
-- Admin gives the ticked ones to one IRM staff member (Internal team, Legal, Accounts) on the Staff page, like PRM.
INSERT INTO identity.permissions (id, code, description, grantable_to_staff) VALUES
  (41, 'irm.view',             'See Investors (IRM)',                                            true),
  (42, 'irm.project.setup',    'Set up a project for investors (photos, documents, map)',        false),
  (43, 'irm.update.post',      'Post project updates (photos, progress)',                        true),
  (44, 'irm.update.publish',   'Publish project updates to investors',                           false),
  (45, 'irm.dates.change',     'Extend an investor''s payment date or mark it defaulted',        false),
  (46, 'irm.payment.record',   'Record investor payments and reversals',                         true),
  (47, 'irm.payout.record',    'Record return and principal payouts to investors',               true),
  (48, 'irm.bank.verify',      'Verify investor bank accounts (sees the full account number)',   true),
  (49, 'irm.investor.manage',  'Manage investor accounts (welcome, contact change, deactivate)',  false),
  (50, 'irm.settings',         'IRM settings (grace days, TDS, desk phone)',                     false);

-- Admin: everything. Sub Admin: everything except IRM settings and date changes. MD, CEO, BDM: view only.
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r JOIN identity.permissions p ON p.code LIKE 'irm.%'
 WHERE r.code = 'ADMIN'
    OR (r.code = 'SUB_ADMIN' AND p.code NOT IN ('irm.settings', 'irm.dates.change'))
    OR (r.code IN ('MD', 'CEO', 'BDM') AND p.code = 'irm.view');

-- ---------- notices to investors ----------
ALTER TABLE platform.notification_templates DROP CONSTRAINT tpl_audience;
ALTER TABLE platform.notification_templates ADD CONSTRAINT tpl_audience CHECK (audience IN ('PARTNER', 'ADMIN', 'LEADER', 'INVESTOR'));

-- In-app now; email and WhatsApp are recorded as "channel inactive" until a provider is chosen. Money messages always
-- go by email once email is live (the investor can switch off WhatsApp only).
INSERT INTO platform.notification_templates (event_type, audience, channel, title, subject, body) VALUES
  ('IRM_WELCOME', 'INVESTOR', 'IN_APP', 'Welcome to SGK Investor', NULL, '{{message}}'),
  ('IRM_WELCOME', 'INVESTOR', 'EMAIL', 'Welcome to SGK Investor', 'Your SGK investor account is ready',
   E'Dear {{name}},\n\n{{message}}\n\nSign in with your mobile number: {{link}}\nA 6-digit code will come to this email each time.\n\n— Shri Gurukeshav Projects'),
  ('IRM_WELCOME', 'INVESTOR', 'WHATSAPP', 'Welcome to SGK Investor', NULL, 'SGK: {{message}} Sign in: {{link}}'),
  ('IRM_UPDATE', 'INVESTOR', 'IN_APP', '{{headline}}', NULL, '{{message}}'),
  ('IRM_UPDATE', 'INVESTOR', 'EMAIL', '{{headline}}', 'SGK investment: {{headline}}',
   E'Dear {{name}},\n\n{{message}}\n\nOpen in SGK: {{link}}\n\n— Shri Gurukeshav Projects'),
  ('IRM_UPDATE', 'INVESTOR', 'WHATSAPP', '{{headline}}', NULL, 'SGK: {{headline}}. {{message}}'),
  ('IRM_STAFF_UPDATE', 'ADMIN', 'IN_APP', '{{headline}}', NULL, '{{message}}');

ALTER TABLE platform.notifications ADD COLUMN investor_id uuid REFERENCES irm.investors(id);

-- ---------- settings (IRM settings page) ----------
INSERT INTO platform.system_settings (key, value) VALUES
  ('irm_return_grace_days',    '7'),    -- a return is Overdue this many days after its due date
  ('irm_due_soon_days',        '30'),   -- "Due soon" this many days before
  ('irm_at_risk_days',         '30'),   -- an unpaid stage is "at risk" this many days after its last date
  ('irm_bank_hold_days',       '7'),    -- a return is On hold if the bank is not verified this many days before it is due
  ('irm_default_tds_percent',  '10'),
  ('irm_bank_proof_max_bytes', '5242880'),
  ('irm_desk_phone',           '""'),
  ('irm_desk_hours',           '"Mon–Sat, 10 AM – 6 PM"');
