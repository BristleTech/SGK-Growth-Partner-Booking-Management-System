import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { InvestorAuthService } from '../auth/investor-auth.service';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { inTx } from '../prm/prm-gpl.service';
import { IrmFilesService, Upload } from './irm-files.service';
import { irmSettings, loadBooks } from './irm-book';
import { RETURN_LABEL, addDays, todayIst, ymd } from './irm-status';

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * The investor's bank account for returns (PRD FR-BANK, screens I10 and A08). The investor adds or changes it after a
 * fresh code to their email; the account number is stored encrypted and shown as the last 4 digits, except to staff who
 * verify accounts (opening the full number is logged). A change goes back to "Pending" until staff verify it.
 */
@Injectable()
export class IrmBankService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly files: IrmFilesService,
    private readonly investorAuth: InvestorAuthService,
  ) {}

  private view(b: Record<string, any> | undefined) {
    if (!b) return null;
    return {
      holderName: b.holder_name, accountMasked: `XXXX${b.account_last4}`, accountLast4: b.account_last4, ifsc: b.ifsc, bankName: b.bank_name,
      status: b.status as 'PENDING' | 'VERIFIED' | 'REJECTED', rejectReason: b.reject_reason, submittedAt: iso(b.submitted_at), verifiedAt: iso(b.verified_at),
      proofFileId: b.proof_file_id,
    };
  }

  async mine(investorId: string) {
    return this.view((await this.pool.query('SELECT * FROM irm.investor_bank WHERE investor_id = $1', [investorId])).rows[0]);
  }

  /** The investor adds or changes the account (I10): code from their email, account twice, IFSC, proof. */
  async submit(investorId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const fields: Record<string, string> = {};
    const holder = text(body.holderName, 120);
    if (!holder) fields.holderName = 'Enter the name on the account';
    const account = typeof body.accountNumber === 'string' ? body.accountNumber.replace(/\s/g, '') : '';
    if (!/^[0-9]{9,18}$/.test(account)) fields.accountNumber = 'Enter the account number (9 to 18 digits)';
    else if (String(body.confirmAccountNumber ?? '').replace(/\s/g, '') !== account) fields.confirmAccountNumber = 'The two account numbers do not match';
    const ifsc = typeof body.ifsc === 'string' ? body.ifsc.trim().toUpperCase() : '';
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) fields.ifsc = 'Enter a valid IFSC (like SBIN0001234)';
    if (!file) fields.proof = 'Add a cancelled cheque or the first page of your passbook';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    // The code is checked first: a wrong code changes nothing.
    await this.investorAuth.checkStepUp(investorId, body.challengeId, body.code, meta);
    return inTx(this.pool, async (c) => {
      const inv = (await c.query(`SELECT id FROM irm.investors WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE`, [investorId])).rows[0];
      if (!inv) throw new ApiError('NOT_FOUND');
      const f = await this.files.store(c, { kind: 'BANK_PROOF', file: file!, investorId, uploadedBy: { type: 'INVESTOR', id: investorId } });
      const before = (await c.query('SELECT status, account_last4, ifsc FROM irm.investor_bank WHERE investor_id = $1', [investorId])).rows[0];
      const enc = encryptSecret(account, this.config.fileEncryptionKey);
      await c.query(
        `INSERT INTO irm.investor_bank (investor_id, holder_name, account_number_enc, account_last4, ifsc, bank_name, proof_file_id, status, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', now())
         ON CONFLICT (investor_id) DO UPDATE SET holder_name = EXCLUDED.holder_name, account_number_enc = EXCLUDED.account_number_enc, account_last4 = EXCLUDED.account_last4,
           ifsc = EXCLUDED.ifsc, bank_name = EXCLUDED.bank_name, proof_file_id = EXCLUDED.proof_file_id, status = 'PENDING', reject_reason = NULL,
           submitted_at = now(), verified_by = NULL, verified_at = NULL`,
        [investorId, holder, enc, account.slice(-4), ifsc, text(body.bankName, 120) || null, f.id]);
      await this.history(c, investorId, { holderName: holder, accountLast4: account.slice(-4), ifsc, status: 'PENDING', proofFileId: f.id }, 'INVESTOR', investorId);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'INVESTOR', actorId: investorId, action: before ? 'IRM_BANK_CHANGED' : 'IRM_BANK_ADDED', entityType: 'irm_investor', entityId: investorId,
        before: before ? { accountLast4: before.account_last4, ifsc: before.ifsc, status: before.status } : null, after: { accountLast4: account.slice(-4), ifsc, status: 'PENDING' },
        metadata: { investorNotice: { headline: 'Bank details received', message: `We received your bank account ending ${account.slice(-4)}. SGK will verify it before your next payout.` } },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { status: 'PENDING' };
    });
  }

  private history(c: PoolClient, investorId: string, snapshot: Record<string, unknown>, type: 'INVESTOR' | 'STAFF', id: string) {
    return c.query('INSERT INTO irm.investor_bank_history (investor_id, snapshot, changed_by_type, changed_by_id) VALUES ($1, $2, $3, $4)', [investorId, JSON.stringify(snapshot), type, id]);
  }

  /** A08: accounts waiting for a check (default) or all. */
  async queue(q: Record<string, unknown>) {
    const status = typeof q.status === 'string' && ['PENDING', 'VERIFIED', 'REJECTED'].includes(q.status) ? q.status : 'PENDING';
    const { rows } = await this.pool.query(
      `SELECT b.*, i.full_name, i.mobile_e164,
              (SELECT min(r.due_date) FROM irm.holdings h JOIN prm.investment_returns r ON r.deal_id = h.deal_id WHERE h.investor_id = i.id AND r.due_date >= current_date) AS next_due
         FROM irm.investor_bank b JOIN irm.investors i ON i.id = b.investor_id WHERE b.status = $1 ORDER BY b.submitted_at`, [status]);
    const ids = rows.map((r) => r.investor_id as string);
    // "(changed)": the investor replaced an earlier account (more than one account submitted in the history).
    const changed = new Set(ids.length ? (await this.pool.query(
      `SELECT investor_id FROM irm.investor_bank_history WHERE investor_id = ANY($1::uuid[]) AND changed_by_type = 'INVESTOR'
        GROUP BY investor_id HAVING count(*) > 1`, [ids])).rows.map((r) => r.investor_id as string) : []);
    // The state of each investor's next unsettled return, e.g. "Overdue (on hold)" when it waits for this check.
    const today = todayIst();
    const settings = await irmSettings(this.pool);
    const holdingIds = ids.length ? (await this.pool.query('SELECT id FROM irm.holdings WHERE investor_id = ANY($1::uuid[])', [ids])).rows.map((h) => h.id as string) : [];
    const books = holdingIds.length ? await loadBooks(this.pool, { holdingIds }, today, settings) : [];
    const nextOf = (investorId: string) => {
      const open = books.filter((b) => b.investorId === investorId).flatMap((b) => b.returns.filter((r) => r.status !== 'SETTLED' && r.part > 0))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
      if (!open) return null;
      const late = today > addDays(open.dueDate, settings.graceDays);
      const label = open.status === 'ON_HOLD' ? (late ? 'Overdue (on hold)' : today >= open.dueDate ? 'Due (on hold)' : 'On hold') : RETURN_LABEL[open.status];
      return { dueDate: open.dueDate, status: open.status, label };
    };
    return {
      status,
      items: rows.map((r) => ({
        investorId: r.investor_id, investorName: r.full_name, ...this.view(r), nextReturnDue: r.next_due ? ymd(r.next_due) : null,
        changed: changed.has(r.investor_id), nextReturn: nextOf(r.investor_id),
      })),
    };
  }

  /** The full account number for checking against the proof (irm.bank.verify). Every view is logged. */
  async reveal(actor: StaffContext, investorId: string, meta: RequestMeta) {
    if (!UUID_RE.test(investorId)) throw new ApiError('NOT_FOUND');
    const b = (await this.pool.query('SELECT account_number_enc, proof_file_id FROM irm.investor_bank WHERE investor_id = $1', [investorId])).rows[0];
    if (!b) throw new ApiError('NOT_FOUND');
    await this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'IRM_BANK_ACCOUNT_VIEWED', entityType: 'irm_investor', entityId: investorId,
      ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
    return { accountNumber: decryptSecret(b.account_number_enc, this.config.fileEncryptionKey), proof: await this.files.link(b.proof_file_id, null) };
  }

  /** Verify or reject (with a reason the investor sees) — irm.bank.verify. */
  async decide(actor: StaffContext, investorId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(investorId)) throw new ApiError('NOT_FOUND');
    const decision = body.decision === 'VERIFY' ? 'VERIFIED' : body.decision === 'REJECT' ? 'REJECTED' : null;
    const reason = text(body.reason, 300);
    if (!decision) throw new ApiError('VALIDATION_FAILED', { fields: { decision: 'Choose Verify or Reject' } });
    if (decision === 'REJECTED' && !reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write what is wrong (the investor sees it)' } });
    return inTx(this.pool, async (c) => {
      const b = (await c.query('SELECT * FROM irm.investor_bank WHERE investor_id = $1 FOR UPDATE', [investorId])).rows[0];
      if (!b) throw new ApiError('NOT_FOUND');
      if (b.status !== 'PENDING') throw new ApiError('INVALID_STATE_TRANSITION', { status: b.status }, 'This account is not waiting for a check.');
      await c.query(`UPDATE irm.investor_bank SET status = $2, reject_reason = $3, verified_by = $4, verified_at = now() WHERE investor_id = $1`,
        [investorId, decision, decision === 'REJECTED' ? reason : null, actor.staffId]);
      await this.history(c, investorId, { holderName: b.holder_name, accountLast4: b.account_last4, ifsc: b.ifsc, status: decision, ...(reason ? { reason } : {}) }, 'STAFF', actor.staffId);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: decision === 'VERIFIED' ? 'IRM_BANK_VERIFIED' : 'IRM_BANK_REJECTED',
        entityType: 'irm_investor', entityId: investorId, before: { status: 'PENDING' }, after: { status: decision, accountLast4: b.account_last4, reason: reason || null },
        metadata: { investorNotice: decision === 'VERIFIED'
          ? { headline: 'Bank account verified', message: `Your bank account ending ${b.account_last4} is verified. Payouts will go to this account.` }
          : { headline: 'Bank details need a fix', message: `We could not verify your bank account ending ${b.account_last4}: ${reason}. Please update it in Profile.` } },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { status: decision };
    });
  }
}
