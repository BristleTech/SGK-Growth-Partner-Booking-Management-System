-- IRM staff screens (design pass): the default site radius "Set up project" starts with (A10 IRM settings).
-- Kept in the same 50 to 5000 m range the project setup accepts.

INSERT INTO platform.system_settings (key, value) VALUES
  ('irm_default_site_radius_m', '300')
ON CONFLICT (key) DO NOTHING;
