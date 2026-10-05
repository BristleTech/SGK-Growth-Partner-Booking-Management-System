-- Phase 10: D12 grace = 15 minutes (Admin-editable: 10 / 15 / 20 / 30); D13 no-show = MANUAL (fixed in Phase 10, R11).
INSERT INTO platform.system_settings (key, value) VALUES
  ('late_arrival_grace_minutes', '15'),
  ('no_show_mode',               '"MANUAL"');
