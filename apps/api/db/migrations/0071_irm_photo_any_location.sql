-- Site photos and videos are accepted from any location, and may come from the phone's gallery (Bhargav, 24 Dec 2026).
-- Distance and GPS accuracy are recorded and shown, never a reason to refuse. The site radius only decides whether a
-- shot is labelled "inside site".

-- CAMERA: taken live in the app. GALLERY: chosen from the phone; its time and GPS are those of the upload.
ALTER TABLE irm.media ADD COLUMN source varchar(7) NOT NULL DEFAULT 'CAMERA';
ALTER TABLE irm.media ADD CONSTRAINT irm_media_source CHECK (source IN ('CAMERA', 'GALLERY'));

-- Unknown when the project has no location pin yet.
ALTER TABLE irm.media ALTER COLUMN distance_m DROP NOT NULL;

-- New projects start with 2 km (sites are large). A default someone changed by hand, and existing projects, stay as they are.
UPDATE platform.system_settings SET value = '2000' WHERE key = 'irm_default_site_radius_m' AND value = '300';
