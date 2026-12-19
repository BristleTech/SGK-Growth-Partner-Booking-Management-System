import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { DealStatus } from './deal-status';
import { PrmFileKind, PrmFilesService } from './prm-files.service';
import { Upload, addEvent, findDuplicates, inTx } from './prm-gpl.service';
import { PRM_PERMISSION } from './prm-permissions';
import { PrmSettingsService, Slab } from './prm-settings.service';
import { PrmMarksService, clearMark, currentStep } from './prm-marks.service';

export const MODES = ['CASH', 'CHEQUE', 'DD', 'NEFT', 'RTGS', 'IMPS', 'UPI', 'OTHER'] as const;
const PURPOSES = ['ADVANCE', 'REGISTRATION', 'AGREEMENT', 'OTHER'] as const;
/** Statuses in which an office visit can be booked. */
const VISIT_STAGE: DealStatus[] = ['PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE'];
/** Office visits: start times allowed (India time), the gap between two visits at one SGK office, and how far ahead. */
export const VISIT_HOURS_IST = { from: 9, to: 19, label: '9:00 AM and 6:30 PM' } as const;
export const VISIT_CLASH_MINUTES = 30;
export const VISIT_MAX_DAYS_AHEAD = 180;

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const dateText = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? null : String(v).slice(0, 10));

/** Commission on an amount from the slab table: rate of the slab the amount falls in (above min, up to and including max). */
export function slabRate(slabs: Slab[], dealType: 'GPL' | 'GPI', amount: number): number | null {
  const s = slabs.find((x) => x.dealType === dealType && (amount > x.minAmount || x.minAmount === 0) && (x.maxAmount === null || amount <= x.maxAmount));
  return s ? s.ratePercent : null;
}

/** Gross, TDS and net (rupees, 2 decimals). */
export function commissionMath(base: number, ratePercent: number, tdsPercent: number) {
  const gross = round2((base * ratePercent) / 100);
  const tds = round2((gross * tdsPercent) / 100);
  return { gross, tds, net: round2(gross - tds) };
}

/** A payment: amount, date (not in the future), mode, reference. */
export function parsePayment(body: Record<string, unknown>, today: string) {
  const fields: Record<string, string> = {};
  const amount = Number(typeof body.amount === 'string' ? body.amount.replace(/,/g, '') : body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 999_999_999_999) fields.amount = 'Enter the amount in rupees';
  const paidOn = typeof body.paidOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paidOn) ? body.paidOn : '';
  if (!paidOn || Number.isNaN(Date.parse(paidOn))) fields.paidOn = 'Choose the date';
  else if (paidOn > today) fields.paidOn = 'The date cannot be in the future';
  const mode = String(body.mode ?? '');
  if (!(MODES as readonly string[]).includes(mode)) fields.mode = 'Choose how it was paid';
  const reference = typeof body.reference === 'string' ? body.reference.trim().slice(0, 80) : '';
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  return { fields, value: { amount: round2(amount), paidOn, mode, reference: reference || null, note: note || null } };
}

const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const maskAccount = (a: string) => `XXXX${a.slice(-4)}`;

/**
 * GP PRM Phase 3 — from final approval to commission payout (PRM screen designs, staff "Final approval", "Physical
 * stages", "Account entry and close"; partner go-ahead card, office-visit banner, Payments):
 *   AWAITING_FINAL_APPROVAL → (Admin / Sub Admin) GO_AHEAD_SENT → (partner Confirm) PARTNER_CONFIRMED → Advance →
 *   Registration (GPL only) → Agreement → Close (account entry; commission due) → Commission paid.
 */
@Injectable()
export class PrmClosingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly files: PrmFilesService,
    private readonly settings: PrmSettingsService,
    private readonly audit: AuditService,
    private readonly marks: PrmMarksService,
  ) {}

  private async lock(c: PoolClient, dealId: string, allowed: DealStatus[]) {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const d = (await c.query(`SELECT * FROM prm.deals WHERE id = $1 AND status <> 'DRAFT' FOR UPDATE`, [dealId])).rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    if (!allowed.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status });
    return d as Record<string, any> & { id: string; status: DealStatus; deal_type: 'GPL' | 'GPI'; growth_partner_id: string; deal_code: string };
  }

  private async move(c: PoolClient, dealId: string, to: DealStatus, extra = '') {
    await c.query(`UPDATE prm.deals SET status = $2, status_changed_at = now(), updated_at = now() ${extra} WHERE id = $1`, [dealId, to]);
  }

  private staffAudit(c: PoolClient, actor: StaffContext, meta: RequestMeta, action: string, dealId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'prm_deal', entityId: dealId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  private async storeFile(c: PoolClient, actor: StaffContext, dealId: string, kind: PrmFileKind, file: Upload | undefined): Promise<string | null> {
    if (!file) return null;
    return (await this.files.store(c, { kind, file, dealId, partnerId: null, uploadedBy: { type: 'STAFF', id: actor.staffId } })).id;
  }

  /** What must be true before the go-ahead (the readiness list on the Final approval screen). */
  async readiness(db: Pool | PoolClient, dealId: string, dealType: string): Promise<Record<string, boolean>> {
    const internalApproved = (await db.query(`SELECT 1 FROM prm.deal_events WHERE deal_id = $1 AND event = 'INTERNAL_APPROVED'`, [dealId])).rowCount! > 0;
    const verified = Number((await db.query(
      `SELECT count(*) AS n FROM prm.kyc_checks k JOIN prm.files f ON f.id = k.file_id AND f.removed_at IS NULL WHERE k.deal_id = $1 AND k.status = 'VERIFIED'`, [dealId],
    )).rows[0].n);
    if (dealType === 'GPI') {
      const people = Number((await db.query('SELECT count(*) AS n FROM prm.co_investors WHERE deal_id = $1', [dealId])).rows[0].n);
      return { internalApproved, kycVerified: people > 0 && verified >= people * 3 };
    }
    const legal = Number((await db.query('SELECT count(*) AS n FROM prm.legal_checks WHERE deal_id = $1 AND verified', [dealId])).rows[0].n);
    const dup = await findDuplicates(db, dealId);
    return { internalApproved, kycVerified: verified >= 3, legalComplete: legal >= 4, noDuplicate: dup.length === 0 };
  }

  // ---------- final approval and go-ahead (Admin / Sub Admin) ----------
  async finalDecision(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const decision = String(body.decision ?? '');
    const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
    const fields: Record<string, string> = {};
    if (decision !== 'APPROVE' && decision !== 'REJECT') fields.decision = 'Must be APPROVE or REJECT';
    if (!comment || comment.length > 2000) fields.comment = 'Write the message for the partner (up to 2000 characters)';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const d = await this.lock(c, dealId, ['AWAITING_FINAL_APPROVAL']);
      if (decision === 'APPROVE') {
        const r = await this.readiness(c, dealId, d.deal_type);
        const missing = Object.entries(r).filter(([, ok]) => !ok).map(([k]) => k);
        if (missing.length) throw new ApiError('VALIDATION_FAILED', { fields: { decision: 'Not ready for final approval' }, missing }, 'Not every check is complete yet.');
      }
      const to: DealStatus = decision === 'APPROVE' ? 'GO_AHEAD_SENT' : 'REJECTED';
      await this.move(c, dealId, to, decision === 'APPROVE' ? ', go_ahead_at = now()' : '');
      if (decision === 'APPROVE') await c.query('UPDATE prm.deals SET go_ahead_message = $2, go_ahead_reminders = 0 WHERE id = $1', [dealId, comment]);
      await addEvent(c, { dealId, event: decision === 'APPROVE' ? 'GO_AHEAD_SENT' : 'REJECTED', from: 'AWAITING_FINAL_APPROVAL', to, comment, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, decision === 'APPROVE' ? 'PRM_GO_AHEAD_SENT' : 'PRM_DEAL_REJECTED', dealId, {
        before: { status: 'AWAITING_FINAL_APPROVAL' }, after: { status: to, comment, step: 'FINAL' },
      });
      return { status: to };
    });
  }

  /** After the withdraw day (PRM settings, 15) with no Confirm, Admin / Sub Admin can close the go-ahead as withdrawn. */
  async withdrawGoAhead(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 2000) : '';
    if (!comment) throw new ApiError('VALIDATION_FAILED', { fields: { comment: 'Write the reason for the partner' } });
    const days = (await this.settings.view()).goAheadWithdrawDay;
    return inTx(this.pool, async (c) => {
      const d = await this.lock(c, dealId, ['GO_AHEAD_SENT']);
      const waited = (Date.now() - new Date(d.go_ahead_at).getTime()) / 86_400_000;
      if (waited < days) throw new ApiError('INVALID_STATE_TRANSITION', { withdrawAfterDays: days }, `The go-ahead can be withdrawn after ${days} days without a reply.`);
      await this.move(c, dealId, 'WITHDRAWN');
      await addEvent(c, { dealId, event: 'GO_AHEAD_WITHDRAWN', from: 'GO_AHEAD_SENT', to: 'WITHDRAWN', comment, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_GO_AHEAD_WITHDRAWN', dealId, { before: { status: 'GO_AHEAD_SENT' }, after: { status: 'WITHDRAWN', comment } });
      return { status: 'WITHDRAWN' as DealStatus };
    });
  }

  /** The partner's "Confirm and continue" on the go-ahead card. */
  async confirm(partnerId: string, dealId: string, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
      const d = (await c.query('SELECT status FROM prm.deals WHERE id = $1 AND growth_partner_id = $2 FOR UPDATE', [dealId, partnerId])).rows[0];
      if (!d) throw new ApiError('NOT_FOUND');
      if (d.status !== 'GO_AHEAD_SENT') throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status });
      await this.move(c, dealId, 'PARTNER_CONFIRMED', ', confirmed_at = now()');
      await addEvent(c, { dealId, event: 'PARTNER_CONFIRMED', from: 'GO_AHEAD_SENT', to: 'PARTNER_CONFIRMED', partnerVisible: true, actorType: 'GROWTH_PARTNER', actorId: partnerId });
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_PARTNER_CONFIRMED', entityType: 'prm_deal', entityId: dealId,
        before: { status: 'GO_AHEAD_SENT' }, after: { status: 'PARTNER_CONFIRMED' }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { status: 'PARTNER_CONFIRMED' as DealStatus };
    });
  }

  // ---------- office visit ----------
  async bookVisit(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const fields: Record<string, string> = {};
    const purpose = String(body.purpose ?? '');
    if (!(PURPOSES as readonly string[]).includes(purpose)) fields.purpose = 'Choose what the visit is for';
    const placeType = String(body.placeType ?? '');
    const officeId = typeof body.officeId === 'string' ? body.officeId : '';
    const subRegistrar = typeof body.subRegistrarName === 'string' ? body.subRegistrarName.trim().slice(0, 160) : '';
    if (placeType === 'SGK_OFFICE' && !UUID_RE.test(officeId)) fields.officeId = 'Choose the SGK office';
    else if (placeType === 'SUB_REGISTRAR' && !subRegistrar) fields.subRegistrarName = 'Type the Sub-Registrar office name';
    else if (placeType !== 'SGK_OFFICE' && placeType !== 'SUB_REGISTRAR') fields.placeType = 'Choose SGK office or Sub-Registrar office';
    const at = typeof body.visitAt === 'string' ? new Date(body.visitAt) : null;
    if (!at || Number.isNaN(at.getTime())) fields.visitAt = 'Choose the date and time';
    else if (at.getTime() <= Date.now()) fields.visitAt = 'Choose a date and time later than now';
    else if (at.getTime() > Date.now() + VISIT_MAX_DAYS_AHEAD * 86_400_000) fields.visitAt = `Choose a date within the next ${VISIT_MAX_DAYS_AHEAD} days`;
    else {
      // Office hours in India time: the visit has to start between 9 AM and 7 PM (bug sheet: "check the date slot logic").
      const ist = new Date(at.getTime() + 330 * 60_000);
      const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
      if (minutes < VISIT_HOURS_IST.from * 60 || minutes > VISIT_HOURS_IST.to * 60 - VISIT_CLASH_MINUTES) fields.visitAt = `Choose a time between ${VISIT_HOURS_IST.label}`;
    }
    const contactName = typeof body.contactName === 'string' ? body.contactName.trim().slice(0, 120) : '';
    const contactPhone = typeof body.contactPhone === 'string' ? body.contactPhone.trim().slice(0, 20) : '';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      await this.lock(c, dealId, VISIT_STAGE);
      let place = subRegistrar;
      if (placeType === 'SGK_OFFICE') {
        const o = (await c.query('SELECT name, address FROM prm.offices WHERE id = $1 AND is_active', [officeId])).rows[0];
        if (!o) throw new ApiError('VALIDATION_FAILED', { fields: { officeId: 'Choose an active SGK office' } });
        place = `${o.name}, ${o.address}`;
      }
      const istText = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      // One open visit per step of a deal: a second Advance visit is refused until the first is cancelled or has passed.
      if (purpose !== 'OTHER') {
        const dup = (await c.query(
          `SELECT visit_at FROM prm.appointments WHERE deal_id = $1 AND purpose = $2 AND cancelled_at IS NULL AND visit_at > now() LIMIT 1`, [dealId, purpose])).rows[0];
        if (dup) throw new ApiError('VALIDATION_FAILED', { fields: { purpose: `This visit is already booked for ${istText(dup.visit_at)}. Cancel it first to book a new time.` } });
      }
      // No two visits at the same SGK office less than 30 minutes apart (any deal). The office lock
      // makes two staff booking the same office at once wait for each other.
      if (placeType === 'SGK_OFFICE') {
        await c.query(`SELECT pg_advisory_xact_lock(hashtext('prm-office-' || $1))`, [officeId]);
        const clash = (await c.query(
          `SELECT visit_at FROM prm.appointments WHERE office_id = $1 AND cancelled_at IS NULL
             AND abs(extract(epoch FROM (visit_at - $2::timestamptz))) < $3 * 60 LIMIT 1`, [officeId, at, VISIT_CLASH_MINUTES])).rows[0];
        if (clash) throw new ApiError('VALIDATION_FAILED', { fields: { visitAt: `Another visit is booked at this office at ${istText(clash.visit_at)}. Choose a time at least ${VISIT_CLASH_MINUTES} minutes apart.` } });
      }
      const { rows } = await c.query(
        `INSERT INTO prm.appointments (deal_id, purpose, place_type, office_id, sub_registrar_name, contact_name, contact_phone, visit_at, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [dealId, purpose, placeType, placeType === 'SGK_OFFICE' ? officeId : null, placeType === 'SUB_REGISTRAR' ? subRegistrar : null,
          contactName || null, contactPhone || null, at, note || null, actor.staffId],
      );
      const when = at!.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      const notice = `${purpose === 'OTHER' ? 'Office visit' : `${purpose[0]}${purpose.slice(1).toLowerCase()} visit`} on ${when} at ${place}.${contactName ? ` Contact: ${contactName}${contactPhone ? `, ${contactPhone}` : ''}.` : ''}`;
      await addEvent(c, { dealId, event: 'APPOINTMENT_BOOKED', comment: notice, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_APPOINTMENT_BOOKED', dealId, { after: { appointmentId: rows[0].id, purpose, placeType, visitAt: at }, metadata: { notice } });
      return { id: rows[0].id };
    });
  }

  async cancelVisit(actor: StaffContext, dealId: string, apptId: string, meta: RequestMeta) {
    if (!UUID_RE.test(apptId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      await this.lock(c, dealId, VISIT_STAGE);
      const r = await c.query('UPDATE prm.appointments SET cancelled_at = now() WHERE id = $1 AND deal_id = $2 AND cancelled_at IS NULL RETURNING id', [apptId, dealId]);
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
      await addEvent(c, { dealId, event: 'APPOINTMENT_CANCELLED', partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_APPOINTMENT_CANCELLED', dealId, { after: { appointmentId: apptId } });
      return { ok: true };
    });
  }

  // ---------- Advance, Registration, Agreement ----------
  /** GPL Advance (prm.record.payments): amount, date, mode, receipt no. and the receipt file (required). */
  async recordAdvance(actor: StaffContext, dealId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const p = parsePayment(body, todayIst());
    if (Object.keys(p.fields).length) throw new ApiError('VALIDATION_FAILED', { fields: p.fields });
    return inTx(this.pool, async (c) => {
      const d = await this.lock(c, dealId, ['PARTNER_CONFIRMED']);
      if (d.deal_type !== 'GPL') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'For an investment, record the first stage payment instead.');
      const price = (await c.query('SELECT accepted_price, price_accepted_at FROM prm.gpl_details WHERE deal_id = $1', [dealId])).rows[0];
      if (!price?.price_accepted_at) {
        throw new ApiError('INVALID_STATE_TRANSITION', { needs: 'PRICE_ACCEPTED' }, price?.accepted_price
          ? 'The landowner has not accepted the price yet. The partner enters the landowner\'s code first.'
          : 'Enter the accepted price first; the landowner then accepts it by code.');
      }
      // The receipt (payment proof) is required for the Advance (bug sheet 18 Dec 2026).
      if (!file) throw new ApiError('VALIDATION_FAILED', { fields: { receipt: 'Add the receipt or payment proof' } });
      const fileId = await this.storeFile(c, actor, dealId, 'RECEIPT', file);
      await c.query(
        `INSERT INTO prm.money_events (deal_id, kind, amount, paid_on, mode, reference, receipt_file_id, note, recorded_by) VALUES ($1, 'ADVANCE', $2, $3, $4, $5, $6, $7, $8)`,
        [dealId, p.value.amount, p.value.paidOn, p.value.mode, p.value.reference, fileId, p.value.note, actor.staffId],
      );
      await this.move(c, dealId, 'ADVANCE_DONE');
      await clearMark(c, dealId, 'ADVANCE');
      await addEvent(c, { dealId, event: 'ADVANCE_RECORDED', from: 'PARTNER_CONFIRMED', to: 'ADVANCE_DONE', attachmentId: fileId, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_ADVANCE_RECORDED', dealId, {
        after: { status: 'ADVANCE_DONE', ...p.value, receiptFileId: fileId }, metadata: { notice: `Advance of ₹${p.value.amount.toLocaleString('en-IN')} recorded on ${p.value.paidOn}.` },
      });
      // The land can now be published as an investment project: tell whoever publishes projects.
      await this.staffAudit(c, actor, meta, 'PRM_READY_TO_PUBLISH', dealId, {
        metadata: { notice: 'The Advance is paid. Open Investment projects → New project and pick this land deal to publish it.' },
      });
      return { status: 'ADVANCE_DONE' as DealStatus };
    });
  }

  /** Registration (GPL only, after the Advance) and Agreement (after Registration; for GPI after the first payment). */
  async recordMilestone(actor: StaffContext, dealId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const step = String(body.step ?? '');
    const doneOn = typeof body.doneOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.doneOn) ? body.doneOn : '';
    const reference = typeof body.reference === 'string' ? body.reference.trim().slice(0, 80) : '';
    const fields: Record<string, string> = {};
    if (step !== 'REGISTRATION' && step !== 'AGREEMENT') fields.step = 'Must be REGISTRATION or AGREEMENT';
    if (!doneOn || doneOn > todayIst()) fields.doneOn = 'Choose the date (not in the future)';
    if (step === 'REGISTRATION' && !reference) fields.reference = 'Enter the registration number';
    if (!file) fields.file = step === 'AGREEMENT' ? 'Add the signed agreement' : 'Add the registered document';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const probe = await this.lock(c, dealId, ['ADVANCE_DONE', 'REGISTRATION_DONE']);
      const gpl = probe.deal_type === 'GPL';
      const from: DealStatus = step === 'REGISTRATION' || !gpl ? 'ADVANCE_DONE' : 'REGISTRATION_DONE';
      if (step === 'REGISTRATION' && !gpl) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'An investment has no Registration step.');
      if (probe.status !== from) throw new ApiError('INVALID_STATE_TRANSITION', { status: probe.status }, step === 'AGREEMENT' ? 'Record the Registration first.' : 'Registration is already recorded.');
      const to: DealStatus = step === 'REGISTRATION' ? 'REGISTRATION_DONE' : 'AGREEMENT_DONE';
      const fileId = await this.storeFile(c, actor, dealId, step === 'REGISTRATION' ? 'REGISTRATION_DOCUMENT' : 'AGREEMENT', file);
      await c.query('INSERT INTO prm.milestones (deal_id, step, done_on, reference, file_id, recorded_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [dealId, step, doneOn, reference || null, fileId, actor.staffId]);
      await this.move(c, dealId, to);
      await clearMark(c, dealId, step as 'REGISTRATION' | 'AGREEMENT');
      await addEvent(c, { dealId, event: `${step}_RECORDED`, from, to, attachmentId: fileId, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, `PRM_${step}_RECORDED`, dealId, {
        after: { status: to, doneOn, reference: reference || null, fileId }, metadata: { notice: `${step === 'REGISTRATION' ? 'Registration' : 'Agreement'} recorded on ${doneOn}.` },
      });
      return { status: to };
    });
  }

  // ---------- account entry, close, commission ----------
  async close(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ref = typeof body.accountEntryRef === 'string' ? body.accountEntryRef.trim().slice(0, 80) : '';
    const fields: Record<string, string> = {};
    if (!ref) fields.accountEntryRef = 'Enter the account entry reference';
    const s = await this.settings.view();
    return inTx(this.pool, async (c) => {
      const d = await this.lock(c, dealId, ['AGREEMENT_DONE']);
      let base: number;
      if (d.deal_type === 'GPL') {
        base = Number(typeof body.finalAmount === 'string' ? body.finalAmount.replace(/,/g, '') : body.finalAmount);
        if (!Number.isFinite(base) || base <= 0 || base > 999_999_999_999) fields.finalAmount = 'Enter the final agreed land price';
      } else {
        base = Number((await c.query('SELECT amount FROM prm.gpi_details WHERE deal_id = $1', [dealId])).rows[0]?.amount);
      }
      if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
      base = round2(base);
      const rate = slabRate(s.slabs, d.deal_type, base);
      if (rate === null) throw new ApiError('VALIDATION_FAILED', { fields: { finalAmount: 'No commission slab covers this amount; check PRM settings' } });
      const m = commissionMath(base, rate, s.tdsPercent);
      await this.move(c, dealId, 'CLOSED', ', closed_at = now()');
      await clearMark(c, dealId, 'CLOSE');
      await c.query('UPDATE prm.deals SET final_amount = $2, account_entry_ref = $3 WHERE id = $1', [dealId, base, ref]);
      await c.query(
        `INSERT INTO prm.commissions (deal_id, base_amount, rate_percent, gross, tds_percent, tds_amount, net) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [dealId, base, rate, m.gross, s.tdsPercent, m.tds, m.net],
      );
      await addEvent(c, { dealId, event: 'CLOSED', from: 'AGREEMENT_DONE', to: 'CLOSED', partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_DEAL_CLOSED', dealId, {
        before: { status: 'AGREEMENT_DONE' }, after: { status: 'CLOSED', finalAmount: base, accountEntryRef: ref, ratePercent: rate, ...m, tdsPercent: s.tdsPercent },
        metadata: { notice: `Deal closed. Commission due: ₹${m.net.toLocaleString('en-IN')} after TDS (gross ₹${m.gross.toLocaleString('en-IN')}).` },
      });
      return { status: 'CLOSED' as DealStatus, commission: { base, ratePercent: rate, ...m, tdsPercent: s.tdsPercent } };
    });
  }

  /** Commission payout to the partner's bank account (prm.commission.payout): payout date and UTR. */
  async payout(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const paidOn = typeof body.paidOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paidOn) ? body.paidOn : '';
    const utr = typeof body.utr === 'string' ? body.utr.trim().toUpperCase().slice(0, 40) : '';
    const mode = MODES.includes(body.mode as (typeof MODES)[number]) ? String(body.mode) : 'NEFT';
    const fields: Record<string, string> = {};
    if (!paidOn || paidOn > todayIst()) fields.paidOn = 'Choose the payout date (not in the future)';
    if (!/^[A-Z0-9]{6,40}$/.test(utr)) fields.utr = 'Enter the UTR / transaction reference';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const d = await this.lock(c, dealId, ['CLOSED']);
      // After a recorded death, commission goes to the nominee's account (the partner's own consent named them).
      const bank = await this.marks.payee(c, d.growth_partner_id);
      if (!bank) {
        const msg = 'No bank account to pay into yet (the partner\'s, or the nominee\'s after a recorded death).';
        throw new ApiError('VALIDATION_FAILED', { fields: { bank: msg } }, msg);
      }
      const cm = (await c.query('SELECT net FROM prm.commissions WHERE deal_id = $1 FOR UPDATE', [dealId])).rows[0];
      const snapshot = { paidTo: bank.paidTo, nomineeName: bank.nomineeName ?? null, holderName: bank.holderName, ifsc: bank.ifsc, bankName: bank.bankName, accountLast4: bank.accountNumber.slice(-4) };
      await c.query(`UPDATE prm.commissions SET status = 'PAID', paid_on = $2, utr = $3, paid_by = $4, bank_snapshot = $5 WHERE deal_id = $1`,
        [dealId, paidOn, utr, actor.staffId, JSON.stringify(snapshot)]);
      await c.query(
        `INSERT INTO prm.money_events (deal_id, kind, amount, paid_on, mode, reference, recorded_by) VALUES ($1, 'COMMISSION_PAYOUT', $2, $3, $4, $5, $6)`,
        [dealId, cm.net, paidOn, mode, utr, actor.staffId],
      );
      await this.move(c, dealId, 'COMMISSION_PAID');
      await clearMark(c, dealId, 'PAYOUT');
      await addEvent(c, { dealId, event: 'COMMISSION_PAID', from: 'CLOSED', to: 'COMMISSION_PAID', partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_COMMISSION_PAID', dealId, {
        after: { status: 'COMMISSION_PAID', paidOn, utr, net: Number(cm.net), bank: snapshot },
        metadata: { notice: `Commission of ₹${Number(cm.net).toLocaleString('en-IN')} paid to your account ending ${snapshot.accountLast4} (UTR ${utr}).` },
      });
      return { status: 'COMMISSION_PAID' as DealStatus };
    });
  }

  // ---------- partner bank account and Payments ----------
  async bank(partnerId: string) {
    const b = (await this.pool.query('SELECT holder_name, account_number, ifsc, bank_name, updated_at FROM prm.partner_bank WHERE growth_partner_id = $1', [partnerId])).rows[0];
    return b ? { holderName: b.holder_name, accountMasked: maskAccount(b.account_number), ifsc: b.ifsc, bankName: b.bank_name, updatedAt: iso(b.updated_at) } : null;
  }

  async setBank(partnerId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const holder = typeof body.holderName === 'string' ? body.holderName.trim().replace(/\s+/g, ' ') : '';
    const acc = typeof body.accountNumber === 'string' ? body.accountNumber.replace(/\s/g, '') : '';
    const ifsc = typeof body.ifsc === 'string' ? body.ifsc.trim().toUpperCase() : '';
    const bankName = typeof body.bankName === 'string' ? body.bankName.trim().slice(0, 120) : '';
    const fields: Record<string, string> = {};
    if (!holder || holder.length > 120) fields.holderName = 'Enter the account holder name';
    if (!/^[0-9]{9,18}$/.test(acc)) fields.accountNumber = 'Enter the account number (9–18 digits)';
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) fields.ifsc = 'Enter a valid IFSC, like SBIN0001234';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    await inTx(this.pool, async (c) => {
      const before = (await c.query('SELECT holder_name, account_number, ifsc FROM prm.partner_bank WHERE growth_partner_id = $1', [partnerId])).rows[0];
      await c.query(
        `INSERT INTO prm.partner_bank (growth_partner_id, holder_name, account_number, ifsc, bank_name) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (growth_partner_id) DO UPDATE SET holder_name = EXCLUDED.holder_name, account_number = EXCLUDED.account_number, ifsc = EXCLUDED.ifsc,
                                                       bank_name = EXCLUDED.bank_name, updated_at = now()`,
        [partnerId, holder, acc, ifsc, bankName || null],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_BANK_DETAILS_CHANGED', entityType: 'growth_partner', entityId: partnerId,
        before: before ? { holderName: before.holder_name, accountLast4: before.account_number.slice(-4), ifsc: before.ifsc } : null,
        after: { holderName: holder, accountLast4: acc.slice(-4), ifsc }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
    });
    return this.bank(partnerId);
  }

  /** The partner's commission table (gross, TDS, net; paid or due). */
  async partnerCommissions(partnerId: string) {
    const { rows } = await this.pool.query(
      `SELECT d.id, d.deal_code, d.title, d.deal_type, c.base_amount, c.rate_percent, c.gross, c.tds_percent, c.tds_amount, c.net, c.status, c.paid_on, c.utr, c.bank_snapshot
         FROM prm.commissions c JOIN prm.deals d ON d.id = c.deal_id WHERE d.growth_partner_id = $1 ORDER BY c.created_at DESC`, [partnerId],
    );
    return rows.map((r) => ({
      dealId: r.id, dealCode: r.deal_code, title: r.title, dealType: r.deal_type, base: num(r.base_amount), ratePercent: num(r.rate_percent),
      gross: num(r.gross), tdsPercent: num(r.tds_percent), tds: num(r.tds_amount), net: num(r.net), status: r.status, paidOn: dateText(r.paid_on),
      utr: r.utr, accountLast4: r.bank_snapshot?.accountLast4 ?? null,
    }));
  }

  // ---------- the closing part of a deal screen ----------
  async extras(dealId: string, viewer: { kind: 'PARTNER' } | { kind: 'STAFF'; actor: StaffContext }) {
    const [d, appts, money, ms, cm, bank] = await Promise.all([
      this.pool.query(
        `SELECT d.deal_type, d.status, d.go_ahead_at, d.go_ahead_message, d.go_ahead_reminders, d.confirmed_at, d.final_amount, d.account_entry_ref, d.closed_at, d.growth_partner_id,
                g.accepted_price, g.price_accepted_at IS NOT NULL AS price_ok
           FROM prm.deals d LEFT JOIN prm.gpl_details g ON g.deal_id = d.id WHERE d.id = $1`, [dealId]),
      this.pool.query(
        `SELECT a.*, o.name AS office_name, o.address, o.map_url, o.contact_phone AS office_phone FROM prm.appointments a LEFT JOIN prm.offices o ON o.id = a.office_id
          WHERE a.deal_id = $1 ORDER BY a.visit_at`, [dealId]),
      this.pool.query('SELECT kind, stage_no, return_id, amount, paid_on, mode, reference, receipt_file_id, status, note, created_at FROM prm.money_events WHERE deal_id = $1 ORDER BY paid_on, created_at', [dealId]),
      this.pool.query('SELECT step, done_on, reference, file_id FROM prm.milestones WHERE deal_id = $1', [dealId]),
      this.pool.query('SELECT * FROM prm.commissions WHERE deal_id = $1', [dealId]),
      this.pool.query('SELECT b.* FROM prm.partner_bank b JOIN prm.deals d ON d.growth_partner_id = b.growth_partner_id WHERE d.id = $1', [dealId]),
    ]);
    const x = d.rows[0];
    const staff = viewer.kind === 'STAFF';
    const s = await this.settings.view();
    const has = (p: string) => staff && (viewer as { actor: StaffContext }).actor.permissions.includes(p);
    const st = x.status as DealStatus;
    const appointments = appts.rows.map((a) => ({
      id: a.id, purpose: a.purpose, placeType: a.place_type, officeName: a.office_name, address: a.address, mapUrl: a.map_url,
      subRegistrarName: a.sub_registrar_name, contactName: a.contact_name, contactPhone: a.contact_phone ?? a.office_phone, visitAt: iso(a.visit_at), note: a.note,
      cancelled: !!a.cancelled_at,
    }));
    const daysWaiting = x.go_ahead_at && st === 'GO_AHEAD_SENT' ? Math.floor((Date.now() - x.go_ahead_at.getTime()) / 86_400_000) : null;
    const out = {
      goAhead: x.go_ahead_at ? { at: iso(x.go_ahead_at), message: x.go_ahead_message, confirmedAt: iso(x.confirmed_at), reminders: x.go_ahead_reminders, daysWaiting } : null,
      appointments,
      nextVisit: appointments.find((a) => !a.cancelled && a.visitAt && Date.parse(a.visitAt) > Date.now() - 6 * 3_600_000) ?? null,
      payments: money.rows.map((r) => ({
        kind: r.kind, stageNo: r.stage_no, returnId: r.return_id, amount: num(r.amount), paidOn: dateText(r.paid_on), mode: r.mode, reference: r.reference, receiptFileId: r.receipt_file_id,
        status: r.status, note: r.note,
      })),
      marks: await this.marks.marks(dealId),
      currentStep: currentStep(st, x.deal_type),
      milestones: Object.fromEntries(ms.rows.map((r) => [r.step, { doneOn: dateText(r.done_on), reference: r.reference, fileId: r.file_id }])),
      finalAmount: num(x.final_amount), acceptedPrice: num(x.accepted_price), accountEntryRef: staff ? x.account_entry_ref : null, closedAt: iso(x.closed_at),
      commissionRecord: cm.rows[0] ? {
        base: num(cm.rows[0].base_amount), ratePercent: num(cm.rows[0].rate_percent), gross: num(cm.rows[0].gross), tdsPercent: num(cm.rows[0].tds_percent),
        tds: num(cm.rows[0].tds_amount), net: num(cm.rows[0].net), status: cm.rows[0].status, paidOn: dateText(cm.rows[0].paid_on), utr: cm.rows[0].utr,
        accountLast4: cm.rows[0].bank_snapshot?.accountLast4 ?? null,
      } : null,
      tdsPercent: s.tdsPercent,
    };
    if (!staff) return { ...out, canConfirm: st === 'GO_AHEAD_SENT' };
    const b = bank.rows[0];
    const actor = (viewer as { actor: StaffContext }).actor;
    const payee = await this.marks.payee(this.pool, x.growth_partner_id);
    return {
      ...out,
      nominee: await this.marks.staffNominee(x.growth_partner_id, actor),
      payee: payee ? { paidTo: payee.paidTo, nomineeName: payee.nomineeName ?? null, holderName: payee.holderName, ifsc: payee.ifsc, bankName: payee.bankName,
        account: has(PRM_PERMISSION.commissionPayout) ? payee.accountNumber : maskAccount(payee.accountNumber) } : null,
      bank: b ? { holderName: b.holder_name, account: has(PRM_PERMISSION.commissionPayout) ? b.account_number : maskAccount(b.account_number), ifsc: b.ifsc, bankName: b.bank_name } : null,
      offices: s.offices.filter((o) => o.isActive).map((o) => ({ id: o.id, name: o.name, address: o.address })),
      withdrawGoAheadAfterDays: s.goAheadWithdrawDay,
      closing: {
        finalDecision: has(PRM_PERMISSION.finalApprove) && st === 'AWAITING_FINAL_APPROVAL',
        withdrawGoAhead: has(PRM_PERMISSION.finalApprove) && st === 'GO_AHEAD_SENT' && (daysWaiting ?? 0) >= s.goAheadWithdrawDay,
        bookVisit: has(PRM_PERMISSION.appointmentBook) && VISIT_STAGE.includes(st),
        advance: has(PRM_PERMISSION.recordPayments) && st === 'PARTNER_CONFIRMED' && x.deal_type === 'GPL' && x.price_ok === true,
        // The Advance waits until the landowner has accepted the accepted price by code.
        advanceWaitsForPrice: has(PRM_PERMISSION.recordPayments) && st === 'PARTNER_CONFIRMED' && x.deal_type === 'GPL' && x.price_ok !== true,
        registration: has(PRM_PERMISSION.recordRegistration) && st === 'ADVANCE_DONE' && x.deal_type === 'GPL',
        agreement: has(PRM_PERMISSION.recordRegistration) && st === (x.deal_type === 'GPL' ? 'REGISTRATION_DONE' : 'ADVANCE_DONE'),
        close: has(PRM_PERMISSION.close) && st === 'AGREEMENT_DONE',
        payout: has(PRM_PERMISSION.commissionPayout) && st === 'CLOSED',
      },
    };
  }
}
