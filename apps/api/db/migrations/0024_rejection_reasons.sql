-- Phase 6 — rejection reasons for leaders and Admin, exactly the 4 V0.5 reasons (P6-2 = A). "Other" requires a message.
INSERT INTO master.reference_options (list_key, code, label, requires_text, display_order) VALUES
  ('REJECTION_REASON', 'NOT_RELEVANT_NOW',       'Not relevant now',       false, 1),
  ('REJECTION_REASON', 'NEEDS_MORE_INFORMATION', 'Needs more information', false, 2),
  ('REJECTION_REASON', 'SCHEDULE_CONFLICT',      'Schedule conflict',      false, 3),
  ('REJECTION_REASON', 'OTHER',                  'Other',                  true,  4);
