-- Phase 5 — bookings (Schema V1.2 §3.1, §8.1, §17). 13 statuses (CR-01, CR-05). Phase 5 only creates UNDER_REVIEW,
-- CANCELLED and EXPIRED bookings; the other statuses are used from Phase 6 onwards.
CREATE TYPE booking.booking_status AS ENUM (
  'UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'CHECKED_IN',
  'COMPLETED', 'NO_SHOW', 'REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED'
);
CREATE TYPE booking.leadership_decision AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'NEW_SLOT_SUGGESTED', 'NOT_REQUIRED');
CREATE TYPE booking.decision_maker AS ENUM ('MD', 'CEO', 'BDM', 'NONE');
CREATE TYPE booking.created_by_type AS ENUM ('GROWTH_PARTNER', 'ADMIN', 'RECEPTION');

-- §17: never reset, never reused; a failed submission leaves a gap (C22).
CREATE SEQUENCE booking.booking_number_seq START 1 NO CYCLE;

CREATE TABLE booking.bookings (
  id                         uuid                        PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number             bigint                      NOT NULL UNIQUE,
  reference_id               varchar(30)                 NOT NULL UNIQUE,
  reference_year             smallint                    NOT NULL,
  growth_partner_id          uuid                        NOT NULL REFERENCES partner.growth_partners(id),
  booking_date               date                        NOT NULL,
  cabin_id                   uuid                        NOT NULL REFERENCES master.cabins(id),
  slot_id                    uuid                        NOT NULL REFERENCES master.slots(id),
  purpose_code               varchar(40)                 NOT NULL,
  purpose_other_text         varchar(120),
  agenda                     text                        NOT NULL,
  requested_decision_maker   booking.decision_maker      NOT NULL,
  special_instructions       varchar(500),
  status                     booking.booking_status      NOT NULL DEFAULT 'UNDER_REVIEW',
  leadership_decision        booking.leadership_decision NOT NULL,
  guest_count                smallint                    NOT NULL,
  created_by_type            booking.created_by_type     NOT NULL,
  created_by_id              uuid                        NOT NULL,
  parent_booking_id          uuid                        REFERENCES booking.bookings(id),
  reschedule_sequence        smallint                    NOT NULL DEFAULT 0,
  rescheduled_at             timestamptz,
  rescheduled_to_booking_id  uuid                        REFERENCES booking.bookings(id),
  submitted_at               timestamptz                 NOT NULL DEFAULT now(),
  routed_at                  timestamptz,
  confirmed_at               timestamptz,
  confirmed_by               uuid                        REFERENCES identity.staff_users(id),
  confirmation_checklist     jsonb,
  checked_in_at              timestamptz,
  completed_at               timestamptz,
  cancelled_at               timestamptz,
  cancelled_by_type          identity.actor_type,
  cancelled_by_id            uuid,
  cancellation_reason_code   varchar(40),
  cancellation_note          text,
  rejected_at                timestamptz,
  rejected_by                uuid                        REFERENCES identity.staff_users(id),
  rejection_reason           text,
  declined_at                timestamptz,
  expired_at                 timestamptz,
  no_show_at                 timestamptz,
  no_show_by                 uuid                        REFERENCES identity.staff_users(id),
  version                    integer                     NOT NULL DEFAULT 1,
  created_at                 timestamptz                 NOT NULL DEFAULT now(),
  updated_at                 timestamptz                 NOT NULL DEFAULT now(),
  CONSTRAINT bk_reference_format CHECK (reference_id = 'SGK-GP-' || reference_year || '-' || lpad(booking_number::text, 6, '0')),
  CONSTRAINT bk_reference_year_is_meeting_year CHECK (reference_year = extract(year FROM booking_date)),   -- C20, C49
  CONSTRAINT bk_none_not_routed CHECK (requested_decision_maker <> 'NONE' OR leadership_decision = 'NOT_REQUIRED'),
  CONSTRAINT bk_guest_count CHECK (guest_count >= 1),
  CONSTRAINT bk_agenda_length CHECK (char_length(agenda) BETWEEN 50 AND 1000),                            -- P5-2
  CONSTRAINT bk_other_purpose_text CHECK (purpose_code <> 'OTHER' OR length(trim(coalesce(purpose_other_text, ''))) > 0), -- P5-1
  CONSTRAINT bk_rescheduled_link CHECK ((status = 'RESCHEDULED') = (rescheduled_to_booking_id IS NOT NULL))
);
CREATE INDEX ix_bookings_cell ON booking.bookings (booking_date, cabin_id, slot_id);
CREATE INDEX ix_bookings_partner_date ON booking.bookings (growth_partner_id, booking_date);
CREATE INDEX ix_bookings_status ON booking.bookings (status);
CREATE INDEX ix_bookings_dm_status ON booking.bookings (requested_decision_maker, status);
CREATE INDEX ix_bookings_parent ON booking.bookings (parent_booking_id);

GRANT SELECT, INSERT, UPDATE ON booking.bookings TO sgk_app_role;
GRANT USAGE ON SEQUENCE booking.booking_number_seq TO sgk_app_role;
