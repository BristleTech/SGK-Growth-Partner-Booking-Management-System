-- Phase 10 (C07, R14): the V0.5 outcome list ("Other" needs a note) and the V0.5 follow-up owners.
INSERT INTO master.reference_options (list_key, code, label, requires_text, display_order) VALUES
  ('MEETING_OUTCOME', 'POSITIVE_NEXT_STEP', 'Positive – next step', false, 1),
  ('MEETING_OUTCOME', 'NEEDS_FOLLOW_UP',    'Needs follow-up',      false, 2),
  ('MEETING_OUTCOME', 'DEAL_PROGRESSED',    'Deal progressed',      false, 3),
  ('MEETING_OUTCOME', 'NOT_INTERESTED',     'Not interested',       false, 4),
  ('MEETING_OUTCOME', 'OTHER',              'Other',                true,  5),
  ('FOLLOW_UP_OWNER', 'RELATIONSHIP_MANAGER', 'Relationship manager',          false, 1),
  ('FOLLOW_UP_OWNER', 'BDM',                  'Business Development Manager',  false, 2),
  ('FOLLOW_UP_OWNER', 'MD_OFFICE',            'MD office',                     false, 3),
  ('FOLLOW_UP_OWNER', 'CEO_OFFICE',           'CEO office',                    false, 4);
