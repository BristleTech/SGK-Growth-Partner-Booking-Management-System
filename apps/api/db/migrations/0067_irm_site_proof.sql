-- IRM Phase 3, part 2 of 2: Project Managers and site proof (PRD 4.4 FR-PROOF-01..08, Architecture §5).
--   * PROJECT_MANAGER role: signs in with mobile + authenticator like a Sub Admin; sees only assigned projects;
--     gets "See Investors (IRM)" and "Post updates".
--   * irm.project_managers: who manages which project (removed_at keeps the history).
--   * irm.site_updates: a PM's update on a milestone; DRAFT → WAITING → PUBLISHED (or SENT_BACK / REJECTED).
--   * irm.media: one photo or video with every check result; the original and the stamped copy are irm.files.
--   * irm.media_chunks: 5 MB parts of an upload in progress (deleted when complete, or after 48 h by the cleanup job).

-- ---------- 1. the role ----------
INSERT INTO identity.roles (id, code, label) VALUES (10, 'PROJECT_MANAGER', 'Project Manager') ON CONFLICT (id) DO NOTHING;
INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM identity.roles r, identity.permissions p
 WHERE r.code = 'PROJECT_MANAGER' AND p.code IN ('irm.view', 'irm.update.post')
ON CONFLICT DO NOTHING;
UPDATE platform.system_settings
   SET value = value || '["PROJECT_MANAGER"]'::jsonb, updated_at = now()
 WHERE key = 'staff_second_factor_roles' AND NOT value ? 'PROJECT_MANAGER';

-- ---------- 2. who manages which project ----------
CREATE TABLE irm.project_managers (
  project_id     uuid        NOT NULL REFERENCES prm.projects(id),
  staff_user_id  uuid        NOT NULL REFERENCES identity.staff_users(id),
  assigned_at    timestamptz NOT NULL DEFAULT now(),
  assigned_by    uuid        NOT NULL REFERENCES identity.staff_users(id),
  removed_at     timestamptz,
  removed_by     uuid        REFERENCES identity.staff_users(id),
  PRIMARY KEY (project_id, staff_user_id)
);
CREATE INDEX ix_irm_pm_staff ON irm.project_managers (staff_user_id) WHERE removed_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON irm.project_managers TO sgk_app_role;

-- ---------- 3. site updates ----------
CREATE TABLE irm.site_updates (
  id                      uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id              uuid         NOT NULL REFERENCES prm.projects(id),
  milestone_id            uuid         NOT NULL REFERENCES irm.milestones(id),
  caption                 text,
  marks_done              boolean      NOT NULL DEFAULT false,
  status                  varchar(12)  NOT NULL DEFAULT 'DRAFT',
  posted_by               uuid         NOT NULL REFERENCES identity.staff_users(id),
  created_at              timestamptz  NOT NULL DEFAULT now(),
  updated_at              timestamptz  NOT NULL DEFAULT now(),
  submitted_at            timestamptz,
  reviewed_by             uuid         REFERENCES identity.staff_users(id),
  reviewed_at             timestamptz,
  review_note             text,
  published_at            timestamptz,
  -- "Ask Admin for an exception": the PM is outside the boundary for a real reason (e.g. an off-site precast yard).
  exception_reason        text,
  exception_requested_at  timestamptz,
  exception_distance_m    integer,
  -- Admin's one-time exception for this update (FR-PROOF-04): media outside the boundary are then accepted.
  override_reason         text,
  override_by             uuid         REFERENCES identity.staff_users(id),
  override_at             timestamptz,
  CONSTRAINT irm_updates_status CHECK (status IN ('DRAFT', 'WAITING', 'SENT_BACK', 'PUBLISHED', 'REJECTED')),
  CONSTRAINT irm_updates_caption CHECK (caption IS NULL OR length(caption) <= 1000)
);
CREATE INDEX ix_irm_updates_project ON irm.site_updates (project_id, status, published_at DESC);
CREATE INDEX ix_irm_updates_milestone ON irm.site_updates (milestone_id);
GRANT SELECT, INSERT, UPDATE ON irm.site_updates TO sgk_app_role;

-- ---------- 4. media ----------
ALTER TABLE irm.files DROP CONSTRAINT irm_files_kind;
ALTER TABLE irm.files ADD CONSTRAINT irm_files_kind CHECK (kind IN ('BANK_PROOF', 'PAYOUT_RECEIPT', 'APPROVAL_LETTER', 'MEDIA_ORIGINAL', 'MEDIA_STAMPED'));

CREATE TABLE irm.media (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid          NOT NULL REFERENCES prm.projects(id),
  update_id           uuid          REFERENCES irm.site_updates(id),
  material_id         uuid,                                  -- IRM Phase 4 (material arrival site photo)
  kind                varchar(5)    NOT NULL,
  mime_type           varchar(60)   NOT NULL,
  size_bytes          integer       NOT NULL,
  chunks_expected     integer       NOT NULL,
  original_file_id    uuid          REFERENCES irm.files(id),
  stamped_file_id     uuid          REFERENCES irm.files(id),
  sha256              char(64)      UNIQUE,                  -- FR-PROOF-08: the same file twice is refused
  captured_at_device  timestamptz   NOT NULL,                -- the phone's clock at capture
  captured_at         timestamptz   NOT NULL,                -- corrected by the phone-to-server clock gap
  client_now          timestamptz   NOT NULL,
  time_gap_s          integer       NOT NULL,                -- server time minus phone time; over 600 s is flagged
  received_at         timestamptz,                           -- upload complete
  latitude            numeric(9,6)  NOT NULL,
  longitude           numeric(9,6)  NOT NULL,
  accuracy_m          numeric(7,1)  NOT NULL,
  distance_m          integer       NOT NULL,
  inside_geofence     boolean       NOT NULL,
  duration_s          numeric(6,1),
  device              varchar(200),
  uploaded_by         uuid          NOT NULL REFERENCES identity.staff_users(id),
  processing          varchar(9)    NOT NULL DEFAULT 'UPLOADING',
  failure_reason      varchar(200),
  claimed_at          timestamptz,
  created_at          timestamptz   NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  CONSTRAINT irm_media_kind CHECK (kind IN ('PHOTO', 'VIDEO')),
  CONSTRAINT irm_media_processing CHECK (processing IN ('UPLOADING', 'QUEUED', 'DONE', 'FAILED')),
  CONSTRAINT irm_media_owner CHECK (update_id IS NOT NULL OR material_id IS NOT NULL),
  CONSTRAINT irm_media_accuracy CHECK (accuracy_m >= 0)
);
CREATE INDEX ix_irm_media_update ON irm.media (update_id) WHERE removed_at IS NULL;
CREATE INDEX ix_irm_media_queue ON irm.media (processing, created_at) WHERE processing IN ('UPLOADING', 'QUEUED');
GRANT SELECT, INSERT, UPDATE ON irm.media TO sgk_app_role;

CREATE TABLE irm.media_chunks (
  media_id    uuid        NOT NULL REFERENCES irm.media(id),
  n           integer     NOT NULL,
  content     bytea       NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (media_id, n),
  CONSTRAINT irm_chunk_n CHECK (n >= 0)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON irm.media_chunks TO sgk_app_role;

-- ---------- 5. proof rules (IRM settings) ----------
INSERT INTO platform.system_settings (key, value) VALUES
  ('irm_proof_max_accuracy_m', '50'),
  ('irm_proof_max_age_hours', '24'),
  ('irm_proof_clock_gap_minutes', '10'),
  ('irm_proof_max_video_seconds', '90'),
  ('irm_proof_max_photos', '10'),
  ('irm_proof_max_videos', '3')
ON CONFLICT (key) DO NOTHING;
