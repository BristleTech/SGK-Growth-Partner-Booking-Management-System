-- Development phases linked to payment phases (Bhargav, 24 Dec 2026).
-- * Admin groups a project's pipeline phases into development phases, one per payment phase, each with a target date.
--   A development phase counts for the same % as its payment phase, so project progress and payments use one scale.
-- * Payment phase n (from phase 3) is reminded when work reaches the total % of phases 1 to n-2: with four phases of 25%,
--   phase 3 at 25% and phase 4 at 50%. An unpaid phase warns Admin; it never stops the work.
-- * A project without rows here is not linked and behaves exactly as before.
-- * Admin may also move a phase's due date (not only its last date), for one investor or for every unpaid investor.

CREATE TABLE irm.development_phases (
  project_id   uuid          NOT NULL REFERENCES prm.projects(id),
  stage_no     smallint      NOT NULL,             -- the payment phase it goes with
  percent      numeric(5,2)  NOT NULL,             -- copied from the project's payment phase when Admin links them
  target_date  date          NOT NULL,
  updated_by   uuid          NOT NULL REFERENCES identity.staff_users(id),
  updated_at   timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, stage_no),
  CONSTRAINT irm_dev_stage CHECK (stage_no >= 1),
  CONSTRAINT irm_dev_percent CHECK (percent > 0 AND percent <= 100)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON irm.development_phases TO sgk_app_role;

-- Which development phase a pipeline phase belongs to (null while the project is not linked).
ALTER TABLE irm.phases ADD COLUMN stage_no smallint;

-- The latest row per investor and phase wins; a null date means "as in the investment's own schedule".
ALTER TABLE irm.stage_overrides ADD COLUMN new_due_date date;

-- Admin hears this many days before a due date that the work has not reached the reminder point yet.
INSERT INTO platform.system_settings (key, value) VALUES ('irm_work_late_alert_days', '30') ON CONFLICT (key) DO NOTHING;

-- Payment phases 1 and 2 are always committed. Investments not yet submitted get them ticked, unless an investor has
-- already accepted the phases as they were (then the partner's next save ticks them and asks for a new acceptance).
UPDATE prm.investment_stages s SET committed = true
  FROM prm.deals d
 WHERE d.id = s.deal_id AND d.status = 'DRAFT' AND s.stage_no <= 2 AND NOT s.committed
   AND NOT EXISTS (SELECT 1 FROM prm.co_investors x WHERE x.deal_id = d.id AND x.accepted_at IS NOT NULL);
