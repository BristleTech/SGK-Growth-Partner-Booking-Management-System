-- GP PRM Phase 4 (PRM screen designs; user decisions 17 Dec 2026): investment projects and GPI investments.
--   * A project is published by SGK, from a GPL deal whose legal checklist is 4/4, or as a new SGK project.
--     Admin sets its tenure, its 4 payment stages (% typed by Admin, due date and end date each) and its return
--     schedule (Year 1 / 2 / 3 rows: date, % of the investment or a ₹ amount, note). Nothing is fixed in code.
--   * An investment copies the project's stages and returns; Admin / Sub Admin / Accounts (prm.schedule.manage) may
--     adjust them for that investment until it is approved, then they are fixed.
--   * Co-investors are their own person records (Layer 3 prep); shares total exactly 100%.

CREATE TABLE prm.projects (
  id               uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  source_deal_id   uuid           UNIQUE REFERENCES prm.deals(id),     -- the GPL it came from, if any
  name             varchar(160)   NOT NULL,
  location         varchar(300)   NOT NULL,
  latitude         numeric(9, 6),
  longitude        numeric(9, 6),
  project_value    numeric(14, 2) NOT NULL,                            -- = the most that can be invested
  govt_value       numeric(14, 2),
  size_text        varchar(80),
  description      varchar(4000),
  tenure_months    smallint       NOT NULL,
  payment_terms    varchar(8000)  NOT NULL,                            -- payment clause + T&C behind the "Payment terms" link
  status           varchar(12)    NOT NULL DEFAULT 'DRAFT',
  published_at     timestamptz,
  created_by       uuid           NOT NULL REFERENCES identity.staff_users(id),
  created_at       timestamptz    NOT NULL DEFAULT now(),
  updated_at       timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT project_status CHECK (status IN ('DRAFT', 'PUBLISHED', 'UNPUBLISHED')),
  CONSTRAINT project_value  CHECK (project_value > 0 AND (govt_value IS NULL OR govt_value > 0)),
  CONSTRAINT project_tenure CHECK (tenure_months BETWEEN 1 AND 240)
);
GRANT SELECT, INSERT, UPDATE ON prm.projects TO sgk_app_role;

CREATE TABLE prm.project_stages (
  project_id  uuid          NOT NULL REFERENCES prm.projects(id) ON DELETE CASCADE,
  stage_no    smallint      NOT NULL,
  percent     numeric(5, 2) NOT NULL,
  due_date    date          NOT NULL,
  end_date    date          NOT NULL,
  PRIMARY KEY (project_id, stage_no),
  CONSTRAINT pstage_no    CHECK (stage_no BETWEEN 1 AND 4),
  CONSTRAINT pstage_pct   CHECK (percent > 0 AND percent <= 100),
  CONSTRAINT pstage_dates CHECK (end_date >= due_date)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.project_stages TO sgk_app_role;

CREATE TABLE prm.project_returns (
  id          uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid           NOT NULL REFERENCES prm.projects(id) ON DELETE CASCADE,
  year_no     smallint       NOT NULL,
  due_date    date           NOT NULL,
  kind        varchar(8)     NOT NULL,
  value       numeric(14, 2) NOT NULL,
  note        varchar(300),
  CONSTRAINT preturn_year  CHECK (year_no BETWEEN 1 AND 20),
  CONSTRAINT preturn_kind  CHECK (kind IN ('PERCENT', 'AMOUNT')),
  CONSTRAINT preturn_value CHECK (value > 0 AND (kind = 'AMOUNT' OR value <= 1000))
);
CREATE INDEX ix_prm_project_returns ON prm.project_returns (project_id, due_date);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.project_returns TO sgk_app_role;

ALTER TABLE prm.files ADD COLUMN project_id uuid REFERENCES prm.projects(id);   -- PROJECT_DOCUMENT files

-- One row per GPI deal.
CREATE TABLE prm.gpi_details (
  deal_id          uuid           PRIMARY KEY REFERENCES prm.deals(id) ON DELETE CASCADE,
  project_id       uuid           NOT NULL REFERENCES prm.projects(id),
  amount           numeric(14, 2),
  terms_accepted_at timestamptz,
  updated_at       timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT gpi_amount CHECK (amount IS NULL OR amount > 0)
);
CREATE INDEX ix_prm_gpi_project ON prm.gpi_details (project_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.gpi_details TO sgk_app_role;

-- The investment's own copy of the payment stages; the partner ticks the ones they commit to now (at least one).
CREATE TABLE prm.investment_stages (
  deal_id      uuid           NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  stage_no     smallint       NOT NULL,
  percent      numeric(5, 2)  NOT NULL,
  amount       numeric(14, 2) NOT NULL,
  due_date     date           NOT NULL,
  end_date     date           NOT NULL,
  committed    boolean        NOT NULL DEFAULT false,
  PRIMARY KEY (deal_id, stage_no),
  CONSTRAINT istage_dates CHECK (end_date >= due_date)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.investment_stages TO sgk_app_role;

-- The investment's own copy of the return schedule (amount worked out from the investment for % rows).
CREATE TABLE prm.investment_returns (
  id          uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id     uuid           NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  year_no     smallint       NOT NULL,
  due_date    date           NOT NULL,
  kind        varchar(8)     NOT NULL,
  value       numeric(14, 2) NOT NULL,
  amount      numeric(14, 2) NOT NULL,
  note        varchar(300),
  CONSTRAINT ireturn_kind CHECK (kind IN ('PERCENT', 'AMOUNT'))
);
CREATE INDEX ix_prm_investment_returns ON prm.investment_returns (deal_id, due_date);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.investment_returns TO sgk_app_role;
ALTER TABLE prm.money_events ADD CONSTRAINT money_return FOREIGN KEY (return_id) REFERENCES prm.investment_returns(id);

-- Co-investors: own person records. The partner counts only if added as a row.
CREATE TABLE prm.co_investors (
  id                uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id           uuid           NOT NULL REFERENCES prm.deals(id) ON DELETE CASCADE,
  full_name         varchar(120)   NOT NULL,
  mobile_e164       varchar(16),
  relation          varchar(60),
  share_percent     numeric(5, 2)  NOT NULL,
  pan_number        varchar(10),
  is_adult          boolean        NOT NULL DEFAULT false,      -- 18 or older (ticked)
  consent           boolean        NOT NULL DEFAULT false,
  sort_order        smallint       NOT NULL DEFAULT 0,
  created_at        timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT coinv_share  CHECK (share_percent > 0 AND share_percent <= 100),
  CONSTRAINT coinv_mobile CHECK (mobile_e164 IS NULL OR mobile_e164 ~ '^\+91[6-9][0-9]{9}$'),
  CONSTRAINT coinv_pan    CHECK (pan_number IS NULL OR pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$')
);
CREATE INDEX ix_prm_co_investors ON prm.co_investors (deal_id, sort_order);
GRANT SELECT, INSERT, UPDATE, DELETE ON prm.co_investors TO sgk_app_role;
ALTER TABLE prm.files ADD COLUMN co_investor_id uuid REFERENCES prm.co_investors(id) ON DELETE SET NULL;
-- prm.kyc_checks.subject holds the co-investor's id for their PHOTO / AADHAAR / PAN checks.

-- PRM notices use the existing notification outbox: in-app now; email / WhatsApp rows are recorded as "channel inactive"
-- until a provider is chosen (WhatsApp only for partners who opted in).
INSERT INTO platform.notification_templates (event_type, audience, channel, title, subject, body) VALUES
  ('PRM_UPDATE', 'PARTNER', 'IN_APP', '{{dealCode}}: {{headline}}', NULL, '{{message}}'),
  ('PRM_UPDATE', 'PARTNER', 'EMAIL', '{{dealCode}}: {{headline}}', 'SGK project {{dealCode}}: {{headline}}',
   E'{{message}}\n\nOpen in SGK: {{link}}\n\n— Shri Gurukeshav Projects'),
  ('PRM_UPDATE', 'PARTNER', 'WHATSAPP', '{{dealCode}}: {{headline}}', NULL, 'SGK {{dealCode}}: {{headline}}. {{message}}'),
  ('PRM_STAFF_UPDATE', 'ADMIN', 'IN_APP', '{{dealCode}}: {{headline}}', NULL, '{{message}}'),
  ('PRM_STAFF_UPDATE', 'ADMIN', 'EMAIL', '{{dealCode}}: {{headline}}', 'PRM {{dealCode}}: {{headline}}',
   E'{{message}}\n\nOpen in SGK: {{link}}\n\n— SGK platform');
ALTER TABLE platform.notifications ADD COLUMN prm_deal_id uuid REFERENCES prm.deals(id);

-- Overdue payment-stage reminders to staff are sent once per stage.
ALTER TABLE prm.investment_stages ADD COLUMN overdue_notified_at timestamptz;
