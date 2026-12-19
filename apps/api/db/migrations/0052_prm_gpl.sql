-- GP PRM Phase 2 (PRM screen designs, 17 Dec 2026): the GPL land-deal form, and staff review up to "Awaiting final approval".
--   * prm.gpl_details      land, owner and declarations for one GPL deal (one row per deal, written while it is a draft)
--   * prm.kyc_checks       Verify / Reject per owner KYC item (photo, Aadhaar, PAN) by staff with "Verify KYC"
--   * prm.legal_checks     the 4-item legal checklist (Title clear, No encumbrance, Land use, Owner identity)
--   * prm.deal_events      the deal's history: submissions, decisions and comments (partner_visible = the partner sees it)

CREATE TABLE prm.gpl_details (
  deal_id             uuid           PRIMARY KEY REFERENCES prm.deals(id) ON DELETE CASCADE,
  -- Land
  project_stage       varchar(80),                     -- from the PROJECT_STAGE suggestions, or typed by the partner
  size_value          numeric(12, 2),
  size_unit           varchar(12),
  asking_price        numeric(14, 2),                  -- rupees
  govt_value          numeric(14, 2),                  -- guidance value, optional
  deal_kind           varchar(80),                     -- from the DEAL_TYPE suggestions, or typed
  latitude            numeric(9, 6),                   -- map pin
  longitude           numeric(9, 6),
  address             varchar(400),
  survey_details      varchar(400),                    -- survey / khata numbers; also used by the "already exists" check
  -- Landowner
  owner_name          varchar(120),
  owner_mobile_e164   varchar(16),
  owner_gender        varchar(10),
  owner_pan_number    varchar(10),
  owner_consent       boolean        NOT NULL DEFAULT false,   -- "The owner agreed to share these details with SGK"
  -- Review step
  declarations_at     timestamptz,                     -- both declarations ticked at submission
  updated_at          timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT gpl_size_unit   CHECK (size_unit IS NULL OR size_unit IN ('ACRES', 'GUNTAS', 'CENTS', 'SQ_FT', 'SQ_YD', 'HECTARES')),
  CONSTRAINT gpl_gender      CHECK (owner_gender IS NULL OR owner_gender IN ('MALE', 'FEMALE', 'OTHER')),
  CONSTRAINT gpl_amounts     CHECK ((asking_price IS NULL OR asking_price > 0) AND (govt_value IS NULL OR govt_value > 0) AND (size_value IS NULL OR size_value > 0)),
  CONSTRAINT gpl_pin         CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CONSTRAINT gpl_owner_mobile CHECK (owner_mobile_e164 IS NULL OR owner_mobile_e164 ~ '^\+91[6-9][0-9]{9}$'),
  CONSTRAINT gpl_owner_pan   CHECK (owner_pan_number IS NULL OR owner_pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$')
);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.gpl_details TO sgk_app_role;

-- Verify / Reject for each owner KYC item. subject = OWNER for a GPL (co-investors are added with GPI in Phase 4).
CREATE TABLE prm.kyc_checks (
  deal_id     uuid          NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  subject     varchar(60)   NOT NULL DEFAULT 'OWNER',
  item        varchar(20)   NOT NULL,
  file_id     uuid          NOT NULL REFERENCES prm.files(id),   -- the exact file that was checked
  status      varchar(10)   NOT NULL,
  note        varchar(500),
  checked_by  uuid          NOT NULL REFERENCES identity.staff_users(id),
  checked_at  timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, subject, item),
  CONSTRAINT kyc_check_item   CHECK (item IN ('PHOTO', 'AADHAAR', 'PAN')),
  CONSTRAINT kyc_check_status CHECK (status IN ('VERIFIED', 'REJECTED')),
  CONSTRAINT kyc_check_reason CHECK (status = 'VERIFIED' OR length(trim(coalesce(note, ''))) > 0)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.kyc_checks TO sgk_app_role;

-- The legal checklist. Every item must be verified before "Send for final approval".
CREATE TABLE prm.legal_checks (
  deal_id     uuid          NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  item        varchar(20)   NOT NULL,
  verified    boolean       NOT NULL,
  note        varchar(500),
  checked_by  uuid          NOT NULL REFERENCES identity.staff_users(id),
  checked_at  timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, item),
  CONSTRAINT legal_check_item CHECK (item IN ('TITLE_CLEAR', 'NO_ENCUMBRANCE', 'LAND_USE', 'OWNER_IDENTITY'))
);
GRANT SELECT, INSERT, UPDATE ON prm.legal_checks TO sgk_app_role;
ALTER TABLE prm.deals ADD COLUMN legal_note varchar(1000);   -- Legal's own note on the checklist (staff only)

-- History of one deal. The audit log stays the full record; this is what the screens show.
CREATE TABLE prm.deal_events (
  id               bigint        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deal_id          uuid          NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  event            varchar(40)   NOT NULL,
  from_status      prm.deal_status,
  to_status        prm.deal_status,
  comment          varchar(2000),
  attachment_id    uuid          REFERENCES prm.files(id),
  partner_visible  boolean       NOT NULL,
  actor_type       identity.actor_type NOT NULL,
  actor_id         uuid          NOT NULL,
  created_at       timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX ix_prm_deal_events_deal ON prm.deal_events (deal_id, id);
GRANT SELECT, INSERT ON prm.deal_events TO sgk_app_role;

-- A deleted draft takes its files with it (rows and stored objects; only drafts that were never sent are deleted).
GRANT DELETE ON prm.files TO sgk_app_role;

-- "This project already exists": land documents are compared by content hash across sent deals.
CREATE INDEX ix_prm_files_land_sha ON prm.files (sha256) WHERE kind = 'LAND_DOCUMENT' AND removed_at IS NULL;
