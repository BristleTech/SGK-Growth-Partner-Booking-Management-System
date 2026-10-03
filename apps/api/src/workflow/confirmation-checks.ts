import { PoolClient } from 'pg';
import { istInstant, weekdayOf } from '../availability/business-time';

export interface Check { key: string; label: string; passed: boolean; detail: string }

/**
 * The frozen 8-point operational confirmation (TS §20, PRD §19). Evaluated entirely by the server;
 * a ticked box in the browser is never enough.
 */
export async function evaluateChecks(client: PoolClient, b: Record<string, any>, now: Date): Promise<Check[]> {
  const p = (await client.query('SELECT full_name, gp_id, status, kyc_status FROM partner.growth_partners WHERE id = $1', [b.growth_partner_id])).rows[0];
  const guests = (await client.query(
    `SELECT g.name_as_entered, x.mobile_e164 FROM booking.booking_guests g JOIN guest.guests x ON x.id = g.guest_id WHERE g.booking_id = $1 ORDER BY g.position`, [b.id])).rows;
  const settings = Object.fromEntries((await client.query(`SELECT key, value FROM platform.system_settings WHERE key = 'working_days'`)).rows.map((r) => [r.key, r.value]));
  const holiday = (await client.query('SELECT name FROM master.holidays WHERE holiday_date = $1', [b.date_text])).rows[0];
  const block = (await client.query(
    'SELECT 1 FROM booking.cabin_blocks WHERE booking_date = $1 AND cabin_id = $2 AND slot_id = $3 AND released_at IS NULL', [b.date_text, b.cabin_id, b.slot_id])).rows[0];
  const own = (await client.query(
    `SELECT 1 FROM booking.booking_resources WHERE booking_id = $1 AND active AND resource_type IN ('PRIMARY', 'RESCHEDULE_TARGET')
        AND booking_date = $2 AND cabin_id = $3 AND slot_id = $4`, [b.id, b.date_text, b.cabin_id, b.slot_id])).rows[0];
  const reqs = (await client.query(
    `SELECT o.label, o.requires_presentation_screen FROM booking.booking_special_requirements r
       LEFT JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code WHERE r.booking_id = $1`, [b.id])).rows;

  const mobilesOk = guests.every((g) => /^\+91[6-9]\d{9}$/.test(g.mobile_e164) && g.name_as_entered.trim().length >= 2);
  const fits = 1 + guests.length <= b.capacity_total;
  const started = istInstant(b.date_text, b.slot_start).getTime() <= now.getTime();
  const working = ((settings.working_days as string[]) ?? []).includes(weekdayOf(b.date_text));
  const dmOk = ['MD', 'CEO', 'BDM', 'NONE'].includes(b.requested_decision_maker) && (b.requested_decision_maker === 'NONE') === (b.leadership_decision === 'NOT_REQUIRED');
  const approved = b.requested_decision_maker === 'NONE' ? b.leadership_decision === 'NOT_REQUIRED' : b.leadership_decision === 'APPROVED';
  const reqsOk = reqs.every((r) => r.label !== null && (!r.requires_presentation_screen || b.has_presentation_screen));

  return [
    { key: 'PARTNER_VERIFIED', label: 'Growth Partner verified', passed: p.status === 'ACTIVE' && p.kyc_status === 'VERIFIED', detail: `${p.full_name} · ${p.gp_id ?? 'no GP ID'} · ${p.status} · KYC ${p.kyc_status}` },
    { key: 'GUEST_DETAILS', label: 'Guest details', passed: guests.length >= 1 && mobilesOk && fits, detail: `${guests.length} guest(s): ${guests.map((g) => g.name_as_entered).join(', ')}${fits ? '' : ' · too many for this cabin'}` },
    { key: 'DATE_AND_SLOT', label: 'Date and slot', passed: !started && working && !holiday, detail: started ? 'The slot has already started' : holiday ? `Holiday: ${holiday.name}` : !working ? 'Not a working day' : `${b.date_text} · ${b.slot_code}` },
    { key: 'CABIN', label: 'Cabin', passed: fits && !block, detail: `${b.cabin_code} · ${b.capacity_total} people${b.has_presentation_screen ? ' · Presentation Screen' : ''}${block ? ' · blocked' : ''}` },
    { key: 'DECISION_MAKER', label: 'Requested decision maker', passed: dmOk, detail: b.requested_decision_maker },
    { key: 'APPROVAL_STATUS', label: 'Approval status', passed: approved, detail: b.requested_decision_maker === 'NONE' ? 'Not required · Admin approves operationally' : `Leadership decision: ${b.leadership_decision}` },
    { key: 'REQUIREMENTS', label: 'Requirements', passed: reqsOk, detail: reqs.length ? reqs.map((r) => r.label).join(', ') : 'None' },
    { key: 'FINAL_AVAILABILITY', label: 'Final availability', passed: !!own && !block, detail: !own ? 'This booking no longer holds its cabin slot' : block ? 'Slot is blocked' : 'Cabin slot is held for this booking only' },
  ];
}
