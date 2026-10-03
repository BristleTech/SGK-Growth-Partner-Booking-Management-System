-- Phase 4 booking-policy settings (founder decisions P4-5 to P4-9, D14). Only these five areas; no pending-expiry,
-- grace-period or no-show settings yet (P4-5 = A).
INSERT INTO platform.system_settings (key, value) VALUES
  ('booking_window_days', '30'),                                   -- today + 30 days, including that day (P4-6)
  ('minimum_notice_minutes', '0'),                                 -- 0 = until the slot starts (P4-7)
  ('working_days', '["MON", "TUE", "WED", "THU", "FRI", "SAT"]'), -- Sunday non-working (P4-8)
  ('office_hours', '{"open": "09:30", "close": "19:00"}');        -- display only (P4-9)
GRANT UPDATE ON platform.system_settings TO sgk_app_role;
