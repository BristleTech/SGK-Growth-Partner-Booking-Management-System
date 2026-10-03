-- Phase 5 — meeting purposes, exactly the 6 V0.5 options (P5-1 = A). "Other" requires a short description.
INSERT INTO master.reference_options (list_key, code, label, requires_text, display_order) VALUES
  ('MEETING_PURPOSE', 'INVESTMENT_MEET',      'Investment meet',      false, 1),
  ('MEETING_PURPOSE', 'LAND_DEAL',            'Land deal',            false, 2),
  ('MEETING_PURPOSE', 'IDEA_CONCEPT',         'Idea / concept',       false, 3),
  ('MEETING_PURPOSE', 'JD_JV',                'JD / JV',              false, 4),
  ('MEETING_PURPOSE', 'BUSINESS_PARTNERSHIP', 'Business partnership', false, 5),
  ('MEETING_PURPOSE', 'OTHER',                'Other',                true,  6);
