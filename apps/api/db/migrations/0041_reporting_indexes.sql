-- Phase 11 — indexes for range reports and the audit viewer (only those not already present).
CREATE INDEX ix_bookings_submitted_at ON booking.bookings (submitted_at);
CREATE INDEX ix_bookings_date_status ON booking.bookings (booking_date, status);
CREATE INDEX ix_bookings_confirmed_at ON booking.bookings (confirmed_at) WHERE confirmed_at IS NOT NULL;
CREATE INDEX ix_bookings_cancelled_at ON booking.bookings (cancelled_at) WHERE cancelled_at IS NOT NULL;
CREATE INDEX ix_bookings_rejected_at ON booking.bookings (rejected_at) WHERE rejected_at IS NOT NULL;
CREATE INDEX ix_bookings_expired_at ON booking.bookings (expired_at) WHERE expired_at IS NOT NULL;
CREATE INDEX ix_audit_occurred ON platform.audit_events (occurred_at DESC, id DESC);
CREATE INDEX ix_audit_action ON platform.audit_events (action, occurred_at DESC);
CREATE INDEX ix_audit_actor ON platform.audit_events (actor_id, occurred_at DESC);
