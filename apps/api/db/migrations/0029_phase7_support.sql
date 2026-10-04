-- Phase 7 support.
-- C45 interim rule (c), kept by P7-12: at most ONE pending reschedule per original booking.
CREATE UNIQUE INDEX ux_bookings_one_pending_reschedule ON booking.bookings (parent_booking_id)
  WHERE parent_booking_id IS NOT NULL
    AND status IN ('UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION');
-- Admin edits (P7-4) replace a booking's guest list and special requirements.
GRANT DELETE ON booking.booking_guests TO sgk_app_role;
GRANT DELETE ON booking.booking_special_requirements TO sgk_app_role;
