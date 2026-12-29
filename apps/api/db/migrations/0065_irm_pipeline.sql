-- IRM (Layer 3) Phase 2: project pipeline (templates → phases → milestones), revised-date requests and the approvals
-- tracker (PRD FR-PIPE-01..08, FR-APR-01..04; Architecture §3 "Pipeline"). Investments stay in prm; a PRM project gets its
-- IRM pipeline when Admin sets it up from a template ("Set up project" on the Projects board).
-- Statuses that depend on the date (Delayed) are worked out in code, never stored.

-- ---------- template library (IRM settings) ----------
CREATE TABLE irm.templates (
  id                 uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  name               varchar(120)  NOT NULL,
  kind               varchar(12)   NOT NULL,
  is_active          boolean       NOT NULL DEFAULT true,
  source_project_id  uuid          REFERENCES prm.projects(id),  -- "Save as template" from a project
  created_by         uuid          REFERENCES identity.staff_users(id),
  created_at         timestamptz   NOT NULL DEFAULT now(),
  updated_at         timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT irm_template_kind CHECK (kind IN ('PLOTTED', 'APARTMENT', 'VILLAS', 'CUSTOM'))
);
CREATE TABLE irm.template_phases (
  id           uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id  uuid          NOT NULL REFERENCES irm.templates(id) ON DELETE CASCADE,
  name         varchar(120)  NOT NULL,
  sort_order   smallint      NOT NULL
);
CREATE INDEX template_phases_template ON irm.template_phases (template_id, sort_order);
CREATE TABLE irm.template_milestones (
  id                      uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  template_phase_id       uuid          NOT NULL REFERENCES irm.template_phases(id) ON DELETE CASCADE,
  name                    varchar(160)  NOT NULL,
  weight                  numeric(6,2)  NOT NULL DEFAULT 1,
  proof_required          boolean       NOT NULL DEFAULT true,
  sort_order              smallint      NOT NULL,
  default_approval_names  text[]        NOT NULL DEFAULT '{}',  -- approvals the project gets with this milestone, linked to it
  CONSTRAINT irm_tm_weight CHECK (weight > 0 AND weight <= 1000)
);
CREATE INDEX template_milestones_phase ON irm.template_milestones (template_phase_id, sort_order);

-- ---------- per project ----------
CREATE TABLE irm.project_settings (
  project_id          uuid          PRIMARY KEY REFERENCES prm.projects(id),
  template_id         uuid          REFERENCES irm.templates(id),
  kind                varchar(12)   NOT NULL,   -- the template kind it was built from (Projects board "Type")
  geofence_radius_m   integer       NOT NULL DEFAULT 300,
  auto_publish        boolean       NOT NULL DEFAULT false,
  status              varchar(10)   NOT NULL DEFAULT 'ACTIVE',
  status_reason       varchar(300),
  created_by          uuid          NOT NULL REFERENCES identity.staff_users(id),
  created_at          timestamptz   NOT NULL DEFAULT now(),
  updated_at          timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT irm_ps_kind CHECK (kind IN ('PLOTTED', 'APARTMENT', 'VILLAS', 'CUSTOM')),
  CONSTRAINT irm_ps_radius CHECK (geofence_radius_m BETWEEN 50 AND 5000),
  CONSTRAINT irm_ps_status CHECK (status IN ('ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'))
);

CREATE TABLE irm.phases (
  id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid          NOT NULL REFERENCES prm.projects(id),
  name        varchar(120)  NOT NULL,
  sort_order  smallint      NOT NULL,
  created_at  timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX phases_project ON irm.phases (project_id, sort_order);

CREATE TABLE irm.milestones (
  id                    uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  phase_id              uuid          NOT NULL REFERENCES irm.phases(id),
  name                  varchar(160)  NOT NULL,
  weight                numeric(6,2)  NOT NULL DEFAULT 1,
  proof_required        boolean       NOT NULL DEFAULT true,
  planned_start         date,
  planned_end           date,
  revised_start         date,          -- set when Admin accepts a revised-date request
  revised_end           date,
  revised_reason        varchar(300),
  status                varchar(12)   NOT NULL DEFAULT 'NOT_STARTED',
  hold_reason           varchar(300),
  started_at            timestamptz,
  done_at               timestamptz,
  gate_override_reason  varchar(300),  -- started before a linked approval was Approved (Admin, audited)
  gate_override_by      uuid          REFERENCES identity.staff_users(id),
  delay_notified_on     date,          -- the day investors were told it is Delayed (once)
  sort_order            smallint      NOT NULL,
  created_at            timestamptz   NOT NULL DEFAULT now(),
  updated_at            timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT irm_ms_weight CHECK (weight > 0 AND weight <= 1000),
  CONSTRAINT irm_ms_status CHECK (status IN ('NOT_STARTED', 'IN_PROGRESS', 'DONE', 'ON_HOLD')),
  CONSTRAINT irm_ms_dates CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end >= planned_start),
  CONSTRAINT irm_ms_revised CHECK (revised_end IS NULL OR revised_start IS NULL OR revised_end >= revised_start),
  CONSTRAINT irm_ms_hold CHECK (status <> 'ON_HOLD' OR hold_reason IS NOT NULL)
);
CREATE INDEX milestones_phase ON irm.milestones (phase_id, sort_order);

-- A PM (or staff) proposes new dates with a reason; Admin accepts or declines. Investors hear only of an acceptance.
CREATE TABLE irm.milestone_date_requests (
  id              uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  milestone_id    uuid          NOT NULL REFERENCES irm.milestones(id) ON DELETE CASCADE,
  proposed_start  date,
  proposed_end    date          NOT NULL,
  reason          varchar(300)  NOT NULL,
  requested_by    uuid          NOT NULL REFERENCES identity.staff_users(id),
  requested_at    timestamptz   NOT NULL DEFAULT now(),
  decision        varchar(10),
  decision_note   varchar(300),
  decided_by      uuid          REFERENCES identity.staff_users(id),
  decided_at      timestamptz,
  CONSTRAINT irm_mdr_decision CHECK (decision IS NULL OR decision IN ('ACCEPTED', 'DECLINED')),
  CONSTRAINT irm_mdr_dates CHECK (proposed_start IS NULL OR proposed_end >= proposed_start)
);
CREATE UNIQUE INDEX mdr_one_open ON irm.milestone_date_requests (milestone_id) WHERE decision IS NULL;

-- ---------- approvals tracker ----------
CREATE TABLE irm.approvals (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid          NOT NULL REFERENCES prm.projects(id),
  name                varchar(160)  NOT NULL,
  authority           varchar(160),
  status              varchar(14)   NOT NULL DEFAULT 'NOT_APPLIED',
  applied_on          date,
  expected_on         date,
  approved_on         date,
  number              varchar(80),
  valid_until         date,
  file_id             uuid          REFERENCES irm.files(id),   -- the letter (PDF or photo); investors get a watermarked view
  investor_visible    boolean       NOT NULL DEFAULT true,
  investor_remark     varchar(200),  -- shown to investors, e.g. "Not needed below threshold · confirmed by legal team"
  internal_note       varchar(1000), -- staff only (fees paid, contacts)
  overdue_alerted_on  date,          -- Admin told it is past its expected date (once)
  expiry_alerted_on   date,          -- Admin told validity ends within 60 days (once)
  sort_order          smallint      NOT NULL DEFAULT 0,
  created_by          uuid          REFERENCES identity.staff_users(id),
  created_at          timestamptz   NOT NULL DEFAULT now(),
  updated_at          timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT irm_apr_status CHECK (status IN ('NOT_APPLIED', 'APPLIED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'NOT_REQUIRED')),
  CONSTRAINT irm_apr_approved CHECK (status <> 'APPROVED' OR approved_on IS NOT NULL)
);
CREATE INDEX approvals_project ON irm.approvals (project_id, sort_order);
CREATE UNIQUE INDEX approvals_project_name ON irm.approvals (project_id, lower(name));

-- A milestone cannot be started while a linked approval is not Approved (or Not required), unless Admin overrides.
CREATE TABLE irm.milestone_approvals (
  milestone_id  uuid  NOT NULL REFERENCES irm.milestones(id) ON DELETE CASCADE,
  approval_id   uuid  NOT NULL REFERENCES irm.approvals(id) ON DELETE CASCADE,
  PRIMARY KEY (milestone_id, approval_id)
);

-- Approval letters live in the IRM file store too (no investor of their own).
ALTER TABLE irm.files DROP CONSTRAINT irm_files_kind;
ALTER TABLE irm.files ADD CONSTRAINT irm_files_kind CHECK (kind IN ('BANK_PROOF', 'PAYOUT_RECEIPT', 'APPROVAL_LETTER'));
ALTER TABLE irm.files ADD COLUMN project_id uuid REFERENCES prm.projects(id);

-- ---------- grants (least privilege) ----------
GRANT SELECT, INSERT, UPDATE ON irm.templates, irm.project_settings, irm.milestone_date_requests TO sgk_app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON irm.template_phases, irm.template_milestones, irm.phases, irm.milestones, irm.approvals, irm.milestone_approvals TO sgk_app_role;

-- ---------- the four starting templates (logic design "Default template"; editable in IRM settings) ----------
-- Paperwork milestones (title, approvals, release) need no photo; site work does. Site work that legally waits for an
-- approval is linked to it by name: the project gets that approval (Not applied) when it is set up from the template.
CREATE FUNCTION pg_temp.seed_template(t_name text, t_kind text, phases jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  tid uuid; pid uuid; ph jsonb; ms jsonb; i int := 0; j int;
BEGIN
  INSERT INTO irm.templates (name, kind) VALUES (t_name, t_kind) RETURNING id INTO tid;
  FOR ph IN SELECT * FROM jsonb_array_elements(phases) LOOP
    i := i + 1; j := 0;
    INSERT INTO irm.template_phases (template_id, name, sort_order) VALUES (tid, ph->>'name', i) RETURNING id INTO pid;
    FOR ms IN SELECT * FROM jsonb_array_elements(ph->'milestones') LOOP
      j := j + 1;
      INSERT INTO irm.template_milestones (template_phase_id, name, proof_required, sort_order, default_approval_names)
      VALUES (pid, ms->>'n', coalesce((ms->>'p')::boolean, true), j,
              coalesce(ARRAY(SELECT jsonb_array_elements_text(ms->'a')), '{}'));
    END LOOP;
  END LOOP;
END $$;

SELECT pg_temp.seed_template('Plotted development', 'PLOTTED', '[
  {"name": "Land and title", "milestones": [{"n": "Land registration", "p": false}, {"n": "Title and legal due diligence", "p": false}, {"n": "DC conversion (agricultural to non-agricultural)", "p": false}]},
  {"name": "Approvals", "milestones": [{"n": "Layout plan approval", "p": false}, {"n": "RERA registration", "p": false}, {"n": "Environmental clearance (if needed)", "p": false}]},
  {"name": "Kick-off", "milestones": [{"n": "Bhoomi pooja"}]},
  {"name": "Site preparation", "milestones": [{"n": "Survey and boundary demarcation", "a": ["Layout plan approval"]}, {"n": "Clearing and levelling", "a": ["Layout plan approval"]}]},
  {"name": "Infrastructure", "milestones": [{"n": "Internal roads: base layer", "a": ["Layout plan approval"]}, {"n": "Internal roads: asphalt", "a": ["Layout plan approval"]}, {"n": "Storm-water drains", "a": ["Layout plan approval"]}, {"n": "Underground drainage", "a": ["Layout plan approval"]}, {"n": "Water lines and overhead tank", "a": ["Layout plan approval"]}, {"n": "Electrical lines, streetlights and transformer", "a": ["Layout plan approval"]}]},
  {"name": "Finishing", "milestones": [{"n": "Compound wall and entrance arch"}, {"n": "Parks and plantation"}, {"n": "Plot boundary stones and numbering"}]},
  {"name": "Release and handover", "milestones": [{"n": "Release of sites held by the authority", "p": false}, {"n": "Khata", "p": false}, {"n": "Plot registration or sale", "p": false}, {"n": "Final handover"}]}
]'::jsonb);

SELECT pg_temp.seed_template('Apartment', 'APARTMENT', '[
  {"name": "Land and title", "milestones": [{"n": "Land registration", "p": false}, {"n": "Title and legal due diligence", "p": false}, {"n": "DC conversion", "p": false}]},
  {"name": "Approvals", "milestones": [{"n": "Building plan sanction", "p": false}, {"n": "RERA registration", "p": false}, {"n": "Environmental clearance", "p": false}, {"n": "Fire NOC", "p": false}, {"n": "Airport height NOC (where needed)", "p": false}, {"n": "Commencement certificate", "p": false}]},
  {"name": "Kick-off", "milestones": [{"n": "Bhoomi pooja"}]},
  {"name": "Foundation", "milestones": [{"n": "Excavation", "a": ["Building plan sanction", "Commencement certificate"]}, {"n": "Footings", "a": ["Building plan sanction"]}, {"n": "Basement and plinth", "a": ["Building plan sanction"]}]},
  {"name": "Structure", "milestones": [{"n": "Slab 1"}, {"n": "Slab 2"}, {"n": "Slab 3"}, {"n": "Roof slab"}]},
  {"name": "Enclosure and services", "milestones": [{"n": "Block work"}, {"n": "Plumbing and electrical"}, {"n": "Plastering"}]},
  {"name": "Finishing", "milestones": [{"n": "Flooring"}, {"n": "Doors and windows"}, {"n": "Painting"}, {"n": "Lifts"}]},
  {"name": "Amenities and external works", "milestones": [{"n": "Clubhouse"}, {"n": "Pool"}, {"n": "Landscaping"}, {"n": "Power and water connections"}]},
  {"name": "Completion", "milestones": [{"n": "Occupancy certificate", "p": false}, {"n": "Khata", "p": false}, {"n": "Handover to buyers"}]}
]'::jsonb);

SELECT pg_temp.seed_template('Villas', 'VILLAS', '[
  {"name": "Land and title", "milestones": [{"n": "Land registration", "p": false}, {"n": "Title and legal due diligence", "p": false}, {"n": "DC conversion", "p": false}]},
  {"name": "Approvals", "milestones": [{"n": "Layout plan approval", "p": false}, {"n": "Building plan sanction", "p": false}, {"n": "RERA registration", "p": false}]},
  {"name": "Kick-off", "milestones": [{"n": "Bhoomi pooja"}]},
  {"name": "Layout infrastructure", "milestones": [{"n": "Roads", "a": ["Layout plan approval"]}, {"n": "Drains", "a": ["Layout plan approval"]}, {"n": "Water lines", "a": ["Layout plan approval"]}, {"n": "Electrical lines", "a": ["Layout plan approval"]}]},
  {"name": "Cluster A construction", "milestones": [{"n": "Foundation", "a": ["Building plan sanction"]}, {"n": "Structure", "a": ["Building plan sanction"]}, {"n": "Roof"}, {"n": "Finishing"}]},
  {"name": "Common amenities", "milestones": [{"n": "Clubhouse"}, {"n": "Landscaping"}, {"n": "Gate and security"}]},
  {"name": "Completion", "milestones": [{"n": "Occupancy certificate", "p": false}, {"n": "Khata", "p": false}, {"n": "Handover"}]}
]'::jsonb);

SELECT pg_temp.seed_template('Custom', 'CUSTOM', '[]'::jsonb);
