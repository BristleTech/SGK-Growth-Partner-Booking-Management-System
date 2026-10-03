-- Phase 5 — leadership decision records (Schema V1.2 §8.3). Phase 5 writes only the initial row:
-- PENDING for MD/CEO/BDM, NOT_REQUIRED for "No specific person". Decisions themselves are Phase 6.
CREATE TABLE booking.booking_decisions (
  id                           uuid                        PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id                   uuid                        NOT NULL REFERENCES booking.bookings(id),
  requested_role               booking.decision_maker      NOT NULL,
  decision                     booking.leadership_decision NOT NULL,
  decision_by                  uuid                        REFERENCES identity.staff_users(id),
  decision_at                  timestamptz                 NOT NULL DEFAULT now(),
  reason                       text,
  suggested_booking_date       date,
  suggested_cabin_id           uuid                        REFERENCES master.cabins(id),
  suggested_slot_id            uuid                        REFERENCES master.slots(id),
  alternative_hold_expires_at  timestamptz,
  partner_response             varchar(10),
  partner_responded_at         timestamptz,
  CONSTRAINT dec_reject_reason CHECK (decision <> 'REJECTED' OR reason IS NOT NULL),
  CONSTRAINT dec_partner_response CHECK (partner_response IS NULL OR partner_response IN ('ACCEPTED', 'DECLINED', 'NO_RESPONSE'))
);
CREATE INDEX ix_booking_decisions_booking ON booking.booking_decisions (booking_id);
GRANT SELECT, INSERT, UPDATE ON booking.booking_decisions TO sgk_app_role;
