-- Phase 5 — the single booking-resource lock (Schema V1.2 §8.2, §9; P4-1 = A: created now).
-- At most ONE active row per Date + GP Cabin + Fixed Slot, whatever the row is (hold, booking, later suggested slot / reschedule).
CREATE TYPE booking.resource_type AS ENUM ('PRIMARY', 'ALTERNATIVE', 'REVIEW_HOLD', 'RESCHEDULE_ORIGINAL', 'RESCHEDULE_TARGET');
CREATE TYPE booking.release_reason AS ENUM (
  'REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'HOLD_EXPIRED', 'HOLD_RELEASED_BY_USER', 'CONVERTED_TO_BOOKING',
  'ALTERNATIVE_ACCEPTED', 'RESCHEDULE_CONFIRMED', 'RECONCILED'
);

CREATE TABLE booking.booking_resources (
  id                   uuid                   PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id           uuid                   REFERENCES booking.bookings(id),
  hold_owner_gp_id     uuid                   REFERENCES partner.growth_partners(id),
  hold_owner_staff_id  uuid                   REFERENCES identity.staff_users(id),
  booking_date         date                   NOT NULL,
  cabin_id             uuid                   NOT NULL REFERENCES master.cabins(id),
  slot_id              uuid                   NOT NULL REFERENCES master.slots(id),
  resource_type        booking.resource_type  NOT NULL,
  hold_expires_at      timestamptz,
  active               boolean                NOT NULL DEFAULT true,
  created_at           timestamptz            NOT NULL DEFAULT now(),
  released_at          timestamptz,
  release_reason       booking.release_reason,
  CONSTRAINT res_released_fields CHECK (active OR (released_at IS NOT NULL AND release_reason IS NOT NULL)),
  CONSTRAINT res_hold_fields CHECK (resource_type <> 'REVIEW_HOLD' OR (hold_expires_at IS NOT NULL AND (hold_owner_gp_id IS NOT NULL OR hold_owner_staff_id IS NOT NULL))),
  CONSTRAINT res_booking_link CHECK (resource_type = 'REVIEW_HOLD' OR booking_id IS NOT NULL)
);

CREATE UNIQUE INDEX ux_booking_resources_active_key
  ON booking.booking_resources (booking_date, cabin_id, slot_id)
  WHERE active;
CREATE INDEX ix_booking_resources_expiry ON booking.booking_resources (hold_expires_at) WHERE active AND hold_expires_at IS NOT NULL;
CREATE INDEX ix_booking_resources_booking ON booking.booking_resources (booking_id);
CREATE INDEX ix_booking_resources_owner ON booking.booking_resources (hold_owner_gp_id) WHERE active;

GRANT SELECT, INSERT, UPDATE ON booking.booking_resources TO sgk_app_role;
