-- Phase 3 settings — founder decisions D02, D04, D07 (unlimited = null), P3-5, PRD §06 (minimum 2 KYC types).
INSERT INTO platform.system_settings (key, value) VALUES
  ('gp_min_age',                    '18'),
  ('gp_max_age',                    '100'),
  ('kyc_allowed_file_types',        '["PDF", "JPEG", "PNG"]'),
  ('kyc_max_file_bytes',            '5242880'),
  ('kyc_min_document_types',        '2'),
  ('gp_resubmission_limit',         'null'),
  ('profile_image_allowed_file_types', '["JPEG", "PNG"]'),
  ('profile_image_max_file_bytes',  '5242880');
