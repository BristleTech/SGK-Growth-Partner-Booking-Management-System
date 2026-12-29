import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AuditEvent } from '../audit/audit.service';
import { istInstant } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { DM_LABEL, LEADER_TITLE, STATUS_LABEL, Vars, istDateTime, render, slotLine } from './templates';

export type Audience = 'PARTNER' | 'ADMIN' | 'LEADER' | 'INVESTOR';
interface Recipient { audience: Audience; type: 'GROWTH_PARTNER' | 'STAFF' | 'INVESTOR'; id: string }
interface Spec { event: string; recipients: Recipient[]; vars: Vars; bookingId?: string | null; partnerId?: string | null; prmDealId?: string | null; investorId?: string | null; channels?: string[]; href?: string }

/** An IRM notice carried in an audit event's metadata (`irmNotice`); see NotificationService.irmNotice. */
export interface IrmNotice {
  headline: string;
  message: string;
  /** Every active investor of this PRM project. */
  projectId?: string;
  /** Named investors (with the investment the notice is about, for the link). */
  investors?: Array<{ id: string; dealId?: string }>;
  /** Which tab of the investor's project screen to open (progress, approvals, payments ...). */
  investorTab?: string;
  /** Or a page of the investor panel to open instead (e.g. /investor/updates/<id>). */
  investorPath?: string;
  /** A copy to the Growth Partner of each investment (of `partnerDealIds`, or of the investors above). */
  partners?: boolean;
  partnerDealIds?: string[];
  /** Staff holding this permission, and/or these staff (a Project Manager). */
  staffPerm?: string;
  staffIds?: string[];
  exceptStaffId?: string;
  /** Where the staff notice opens (an /admin/irm or /staff/irm path). */
  staffHref?: string;
  staffEmail?: boolean;
}

/**
 * GP PRM notices (migration 0054): audit action on a prm_deal → who is told. partner: the deal's Growth Partner
 * (in-app + email; WhatsApp only if they opted in and the deal's toggle is on). staff: active staff holding that PRM
 * permission (by role or ticked for them), so the next person in the flow sees it.
 */
const PRM_NOTICE: Record<string, { headline: string; text?: string; partner?: boolean; staff?: (dealType: string) => string | null; toActorToo?: boolean }> = {
  PRM_GPL_SUBMITTED: { headline: 'New land deal to review', staff: () => 'prm.review.internal' },
  PRM_GPL_RESUBMITTED: { headline: 'Changes done: land deal resubmitted', text: 'The partner made the changes you asked for. Continue the review.', staff: () => 'prm.review.internal' },
  PRM_GPL_CHANGES_DONE_LEGAL: { headline: 'Changes done: back with Legal', text: 'The partner made the changes Legal asked for. Continue the legal checklist from where you left it.', staff: () => 'prm.legal.checklist' },
  PRM_GPI_SUBMITTED: { headline: 'New investment to review', staff: () => 'prm.review.internal' },
  PRM_GPI_RESUBMITTED: { headline: 'Changes done: investment resubmitted', text: 'The partner made the changes you asked for. Continue the review.', staff: () => 'prm.review.internal' },
  PRM_INTERNAL_APPROVED: { headline: 'Passed internal review', text: 'SGK approved the internal review of your project.', partner: true,
    staff: (t) => (t === 'GPL' ? 'prm.legal.checklist' : 'prm.final_approve') },
  PRM_CHANGES_REQUESTED: { headline: 'SGK asked for changes', partner: true },
  PRM_DEAL_REJECTED: { headline: 'Not approved', partner: true },
  PRM_LEGAL_COMMENT: { headline: 'New comment from SGK Legal', partner: true },
  PRM_SENT_FOR_FINAL_APPROVAL: { headline: 'Ready for final approval', text: 'The legal checklist is complete.', staff: () => 'prm.final_approve' },
  PRM_GO_AHEAD_SENT: { headline: 'Go-ahead from SGK — please confirm', partner: true },
  PRM_GO_AHEAD_REMINDER: { headline: 'Reminder: please confirm the go-ahead', text: 'SGK is waiting for your confirmation to continue.', partner: true },
  PRM_PARTNER_CONFIRMED: { headline: 'Partner confirmed the go-ahead', text: 'Book the office visit.', staff: () => 'prm.appointment.book' },
  PRM_APPOINTMENT_BOOKED: { headline: 'Office visit booked', partner: true },
  PRM_ADVANCE_RECORDED: { headline: 'Advance recorded', partner: true },
  PRM_STAGE_PAYMENT_RECORDED: { headline: 'Payment received', partner: true },
  PRM_REGISTRATION_RECORDED: { headline: 'Registration recorded', partner: true },
  PRM_AGREEMENT_RECORDED: { headline: 'Agreement recorded', partner: true, staff: () => 'prm.close' },
  PRM_DEAL_CLOSED: { headline: 'Deal closed', partner: true },
  // Commission follows the money (19 Dec 2026): due for each investor phase payment SGK receives.
  PRM_COMMISSION_DUE: { headline: 'Commission due', partner: true, staff: () => 'prm.commission.payout' },
  PRM_COMMISSION_PAID: { headline: 'Commission paid', partner: true },
  PRM_RETURN_PAID: { headline: 'Return paid', partner: true },
  PRM_STAGE_OVERDUE: { headline: 'Payment stage overdue', staff: () => 'prm.record.payments' },
  PRM_STAGE_MARKED: { headline: 'Update on your deal step', text: 'SGK updated a step of your deal', partner: true },
  PRM_PAYMENT_STATUS: { headline: 'Payment status update', text: 'SGK updated the status of a payment', partner: true },
  PRM_ACCEPTED_PRICE_SET: { headline: 'Accepted price entered — get the landowner\'s code', text: 'SGK entered the price agreed with the landowner', partner: true },
  PRM_PRICE_ACCEPTED: { headline: 'Landowner accepted the price', text: 'The landowner accepted the price. Record the Advance', staff: () => 'prm.record.payments' },
  PRM_READY_TO_PUBLISH: { headline: 'Ready to publish as an investment project', text: 'The Advance is paid on this land deal. Publish it in Investment projects', staff: (t) => (t === 'GPL' ? 'prm.projects.publish' : null), toActorToo: true }, // a to-do, even for whoever recorded the Advance
  PRM_SENT_TO_INTERNAL: { headline: 'BDM asks the internal team to look at this deal', staff: () => 'prm.review.internal' },
  PRM_SENT_TO_LEGAL: { headline: 'BDM asks Legal to look at this deal', staff: () => 'prm.legal.checklist' },
  PRM_SENT_TO_ACCOUNTS: { headline: 'BDM asks Accounts to look at this deal', staff: () => 'prm.record.payments' },
  PRM_SENT_TO_ADMIN: { headline: 'BDM asks Admin to look at this deal', staff: () => 'prm.final_approve' },
};
const EXTERNAL = { PARTNER: ['SMS', 'WHATSAPP', 'EMAIL'], ADMIN: ['EMAIL'], LEADER: ['EMAIL'], INVESTOR: ['EMAIL'] } as const;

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
    } else if (e.entityType === 'irm_investor' && id && (m.investorNotice || e.action === 'IRM_WELCOME_SENT')) {
      // IRM (Layer 3): a notice to the investor about their own money or account. In-app always; email always (money
      // messages cannot be switched off); WhatsApp only if the investor said yes.
      const inv = (await client.query('SELECT full_name, whatsapp_opt_in FROM irm.investors WHERE id = $1', [id])).rows[0];
      if (!inv) return;
      const welcome = e.action === 'IRM_WELCOME_SENT';
      const notice = (m.investorNotice ?? {}) as { headline?: string; message?: string };
      const vars: Vars = {
        name: inv.full_name, headline: String(notice.headline ?? 'Update').slice(0, 150),
        message: String(welcome ? 'Your SGK investor account is ready. You can see your investments, payments and returns.' : notice.message ?? '').slice(0, 1500),
      };
      specs.push({
        event: welcome ? 'IRM_WELCOME' : 'IRM_UPDATE', recipients: [{ audience: 'INVESTOR', type: 'INVESTOR', id }], vars, investorId: id,
        prmDealId: typeof m.dealId === 'string' ? m.dealId : null, channels: ['IN_APP', 'EMAIL', ...(inv.whatsapp_opt_in ? ['WHATSAPP'] : [])],
      });
    } else if (m.irmNotice && typeof m.irmNotice === 'object') {
      await this.irmNotice(client, m.irmNotice as IrmNotice, specs);
    } else if (e.entityType === 'prm_deal' && id && PRM_NOTICE[e.action]) {
      const n = PRM_NOTICE[e.action];
      const d = (await client.query(
        `SELECT d.deal_code, d.deal_type, d.growth_partner_id, d.whatsapp_updates, coalesce(p.whatsapp_opt_in, false) AS opt
           FROM prm.deals d LEFT JOIN prm.partner_preferences p ON p.growth_partner_id = d.growth_partner_id WHERE d.id = $1`, [id])).rows[0];
      if (!d) return;
      const after = (e.after ?? {}) as Record<string, any>;
      const vars: Vars = { dealCode: d.deal_code ?? 'Project', headline: n.headline, message: String(m.notice ?? after.comment ?? n.text ?? n.headline).slice(0, 1500) };
      // Free text (staff comments, visit notes) stays in the app. Email / WhatsApp get the fixed line only, so no document
      // names, KYC words or amounts typed by staff leave SGK.
      const outside: Vars = { ...vars, message: `${n.text ?? n.headline}. Open SGK to see the details.` };
      if (n.partner) {
        const base = { event: 'PRM_UPDATE', recipients: [P(d.growth_partner_id)], partnerId: d.growth_partner_id, prmDealId: id };
        specs.push({ ...base, vars, channels: ['IN_APP'] });
        specs.push({ ...base, vars: outside, channels: ['EMAIL', ...(d.opt && d.whatsapp_updates ? ['WHATSAPP'] : [])] });
      }
      const perm = n.staff?.(d.deal_type);
      if (perm) {
        const staff = (await client.query(
          `SELECT DISTINCT u.id FROM identity.staff_users u
            WHERE u.is_active AND u.deleted_at IS NULL AND (
              EXISTS (SELECT 1 FROM identity.staff_user_roles ur JOIN identity.role_permissions rp ON rp.role_id = ur.role_id
                        JOIN identity.permissions p ON p.id = rp.permission_id WHERE ur.staff_user_id = u.id AND p.code = $1)
              OR EXISTS (SELECT 1 FROM identity.staff_user_permissions sp JOIN identity.permissions p ON p.id = sp.permission_id
                          WHERE sp.staff_user_id = u.id AND p.code = $1))`, [perm])).rows;
        const actor = e.actorType === 'STAFF' && !n.toActorToo ? e.actorId : null;
        const to = staff.filter((r) => r.id !== actor).map((r) => ({ audience: 'ADMIN' as const, type: 'STAFF' as const, id: r.id }));
        if (to.length) {
          specs.push({ event: 'PRM_STAFF_UPDATE', recipients: to, vars, prmDealId: id, channels: ['IN_APP'] });
          specs.push({ event: 'PRM_STAFF_UPDATE', recipients: to, vars: outside, prmDealId: id, channels: ['EMAIL'] });
        }
      }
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

  /**
   * IRM (Layer 3) project-wide notices (pipeline, site updates, approvals, reminders): to the project's investors (in-app
   * and email; WhatsApp if they said yes), a copy to the Growth Partner of each of their investments, and/or staff who
   * hold a permission or are named (a PM). Email and WhatsApp to investors and partners carry the same short text the
   * screen shows: IRM notices never contain supplier, price, bank or PAN details.
   */
  private async irmNotice(client: PoolClient, n: IrmNotice, specs: Spec[]): Promise<void> {
    const vars: Vars = { headline: String(n.headline ?? 'Update').slice(0, 150), message: String(n.message ?? '').slice(0, 1500) };
    const investors: Array<{ investor_id: string; deal_id: string; full_name: string; whatsapp_opt_in: boolean }> = [];
    if (n.projectId) {
      investors.push(...(await client.query(
        `SELECT DISTINCT ON (h.investor_id) h.investor_id, h.deal_id, i.full_name, i.whatsapp_opt_in
           FROM irm.holdings h JOIN irm.investors i ON i.id = h.investor_id JOIN prm.gpi_details g ON g.deal_id = h.deal_id
          WHERE g.project_id = $1 AND h.status IN ('ACTIVE', 'REFUNDING') AND i.status = 'ACTIVE'
          ORDER BY h.investor_id, h.started_at`, [n.projectId])).rows);
    }
    if (n.investors?.length) {
      const ids = n.investors.map((x) => x.id);
      const rows = (await client.query(`SELECT id, full_name, whatsapp_opt_in FROM irm.investors WHERE id = ANY($1::uuid[]) AND status = 'ACTIVE'`, [ids])).rows;
      for (const r of rows) investors.push({ investor_id: r.id, deal_id: n.investors.find((x) => x.id === r.id)?.dealId ?? '', full_name: r.full_name, whatsapp_opt_in: r.whatsapp_opt_in });
    }
    for (const inv of investors) {
      specs.push({
        event: 'IRM_UPDATE', recipients: [{ audience: 'INVESTOR', type: 'INVESTOR', id: inv.investor_id }], vars: { ...vars, name: inv.full_name },
        investorId: inv.investor_id, prmDealId: inv.deal_id || null, href: n.investorPath?.startsWith('/investor/') ? n.investorPath : n.investorTab && inv.deal_id ? `/investor/projects/${inv.deal_id}?tab=${n.investorTab}` : undefined,
        channels: ['IN_APP', 'EMAIL', ...(inv.whatsapp_opt_in ? ['WHATSAPP'] : [])],
      });
    }
    if (n.partners) {
      const dealIds = n.partnerDealIds?.length ? n.partnerDealIds : [...new Set(investors.map((i) => i.deal_id).filter(Boolean))];
      const deals = dealIds.length ? (await client.query(
        `SELECT DISTINCT ON (d.growth_partner_id) d.id, d.deal_code, d.growth_partner_id, d.whatsapp_updates, coalesce(p.whatsapp_opt_in, false) AS opt
           FROM prm.deals d LEFT JOIN prm.partner_preferences p ON p.growth_partner_id = d.growth_partner_id
          WHERE d.id = ANY($1::uuid[]) ORDER BY d.growth_partner_id, d.deal_code`, [dealIds])).rows : [];
      for (const d of deals) {
        const base = { event: 'PRM_UPDATE', recipients: [{ audience: 'PARTNER' as const, type: 'GROWTH_PARTNER' as const, id: d.growth_partner_id }], partnerId: d.growth_partner_id, prmDealId: d.id };
        specs.push({ ...base, vars: { ...vars, dealCode: d.deal_code ?? 'Project' }, channels: ['IN_APP', 'EMAIL', ...(d.opt && d.whatsapp_updates ? ['WHATSAPP'] : [])] });
      }
    }
    if (n.staffPerm || n.staffIds?.length) {
      const rows = (await client.query(
        `SELECT DISTINCT u.id FROM identity.staff_users u
          WHERE u.is_active AND u.deleted_at IS NULL AND (u.id = ANY($2::uuid[]) OR ($1::text IS NOT NULL AND (
            EXISTS (SELECT 1 FROM identity.staff_user_roles ur JOIN identity.role_permissions rp ON rp.role_id = ur.role_id
                      JOIN identity.permissions p ON p.id = rp.permission_id WHERE ur.staff_user_id = u.id AND p.code = $1)
            OR EXISTS (SELECT 1 FROM identity.staff_user_permissions sp JOIN identity.permissions p ON p.id = sp.permission_id
                        WHERE sp.staff_user_id = u.id AND p.code = $1))))`, [n.staffPerm ?? null, n.staffIds ?? []])).rows;
      const to = rows.filter((r) => r.id !== n.exceptStaffId).map((r) => ({ audience: 'ADMIN' as const, type: 'STAFF' as const, id: r.id }));
      if (to.length) specs.push({ event: 'IRM_STAFF_UPDATE', recipients: to, vars, href: n.staffHref, channels: n.staffEmail ? ['IN_APP', 'EMAIL'] : ['IN_APP'] });
    }
  }

  // ------------------------------------------------------------------ rows
  private link(s: Spec, r: Recipient): string {
    const base = this.config.publicWebUrl;
    if (s.href && (r.type === 'STAFF' || r.type === 'INVESTOR')) return `${base}${s.href}`;
    if (r.audience === 'INVESTOR') return s.prmDealId ? `${base}/investor/projects/${s.prmDealId}` : `${base}/investor`;
    if (s.prmDealId) return r.audience === 'PARTNER' ? `${base}/projects/deal/${s.prmDealId}` : `${base}/admin/prm/deals/${s.prmDealId}`;
    if (r.audience === 'PARTNER') return s.bookingId ? `${base}/bookings/${s.vars.ref}` : `${base}/account`;
    if (r.audience === 'LEADER') return `${base}/leader/requests/${s.bookingId}`;
    return s.bookingId ? `${base}/admin/bookings/${s.bookingId}` : `${base}/admin/partners/${s.partnerId}`;
  }

  private async write(client: PoolClient, s: Spec, keyBase: string, scheduledAt: Date | null, relevance?: Record<string, unknown>): Promise<void> {
    const now = this.clock.now();
    for (const r of s.recipients) {
      const channels = s.channels ?? ['IN_APP', ...EXTERNAL[r.audience]];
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
        const payload = { ...vars, ...(relevance ? { relevance } : {}), ...(s.href && (r.type === 'STAFF' || r.type === 'INVESTOR') ? { href: s.href } : {}) };
        const inApp = ch === 'IN_APP';
        const status = inApp ? (scheduledAt ? 'QUEUED' : 'SENT') : 'SKIPPED';
        const ins = await client.query<{ id: string }>(
          `INSERT INTO platform.notifications (recipient_type, recipient_id, booking_id, partner_id, event_type, channel, template_id, payload,
             rendered_title, rendered_subject, rendered_body, dedupe_key, source_audit_id, status, skip_reason, scheduled_at, next_attempt_at, attempts, sent_at, prm_deal_id, investor_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
           ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
          [r.type, r.id, s.bookingId ?? null, s.partnerId ?? null, s.event, ch, t.id, JSON.stringify(payload),
           render(t.title, vars).slice(0, 200), t.subject ? render(t.subject, vars).slice(0, 200) : null, render(t.body, vars),
           `${keyBase}:${r.type}:${r.id}:${ch}`, /^\d+$/.test(keyBase.split(':')[0]) ? keyBase.split(':')[0] : null,
           status, inApp ? null : 'CHANNEL_INACTIVE', scheduledAt, inApp && scheduledAt ? scheduledAt : null, inApp && !scheduledAt ? 1 : 0, inApp && !scheduledAt ? now : null, s.prmDealId ?? null, s.investorId ?? null]);
        if (ins.rows[0] && inApp && !scheduledAt) {
          await client.query(`INSERT INTO platform.notification_attempts (notification_id, attempt_no, started_at, finished_at, outcome) VALUES ($1, 1, $2, $2, 'SENT')`, [ins.rows[0].id, now]);
        }
      }
    }
  }
}
