-- Phase 11 — reporting layer, kept separate from transactional booking logic (TS §41). Read-only views and one
-- read-only function; no transactional table is changed. All dates are IST calendar days.
CREATE SCHEMA reporting;

-- One row per booking with the facts the approved metrics M1–M17 count. No guest names, mobiles, notes or agendas.
CREATE VIEW reporting.booking_facts AS
SELECT b.id, b.reference_id, b.growth_partner_id, b.status::text AS status,
       b.cabin_id, c.code AS cabin_code, b.slot_id, s.code AS slot_code,
       b.requested_decision_maker::text AS decision_maker, b.purpose_code, b.created_by_type::text AS created_by_type, b.parent_booking_id,
       b.submitted_at, (b.submitted_at AT TIME ZONE 'Asia/Kolkata')::date AS submitted_day,
       b.booking_date AS meeting_day,
       b.routed_at,
       b.confirmed_at, (b.confirmed_at AT TIME ZONE 'Asia/Kolkata')::date AS confirmed_day,
       b.cancelled_at, (b.cancelled_at AT TIME ZONE 'Asia/Kolkata')::date AS cancelled_day, b.cancelled_by_type::text AS cancelled_by_type,
       b.rejected_at, (b.rejected_at AT TIME ZONE 'Asia/Kolkata')::date AS rejected_day, b.rejected_by_role,
       b.expired_at, (b.expired_at AT TIME ZONE 'Asia/Kolkata')::date AS expired_day,
       b.guest_count,
       ci.guests_present,
       mo.outcome_code, mo.follow_up_required, mo.follow_up_owner_code
  FROM booking.bookings b
  JOIN master.cabins c ON c.id = b.cabin_id
  JOIN master.slots s ON s.id = b.slot_id
  LEFT JOIN booking.check_ins ci ON ci.booking_id = b.id
  LEFT JOIN booking.meeting_outcomes mo ON mo.booking_id = b.id;

-- Leader decisions: first leader decision (M11, M14) and the moment the request was approved (M15 leader split).
CREATE VIEW reporting.decision_facts AS
SELECT b.id AS booking_id,
       fd.decision_at AS first_decision_at, fd.decision::text AS first_decision,
       (SELECT max(t) FROM (
          SELECT d.decision_at AS t FROM booking.booking_decisions d WHERE d.booking_id = b.id AND d.decision = 'APPROVED' AND d.decision_by IS NOT NULL
          UNION ALL
          SELECT d.partner_responded_at FROM booking.booking_decisions d WHERE d.booking_id = b.id AND d.partner_response = 'ACCEPTED'
        ) x WHERE b.confirmed_at IS NULL OR t <= b.confirmed_at) AS approved_at
  FROM booking.bookings b
  LEFT JOIN LATERAL (
    SELECT d.decision_at, d.decision FROM booking.booking_decisions d
     WHERE d.booking_id = b.id AND d.decision_by IS NOT NULL AND d.decision IN ('APPROVED', 'REJECTED', 'NEW_SLOT_SUGGESTED')
     ORDER BY d.decision_at, d.id LIMIT 1) fd ON true
 WHERE b.requested_decision_maker <> 'NONE';

-- Exit details from the audit trail: status before cancellation (M4) and the expiry rule (M6).
CREATE VIEW reporting.exit_facts AS
SELECT b.id AS booking_id,
       (SELECT a.before_state->>'status' FROM platform.audit_events a WHERE a.entity_id = b.id AND a.action = 'BOOKING_CANCELLED' ORDER BY a.id DESC LIMIT 1) AS cancelled_from_status,
       (SELECT a.metadata->>'rule' FROM platform.audit_events a WHERE a.entity_id = b.id AND a.action = 'BOOKING_EXPIRED' ORDER BY a.id DESC LIMIT 1) AS expiry_rule
  FROM booking.bookings b
 WHERE b.status IN ('CANCELLED', 'EXPIRED');

-- Available cabin-slots (M8, M9): working days × 7 slots × 5 cabins, minus holidays and Admin-blocked cells.
CREATE FUNCTION reporting.available_cells(p_from date, p_to date)
RETURNS TABLE (day date, cabin_id uuid, slot_id uuid) LANGUAGE sql STABLE AS $$
  WITH wd AS (SELECT jsonb_array_elements_text(value) AS d FROM platform.system_settings WHERE key = 'working_days'),
       days AS (
         SELECT g::date AS day FROM generate_series(p_from, p_to, interval '1 day') g
          WHERE (ARRAY['MON','TUE','WED','THU','FRI','SAT','SUN'])[extract(isodow FROM g)::int] IN (SELECT d FROM wd)
            AND NOT EXISTS (SELECT 1 FROM master.holidays h WHERE h.holiday_date = g::date))
  SELECT d.day, c.id, s.id FROM days d CROSS JOIN master.cabins c CROSS JOIN master.slots s
   WHERE c.is_active AND s.is_active
     AND NOT EXISTS (SELECT 1 FROM booking.cabin_blocks k WHERE k.booking_date = d.day AND k.cabin_id = c.id AND k.slot_id = s.id AND k.released_at IS NULL)
$$;

GRANT USAGE ON SCHEMA reporting TO sgk_app_role;
GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO sgk_app_role;
GRANT EXECUTE ON FUNCTION reporting.available_cells(date, date) TO sgk_app_role;
