import { Pool } from 'pg';
import { maskMobile, shownMobile } from '../common/mobile';
import { ApiError } from '../errors/api-error';

export type Audience = 'ADMIN' | 'LEADER' | 'PARTNER';

/** One booking as each audience may see it. Notes follow P6-3: routing note → leader (and Admin),
 *  approval note → Admin, suggestion note → partner (and Admin, leader). */
export async function bookingView(pool: Pool, bookingId: string, audience: Audience) {
  const b = (await pool.query(
    `SELECT b.*, b.booking_date::text AS date_text, c.code AS cabin_code, c.name AS cabin_name, c.descriptor, c.capacity_total, c.has_presentation_screen,
            s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS slot_start, to_char(s.end_time, 'HH24:MI') AS slot_end,
            p.full_name AS partner_name, p.gp_id, p.mobile_e164 AS partner_mobile, p.status AS partner_status, p.kyc_status, cat.label AS category_label, p.category_other,
            o.label AS purpose_label
       FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
       JOIN partner.growth_partners p ON p.id = b.growth_partner_id JOIN master.categories cat ON cat.id = p.category_id
       LEFT JOIN master.reference_options o ON o.list_key = 'MEETING_PURPOSE' AND o.code = b.purpose_code
      WHERE b.id = $1`, [bookingId])).rows[0];
  if (!b) throw new ApiError('NOT_FOUND');
  const guests = (await pool.query(
    `SELECT g.name_as_entered, g.email_as_entered, g.name_differs, x.mobile_e164, x.full_name FROM booking.booking_guests g JOIN guest.guests x ON x.id = g.guest_id
      WHERE g.booking_id = $1 ORDER BY g.position`, [bookingId])).rows;
  const reqs = (await pool.query(
    `SELECT o.code, o.label FROM booking.booking_special_requirements r JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code
      WHERE r.booking_id = $1 ORDER BY o.display_order`, [bookingId])).rows;
  const decisions = (await pool.query(
    `SELECT d.*, d.suggested_booking_date::text AS sdate, c.code AS scabin_code, c.name AS scabin_name, s.code AS sslot_code,
            to_char(s.start_time, 'HH24:MI') AS sslot_start, to_char(s.end_time, 'HH24:MI') AS sslot_end, u.full_name AS by_name
       FROM booking.booking_decisions d LEFT JOIN master.cabins c ON c.id = d.suggested_cabin_id LEFT JOIN master.slots s ON s.id = d.suggested_slot_id
       LEFT JOIN identity.staff_users u ON u.id = d.decision_by
      WHERE d.booking_id = $1 ORDER BY d.decision_at, d.id`, [bookingId])).rows;
  const latestSuggestion = [...decisions].reverse().find((d) => d.decision === 'NEW_SLOT_SUGGESTED');
  const pendingSuggestion = b.status === 'NEW_SLOT_SUGGESTED' && latestSuggestion && !latestSuggestion.partner_response ? latestSuggestion : null;
  const approval = [...decisions].reverse().find((d) => d.decision === 'APPROVED');
  const full = audience === 'ADMIN';
  const parent = b.parent_booking_id ? (await pool.query('SELECT reference_id, status FROM booking.bookings WHERE id = $1', [b.parent_booking_id])).rows[0] : null;
  const replacedBy = b.rescheduled_to_booking_id ? (await pool.query('SELECT reference_id FROM booking.bookings WHERE id = $1', [b.rescheduled_to_booking_id])).rows[0] : null;
  const qr = (await pool.query(
    `SELECT active, issued_at, revoked_at, revoke_reason FROM booking.qr_passes WHERE booking_id = $1 ORDER BY issued_at DESC LIMIT 1`, [bookingId])).rows[0];
  // Phase 10: the check-in record and outcome — Admin only (R15); never partners or leaders.
  const checkIn = full ? (await pool.query(
    `SELECT c.checked_in_at, c.guests_present, c.verification_method, c.reception_notes, u.full_name AS by_name FROM booking.check_ins c
       JOIN identity.staff_users u ON u.id = c.checked_in_by WHERE c.booking_id = $1`, [bookingId])).rows[0] : null;
  const outcome = full ? (await pool.query(
    `SELECT o.label AS outcome, mo.outcome_code, mo.notes, mo.follow_up_required, mo.follow_up_date::text AS fu_date, f.label AS owner, mo.created_at, u.full_name AS by_name
       FROM booking.meeting_outcomes mo JOIN master.reference_options o ON o.list_key = 'MEETING_OUTCOME' AND o.code = mo.outcome_code
       LEFT JOIN master.reference_options f ON f.list_key = 'FOLLOW_UP_OWNER' AND f.code = mo.follow_up_owner_code
       JOIN identity.staff_users u ON u.id = mo.created_by WHERE mo.booking_id = $1`, [bookingId])).rows[0] : null;
  const noShowBy = full && b.no_show_by ? (await pool.query('SELECT full_name FROM identity.staff_users WHERE id = $1', [b.no_show_by])).rows[0]?.full_name : null;
  const pendingChild = (await pool.query(
    `SELECT reference_id, status FROM booking.bookings WHERE parent_booking_id = $1 AND status IN ('UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION')`,
    [bookingId])).rows[0];

  return {
    id: audience === 'PARTNER' ? undefined : b.id,
    referenceId: b.reference_id,
    status: b.status,
    leadershipDecision: b.leadership_decision,
    date: b.date_text,
    slot: { code: b.slot_code, start: b.slot_start, end: b.slot_end },
    cabin: { code: b.cabin_code, name: b.cabin_name, descriptor: b.descriptor, capacityTotal: b.capacity_total, hasPresentationScreen: b.has_presentation_screen },
    partner: audience === 'PARTNER' ? undefined : {
      id: audience === 'ADMIN' ? b.growth_partner_id : undefined,
      name: b.partner_name, gpId: b.gp_id, category: b.category_other ? `Others · ${b.category_other}` : b.category_label,
      mobile: full ? shownMobile(b.partner_mobile) : maskMobile(b.partner_mobile), status: b.partner_status, kycStatus: b.kyc_status,
    },
    guests: guests.map((g) => ({
      name: g.name_as_entered, email: g.email_as_entered,
      mobile: full ? shownMobile(g.mobile_e164) : undefined, mobileMasked: maskMobile(g.mobile_e164),
      nameDiffersFromRecord: full ? g.name_differs : undefined,
    })),
    guestCount: b.guest_count,
    purpose: { code: b.purpose_code, label: b.purpose_label ?? b.purpose_code, otherText: b.purpose_other_text },
    agenda: b.agenda,
    decisionMaker: b.requested_decision_maker,
    specialRequirements: reqs,
    specialInstructions: b.special_instructions,
    submittedAt: b.submitted_at.toISOString(),
    routedAt: b.routed_at ? b.routed_at.toISOString() : null,
    routingNote: audience === 'PARTNER' ? undefined : b.routing_note,
    approvalNote: full ? approval?.note ?? null : undefined,
    confirmedAt: b.confirmed_at ? b.confirmed_at.toISOString() : null,
    confirmationChecklist: full ? b.confirmation_checklist : undefined,
    rejectionReason: b.status === 'REJECTED' ? b.rejection_reason : null,
    rejectedBy: b.status === 'REJECTED' ? (b.rejected_by_role ?? null) : null,
    suggestedSlot: pendingSuggestion ? {
      date: pendingSuggestion.sdate,
      cabin: { code: pendingSuggestion.scabin_code, name: pendingSuggestion.scabin_name },
      slot: { code: pendingSuggestion.sslot_code, start: pendingSuggestion.sslot_start, end: pendingSuggestion.sslot_end },
      expiresAt: pendingSuggestion.alternative_hold_expires_at.toISOString(),
      note: pendingSuggestion.note,
      suggestedBy: pendingSuggestion.requested_role,
    } : null,
    decisions: audience === 'PARTNER' ? undefined : decisions.map((d) => ({
      decision: d.decision, role: d.requested_role, by: d.by_name, at: d.decision_at.toISOString(), reason: d.reason,
      note: audience === 'LEADER' && d.decision === 'APPROVED' ? undefined : d.note,
      suggested: d.sdate ? { date: d.sdate, cabinCode: d.scabin_code, slotCode: d.sslot_code, expiresAt: d.alternative_hold_expires_at?.toISOString() ?? null } : null,
      partnerResponse: d.partner_response,
    })),
    cancelledAt: b.cancelled_at ? b.cancelled_at.toISOString() : null,
    cancelledBySgk: b.status === 'CANCELLED' && b.cancelled_by_type === 'STAFF',
    cancellationReason: b.status === 'CANCELLED' ? b.cancellation_note : null,
    createdBySgk: b.created_by_type === 'ADMIN',
    rescheduleOf: parent ? { referenceId: parent.reference_id, status: parent.status } : null,
    rescheduledTo: replacedBy ? replacedBy.reference_id : null,
    pendingReschedule: pendingChild ? { referenceId: pendingChild.reference_id, status: pendingChild.status } : null,
    version: audience === 'ADMIN' ? b.version : undefined,
    // Phase 8: pass status only — the token or link is never returned here.
    hasQrPass: !!qr?.active,
    checkedInAt: b.checked_in_at ? b.checked_in_at.toISOString() : null,
    completedAt: b.completed_at ? b.completed_at.toISOString() : null,
    noShowAt: b.no_show_at ? b.no_show_at.toISOString() : null,
    checkIn: checkIn ? { at: checkIn.checked_in_at.toISOString(), by: checkIn.by_name, guestsPresent: checkIn.guests_present, method: checkIn.verification_method, notes: checkIn.reception_notes } : undefined,
    outcome: outcome ? { code: outcome.outcome_code, label: outcome.outcome, notes: outcome.notes, followUp: outcome.follow_up_required ? { date: outcome.fu_date, owner: outcome.owner } : null,
      at: outcome.created_at.toISOString(), by: outcome.by_name } : undefined,
    noShowBy: noShowBy ?? undefined,
    qrPass: audience === 'ADMIN' && qr ? { active: qr.active, issuedAt: qr.issued_at.toISOString(), revokedAt: qr.revoked_at ? qr.revoked_at.toISOString() : null, revokeReason: qr.revoke_reason } : undefined,
    expiredAt: b.expired_at ? b.expired_at.toISOString() : null,
    declinedAt: b.declined_at ? b.declined_at.toISOString() : null,
  };
}

export async function bookingHistory(pool: Pool, bookingId: string) {
  const { rows } = await pool.query(
    `SELECT occurred_at, action, actor_type, actor_role, metadata FROM platform.audit_events
      WHERE category = 'BUSINESS' AND entity_type = 'booking' AND entity_id = $1 ORDER BY id`, [bookingId]);
  return rows.map((r) => ({ at: r.occurred_at.toISOString(), action: r.action, actorType: r.actor_type, actorRole: r.actor_role, metadata: r.metadata }));
}
