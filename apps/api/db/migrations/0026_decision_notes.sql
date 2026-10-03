-- Phase 6 — the three optional V0.5 notes (P6-3 = A), stored and audited:
--   routing note (Admin → leader), approval note (leader → Admin), suggestion note (leader → partner).
-- Also who routed the request and the coded rejection reason (P6-2).
ALTER TABLE booking.bookings
  ADD COLUMN routed_by              uuid REFERENCES identity.staff_users(id),
  ADD COLUMN routing_note           varchar(500),
  ADD COLUMN rejection_reason_code  varchar(40),
  ADD COLUMN rejected_by_role       varchar(20);
ALTER TABLE booking.booking_decisions
  ADD COLUMN note varchar(500);   -- approval note or suggestion note; rejection text stays in "reason"
