-- Phase 4 — Admin blocks (Schema V1.2 §8.4; founder decisions P4-3, P4-4).
-- One block = one cabin + one date + one fixed slot. The database refuses two active blocks on the same cell.
-- booking_resources (bookings and holds) is NOT created here — it arrives in Phase 5 (P4-1 = A).
CREATE SCHEMA IF NOT EXISTS booking;

CREATE TABLE booking.cabin_blocks (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_date  date        NOT NULL,
  cabin_id      uuid        NOT NULL REFERENCES master.cabins(id),
  slot_id       uuid        NOT NULL REFERENCES master.slots(id),
  reason_code   varchar(40) NOT NULL,
  reason_note   text,
  created_by    uuid        NOT NULL REFERENCES identity.staff_users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  released_by   uuid        REFERENCES identity.staff_users(id),
  released_at   timestamptz,
  CONSTRAINT block_released_together CHECK ((released_by IS NULL) = (released_at IS NULL)),
  CONSTRAINT block_other_needs_note CHECK (reason_code <> 'OTHER' OR length(trim(coalesce(reason_note, ''))) > 0)
);
CREATE UNIQUE INDEX ux_cabin_blocks_active_cell ON booking.cabin_blocks (booking_date, cabin_id, slot_id) WHERE released_at IS NULL;
CREATE INDEX ix_cabin_blocks_date ON booking.cabin_blocks (booking_date) WHERE released_at IS NULL;

GRANT USAGE ON SCHEMA booking TO sgk_app_role;
GRANT SELECT, INSERT, UPDATE ON booking.cabin_blocks TO sgk_app_role;
