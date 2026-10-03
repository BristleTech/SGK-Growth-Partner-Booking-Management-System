-- Phase 4 — block reasons, exactly as approved (P4-3 = A). "Other" requires an explanatory note.
INSERT INTO master.reference_options (list_key, code, label, requires_text, display_order) VALUES
  ('BLOCK_REASON', 'MAINTENANCE',            'Maintenance',            false, 1),
  ('BLOCK_REASON', 'MANAGEMENT_REQUIREMENT', 'Management requirement', false, 2),
  ('BLOCK_REASON', 'INTERNAL_MEETING',       'Internal meeting',       false, 3),
  ('BLOCK_REASON', 'CLEANING',               'Cleaning',               false, 4),
  ('BLOCK_REASON', 'PRIVATE_RESERVATION',    'Private reservation',    false, 5),
  ('BLOCK_REASON', 'OFFICE_EVENT',           'Office event',           false, 6),
  ('BLOCK_REASON', 'OTHER',                  'Other',                  true,  7);
