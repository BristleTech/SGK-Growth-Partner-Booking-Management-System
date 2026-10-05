-- Phase 10 — Reception check-in and meeting completion (TS §27–28; Schema V1.2 §8.5–8.6; R1–R24).
CREATE TABLE booking.check_ins (
  id                   uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id           uuid         NOT NULL UNIQUE REFERENCES booking.bookings(id),     -- one check-in per booking
  checked_in_at        timestamptz  NOT NULL,
  checked_in_by        uuid         NOT NULL REFERENCES identity.staff_users(id),
  cabin_confirmed_id   uuid         NOT NULL REFERENCES master.cabins(id),             -- always the booked cabin
  guests_present       smallint     NOT NULL CHECK (guests_present >= 1),               -- ≤ booked guests (checked by the API)
  photo_id_verified    boolean      NOT NULL CHECK (photo_id_verified),                  -- R9: required
  cabin_ready          boolean      NOT NULL CHECK (cabin_ready),                        -- R9: required
  verification_method  varchar(20)  NOT NULL CHECK (verification_method IN ('MANUAL_SEARCH', 'QR_SCAN')),  -- Schema V1.2
  reception_notes      text         CHECK (reception_notes IS NULL OR length(reception_notes) <= 500)
);

CREATE TABLE booking.meeting_outcomes (
  id                   uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id           uuid         NOT NULL UNIQUE REFERENCES booking.bookings(id),     -- one outcome per booking
  outcome_code         varchar(40)  NOT NULL,
  notes                text         CHECK (notes IS NULL OR length(notes) <= 1000),
  follow_up_required   boolean      NOT NULL DEFAULT false,
  follow_up_date       date,
  follow_up_owner_code varchar(40),
  created_by           uuid         NOT NULL REFERENCES identity.staff_users(id),
  created_at           timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT mo_follow_up CHECK ((follow_up_required AND follow_up_date IS NOT NULL AND follow_up_owner_code IS NOT NULL)
                              OR (NOT follow_up_required AND follow_up_date IS NULL AND follow_up_owner_code IS NULL)),
  CONSTRAINT mo_other_needs_note CHECK (outcome_code <> 'OTHER' OR (notes IS NOT NULL AND length(btrim(notes)) > 0))
);

-- Database-level consistency, checked at COMMIT:
--  CHECKED_IN / COMPLETED need a check-in row; COMPLETED needs an outcome row; NO_SHOW needs who and when;
--  a check-in row needs its booking CHECKED_IN or COMPLETED; an outcome row needs its booking COMPLETED.
CREATE FUNCTION booking.reception_check_booking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record;
BEGIN
  SELECT id, status, no_show_at, no_show_by INTO b FROM booking.bookings WHERE id = NEW.id;
  IF b.status IN ('CHECKED_IN', 'COMPLETED') AND NOT EXISTS (SELECT 1 FROM booking.check_ins WHERE booking_id = b.id) THEN
    RAISE EXCEPTION 'Reception invariant: booking % is % without a check-in record', b.id, b.status USING ERRCODE = '23514', CONSTRAINT = 'reception_consistency';
  END IF;
  IF b.status = 'COMPLETED' AND NOT EXISTS (SELECT 1 FROM booking.meeting_outcomes WHERE booking_id = b.id) THEN
    RAISE EXCEPTION 'Reception invariant: booking % is COMPLETED without an outcome', b.id USING ERRCODE = '23514', CONSTRAINT = 'reception_consistency';
  END IF;
  IF b.status = 'NO_SHOW' AND (b.no_show_at IS NULL OR b.no_show_by IS NULL) THEN
    RAISE EXCEPTION 'Reception invariant: booking % is NO_SHOW without who/when', b.id USING ERRCODE = '23514', CONSTRAINT = 'reception_consistency';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER reception_booking_consistency
  AFTER UPDATE OF status ON booking.bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking.reception_check_booking();

CREATE FUNCTION booking.reception_check_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s booking.booking_status;
BEGIN
  SELECT status INTO s FROM booking.bookings WHERE id = NEW.booking_id;
  IF TG_TABLE_NAME = 'check_ins' AND s NOT IN ('CHECKED_IN', 'COMPLETED') THEN
    RAISE EXCEPTION 'Reception invariant: check-in record on booking % with status %', NEW.booking_id, s USING ERRCODE = '23514', CONSTRAINT = 'reception_consistency';
  END IF;
  IF TG_TABLE_NAME = 'meeting_outcomes' AND s <> 'COMPLETED' THEN
    RAISE EXCEPTION 'Reception invariant: outcome on booking % with status %', NEW.booking_id, s USING ERRCODE = '23514', CONSTRAINT = 'reception_consistency';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER reception_check_in_consistency
  AFTER INSERT OR UPDATE ON booking.check_ins DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking.reception_check_record();
CREATE CONSTRAINT TRIGGER reception_outcome_consistency
  AFTER INSERT OR UPDATE ON booking.meeting_outcomes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking.reception_check_record();

-- History is kept: insert and read only (no update, no delete) — there is no undo in Phase 10 (R12).
GRANT SELECT, INSERT ON booking.check_ins TO sgk_app_role;
GRANT SELECT, INSERT ON booking.meeting_outcomes TO sgk_app_role;
