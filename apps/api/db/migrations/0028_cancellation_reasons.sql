-- Phase 7 — Admin cancellation reasons, exactly the 4 V0.5 reasons (P7-6 = A). "Other" requires a message.
INSERT INTO master.reference_options (list_key, code, label, requires_text, display_order) VALUES
  ('CANCELLATION_REASON', 'PARTNER_ASKED_BY_PHONE', 'Partner asked by phone', false, 1),
  ('CANCELLATION_REASON', 'LEADERSHIP_UNAVAILABLE', 'Leadership unavailable', false, 2),
  ('CANCELLATION_REASON', 'OFFICE_CLOSURE',         'Office closure',         false, 3),
  ('CANCELLATION_REASON', 'OTHER',                  'Other',                  true,  4);
