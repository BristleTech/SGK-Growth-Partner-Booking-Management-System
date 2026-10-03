-- Phase 5 — special requirements (C47, C51): the 9 V0.5 options in the approved order; the first three are Surya-only.
INSERT INTO master.reference_options (list_key, code, label, requires_presentation_screen, display_order) VALUES
  ('SPECIAL_REQUIREMENT', 'PROJECT_PRESENTATION', 'Project presentation', true,  1),
  ('SPECIAL_REQUIREMENT', 'DISPLAY',              'Display',              true,  2),
  ('SPECIAL_REQUIREMENT', 'VIDEO_PRESENTATION',   'Video presentation',   true,  3),
  ('SPECIAL_REQUIREMENT', 'PROJECT_DOCUMENTS',    'Project documents',    false, 4),
  ('SPECIAL_REQUIREMENT', 'INVESTMENT_DOCUMENTS', 'Investment documents', false, 5),
  ('SPECIAL_REQUIREMENT', 'LAND_DOCUMENTS',       'Land documents',       false, 6),
  ('SPECIAL_REQUIREMENT', 'TEA_COFFEE',           'Tea / coffee',         false, 7),
  ('SPECIAL_REQUIREMENT', 'WATER',                'Water',                false, 8),
  ('SPECIAL_REQUIREMENT', 'SEATING_ARRANGEMENT',  'Seating arrangement',  false, 9);

CREATE TABLE booking.booking_special_requirements (
  booking_id        uuid        NOT NULL REFERENCES booking.bookings(id),
  requirement_code  varchar(40) NOT NULL,
  PRIMARY KEY (booking_id, requirement_code)
);
GRANT SELECT, INSERT ON booking.booking_special_requirements TO sgk_app_role;
