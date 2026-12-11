import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditEvent } from '../audit/audit.service';
import { istInstant } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { DM_LABEL, LEADER_TITLE, STATUS_LABEL, Vars, istDateTime, render, slotLine } from './templates';

export type Audience = 'PARTNER' | 'ADMIN' | 'LEADER';
interface Recipient { audience: Audience; type: 'GROWTH_PARTNER' | 'STAFF'; id: string }
interface Spec { event: string; recipients: Recipient[]; vars: Vars; bookingId?: string | null; partnerId?: string | null }
const EXTERNAL = { PARTNER: ['SMS', 'WHATSAPP', 'EMAIL'], ADMIN: ['EMAIL'], LEADER: ['EMAIL'] } as const;

/**
 * The notification outbox (Phase 9). Every row is written on the SAME transaction as the business action that caused
 * it (via the audit hook), so a rollback leaves no notification. dedupe_key is UNIQUE in the database.
 * In-app rows are SENT at once; SMS / WhatsApp / email rows are SKIPPED · Channel inactive (N18) — no sender is called.
 */
@Injectable()
export class NotificationService {
  constructor(@Inject(CLOCK) private readonly clock: Clock, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  // ------------------------------------------------------------------ context
  private async booking(client: PoolClient, id: string) {
    const { rows } = await client.query(
      `SELECT b.id, b.reference_id, b.status, b.booking_date::text AS date, b.requested_decision_maker AS dm, b.growth_partner_id, b.confirmed_at,
              b.parent_booking_id, b.checked_in_at, c.name AS cabin, s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end",
              p.full_name AS partner_name, p.is_active_partner
         FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
         JOIN (SELECT id, full_name, status = 'ACTIVE' AS is_active_partner FROM partner.growth_partners) p ON p.id = b.growth_partner_id
        WHERE b.id = $1`, [id]);
    return rows[0] as Record<string, any> | undefined;
  }

  private async admins(client: PoolClient): Promise<Recipient[]> {
    const { rows } = await client.query(
      `SELECT u.id FROM identity.staff_users u JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id JOIN identity.roles r ON r.id = ur.role_id
        WHERE r.code IN ('ADMIN', 'SUB_ADMIN') AND u.is_active`); // Sub Admins get the Admin notifications (0046–0047)
    return rows.map((r) => ({ audience: 'ADMIN' as const, type: 'STAFF' as const, id: r.id }));
  }

  private async leaders(client: PoolClient, role: string): Promise<Recipient[]> {
    const { rows } = await client.query(
      `SELECT u.id FROM identity.staff_users u JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id JOIN identity.roles r ON r.id = ur.role_id
        WHERE r.code::text = $1 AND u.is_active`, [role]);
    return rows.map((r) => ({ audience: 'LEADER' as const, type: 'STAFF' as const, id: r.id }));
  }

  private async latestSuggestion(client: PoolClient, bookingId: string) {
    const { rows } = await client.query(
      `SELECT d.id, d.decision_by, d.suggested_booking_date::text AS date, d.alternative_hold_expires_at, c.name AS cabin,
              to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end"
         FROM booking.booking_decisions d JOIN master.cabins c ON c.id = d.suggested_cabin_id JOIN master.slots s ON s.id = d.suggested_slot_id
        WHERE d.booking_id = $1 AND d.decision = 'NEW_SLOT_SUGGESTED' ORDER BY d.decision_at DESC LIMIT 1`, [bookingId]);
    return rows[0];
  }

  private bookingVars(b: Record<string, any>): Vars {
    return {
      firstName: String(b.partner_name).split(' ')[0], partnerName: b.partner_name, ref: b.reference_id,
      slotLine: slotLine(b.cabin, b.date, b.start, b.end), leaderTitle: LEADER_TITLE[b.dm] ?? '', decisionMaker: DM_LABEL[b.dm] ?? '',
      statusLabel: STATUS_LABEL[b.status] ?? b.status,
    };
  }

  // ------------------------------------------------------------------ mapping (audit action → approved matrix §1)
  async fromAudit(client: PoolClient, auditId: string, e: AuditEvent): Promise<void> {
    const m = (e.metadata ?? {}) as Record<string, any>;
    const P = (id: string): Recipient => ({ audience: 'PARTNER', type: 'GROWTH_PARTNER', id });
    const specs: Spec[] = [];
    const id = e.entityId ?? '';

    if (e.entityType === 'growth_partner' && ['PARTNER_REGISTERED', 'PARTNER_RESUBMITTED', 'PARTNER_ACTIVATED', 'PARTNER_REJECTED'].includes(e.action)) {
      const p = (await client.query('SELECT full_name FROM partner.growth_partners WHERE id = $1', [id])).rows[0];
      const vars: Vars = { firstName: String(p.full_name).split(' ')[0], partnerName: p.full_name, reason: m.reason ?? '' };
      const event = { PARTNER_REGISTERED: 'GP_REGISTRATION_SUBMITTED', PARTNER_RESUBMITTED: 'GP_REGISTRATION_RESUBMITTED', PARTNER_ACTIVATED: 'GP_ACTIVATED', PARTNER_REJECTED: 'GP_REJECTED' }[e.action]!;
      const toAdmin = e.action === 'PARTNER_REGISTERED' || e.action === 'PARTNER_RESUBMITTED';
      specs.push({ event, recipients: [P(id), ...(toAdmin ? await this.admins(client) : [])], vars, partnerId: id });
    } else if (e.entityType === 'booking' && id) {
      const b = await this.booking(client, id);
      if (!b) return;
      const v = this.bookingVars(b);
      const base = { bookingId: b.id, partnerId: b.growth_partner_id };
      const partner = P(b.growth_partner_id);
      switch (e.action) {
        case 'BOOKING_SUBMITTED':
          specs.push({ ...base, event: 'BOOKING_SUBMITTED', recipients: [partner, ...(await this.admins(client))], vars: v });
          break;
        case 'BOOKING_CREATED_MANUAL':
          specs.push({ ...base, event: 'BOOKING_CREATED_BY_SGK', recipients: [partner], vars: v });
          break;
        case 'RESCHEDULE_REQUESTED':
          if (!m.rescheduleOf) break; // the record on the original booking; the new booking's record carries the message
          if (m.byAdmin) specs.push({ ...base, event: 'RESCHEDULE_CREATED_BY_SGK', recipients: [partner], vars: { ...v, originalRef: m.rescheduleOf } });
          else specs.push({ ...base, event: 'RESCHEDULE_REQUESTED', recipients: [partner, ...(await this.admins(client))], vars: { ...v, originalRef: m.rescheduleOf } });
          break;
        case 'BOOKING_ROUTED':
          specs.push({ ...base, event: 'BOOKING_SENT_TO_LEADER', recipients: [partner, ...(await this.leaders(client, b.dm))], vars: v });
          break;
        case 'BOOKING_SLOT_CHANGED':
          if (m.leaderApprovalRequired) specs.push({ ...base, event: 'BOOKING_SENT_BACK_TO_LEADER', recipients: [partner, ...(await this.leaders(client, b.dm))], vars: v });
          else {
            specs.push({ ...base, event: 'BOOKING_MOVED_BY_SGK', recipients: [partner], vars: v });
            if (b.status === 'CONFIRMED') await this.scheduleReminder(client, b);
          }
          break;
        case 'LEADERSHIP_APPROVED':
          specs.push({ ...base, event: 'LEADERSHIP_APPROVED', recipients: [partner, ...(await this.admins(client))], vars: v });
          break;
        case 'LEADERSHIP_REJECTED':
          specs.push({ ...base, event: 'LEADERSHIP_REJECTED', recipients: [partner, ...(await this.admins(client))], vars: { ...v, reason: m.reason ?? '' } });
          break;
        case 'BOOKING_REJECTED':
          specs.push({ ...base, event: 'BOOKING_REJECTED_BY_ADMIN', recipients: [partner], vars: { ...v, reason: m.reason ?? '' } });
          break;
        case 'LEADERSHIP_SUGGESTED_SLOT': {
          const sg = await this.latestSuggestion(client, b.id);
          const vars = { ...v, altLine: slotLine(sg.cabin, sg.date, sg.start, sg.end), expiresAt: istDateTime(sg.alternative_hold_expires_at) };
          specs.push({ ...base, event: 'ALTERNATIVE_SLOT_SUGGESTED', recipients: [partner, ...(await this.admins(client))], vars });
          await this.scheduleExpiryWarning(client, b, sg, vars);
          break;
        }
        case 'ALTERNATIVE_SLOT_ACCEPTED':
        case 'ALTERNATIVE_SLOT_DECLINED': {
          const sg = await this.latestSuggestion(client, b.id);
          const leader: Recipient[] = sg?.decision_by ? [{ audience: 'LEADER', type: 'STAFF', id: sg.decision_by }] : []; // N6a: the suggesting leader
          const vars = { ...v, altLine: sg ? slotLine(sg.cabin, sg.date, sg.start, sg.end) : '' };
          const accepted = e.action === 'ALTERNATIVE_SLOT_ACCEPTED';
          specs.push({ ...base, event: accepted ? 'ALTERNATIVE_SLOT_ACCEPTED' : 'ALTERNATIVE_SLOT_DECLINED',
            recipients: [...(accepted ? [partner] : []), ...(await this.admins(client)), ...leader], vars });
          break;
        }
        case 'BOOKING_EXPIRED':
          specs.push({ ...base, event: 'BOOKING_EXPIRED', recipients: [partner, ...(await this.admins(client))], vars: v });
          break;
        case 'BOOKING_CONFIRMED':
          if (b.parent_booking_id) break; // a reschedule is announced once, by BOOKING_RESCHEDULED (approved matrix #19)
          specs.push({ ...base, event: 'BOOKING_CONFIRMED', recipients: [partner], vars: v }); // includes the QR message (N3)
          await this.scheduleReminder(client, b);
          break;
        case 'BOOKING_RESCHEDULED': {
          const child = (await client.query('SELECT rescheduled_to_booking_id AS c FROM booking.bookings WHERE id = $1', [b.id])).rows[0]?.c;
          const nb = child ? await this.booking(client, child) : null;
          if (!nb) break;
          specs.push({ event: 'BOOKING_RESCHEDULED', bookingId: nb.id, partnerId: nb.growth_partner_id, recipients: [P(nb.growth_partner_id)], vars: this.bookingVars(nb) });
          await this.scheduleReminder(client, nb);
          break;
        }
        case 'BOOKING_CANCELLED':
          if (m.byAdmin) specs.push({ ...base, event: 'BOOKING_CANCELLED_BY_SGK', recipients: [partner], vars: { ...v, reason: m.note ?? '' } });
          else specs.push({ ...base, event: 'BOOKING_CANCELLED', recipients: [partner, ...(await this.admins(client))], vars: v });
          break;
        case 'BOOKING_CHECKED_IN':
          await this.scheduleEndAlert(client, b); // no CHECKED_IN message (R18)
          break;
        case 'BOOKING_NO_SHOW':
          specs.push({ ...base, event: 'NO_SHOW', recipients: [partner], vars: v });
          break;
        case 'MEETING_COMPLETED':
          specs.push({ ...base, event: 'MEETING_COMPLETED', recipients: [partner], vars: v });
          break;
        case 'BOOKING_MODIFIED':
          specs.push({ ...base, event: 'BOOKING_UPDATED_BY_SGK', recipients: [partner], vars: v });
          break;
        default:
          break;
      }
    }
    for (const s of specs) await this.write(client, s, `${auditId}:${s.event}`, null);
  }

  // ------------------------------------------------------------------ scheduled (N8: off by default)
  private async setting<T>(client: PoolClient, key: string): Promise<T> {
    return (await client.query('SELECT value FROM platform.system_settings WHERE key = $1', [key])).rows[0]?.value as T;
  }

  private async scheduleReminder(client: PoolClient, b: Record<string, any>): Promise<void> {
    if (!(await this.setting<boolean>(client, 'meeting_reminder_enabled'))) return;
    const hours = await this.setting<number>(client, 'meeting_reminder_hours_before');
    const at = new Date(istInstant(b.date, b.start).getTime() - hours * 3_600_000);
    if (at.getTime() <= this.clock.now().getTime()) return; // confirmed inside the window: no reminder
    const confirmedAt = b.confirmed_at ? new Date(b.confirmed_at).toISOString() : 'na';
    await this.write(client, { event: 'MEETING_REMINDER', bookingId: b.id, partnerId: b.growth_partner_id, recipients: [{ audience: 'PARTNER', type: 'GROWTH_PARTNER', id: b.growth_partner_id }],
      vars: this.bookingVars(b) }, `booking:${b.id}:MEETING_REMINDER:${b.date}:${b.slot_code}:${confirmedAt}`, at,
      { kind: 'MEETING_REMINDER', date: b.date, slotCode: b.slot_code, confirmedAt });
  }

  /** R16/R17: partner alert at slot end − 10 min, only when checked in before that point. */
  private async scheduleEndAlert(client: PoolClient, b: Record<string, any>): Promise<void> {
    const at = new Date(istInstant(b.date, b.end).getTime() - 10 * 60_000);
    if (at.getTime() <= this.clock.now().getTime() || !b.checked_in_at) return;
    const checkedInAt = new Date(b.checked_in_at).toISOString();
    await this.write(client, { event: 'SLOT_ENDING_10_MIN', bookingId: b.id, partnerId: b.growth_partner_id,
      recipients: [{ audience: 'PARTNER', type: 'GROWTH_PARTNER', id: b.growth_partner_id }], vars: this.bookingVars(b) },
      `booking:${b.id}:SLOT_ENDING_10_MIN:${checkedInAt}`, at, { kind: 'SLOT_ENDING_10_MIN', checkedInAt });
  }

  private async scheduleExpiryWarning(client: PoolClient, b: Record<string, any>, sg: Record<string, any>, vars: Vars): Promise<void> {
    if (!(await this.setting<boolean>(client, 'alternative_expiry_warning_enabled'))) return;
    const hours = await this.setting<number>(client, 'alternative_expiry_warning_hours');
    const at = new Date(new Date(sg.alternative_hold_expires_at).getTime() - hours * 3_600_000);
    if (at.getTime() <= this.clock.now().getTime()) return;
    await this.write(client, { event: 'ALTERNATIVE_SLOT_EXPIRING', bookingId: b.id, partnerId: b.growth_partner_id, recipients: [{ audience: 'PARTNER', type: 'GROWTH_PARTNER', id: b.growth_partner_id }],
      vars }, `decision:${sg.id}:ALTERNATIVE_SLOT_EXPIRING`, at, { kind: 'ALTERNATIVE_SLOT_EXPIRING', decisionId: sg.id });
  }

  // ------------------------------------------------------------------ rows
  private link(s: Spec, r: Recipient): string {
    const base = this.config.publicWebUrl;
    if (r.audience === 'PARTNER') return s.bookingId ? `${base}/bookings/${s.vars.ref}` : `${base}/account`;
    if (r.audience === 'LEADER') return `${base}/leader/requests/${s.bookingId}`;
    return s.bookingId ? `${base}/admin/bookings/${s.bookingId}` : `${base}/admin/partners/${s.partnerId}`;
  }

  private async write(client: PoolClient, s: Spec, keyBase: string, scheduledAt: Date | null, relevance?: Record<string, unknown>): Promise<void> {
    const now = this.clock.now();
    for (const r of s.recipients) {
      const channels = ['IN_APP', ...EXTERNAL[r.audience]];
      for (const ch of channels) {
        const t = (await client.query(
          `SELECT id, title, subject, body FROM platform.notification_templates WHERE event_type = $1 AND audience = $2 AND channel = $3 AND locale = 'en-IN'`,
          [s.event, r.audience, ch])).rows[0];
        if (!t) {
          if (ch === 'IN_APP') throw new Error(`Missing in-app template ${s.event}/${r.audience}`);
          continue;
        }
        const vars = { ...s.vars, ...(ch === 'EMAIL' ? { link: this.link(s, r) } : {}) };
        if (r.audience === 'PARTNER') delete (vars as Record<string, unknown>).partnerName; // partners never see staff-only fields
        const payload = { ...vars, ...(relevance ? { relevance } : {}) };
        const inApp = ch === 'IN_APP';
        const status = inApp ? (scheduledAt ? 'QUEUED' : 'SENT') : 'SKIPPED';
        const ins = await client.query<{ id: string }>(
          `INSERT INTO platform.notifications (recipient_type, recipient_id, booking_id, partner_id, event_type, channel, template_id, payload,
             rendered_title, rendered_subject, rendered_body, dedupe_key, source_audit_id, status, skip_reason, scheduled_at, next_attempt_at, attempts, sent_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
           ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
          [r.type, r.id, s.bookingId ?? null, s.partnerId ?? null, s.event, ch, t.id, JSON.stringify(payload),
           render(t.title, vars).slice(0, 200), t.subject ? render(t.subject, vars).slice(0, 200) : null, render(t.body, vars),
           `${keyBase}:${r.type}:${r.id}:${ch}`, /^\d+$/.test(keyBase.split(':')[0]) ? keyBase.split(':')[0] : null,
           status, inApp ? null : 'CHANNEL_INACTIVE', scheduledAt, inApp && scheduledAt ? scheduledAt : null, inApp && !scheduledAt ? 1 : 0, inApp && !scheduledAt ? now : null]);
        if (ins.rows[0] && inApp && !scheduledAt) {
          await client.query(`INSERT INTO platform.notification_attempts (notification_id, attempt_no, started_at, finished_at, outcome) VALUES ($1, 1, $2, $2, 'SENT')`, [ins.rows[0].id, now]);
        }
      }
    }
  }
}
