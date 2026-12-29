import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { FileLinkService } from '../files/file-links';
import { UPLOAD_SCANNER, UploadScanner } from '../files/upload-scanner';
import { IrmNotice } from '../notifications/notification.service';
import { checkUpload } from '../partners/uploads';
import { inTx } from '../prm/prm-gpl.service';
import { Upload } from './irm-files.service';
import { IRM_PERMISSION } from './irm-permissions';
import { APPROVAL_LABEL, ApprovalStatus } from './irm-pipeline';
import { Check, assertProjectScope } from './irm-pipeline.service';
import { addDays, dayText, todayIst, ymd } from './irm-status';
import { watermark } from './irm-watermark';

const STATUSES: ApprovalStatus[] = ['NOT_APPLIED', 'APPLIED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'NOT_REQUIRED'];
const LETTER_MAX = 10 * 1024 * 1024;
const day = (v: unknown): string | null => (v ? ymd(v) : null);

/** Late against its expected date: still not decided after the expected date (A04 "Overdue: expected …", FR-APR-04). */
export const approvalLate = (a: { status: string; expected_on: unknown }, today: string): boolean =>
  ['NOT_APPLIED', 'APPLIED', 'UNDER_REVIEW'].includes(a.status) && !!a.expected_on && ymd(a.expected_on) < today;
/** Validity ends within 60 days (FR-APR-04). */
export const approvalExpiring = (a: { status: string; valid_until: unknown }, today: string): boolean =>
  a.status === 'APPROVED' && !!a.valid_until && ymd(a.valid_until) <= addDays(today, 60);

/**
 * IRM Phase 2 — approvals tracker (A04, I04, FR-APR-01..04). Staff with "Post updates" (PMs on their own projects) keep
 * the status, dates, number and letter up to date; marking one Approved unlocks milestones, so it needs "Publish
 * updates" (Admin / Sub Admin: "Admin checks changes before they unlock milestones", PM guide). Investors see name,
 * authority, status and dates, and the letter as a watermarked view once Approved; internal notes never leave SGK.
 */
@Injectable()
export class IrmApprovalsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(UPLOAD_SCANNER) private readonly scanner: UploadScanner,
    private readonly links: FileLinkService,
    private readonly audit: AuditService,
  ) {}

  private record(actor: StaffContext, meta: RequestMeta, action: string, projectId: string, extra: Record<string, unknown>, c?: PoolClient) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_project', entityId: projectId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  private staffRow(a: Record<string, any>, today: string) {
    return {
      id: a.id, projectId: a.project_id, projectName: a.project_name, name: a.name, authority: a.authority, status: a.status as ApprovalStatus,
      statusLabel: APPROVAL_LABEL[a.status as ApprovalStatus], appliedOn: day(a.applied_on), expectedOn: day(a.expected_on), approvedOn: day(a.approved_on),
      number: a.number, validUntil: day(a.valid_until), hasLetter: !!a.file_id, investorVisible: a.investor_visible, investorRemark: a.investor_remark,
      internalNote: a.internal_note, late: approvalLate(a as { status: string; expected_on: unknown }, today), expiring: approvalExpiring(a as { status: string; valid_until: unknown }, today),
      daysToExpiry: a.valid_until ? Math.round((Date.parse(ymd(a.valid_until)) - Date.parse(today)) / 86_400_000) : null,
      milestones: Number(a.milestones ?? 0),
    };
  }

  /** A04: every approval across projects (PMs: their projects), late and expiring ones first. */
  async list(actor: StaffContext, q: Record<string, unknown>) {
    const today = todayIst();
    const args: unknown[] = [];
    const where: string[] = [];
    if (typeof q.projectId === 'string' && UUID_RE.test(q.projectId)) { args.push(q.projectId); where.push(`a.project_id = $${args.length}`); }
    if (actor.role === 'PROJECT_MANAGER') {
      args.push(actor.staffId);
      where.push(`EXISTS (SELECT 1 FROM irm.project_managers pm WHERE pm.project_id = a.project_id AND pm.staff_user_id = $${args.length} AND pm.removed_at IS NULL)`);
    }
    const rows = (await this.pool.query(
      `SELECT a.*, p.name AS project_name, (SELECT count(*) FROM irm.milestone_approvals ma WHERE ma.approval_id = a.id) AS milestones
         FROM irm.approvals a JOIN prm.projects p ON p.id = a.project_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY p.name, a.sort_order, a.name`, args)).rows.map((a) => this.staffRow(a, today));
    const status = typeof q.status === 'string' ? q.status : '';
    const filtered = rows.filter((r) => !status || (status === 'LATE' ? r.late : status === 'EXPIRING' ? r.expiring : r.status === status));
    return {
      today,
      counts: { all: rows.length, late: rows.filter((r) => r.late).length, expiring: rows.filter((r) => r.expiring).length, approved: rows.filter((r) => r.status === 'APPROVED').length },
      approvals: filtered.sort((a, b) => Number(b.late || b.expiring) - Number(a.late || a.expiring)),
    };
  }

  private fields(body: Record<string, unknown>, partial: boolean) {
    const ck = new Check();
    const out: Record<string, unknown> = {};
    if (!partial || body.name !== undefined) out.name = ck.text(body, 'name', 'approval name', 160);
    if (!partial || body.authority !== undefined) out.authority = ck.text(body, 'authority', 'authority', 160, false);
    if (!partial || body.status !== undefined) {
      const s = typeof body.status === 'string' && STATUSES.includes(body.status as ApprovalStatus) ? body.status : partial ? null : 'NOT_APPLIED';
      if (!s) ck.fields.status = 'Choose a status';
      out.status = s;
    }
    for (const [k, col, label] of [['appliedOn', 'applied_on', 'applied date'], ['expectedOn', 'expected_on', 'expected date'], ['approvedOn', 'approved_on', 'approved date'], ['validUntil', 'valid_until', 'validity date']] as const) {
      if (!partial || body[k] !== undefined) out[col] = ck.day(body, k, label);
    }
    if (!partial || body.number !== undefined) out.number = ck.text(body, 'number', 'approval number', 80, false);
    if (!partial || body.investorVisible !== undefined) out.investor_visible = body.investorVisible !== false;
    if (!partial || body.investorRemark !== undefined) out.investor_remark = ck.text(body, 'investorRemark', 'line for investors', 200, false);
    if (!partial || body.internalNote !== undefined) out.internal_note = ck.text(body, 'internalNote', 'internal note', 1000, false);
    ck.done();
    return out;
  }

  private async afterChange(c: PoolClient, actor: StaffContext, before: Record<string, any> | null, after: Record<string, any>) {
    if (after.status === 'APPROVED' && !after.approved_on) throw new ApiError('VALIDATION_FAILED', { fields: { approvedOn: 'Enter the date it was approved' } });
    const approving = after.status === 'APPROVED' && before?.status !== 'APPROVED';
    // Approved (or Not required) unlocks milestones: only staff who may publish updates (Admin / Sub Admin) set it.
    const unlocking = (after.status === 'APPROVED' || after.status === 'NOT_REQUIRED') && before?.status !== after.status;
    if (unlocking && !actor.permissions.includes(IRM_PERMISSION.updatePublish)) {
      throw new ApiError('VALIDATION_FAILED', { fields: { status: 'Admin or a Sub Admin marks an approval Approved or Not required, because it unlocks site work.' } });
    }
    return approving;
  }

  async create(actor: StaffContext, projectId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const out = this.fields(body, false);
    return inTx(this.pool, async (c) => {
      await assertProjectScope(c, actor, projectId);
      const p = (await c.query('SELECT p.name FROM irm.project_settings s JOIN prm.projects p ON p.id = s.project_id WHERE s.project_id = $1', [projectId])).rows[0];
      if (!p) throw new ApiError('NOT_FOUND');
      const approving = await this.afterChange(c, actor, null, out);
      if ((await c.query('SELECT 1 FROM irm.approvals WHERE project_id = $1 AND lower(name) = lower($2)', [projectId, out.name])).rowCount) {
        throw new ApiError('VALIDATION_FAILED', { fields: { name: 'This project already has an approval with this name' } });
      }
      const next = Number((await c.query('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM irm.approvals WHERE project_id = $1', [projectId])).rows[0].n);
      const cols = Object.keys(out);
      const id = (await c.query(
        `INSERT INTO irm.approvals (project_id, sort_order, created_by, ${cols.join(', ')}) VALUES ($1, $2, $3, ${cols.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING id`,
        [projectId, next, actor.staffId, ...cols.map((k) => out[k])])).rows[0].id;
      await this.record(actor, meta, 'IRM_APPROVAL_ADDED', projectId, { after: { approvalId: id, ...out }, metadata: approving && out.investor_visible ? { irmNotice: this.grantedNotice(projectId, p.name, out) } : {} }, c);
      return { id };
    });
  }

  private grantedNotice(projectId: string, projectName: string, a: Record<string, any>): IrmNotice {
    return { headline: 'Approval granted', message: `${a.name} approved for ${projectName}${a.authority ? ` (${a.authority})` : ''}.`, projectId, investorTab: 'approvals', partners: true };
  }

  async update(actor: StaffContext, approvalId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(approvalId)) throw new ApiError('NOT_FOUND');
    const out = this.fields(body, true);
    return inTx(this.pool, async (c) => {
      const before = (await c.query('SELECT a.*, p.name AS project_name FROM irm.approvals a JOIN prm.projects p ON p.id = a.project_id WHERE a.id = $1 FOR UPDATE OF a', [approvalId])).rows[0];
      if (!before) throw new ApiError('NOT_FOUND');
      await assertProjectScope(c, actor, before.project_id);
      const merged = { ...before, ...out };
      const approving = await this.afterChange(c, actor, before, merged);
      if (out.name && String(out.name).toLowerCase() !== String(before.name).toLowerCase()
        && (await c.query('SELECT 1 FROM irm.approvals WHERE project_id = $1 AND lower(name) = lower($2) AND id <> $3', [before.project_id, out.name, approvalId])).rowCount) {
        throw new ApiError('VALIDATION_FAILED', { fields: { name: 'This project already has an approval with this name' } });
      }
      const cols = Object.keys(out);
      if (cols.length) await c.query(`UPDATE irm.approvals SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [approvalId, ...cols.map((k) => out[k])]);
      const was = Object.fromEntries(cols.map((k) => [k, before[k] instanceof Date ? ymd(before[k]) : before[k]]));
      await this.record(actor, meta, 'IRM_APPROVAL_CHANGED', before.project_id, {
        before: { approvalId, ...was }, after: { approvalId, ...out },
        metadata: approving && merged.investor_visible ? { irmNotice: this.grantedNotice(before.project_id, before.project_name, merged) } : {},
      }, c);
      return { ok: true };
    });
  }

  async remove(actor: StaffContext, approvalId: string, meta: RequestMeta) {
    if (!UUID_RE.test(approvalId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const a = (await c.query('SELECT * FROM irm.approvals WHERE id = $1 FOR UPDATE', [approvalId])).rows[0];
      if (!a) throw new ApiError('NOT_FOUND');
      if (a.status === 'APPROVED') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'An approved approval stays on record. Hide it from investors instead.');
      await c.query('DELETE FROM irm.approvals WHERE id = $1', [approvalId]);
      await this.record(actor, meta, 'IRM_APPROVAL_REMOVED', a.project_id, { before: { approvalId, name: a.name, status: a.status } }, c);
      return { ok: true };
    });
  }

  /** The approval letter (PDF, JPEG or PNG; scanned, encrypted, kept under irm/<project>/). */
  async uploadLetter(actor: StaffContext, approvalId: string, file: Upload | undefined, meta: RequestMeta) {
    if (!UUID_RE.test(approvalId)) throw new ApiError('NOT_FOUND');
    if (!file) throw new ApiError('VALIDATION_FAILED', { fields: { file: 'Choose the letter (PDF or photo)' } });
    const checked = await checkUpload(file, ['PDF', 'JPEG', 'PNG'], LETTER_MAX, this.scanner, 'PROFILE').catch((e) => {
      if (e instanceof ApiError && (e.code === 'FILE_INVALID' || e.code === 'FILE_TOO_LARGE')) throw new ApiError('VALIDATION_FAILED', { fields: { file: 'Use a PDF, JPEG or PNG up to 10 MB' } });
      throw e;
    });
    // Investors only ever get a stamped copy, so a file that cannot be stamped is refused now, not at viewing time.
    await watermark(checked.content, checked.mimeType, 'SGK check').catch(() => {
      throw new ApiError('VALIDATION_FAILED', { fields: { file: 'This file could not be opened. Save it again as PDF or JPEG and upload it.' } });
    });
    return inTx(this.pool, async (c) => {
      const a = (await c.query('SELECT id, project_id, name, file_id FROM irm.approvals WHERE id = $1 FOR UPDATE', [approvalId])).rows[0];
      if (!a) throw new ApiError('NOT_FOUND');
      await assertProjectScope(c, actor, a.project_id);
      const id = randomUUID();
      const key = `irm/${a.project_id}/${id}`;
      await this.storage.put(key, checked.content);
      await c.query(
        `INSERT INTO irm.files (id, project_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
         VALUES ($1, $2, 'APPROVAL_LETTER', $3, $4, $5, $6, $7, 'STAFF', $8)`,
        [id, a.project_id, key, checked.mimeType, checked.originalFilename, checked.sizeBytes, checked.sha256, actor.staffId]);
      await c.query('UPDATE irm.approvals SET file_id = $2, updated_at = now() WHERE id = $1', [approvalId, id]);
      await this.record(actor, meta, 'IRM_APPROVAL_LETTER_ADDED', a.project_id, { before: { approvalId, fileId: a.file_id }, after: { approvalId, fileId: id, name: checked.originalFilename } }, c);
      return { fileId: id };
    });
  }

  /** Staff: a 5-minute link to the original letter. */
  async letterLink(actor: StaffContext, approvalId: string) {
    if (!UUID_RE.test(approvalId)) throw new ApiError('NOT_FOUND');
    const f = (await this.pool.query(
      `SELECT a.project_id, f.storage_key, f.mime_type FROM irm.approvals a JOIN irm.files f ON f.id = a.file_id WHERE a.id = $1`, [approvalId])).rows[0];
    if (!f) throw new ApiError('NOT_FOUND');
    await assertProjectScope(this.pool, actor, f.project_id);
    return { ...this.links.create(f.storage_key, f.mime_type), mimeType: f.mime_type };
  }

  // ---------------------------------------------------------------- investor (I04)
  /** The investor-visible approvals of a project the investor holds (404 otherwise). */
  async forInvestor(investorId: string, dealId: string) {
    const projectId = await this.investorProject(investorId, dealId);
    const today = todayIst();
    const rows = (await this.pool.query(
      `SELECT id, name, authority, status, applied_on, expected_on, approved_on, number, valid_until, file_id, investor_remark
         FROM irm.approvals WHERE project_id = $1 AND investor_visible ORDER BY sort_order, name`, [projectId])).rows;
    const list = rows.map((a) => ({
      id: a.id, name: a.name, authority: a.authority, status: a.status as ApprovalStatus,
      // An investor sees "Under review" for a late or rejected one that is being worked on (logic design "Approvals tracker").
      statusLabel: APPROVAL_LABEL[a.status as ApprovalStatus],
      appliedOn: day(a.applied_on), expectedOn: day(a.expected_on), approvedOn: day(a.approved_on), number: a.number, validUntil: day(a.valid_until),
      remark: a.investor_remark, canViewLetter: a.status === 'APPROVED' && !!a.file_id,
    }));
    return { today, inPlace: list.filter((a) => a.status === 'APPROVED' || a.status === 'NOT_REQUIRED').length, total: list.length, approvals: list };
  }

  private async investorProject(investorId: string, dealId: string): Promise<string> {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(
      `SELECT g.project_id FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE h.investor_id = $1 AND h.deal_id = $2 LIMIT 1`, [investorId, dealId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    return r.project_id;
  }

  /** The letter as a watermarked view-only copy, only once Approved and only for a project the investor holds. */
  async investorLetter(investorId: string, approvalId: string): Promise<{ body: Buffer; mimeType: string; name: string }> {
    if (!UUID_RE.test(approvalId)) throw new ApiError('NOT_FOUND');
    const a = (await this.pool.query(
      `SELECT a.name, a.status, a.investor_visible, f.storage_key, f.mime_type, i.full_name
         FROM irm.approvals a JOIN irm.files f ON f.id = a.file_id
         JOIN irm.investors i ON i.id = $2
        WHERE a.id = $1 AND EXISTS (SELECT 1 FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE h.investor_id = $2 AND g.project_id = a.project_id)`,
      [approvalId, investorId])).rows[0];
    if (!a || a.status !== 'APPROVED' || !a.investor_visible) throw new ApiError('NOT_FOUND');
    const original = await this.storage.get(a.storage_key);
    const out = await watermark(original, a.mime_type, `SGK · view only · ${a.full_name} · ${dayText(todayIst())}`);
    return { ...out, name: `${a.name}.${out.mimeType === 'application/pdf' ? 'pdf' : 'jpg'}` };
  }
}
