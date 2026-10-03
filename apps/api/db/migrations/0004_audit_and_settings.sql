-- Phase 2 — audit-log framework (Schema V1.2 §16) and login settings (§18).

CREATE SCHEMA IF NOT EXISTS platform;

-- P2-8: security events (logins, lockouts, logouts) are kept distinguishable from business actions.
CREATE TYPE platform.audit_category AS ENUM ('BUSINESS', 'SECURITY');

CREATE TABLE platform.audit_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at   timestamptz             NOT NULL DEFAULT now(),
  category      platform.audit_category NOT NULL,
  actor_type    identity.actor_type     NOT NULL,
  actor_id      uuid,
  actor_role    varchar(20),
  action        varchar(60)             NOT NULL,
  entity_type   varchar(40)             NOT NULL,
  entity_id     uuid,
  before_state  jsonb,
  after_state   jsonb,
  metadata      jsonb                   NOT NULL DEFAULT '{}'::jsonb,
  ip_address    inet,
  user_agent    text,
  request_id    varchar(40)
);
CREATE INDEX ix_audit_entity   ON platform.audit_events (entity_type, entity_id);
CREATE INDEX ix_audit_category ON platform.audit_events (category, occurred_at DESC);

-- Immutability: nobody — not even the table owner — can change or delete audit events.
CREATE FUNCTION platform.audit_events_are_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events are immutable (% blocked)', TG_OP;
END $$;

CREATE TRIGGER trg_audit_events_no_update BEFORE UPDATE OR DELETE ON platform.audit_events
  FOR EACH ROW EXECUTE FUNCTION platform.audit_events_are_immutable();
CREATE TRIGGER trg_audit_events_no_truncate BEFORE TRUNCATE ON platform.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION platform.audit_events_are_immutable();

-- §18 settings. updated_by is null only for values set by a migration (founder-approved values).
CREATE TABLE platform.system_settings (
  key         varchar(60) PRIMARY KEY,
  value       jsonb       NOT NULL,
  updated_by  uuid        REFERENCES identity.staff_users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Least-privilege application role (TS §37). Deployments log the API in with a user that is a member of this role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgk_app_role') THEN
    CREATE ROLE sgk_app_role NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA master, identity, partner, platform TO sgk_app_role;
GRANT SELECT ON ALL TABLES IN SCHEMA master TO sgk_app_role;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA identity, partner TO sgk_app_role;
GRANT DELETE ON identity.sessions, identity.otp_challenges TO sgk_app_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA partner TO sgk_app_role;
GRANT SELECT ON platform.system_settings TO sgk_app_role;
GRANT SELECT, INSERT ON platform.audit_events TO sgk_app_role;   -- no UPDATE, no DELETE
