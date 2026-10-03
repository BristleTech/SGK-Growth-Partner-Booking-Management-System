-- Phase 1 — master data seed (Schema & API Contract V1.2 §4.1–§4.4, §29).
-- Values come from founder decisions (C28: capacities) and PRD §03, §04, §07.
-- Cabin facilities are NOT seeded: final content is TBD (D08).

INSERT INTO master.cabins (code, name, descriptor, capacity_total, has_presentation_screen, display_order) VALUES
  ('CAB-LOTUS',  'LOTUS',  'Private Meeting Cabin',                       5, false, 1),
  ('CAB-NANDI',  'NANDI',  'Premium Meeting Cabin',                       5, false, 2),
  ('CAB-VAJRA',  'VAJRA',  'Executive Meeting Cabin',                     5, false, 3),
  ('CAB-AAKASH', 'AAKASH', 'Private Meeting Cabin',                       5, false, 4),
  ('CAB-SURYA',  'SURYA',  '10-seater Conference Cabin for Large Deals', 10, true,  5);

INSERT INTO master.slots (code, start_time, end_time, display_order) VALUES
  ('SGK-01', '10:00', '11:00', 1),
  ('SGK-02', '11:00', '12:00', 2),
  ('SGK-03', '12:00', '13:00', 3),
  ('SGK-04', '15:00', '16:00', 4),
  ('SGK-05', '16:00', '17:00', 5),
  ('SGK-06', '17:00', '18:00', 6),
  ('SGK-07', '18:00', '19:00', 7);

INSERT INTO master.non_bookable_periods (label, start_time, end_time) VALUES
  ('BUFFER', '13:00', '13:20'),
  ('LUNCH',  '13:20', '14:30'),
  ('BUFFER', '14:30', '15:00');

INSERT INTO master.categories (id, label, requires_specify, display_order) VALUES
  (1,  'Lawyer', false, 1),
  (2,  'Judge', false, 2),
  (3,  'CA', false, 3),
  (4,  'IT Sector', false, 4),
  (5,  'Doctor', false, 5),
  (6,  'Sub-Registrar', false, 6),
  (7,  'District Registrar', false, 7),
  (8,  'Journalist', false, 8),
  (9,  'Politician', false, 9),
  (10, 'Retd. IAS / IPS Officer', false, 10),
  (11, 'Teacher', false, 11),
  (12, 'NRI', false, 12),
  (13, 'HNI / UHNI', false, 13),
  (14, 'Industrialist', false, 14),
  (15, 'Architect', false, 15),
  (16, 'Wealth Manager', false, 16),
  (17, 'Sr. Channel Partner Head', false, 17),
  (18, 'Community Head', false, 18),
  (19, 'Referrals', false, 19),
  (20, 'Retd. Civilians', false, 20),
  (21, 'Business Owner', false, 21),
  (22, 'Banking Sector (Manager Grade)', false, 22),
  (23, 'CXO', false, 23),
  (24, 'Stock Market Trader', false, 24),
  (25, 'Real Estate Developer', false, 25),
  (26, 'Land Consultant', false, 26),
  (27, 'Retd. Tahsildar / MRO / VRO', false, 27),
  (28, 'Financial & Investment Professional', false, 28),
  (29, 'Others', true, 29);
