import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { DealStatus } from './deal-status';
import { PrmFilesService } from './prm-files.service';
import { Upload, addEvent, inTx } from './prm-gpl.service';
import { PRM_PERMISSION } from './prm-permissions';

export const MARK_STEPS = ['ADVANCE', 'REGISTRATION', 'AGREEMENT', 'CLOSE', 'PAYOUT'] as const;
export type MarkStep = (typeof MARK_STEPS)[number];
const STEP_PERMISSION: Record<MarkStep, string> = {
  ADVANCE: PRM_PERMISSION.recordPayments, REGISTRATION: PRM_PERMISSION.recordRegistration, AGREEMENT: PRM_PERMISSION.recordRegistration,
  CLOSE: PRM_PERMISSION.close, PAYOUT: PRM_PERMISSION.commissionPayout,
};
const STEP_WORD: Record<MarkStep, string> = { ADVANCE: 'Advance', REGISTRATION: 'Registration', AGREEMENT: 'Agreement', CLOSE: 'Account entry and close', PAYOUT: 'Commission payout' };

/** The physical step a deal is waiting on (GPI: the first payment is a payment stage with its own status, so no mark). */
export function currentStep(status: DealStatus, dealType: string): MarkStep | null {
  const gpl = dealType === 'GPL';
  switch (status) {
    case 'PARTNER_CONFIRMED': return gpl ? 'ADVANCE' : null;
    case 'ADVANCE_DONE': return gpl ? 'REGISTRATION' : 'AGREEMENT';
    case 'REGISTRATION_DONE': return 'AGREEMENT';
    case 'AGREEMENT_DONE': return 'CLOSE';
    case 'CLOSED': return 'PAYOUT';
    default: return null;
  }
}

/** Clears a step's Failed / On-hold mark once the step is recorded. */
export async function clearMark(c: PoolClient, dealId: string, step: MarkStep): Promise<void> {
  await c.query('DELETE FROM prm.stage_marks WHERE deal_id = $1 AND step = $2', [dealId, step]);
}

const maskAccount = (a: string) => `XXXX${a.slice(-4)}`;

/**
 * Stage marks (✓ / ✗ / on hold on the physical stages), the partner's nominee and recording a partner's death.
 * Money never moves inside the panel; staff record what happened outside it, with proof.
 */
@Injectable()
export class PrmMarksService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly files: PrmFilesService, private readonly audit: AuditService) {}

  /** Mark the current step Failed or On hold (note + optional proof image), or CLEAR the mark. */
  async mark(actor: StaffContext, dealId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const step = String(body.step ?? '') as MarkStep;
    const mark = String(body.mark ?? '');
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    // Only staff who record one of the physical steps may mark them.
    if (!Object.values(STEP_PERMISSION).some((p) => actor.permissions.includes(p))) throw new ApiError('FORBIDDEN');
    const fields: Record<string, string> = {};
    if (!(MARK_STEPS as readonly string[]).includes(step)) fields.step = 'Unknown step';
    else if (!actor.permissions.includes(STEP_PERMISSION[step])) throw new ApiError('FORBIDDEN');
    if (!['FAILED', 'HOLD', 'CLEAR'].includes(mark)) fields.mark = 'Must be FAILED, HOLD or CLEAR';
    if (mark !== 'CLEAR' && !note) fields.note = 'Write what happened (the partner sees it)';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
      const d = (await c.query(`SELECT status, deal_type FROM prm.deals WHERE id = $1 AND status <> 'DRAFT' FOR UPDATE`, [dealId])).rows[0];
      if (!d) throw new ApiError('NOT_FOUND');
      if (currentStep(d.status, d.deal_type) !== step) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, `${STEP_WORD[step]} is not the current step.`);
      let proofId: string | null = null;
      if (mark === 'CLEAR') {
        await clearMark(c, dealId, step);
      } else {
        if (file) proofId = (await this.files.store(c, { kind: 'RECEIPT', file, dealId, partnerId: null, uploadedBy: { type: 'STAFF', id: actor.staffId } })).id;
        await c.query(
          `INSERT INTO prm.stage_marks (deal_id, step, mark, note, proof_file_id, marked_by) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (deal_id, step) DO UPDATE SET mark = EXCLUDED.mark, note = EXCLUDED.note, proof_file_id = EXCLUDED.proof_file_id,
                                                    marked_by = EXCLUDED.marked_by, marked_at = now()`,
          [dealId, step, mark, note, proofId, actor.staffId],
        );
      }
      const word = mark === 'HOLD' ? 'on hold' : mark === 'FAILED' ? 'not completed' : 'back in progress';
      const notice = `${STEP_WORD[step]} is ${word}${note ? `: ${note}` : '.'}`;
      await addEvent(c, { dealId, event: mark === 'CLEAR' ? 'STEP_RESUMED' : `STEP_${mark}`, comment: notice, attachmentId: proofId, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PRM_STAGE_MARKED', entityType: 'prm_deal', entityId: dealId,
        after: { step, mark, note: note || null, proofFileId: proofId }, metadata: { notice }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { step, mark };
    });
  }

  async marks(dealId: string) {
    const { rows } = await this.pool.query(
      `SELECT m.step, m.mark, m.note, m.proof_file_id, m.marked_at, s.full_name FROM prm.stage_marks m JOIN identity.staff_users s ON s.id = m.marked_by WHERE m.deal_id = $1`, [dealId]);
    return Object.fromEntries(rows.map((r) => [r.step, { mark: r.mark, note: r.note, proofFileId: r.proof_file_id, at: r.marked_at.toISOString(), by: r.full_name }]));
  }

  // ---------- nominee ----------
  async nominee(partnerId: string) {
    const n = (await this.pool.query('SELECT * FROM prm.partner_nominee WHERE growth_partner_id = $1', [partnerId])).rows[0];
    return n ? {
      fullName: n.full_name, relation: n.relation, mobile: n.mobile_e164 ? n.mobile_e164.replace(/^\+91/, '') : null, holderName: n.holder_name,
      accountMasked: n.account_number ? maskAccount(n.account_number) : null, ifsc: n.ifsc, bankName: n.bank_name, consentAt: n.consent_at.toISOString(),
      locked: !!n.death_recorded_at,
    } : null;
  }

  async setNominee(partnerId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const t = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
    const fields: Record<string, string> = {};
    const name = t(body.fullName, 120);
    const relation = t(body.relation, 60);
    if (!name) fields.fullName = "Enter the nominee's name";
    if (!relation) fields.relation = 'Enter the relation (e.g. Spouse, Son)';
    let mobile: string | null = null;
    if (body.mobile) { mobile = normaliseIndianMobile(body.mobile); if (!mobile) fields.mobile = 'Enter a valid 10-digit mobile'; }
    const holder = t(body.holderName, 120);
    const acc = typeof body.accountNumber === 'string' ? body.accountNumber.replace(/\s/g, '') : '';
    const ifsc = typeof body.ifsc === 'string' ? body.ifsc.trim().toUpperCase() : '';
    const anyBank = !!(holder || acc || ifsc);
    if (anyBank) {
      if (!holder) fields.holderName = 'Enter the account holder name';
      if (!/^[0-9]{9,18}$/.test(acc)) fields.accountNumber = 'Enter the account number (9–18 digits)';
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) fields.ifsc = 'Enter a valid IFSC, like SBIN0001234';
    }
    if (body.consent !== true) fields.consent = 'Tick to confirm you are naming this nominee yourself';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    await inTx(this.pool, async (c) => {
      const before = (await c.query('SELECT full_name, relation, death_recorded_at FROM prm.partner_nominee WHERE growth_partner_id = $1 FOR UPDATE', [partnerId])).rows[0];
      if (before?.death_recorded_at) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'The nominee can no longer be changed.');
      await c.query(
        `INSERT INTO prm.partner_nominee (growth_partner_id, full_name, relation, mobile_e164, holder_name, account_number, ifsc, bank_name, consent_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (growth_partner_id) DO UPDATE SET full_name = EXCLUDED.full_name, relation = EXCLUDED.relation, mobile_e164 = EXCLUDED.mobile_e164,
           holder_name = EXCLUDED.holder_name, account_number = EXCLUDED.account_number, ifsc = EXCLUDED.ifsc, bank_name = EXCLUDED.bank_name,
           consent_at = now(), updated_at = now()`,
        [partnerId, name, relation, mobile, anyBank ? holder : null, anyBank ? acc : null, anyBank ? ifsc : null, anyBank ? t(body.bankName, 120) || null : null],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_NOMINEE_CHANGED', entityType: 'growth_partner', entityId: partnerId,
        before: before ? { fullName: before.full_name, relation: before.relation } : null,
        after: { fullName: name, relation, accountLast4: anyBank ? acc.slice(-4) : null, consent: true }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
    });
    return this.nominee(partnerId);
  }

  /** Admin / Sub Admin record a partner's death with the certificate; from then on commission goes to the nominee. */
  async recordDeath(actor: StaffContext, partnerId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    if (!file) throw new ApiError('VALIDATION_FAILED', { fields: { file: 'Add the death certificate' } });
    if (!UUID_RE.test(partnerId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const n = (await c.query('SELECT full_name, death_recorded_at FROM prm.partner_nominee WHERE growth_partner_id = $1 FOR UPDATE', [partnerId])).rows[0];
      if (!n) throw new ApiError('VALIDATION_FAILED', { fields: { nominee: 'This partner has not named a nominee' } }, 'This partner has not named a nominee.');
      if (n.death_recorded_at) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Already recorded.');
      const f = await this.files.store(c, { kind: 'DEATH_CERTIFICATE', file, dealId: null, partnerId, uploadedBy: { type: 'STAFF', id: actor.staffId } });
      await c.query(`UPDATE prm.partner_nominee SET death_recorded_at = now(), death_recorded_by = $2, death_proof_file_id = $3, death_note = $4 WHERE growth_partner_id = $1`,
        [partnerId, actor.staffId, f.id, note || null]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PRM_PARTNER_DEATH_RECORDED', entityType: 'growth_partner', entityId: partnerId,
        after: { nominee: n.full_name, proofFileId: f.id, note: note || null }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { ok: true };
    });
  }

  /** Where commission is paid: the partner's account, or the nominee's once the partner's death is recorded. */
  async payee(db: Pool | PoolClient, partnerId: string): Promise<{ paidTo: 'PARTNER' | 'NOMINEE'; holderName: string; accountNumber: string; ifsc: string; bankName: string | null; nomineeName?: string } | null> {
    const n = (await db.query('SELECT * FROM prm.partner_nominee WHERE growth_partner_id = $1', [partnerId])).rows[0];
    if (n?.death_recorded_at) {
      return n.account_number ? { paidTo: 'NOMINEE', holderName: n.holder_name, accountNumber: n.account_number, ifsc: n.ifsc, bankName: n.bank_name, nomineeName: n.full_name } : null;
    }
    const b = (await db.query('SELECT holder_name, account_number, ifsc, bank_name FROM prm.partner_bank WHERE growth_partner_id = $1', [partnerId])).rows[0];
    return b ? { paidTo: 'PARTNER', holderName: b.holder_name, accountNumber: b.account_number, ifsc: b.ifsc, bankName: b.bank_name } : null;
  }

  /** The nominee card on the staff deal screen (account number in full only with payout permission). */
  async staffNominee(partnerId: string, actor: StaffContext) {
    const n = (await this.pool.query('SELECT * FROM prm.partner_nominee WHERE growth_partner_id = $1', [partnerId])).rows[0];
    if (!n) return null;
    return {
      fullName: n.full_name, relation: n.relation, mobile: n.mobile_e164, holderName: n.holder_name,
      account: n.account_number ? (actor.permissions.includes(PRM_PERMISSION.commissionPayout) ? n.account_number : maskAccount(n.account_number)) : null,
      ifsc: n.ifsc, bankName: n.bank_name, consentAt: n.consent_at.toISOString(),
      deathRecordedAt: n.death_recorded_at?.toISOString() ?? null, deathProofFileId: actor.permissions.includes(PRM_PERMISSION.finalApprove) ? n.death_proof_file_id : null,
      canRecordDeath: actor.permissions.includes(PRM_PERMISSION.finalApprove) && !n.death_recorded_at,
    };
  }
}
