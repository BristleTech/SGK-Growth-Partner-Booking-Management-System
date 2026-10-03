-- Phase 5 — guests on a booking (Schema V1.2 §7.2; C25, C46, P5-5).
CREATE TABLE booking.booking_guests (
  id                uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id        uuid         NOT NULL REFERENCES booking.bookings(id),
  guest_id          uuid         NOT NULL REFERENCES guest.guests(id),
  position          smallint     NOT NULL,
  name_as_entered   varchar(120) NOT NULL,     -- booking-specific snapshot (P5-5)
  email_as_entered  varchar(254),
  name_differs      boolean      NOT NULL DEFAULT false, -- entered name differs from the Guest record (P5-5), for Admin later
  checked_in        boolean,
  UNIQUE (booking_id, guest_id),               -- the same guest cannot appear twice on one booking
  UNIQUE (booking_id, position)
);
CREATE INDEX ix_booking_guests_guest ON booking.booking_guests (guest_id);
GRANT SELECT, INSERT, UPDATE ON booking.booking_guests TO sgk_app_role;
