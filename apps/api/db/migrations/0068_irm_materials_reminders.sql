-- IRM Phase 4: material arrivals, quality records, reminder schedule, staff email notices.
-- PRD 4.5 FR-MAT-01..03, BR-PAY-04, BR-RET-06; Architecture §3 (site proof and materials) and §6 (jobs).

-- ---------- 1. files: invoices / challans and quality reports ----------
ALTER TABLE irm.files DROP CONSTRAINT irm_files_kind;
ALTER TABLE irm.files ADD CONSTRAINT irm_files_kind CHECK (kind IN (
  'BANK_PROOF', 'PAYOUT_RECEIPT', 'APPROVAL_LETTER', 'MEDIA_ORIGINAL', 'MEDIA_STAMPED', 'MATERIAL_INVOICE', 'QUALITY_REPORT'));

-- ---------- 2. material arrivals (supplier and invoice never reach investor APIs) ----------
CREATE TABLE irm.material_arrivals (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid          NOT NULL REFERENCES prm.projects(id),
  milestone_id     uuid          REFERENCES irm.milestones(id),
  material         varchar(80)   NOT NULL,
  quantity         numeric(12,2) NOT NULL,
  unit             varchar(20)   NOT NULL,
  supplier         varchar(120),
  invoice_file_id  uuid          REFERENCES irm.files(id),
  arrived_on       date          NOT NULL,
  note             varchar(300),
  logged_by        uuid          NOT NULL REFERENCES identity.staff_users(id),
  created_at       timestamptz   NOT NULL DEFAULT now(),
  removed_at       timestamptz,
  removed_by       uuid          REFERENCES identity.staff_users(id),
  remove_reason    varchar(300),
  CONSTRAINT irm_material_qty CHECK (quantity > 0)
);
CREATE INDEX ix_irm_material_project ON irm.material_arrivals (project_id, arrived_on DESC) WHERE removed_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON irm.material_arrivals TO sgk_app_role;

-- The site photo of an arrival is an irm.media row (same live camera, GPS and geofence checks as an update).
ALTER TABLE irm.media ADD CONSTRAINT irm_media_material FOREIGN KEY (material_id) REFERENCES irm.material_arrivals(id);
CREATE INDEX ix_irm_media_material ON irm.media (material_id) WHERE removed_at IS NULL AND material_id IS NOT NULL;

-- ---------- 3. quality records (cube test, steel certificate, soil report) ----------
CREATE TABLE irm.quality_records (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid          NOT NULL REFERENCES prm.projects(id),
  milestone_id      uuid          REFERENCES irm.milestones(id),
  material_id       uuid          REFERENCES irm.material_arrivals(id),
  kind              varchar(20)   NOT NULL,
  title             varchar(120)  NOT NULL,
  result            varchar(200)  NOT NULL,
  passed            boolean,
  tested_on         date          NOT NULL,
  file_id           uuid          REFERENCES irm.files(id),
  investor_visible  boolean       NOT NULL DEFAULT false,
  recorded_by       uuid          NOT NULL REFERENCES identity.staff_users(id),
  created_at        timestamptz   NOT NULL DEFAULT now(),
  removed_at        timestamptz,
  removed_by        uuid          REFERENCES identity.staff_users(id),
  CONSTRAINT irm_quality_kind CHECK (kind IN ('CUBE_TEST', 'STEEL_CERTIFICATE', 'SOIL_REPORT', 'OTHER'))
);
CREATE INDEX ix_irm_quality_project ON irm.quality_records (project_id, tested_on DESC) WHERE removed_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON irm.quality_records TO sgk_app_role;

-- ---------- 4. settings: material list and reminder schedule (A10) ----------
INSERT INTO platform.system_settings (key, value) VALUES
  ('irm_material_list', '["Cement", "Steel (TMT bars)", "Sand (M-sand)", "Aggregate (20 mm)", "Aggregate (40 mm)", "Bricks", "Concrete blocks", "Ready-mix concrete", "Paver blocks", "Kerb stones", "Bitumen", "Wet-mix macadam", "GSB (granular sub-base)", "Pipes (water)", "Pipes (drainage)", "Electrical cable", "Street-light poles"]'),
  ('irm_stage_remind_before_due_days', '7'),   -- BR-PAY-04: due − 7
  ('irm_stage_remind_before_end_days', '3'),   -- BR-PAY-04: end − 3
  ('irm_overdue_repeat_days',          '7'),   -- BR-PAY-04: every 7 days while Overdue
  ('irm_return_remind_before_due_days','7'),   -- BR-RET-06: due − 7
  ('irm_chunk_keep_hours',            '48')    -- abandoned chunk uploads are deleted after this
ON CONFLICT (key) DO NOTHING;

-- ---------- 5. staff notices by email too (weekly Accounts list, overdue alerts) ----------
INSERT INTO platform.notification_templates (event_type, audience, channel, title, subject, body) VALUES
  ('IRM_STAFF_UPDATE', 'ADMIN', 'EMAIL', '{{headline}}', 'SGK Investors: {{headline}}', E'{{message}}\n\nOpen: {{link}}\n\n— SGK platform')
ON CONFLICT DO NOTHING;

-- ---------- 6. job bookkeeping (Architecture §6: every job is safe to run twice) ----------
-- Lists and alerts that are not about one holding (Monday Accounts list, nightly run, approval alerts) are marked here
-- with a unique key, the same idea as irm.reminders_sent.
CREATE TABLE irm.job_marks (
  job_key     varchar(80)  NOT NULL,
  run_on      date         NOT NULL,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY (job_key, run_on)
);
GRANT SELECT, INSERT, DELETE ON irm.job_marks TO sgk_app_role;
