-- Phase 9 — notifications (TS §29; Schema V1.2 §15; founder decisions N1–N21).
-- In-app is live; SMS / WhatsApp / email rows are always SKIPPED ("Channel inactive") in Phase 9 (N18).
CREATE TYPE platform.notification_channel AS ENUM ('IN_APP', 'SMS', 'WHATSAPP', 'EMAIL');
CREATE TYPE platform.notification_status AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');
CREATE TYPE platform.recipient_type AS ENUM ('GROWTH_PARTNER', 'STAFF');   -- no GUEST in Phase 9 (C36 / N9)

CREATE TABLE platform.notification_templates (
  id                       uuid                           PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type               varchar(60)                    NOT NULL,
  audience                 varchar(10)                    NOT NULL,     -- PARTNER | ADMIN | LEADER (wording differs per audience)
  channel                  platform.notification_channel  NOT NULL,
  locale                   varchar(10)                    NOT NULL DEFAULT 'en-IN',
  title                    varchar(200)                   NOT NULL,
  subject                  varchar(200),                                -- email only
  body                     text                           NOT NULL,
  provider_template_id     varchar(120),                                -- DLT / WhatsApp registered id (none in Phase 9)
  is_active                boolean                        NOT NULL DEFAULT false,
  approved_for_production  boolean                        NOT NULL DEFAULT false,  -- external drafts are NOT approved (N4)
  created_at               timestamptz                    NOT NULL DEFAULT now(),
  CONSTRAINT tpl_audience CHECK (audience IN ('PARTNER', 'ADMIN', 'LEADER')),
  CONSTRAINT tpl_external_inactive_in_phase9 CHECK (channel = 'IN_APP' OR (is_active = false AND approved_for_production = false)),
  UNIQUE (event_type, audience, channel, locale)
);

CREATE TABLE platform.notifications (
  id                   uuid                           PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_type       platform.recipient_type        NOT NULL,
  recipient_id         uuid                           NOT NULL,
  booking_id           uuid                           REFERENCES booking.bookings(id),
  partner_id           uuid                           REFERENCES partner.growth_partners(id),
  event_type           varchar(60)                    NOT NULL,
  channel              platform.notification_channel  NOT NULL,
  template_id          uuid                           NOT NULL REFERENCES platform.notification_templates(id),
  payload              jsonb                          NOT NULL DEFAULT '{}'::jsonb,   -- template variables only (allow-list)
  rendered_title       varchar(200)                   NOT NULL,
  rendered_subject     varchar(200),
  rendered_body        text                           NOT NULL,
  dedupe_key           varchar(200)                   NOT NULL,
  source_audit_id      bigint,
  status               platform.notification_status   NOT NULL,
  skip_reason          varchar(40),
  scheduled_at         timestamptz,
  attempts             smallint                       NOT NULL DEFAULT 0,
  next_attempt_at      timestamptz,
  claimed_until        timestamptz,
  sent_at              timestamptz,
  failed_at            timestamptz,
  failure_reason       varchar(300),
  read_at              timestamptz,
  provider_message_id  varchar(120),                                -- always NULL in Phase 9 (no providers)
  created_at           timestamptz                    NOT NULL DEFAULT now(),
  CONSTRAINT ux_notifications_dedupe UNIQUE (dedupe_key),          -- hard uniqueness boundary
  CONSTRAINT ntf_skipped_has_reason CHECK (status <> 'SKIPPED' OR skip_reason IS NOT NULL),
  CONSTRAINT ntf_read_in_app_only CHECK (read_at IS NULL OR channel = 'IN_APP'),
  CONSTRAINT ntf_attempts_range CHECK (attempts BETWEEN 0 AND 6)
);
CREATE INDEX ix_notifications_due ON platform.notifications (next_attempt_at) WHERE status = 'QUEUED';
CREATE INDEX ix_notifications_recipient ON platform.notifications (recipient_type, recipient_id, created_at DESC) WHERE channel = 'IN_APP';
CREATE INDEX ix_notifications_unread ON platform.notifications (recipient_type, recipient_id) WHERE channel = 'IN_APP' AND status = 'SENT' AND read_at IS NULL;
CREATE INDEX ix_notifications_log ON platform.notifications (created_at DESC);
CREATE INDEX ix_notifications_booking ON platform.notifications (booking_id);

CREATE TABLE platform.notification_attempts (
  id               bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id  uuid         NOT NULL REFERENCES platform.notifications(id),
  attempt_no       smallint     NOT NULL,
  started_at       timestamptz  NOT NULL,
  finished_at      timestamptz,
  outcome          varchar(20)  NOT NULL,          -- SENT | TEMPORARY_ERROR | PERMANENT_ERROR
  error_code       varchar(60),
  error_message    varchar(300),
  UNIQUE (notification_id, attempt_no)
);

-- History is kept (N16): the application may read, add and update, never delete.
GRANT SELECT ON platform.notification_templates TO sgk_app_role;
GRANT SELECT, INSERT, UPDATE ON platform.notifications TO sgk_app_role;
GRANT SELECT, INSERT, UPDATE ON platform.notification_attempts TO sgk_app_role;
