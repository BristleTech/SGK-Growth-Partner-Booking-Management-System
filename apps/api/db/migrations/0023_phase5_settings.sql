-- Phase 5 settings: 5-minute review hold (PRD §13), one booking per partner per day ON (D15 / P5-3),
-- withdraw/cancel until the slot starts (P5-8), pending requests expire when their slot starts (PRD §22 / P5-9).
INSERT INTO platform.system_settings (key, value) VALUES
  ('review_hold_minutes',          '5'),
  ('one_booking_per_gp_per_day',   'true'),
  ('cancellation_cutoff_minutes',  '0'),
  ('pending_expiry_rule',          '"AT_SLOT_START"');
