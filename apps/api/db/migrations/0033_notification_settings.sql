-- Phase 9 settings (N8, N13/N17): reminders OFF by default; retry delays after attempt 1 (6 attempts in total).
INSERT INTO platform.system_settings (key, value) VALUES
  ('meeting_reminder_enabled',           'false'),
  ('meeting_reminder_hours_before',      '24'),
  ('alternative_expiry_warning_enabled', 'false'),
  ('alternative_expiry_warning_hours',   '2'),
  ('notification_retry_delays_minutes',  '[1, 5, 15, 60, 240]'),
  ('notification_claim_seconds',         '120');
