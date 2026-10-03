-- Phase 5 — every Booking Reference ever issued (Schema V1.2 §8.1a; C49). Exactly one current reference per booking.
CREATE TABLE booking.booking_references (
  reference_id       varchar(30) PRIMARY KEY,
  booking_id         uuid        NOT NULL REFERENCES booking.bookings(id),
  booking_number     bigint      NOT NULL UNIQUE,
  reference_year     smallint    NOT NULL,
  is_current         boolean     NOT NULL DEFAULT true,
  issued_at          timestamptz NOT NULL DEFAULT now(),
  superseded_at      timestamptz,
  superseded_reason  varchar(40),
  superseded_by      varchar(30) REFERENCES booking.booking_references(reference_id)
);
CREATE UNIQUE INDEX ux_booking_references_current ON booking.booking_references (booking_id) WHERE is_current;
GRANT SELECT, INSERT, UPDATE ON booking.booking_references TO sgk_app_role;
