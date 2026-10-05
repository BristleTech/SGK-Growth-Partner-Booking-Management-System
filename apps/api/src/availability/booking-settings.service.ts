import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { BookingSettings, SettingsService } from '../settings/settings.service';
import { addDays, istToday, isValidDate, WEEKDAYS } from './business-time';
import { AvailabilityService } from './availability.service';

/** V0.5 choices (P4-7, P4-9). */
export const NOTICE_OPTIONS = [
  { minutes: 0, label: 'Until the slot starts' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 120, label: '2 hours before' },
  { minutes: 240, label: '4 hours before' },
  { minutes: 1440, label: '24 hours before' },
];
export const OPEN_OPTIONS = ['09:00', '09:30', '10:00'];
/** V0.5 grace choices (D12, R10). */
export const GRACE_OPTIONS = [10, 15, 20, 30];
export const CLOSE_OPTIONS = ['19:00', '19:30', '20:00'];

/**
 * Booking settings (P4-5 = A: window, notice, office hours, working days, holidays only).
 * Changes apply to new bookings at once; existing bookings keep their slots (P4-15).
 */
@Injectable()
export class BookingSettingsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
  ) {}

  async get() {
    const s = await this.settings.booking();
    const today = istToday(this.availability.now());
    return {
      ...s,
      lastBookableDate: addDays(today, s.bookingWindowDays),
      noticeOptions: NOTICE_OPTIONS,
      officeHoursOptions: { open: OPEN_OPTIONS, close: CLOSE_OPTIONS },
      weekdays: WEEKDAYS,
      reception: { lateArrivalGraceMinutes: await this.graceMinutes(), graceOptions: GRACE_OPTIONS, noShowMode: 'MANUAL' },
      slotTemplate: { cabins: (await this.availability.cabins()).map((c) => ({ code: c.code, name: c.name, capacityTotal: c.capacityTotal, hasPresentationScreen: c.hasPresentationScreen })), slots: await this.availability.slots(), nonBookable: await this.availability.nonBookable() },
    };
  }

  private async graceMinutes(): Promise<number> {
    return Number((await this.pool.query(`SELECT value FROM platform.system_settings WHERE key = 'late_arrival_grace_minutes'`)).rows[0]?.value ?? 15);
  }

  async update(body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    const before = await this.settings.booking();
    const graceBefore = await this.graceMinutes();
    let graceNext = graceBefore;
    const next: BookingSettings = { ...before };
    const errors: Record<string, string> = {};
    if (body.bookingWindowDays !== undefined) {
      const n = Number(body.bookingWindowDays);
      if (!Number.isInteger(n) || n < 1 || n > 365) errors.bookingWindowDays = 'Enter a number of days from 1 to 365';
      else next.bookingWindowDays = n;
    }
    if (body.minimumNoticeMinutes !== undefined) {
      const n = Number(body.minimumNoticeMinutes);
      if (!NOTICE_OPTIONS.some((o) => o.minutes === n)) errors.minimumNoticeMinutes = 'Choose one of the listed options';
      else next.minimumNoticeMinutes = n;
    }
    if (body.workingDays !== undefined) {
      const d = body.workingDays;
      if (!Array.isArray(d) || d.length === 0 || d.some((x) => !WEEKDAYS.includes(x as never)) || new Set(d).size !== d.length) {
        errors.workingDays = 'Choose at least one working day';
      } else next.workingDays = WEEKDAYS.filter((w) => d.includes(w));
    }
    if (body.officeHours !== undefined) {
      const o = body.officeHours as { open?: unknown; close?: unknown };
      if (!o || !OPEN_OPTIONS.includes(o.open as string) || !CLOSE_OPTIONS.includes(o.close as string)) {
        errors.officeHours = 'Choose opening and closing times from the list';
      } else next.officeHours = { open: o.open as string, close: o.close as string };
    }
    if (body.lateArrivalGraceMinutes !== undefined) {
      const n = Number(body.lateArrivalGraceMinutes);
      if (!GRACE_OPTIONS.includes(n)) errors.lateArrivalGraceMinutes = 'Choose one of the listed options';
      else graceNext = n;
    }
    if (body.noShowMode !== undefined && body.noShowMode !== 'MANUAL') errors.noShowMode = 'No-show is manual in this phase';
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    const map: Array<[string, unknown, unknown]> = [
      ['late_arrival_grace_minutes', graceBefore, graceNext],
      ['booking_window_days', before.bookingWindowDays, next.bookingWindowDays],
      ['minimum_notice_minutes', before.minimumNoticeMinutes, next.minimumNoticeMinutes],
      ['working_days', before.workingDays, next.workingDays],
      ['office_hours', before.officeHours, next.officeHours],
    ];
    const changed = map.filter(([, a, b]) => JSON.stringify(a) !== JSON.stringify(b));
    if (!changed.length) return this.get();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const [key, , value] of changed) {
        await client.query('UPDATE platform.system_settings SET value = $2, updated_by = $3, updated_at = now() WHERE key = $1', [key, JSON.stringify(value), actor.staffId]);
      }
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'SETTINGS_CHANGED',
        entityType: 'system_settings', before: Object.fromEntries(changed.map(([k, a]) => [k, a])), after: Object.fromEntries(changed.map(([k, , b]) => [k, b])),
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.get();
  }

  async holidays() {
    const { rows } = await this.pool.query(`SELECT id, holiday_date::text AS date, name FROM master.holidays ORDER BY holiday_date`);
    return rows;
  }

  async addHoliday(body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    const errors: Record<string, string> = {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!isValidDate(body.date)) errors.date = 'Choose a date';
    else if ((body.date as string) < istToday(this.availability.now())) errors.date = 'Choose today or a later date';
    if (!name || name.length > 80) errors.name = 'Enter the holiday name (up to 80 characters)';
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO master.holidays (holiday_date, name, created_by) VALUES ($1, $2, $3) RETURNING id, holiday_date::text AS date, name`,
        [body.date, name, actor.staffId],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'HOLIDAY_ADDED',
        entityType: 'holiday', entityId: rows[0].id, after: { date: body.date, name }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      });
      return rows[0];
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ApiError('DUPLICATE_HOLIDAY');
      throw e;
    }
  }

  async removeHoliday(id: string, actor: StaffContext, meta: RequestMeta): Promise<void> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const { rows } = await this.pool.query(`DELETE FROM master.holidays WHERE id = $1 RETURNING holiday_date::text AS date, name`, [id]);
    if (!rows[0]) throw new ApiError('NOT_FOUND');
    await this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'HOLIDAY_REMOVED',
      entityType: 'holiday', entityId: id, before: rows[0], ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
  }
}
