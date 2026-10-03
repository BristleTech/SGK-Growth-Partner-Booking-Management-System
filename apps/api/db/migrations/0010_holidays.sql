-- Phase 4 — holidays (Schema V1.2 §4.6). The office is closed for the whole day. No holidays are seeded.
CREATE TABLE master.holidays (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  holiday_date  date        NOT NULL UNIQUE,
  name          varchar(80) NOT NULL,
  created_by    uuid        NOT NULL REFERENCES identity.staff_users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT holiday_name_present CHECK (length(trim(name)) > 0)
);
GRANT SELECT, INSERT, DELETE ON master.holidays TO sgk_app_role;
