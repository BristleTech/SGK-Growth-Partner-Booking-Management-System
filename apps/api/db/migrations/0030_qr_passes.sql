-- Phase 8 — QR passes (Schema V1.2 §8.7; TS §25; founder decisions Q1–Q8).
-- The token is opaque (256 random bits). The QR encodes only a link with token + signature, never booking data.
CREATE TABLE booking.qr_passes (
  id                 uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id         uuid         NOT NULL REFERENCES booking.bookings(id),
  public_token       varchar(64)  NOT NULL UNIQUE,
  signature_version  smallint     NOT NULL DEFAULT 1,
  issued_at          timestamptz  NOT NULL DEFAULT now(),
  issued_by_type     varchar(20)  NOT NULL,           -- STAFF (confirmation) or SYSTEM_JOB (backfill)
  issued_by_id       uuid,
  valid_from         timestamptz  NOT NULL,           -- start of the booking date, IST (Q1)
  valid_until        timestamptz  NOT NULL,           -- end of the booked slot, IST (Q1)
  revoked_at         timestamptz,
  revoke_reason      varchar(40),
  active             boolean      NOT NULL DEFAULT true,
  CONSTRAINT qr_revoked_fields CHECK (active OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)),
  CONSTRAINT qr_window CHECK (valid_from < valid_until)
);
-- At most one active pass per booking.
CREATE UNIQUE INDEX ux_qr_passes_one_active ON booking.qr_passes (booking_id) WHERE active;
CREATE INDEX ix_qr_passes_booking ON booking.qr_passes (booking_id);

-- Mandatory invariant: NO booking that is not CONFIRMED may have an active QR pass.
-- Enforced by PostgreSQL at COMMIT (deferred constraint triggers), whatever the application does:
--  (a) an active pass can only exist for a booking that is CONFIRMED when the transaction commits;
--  (b) a booking cannot leave CONFIRMED while it still has an active pass at commit.
CREATE FUNCTION booking.qr_check_pass_booking_confirmed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s booking.booking_status;
BEGIN
  IF EXISTS (SELECT 1 FROM booking.qr_passes WHERE id = NEW.id AND active) THEN
    SELECT status INTO s FROM booking.bookings WHERE id = NEW.booking_id;
    IF s IS DISTINCT FROM 'CONFIRMED' THEN
      RAISE EXCEPTION 'QR invariant: active pass % on booking % with status %', NEW.id, NEW.booking_id, s
        USING ERRCODE = '23514', CONSTRAINT = 'qr_active_requires_confirmed';
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER qr_active_requires_confirmed
  AFTER INSERT OR UPDATE ON booking.qr_passes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking.qr_check_pass_booking_confirmed();

CREATE FUNCTION booking.qr_check_booking_has_no_stray_pass() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM booking.bookings b JOIN booking.qr_passes q ON q.booking_id = b.id AND q.active
              WHERE b.id = NEW.id AND b.status <> 'CONFIRMED') THEN
    RAISE EXCEPTION 'QR invariant: booking % is not CONFIRMED but has an active pass', NEW.id
      USING ERRCODE = '23514', CONSTRAINT = 'qr_active_requires_confirmed';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER qr_booking_leaves_confirmed
  AFTER UPDATE OF status ON booking.bookings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking.qr_check_booking_has_no_stray_pass();

-- History is kept: the application may read, add and update passes, never delete them.
GRANT SELECT, INSERT, UPDATE ON booking.qr_passes TO sgk_app_role;
