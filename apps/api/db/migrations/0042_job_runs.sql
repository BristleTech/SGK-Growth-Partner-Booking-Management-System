-- Phase 11 — background-job run history for System health (TS §40). Monitoring data only; kept 90 days.
CREATE TABLE platform.job_runs (
  id             bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job            varchar(60)  NOT NULL,
  started_at     timestamptz  NOT NULL,
  finished_at    timestamptz,
  outcome        varchar(10)  NOT NULL DEFAULT 'RUNNING' CHECK (outcome IN ('RUNNING', 'OK', 'FAILED')),
  rows_affected  integer,
  error_message  varchar(200),            -- cleaned short category only: never SQL, stack, values, tokens or bodies
  details        jsonb        NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX ix_job_runs_job ON platform.job_runs (job, started_at DESC);
CREATE INDEX ix_job_runs_started ON platform.job_runs (started_at);
-- DELETE only for the 90-day retention of this monitoring table.
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.job_runs TO sgk_app_role;
