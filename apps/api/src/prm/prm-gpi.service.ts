import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { DealStatus } from './deal-status';
import { LEGAL_ITEMS } from './gpl-fields';
import { MODES, parsePayment, slabRate } from './prm-closing.service';
import { GPI_EARNING, PrmMoneyService, staffActor } from './prm-money.service';
import { PrmFileKind, PrmFilesService, canOpen } from './prm-files.service';
import { cleanEmail, clearStaleAcceptance } from './prm-consent.service';
import { Upload, addEvent, inTx } from './prm-gpl.service';
import { PRM_PERMISSION } from './prm-permissions';
import { PrmSettingsService } from './prm-settings.service';
import { LIVE_STAGE_PAYMENT, movedStageDates, stageReceivedByDeal } from '../irm/irm-book';
import { createInvestorAccounts } from '../irm/irm-accounts';
import { dayText, splitByShare } from '../irm/irm-status';

/** Investments that count against a project's value (over-investment is blocked). */
const COUNTED = `d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN')`;
/** Until the go-ahead, SGK may still adjust an investment's stage dates and returns. */
/** The first two payment phases start the project, so every investment commits to them (24 Dec 2026). */
const ALWAYS_COMMITTED = [1, 2];
const SCHEDULE_OPEN: DealStatus[] = ['SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'AWAITING_FINAL_APPROVAL'];
const CO_KINDS: Record<string, string> = { PHOTO: 'CO_INVESTOR_PHOTO', AADHAAR: 'CO_INVESTOR_AADHAAR', PAN: 'CO_INVESTOR_PAN' };
/** The nominee's KYC, kept on the investor's row (one nominee per investor, 18 Dec 2026). */
const NOMINEE_KINDS: Record<string, string> = { PHOTO: 'NOMINEE_PHOTO', AADHAAR: 'NOMINEE_AADHAAR', PAN: 'NOMINEE_PAN' };

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? null : String(v).slice(0, 10));
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const txt = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

interface StageIn { stageNo: number; percent: number; dueDate: string; endDate: string }
type RowType = 'RETURN' | 'PRINCIPAL' | 'REFUND';
interface ReturnIn { yearNo: number; dueDate: string; kind: 'PERCENT' | 'AMOUNT'; value: number; note: string | null; rowType: RowType }

/** A project starts with 4 payment phases; Admin can add more, up to this many (19 Dec 2026). */
export const MAX_STAGES = 20;

/** Validates the payment phases (% typed by Admin, total 100, end date on or after due date) and the return rows. */
export function parseSchedule(body: Record<string, unknown>, opts: { percentsFixed?: boolean } = {}): { stages: StageIn[]; returns: ReturnIn[]; fields: Record<string, string> } {
  const fields: Record<string, string> = {};
  const rawStages = Array.isArray(body.stages) ? body.stages : [];
  const stages: StageIn[] = [];
  if (!rawStages.length || rawStages.length > MAX_STAGES) fields.stages = `Give 1 to ${MAX_STAGES} payment phases`;
  rawStages.slice(0, MAX_STAGES).forEach((s: any, i: number) => {
    const percent = Number(s?.percent);
    if (!opts.percentsFixed && (!Number.isFinite(percent) || percent <= 0 || percent > 100)) fields[`stages.${i + 1}.percent`] = 'Enter a % above 0';
    if (!isDay(s?.dueDate)) fields[`stages.${i + 1}.dueDate`] = 'Choose the due date';
    if (!isDay(s?.endDate)) fields[`stages.${i + 1}.endDate`] = 'Choose the end date';
    else if (isDay(s?.dueDate) && s.endDate < s.dueDate) fields[`stages.${i + 1}.endDate`] = 'The end date must be on or after the due date';
    stages.push({ stageNo: i + 1, percent: round2(percent), dueDate: s?.dueDate, endDate: s?.endDate });
  });
  if (!opts.percentsFixed && stages.length && Math.abs(stages.reduce((a, s) => a + (s.percent || 0), 0) - 100) > 0.001) fields.stages = 'The payment phases must total 100%';
  for (let i = 1; i < stages.length; i++) if (stages[i].dueDate && stages[i - 1].dueDate && stages[i].dueDate < stages[i - 1].dueDate) fields[`stages.${i + 1}.dueDate`] = 'Stages must be in date order';
  const rawReturns = Array.isArray(body.returns) ? body.returns : [];
  const returns: ReturnIn[] = [];
  if (!rawReturns.length) fields.returns = 'Add at least one return row';
  if (rawReturns.length > 60) fields.returns = 'Up to 60 return rows';
  rawReturns.slice(0, 60).forEach((r: any, i: number) => {
    const yearNo = Number(r?.yearNo);
    const value = Number(r?.value);
    const kind = r?.kind === 'AMOUNT' ? 'AMOUNT' : r?.kind === 'PERCENT' ? 'PERCENT' : null;
    if (!Number.isInteger(yearNo) || yearNo < 1 || yearNo > 20) fields[`returns.${i}.yearNo`] = 'Year 1 to 20';
    if (!isDay(r?.dueDate)) fields[`returns.${i}.dueDate`] = 'Choose the date';
    if (!kind) fields[`returns.${i}.kind`] = 'Choose % or ₹';
    if (!Number.isFinite(value) || value <= 0 || (kind === 'PERCENT' && value > 1000) || value > 999_999_999_999) fields[`returns.${i}.value`] = 'Enter a value above 0';
    // IRM: a row is a yearly return, the principal given back at the end, or a refund (default: return).
    const rowType: RowType = r?.rowType === 'PRINCIPAL' || r?.rowType === 'REFUND' ? r.rowType : 'RETURN';
    returns.push({ yearNo, dueDate: r?.dueDate, kind: kind ?? 'PERCENT', value: round2(value), note: txt(r?.note, 300) || null, rowType });
  });
  return { stages, returns, fields };
}

/**
 * GP PRM Phase 4 — investments (PRM screen designs: staff "Investment projects", "GPI internal review"; partner GPI
 * form "Project · Amount · Co-investors · Review" and Payments). Nothing is fixed in code: SGK types each project's
 * tenure, stage % and dates, and return rows; they are copied to each investment and fixed once it is approved.
 */

/** Returns SGK set for a project, one line: "Y2 30% · Y3 ₹5,00,000" (prefix 'Y') or "Year 2 30% · …". Use inside a SELECT on prm.projects p. */
const roiSql = (prefix: string) => `(SELECT string_agg('${prefix}' || r.year_no || ' ' || CASE WHEN r.kind = 'PERCENT' THEN trim(to_char(r.value, 'FM999990.##')) || '%'
                                  ELSE '₹' || trim(to_char(r.value, 'FM99,99,99,99,990')) END, ' · ' ORDER BY r.due_date, r.year_no)
                 FROM prm.project_returns r WHERE r.project_id = p.id)`;
@Injectable()
export class PrmGpiService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly files: PrmFilesService,
    private readonly settings: PrmSettingsService,
    private readonly audit: AuditService,
    private readonly money: PrmMoneyService,
  ) {}

  private staffAudit(c: PoolClient | null, actor: StaffContext, meta: RequestMeta, action: string, entityType: string, entityId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType, entityId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c ?? undefined);
  }

  // =====================================================================================================================
  // Projects (staff)
  // =====================================================================================================================
  private async invested(db: Pool | PoolClient, projectId: string, exceptDeal?: string): Promise<number> {
    const r = await db.query(
      `SELECT coalesce(sum(g.amount), 0) AS s FROM prm.gpi_details g JOIN prm.deals d ON d.id = g.deal_id WHERE g.project_id = $1 AND ${COUNTED} AND d.id <> coalesce($2::uuid, '00000000-0000-0000-0000-000000000000')`,
      [projectId, exceptDeal ?? null],
    );
    return Number(r.rows[0].s);
  }

  private parseProject(body: Record<string, unknown>, partial: boolean) {
    const f: Record<string, string> = {};
    const v: Record<string, unknown> = {};
    const has = (k: string) => !partial || Object.prototype.hasOwnProperty.call(body, k);
    if (has('name')) { v.name = txt(body.name, 160); if (!v.name) f.name = 'Enter the project name'; }
    if (has('location')) { v.location = txt(body.location, 300); if (!v.location) f.location = 'Enter the location'; }
    if (has('projectValue')) { v.projectValue = Number(body.projectValue); if (!(Number(v.projectValue) > 0) || Number(v.projectValue) > 999_999_999_999) f.projectValue = 'Enter the project value (the most that can be invested)'; }
    if (has('govtValue') && body.govtValue !== undefined) { v.govtValue = body.govtValue === null || body.govtValue === '' ? null : Number(body.govtValue); if (v.govtValue !== null && !(Number(v.govtValue) > 0)) f.govtValue = 'Enter an amount above 0'; }
    if (has('tenureMonths')) { v.tenureMonths = Number(body.tenureMonths); if (!Number.isInteger(v.tenureMonths) || Number(v.tenureMonths) < 1 || Number(v.tenureMonths) > 240) f.tenureMonths = 'Tenure in months, 1 to 240'; }
    if (has('paymentTerms')) { v.paymentTerms = typeof body.paymentTerms === 'string' ? body.paymentTerms.trim().slice(0, 8000) : ''; if (!v.paymentTerms) f.paymentTerms = 'Write the payment clause and terms'; }
    if (body.sizeText !== undefined) v.sizeText = txt(body.sizeText, 80) || null;
    if (body.description !== undefined) v.description = typeof body.description === 'string' ? body.description.trim().slice(0, 4000) || null : null;
    if (body.latitude !== undefined || body.longitude !== undefined) {
      const lat = body.latitude === null || body.latitude === '' ? null : Number(body.latitude);
      const lng = body.longitude === null || body.longitude === '' ? null : Number(body.longitude);
      if ((lat === null) !== (lng === null) || (lat !== null && (Math.abs(lat) > 90 || Math.abs(lng!) > 180 || Number.isNaN(lat) || Number.isNaN(lng)))) f.latitude = 'The map location is not valid';
      Object.assign(v, { latitude: lat, longitude: lng });
    }
    return { v, f };
  }
  private static readonly PCOL: Record<string, string> = {
    name: 'name', location: 'location', projectValue: 'project_value', govtValue: 'govt_value', tenureMonths: 'tenure_months', paymentTerms: 'payment_terms',
    sizeText: 'size_text', description: 'description', latitude: 'latitude', longitude: 'longitude',
  };

  /** GPL deals that can become an investment project: legal checklist 4/4 AND the Advance paid (Advance done or later), not used yet. */
  async eligibleSources() {
    const { rows } = await this.pool.query(
      `SELECT d.id, d.deal_code, d.title, g.address, g.asking_price, g.accepted_price, g.govt_value, g.size_value, g.size_unit, g.latitude, g.longitude
         FROM prm.deals d JOIN prm.gpl_details g ON g.deal_id = d.id
        WHERE d.deal_type = 'GPL' AND d.status IN ('ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID')
          AND (SELECT count(*) FROM prm.legal_checks l WHERE l.deal_id = d.id AND l.verified) = 4
          AND NOT EXISTS (SELECT 1 FROM prm.projects p WHERE p.source_deal_id = d.id)
        ORDER BY d.deal_code`,
    );
    return rows.map((r) => ({
      dealId: r.id, dealCode: r.deal_code, title: r.title, location: r.address, value: num(r.accepted_price) ?? num(r.asking_price), askingPrice: num(r.asking_price), acceptedPrice: num(r.accepted_price), govtValue: num(r.govt_value),
      sizeText: r.size_value ? `${Number(r.size_value)} ${String(r.size_unit).toLowerCase().replace('_', ' ')}` : null, latitude: num(r.latitude), longitude: num(r.longitude),
    }));
  }

  async listProjects() {
    const { rows } = await this.pool.query(
      `SELECT p.*, sd.deal_code AS source_code,
              (SELECT coalesce(sum(g.amount), 0) FROM prm.gpi_details g JOIN prm.deals d ON d.id = g.deal_id WHERE g.project_id = p.id AND ${COUNTED}) AS invested,
              (SELECT count(*) FROM prm.gpi_details g JOIN prm.deals d ON d.id = g.deal_id WHERE g.project_id = p.id AND ${COUNTED}) AS investments,
              (SELECT count(*) FROM prm.project_returns r WHERE r.project_id = p.id) AS return_rows,
              ${roiSql('Y')} AS roi
         FROM prm.projects p LEFT JOIN prm.deals sd ON sd.id = p.source_deal_id ORDER BY p.created_at DESC`,
    );
    return {
      items: rows.map((r) => ({
        id: r.id, name: r.name, location: r.location, status: r.status, projectValue: num(r.project_value), invested: num(r.invested),
        percentInvested: r.project_value > 0 ? Math.min(100, Math.round((Number(r.invested) / Number(r.project_value)) * 1000) / 10) : 0,
        full: Number(r.invested) >= Number(r.project_value), investments: Number(r.investments), tenureMonths: r.tenure_months, returnRows: Number(r.return_rows), roi: r.roi ?? null,
        sourceDealCode: r.source_code, publishedAt: r.published_at?.toISOString() ?? null,
      })),
      sources: await this.eligibleSources(),
    };
  }

  private async projectRow(db: Pool | PoolClient, id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const p = (await db.query('SELECT p.*, sd.deal_code AS source_code FROM prm.projects p LEFT JOIN prm.deals sd ON sd.id = p.source_deal_id WHERE p.id = $1', [id])).rows[0];
    if (!p) throw new ApiError('NOT_FOUND');
    return p;
  }

  private async schedule(db: Pool | PoolClient, projectId: string) {
    const [st, rt] = await Promise.all([
      db.query('SELECT stage_no, percent, due_date, end_date FROM prm.project_stages WHERE project_id = $1 ORDER BY stage_no', [projectId]),
      db.query('SELECT id, year_no, due_date, kind, value, note, row_type FROM prm.project_returns WHERE project_id = $1 ORDER BY due_date, year_no', [projectId]),
    ]);
    return {
      stages: st.rows.map((s) => ({ stageNo: s.stage_no, percent: num(s.percent), dueDate: day(s.due_date), endDate: day(s.end_date) })),
      returns: rt.rows.map((r) => ({ id: r.id, yearNo: r.year_no, dueDate: day(r.due_date), kind: r.kind, value: num(r.value), note: r.note, rowType: r.row_type as RowType })),
    };
  }

  /** The verified legal checklist an investor may read: from the source land deal (never the owner's KYC or phone). */
  private async legalFor(db: Pool | PoolClient, p: Record<string, any>) {
    if (!p.source_deal_id) return null;
    const rows = (await db.query('SELECT item, verified, checked_at FROM prm.legal_checks WHERE deal_id = $1', [p.source_deal_id])).rows;
    return LEGAL_ITEMS.map((item) => {
      const r = rows.find((x) => x.item === item);
      return { item, verified: !!r?.verified, checkedAt: r?.checked_at?.toISOString() ?? null };
    });
  }

  /**
   * The project's documents: those SGK added, and (for a project made from a land deal) that deal's land documents, shown
   * automatically (18 Dec 2026). Never the landowner's KYC, site photos or selfies.
   */
  private async projectFiles(db: Pool | PoolClient, projectId: string) {
    return (await db.query(
      `SELECT f.id, f.kind, f.original_filename, f.size_bytes, f.mime_type, f.created_at, f.project_id IS NULL AS from_land
         FROM prm.files f
        WHERE f.removed_at IS NULL
          AND (f.project_id = $1
               OR (f.kind = 'LAND_DOCUMENT' AND f.deal_id = (SELECT source_deal_id FROM prm.projects WHERE id = $1)))
        ORDER BY f.project_id IS NULL DESC, f.created_at`, [projectId],
    )).rows.map((f) => ({
      id: f.id, kind: f.kind, name: f.original_filename, sizeBytes: f.size_bytes, mimeType: f.mime_type, uploadedAt: f.created_at.toISOString(), canOpen: true,
      fromLandDeal: f.from_land === true,
    }));
  }

  async projectDetail(actor: StaffContext, id: string) {
    const p = await this.projectRow(this.pool, id);
    const invested = await this.invested(this.pool, id);
    const inv = await this.pool.query(
      `SELECT d.id, d.deal_code, d.status, g.amount, gp.full_name FROM prm.gpi_details g JOIN prm.deals d ON d.id = g.deal_id
         JOIN partner.growth_partners gp ON gp.id = d.growth_partner_id WHERE g.project_id = $1 AND d.status <> 'DRAFT' ORDER BY d.submitted_at`, [id]);
    const has = (x: string) => actor.permissions.includes(x);
    return {
      ...this.projectView(p), invested, open: Math.max(0, Number(p.project_value) - invested), ...(await this.schedule(this.pool, id)),
      legal: await this.legalFor(this.pool, p), documents: await this.projectFiles(this.pool, id),
      investments: inv.rows.map((r) => ({ dealId: r.id, dealCode: r.deal_code, status: r.status, amount: num(r.amount), partnerName: r.full_name })),
      money: await this.money.projectMoney(id),
      can: { edit: has(PRM_PERMISSION.projectsPublish), schedule: has(PRM_PERMISSION.scheduleManage) },
    };
  }

  private projectView(p: Record<string, any>) {
    return {
      id: p.id, name: p.name, location: p.location, latitude: num(p.latitude), longitude: num(p.longitude), projectValue: num(p.project_value), govtValue: num(p.govt_value),
      sizeText: p.size_text, description: p.description, tenureMonths: p.tenure_months, paymentTerms: p.payment_terms, status: p.status,
      sourceDealId: p.source_deal_id, sourceDealCode: p.source_code ?? null, publishedAt: p.published_at?.toISOString() ?? null,
    };
  }

  async createProject(actor: StaffContext, body: Record<string, unknown>, meta: RequestMeta) {
    const { v, f } = this.parseProject(body, false);
    const source = typeof body.sourceDealId === 'string' && body.sourceDealId ? body.sourceDealId : null;
    if (source && !(await this.eligibleSources()).some((s) => s.dealId === source)) f.sourceDealId = 'This land deal cannot be published yet (it needs the legal checklist 4/4 and the Advance paid), or it is already a project';
    if (Object.keys(f).length) throw new ApiError('VALIDATION_FAILED', { fields: f });
    return inTx(this.pool, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO prm.projects (source_deal_id, name, location, latitude, longitude, project_value, govt_value, size_text, description, tenure_months, payment_terms, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [source, v.name, v.location, v.latitude ?? null, v.longitude ?? null, v.projectValue, v.govtValue ?? null, v.sizeText ?? null, v.description ?? null, v.tenureMonths, v.paymentTerms, actor.staffId],
      );
      await this.staffAudit(c, actor, meta, 'PRM_PROJECT_CREATED', 'prm_project', rows[0].id, { after: { ...v, sourceDealId: source } });
      return { id: rows[0].id };
    });
  }

  async updateProject(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    const { v, f } = this.parseProject(body, true);
    if (Object.keys(f).length) throw new ApiError('VALIDATION_FAILED', { fields: f });
    return inTx(this.pool, async (c) => {
      const before = await this.projectRow(c, id);
      if (v.projectValue !== undefined && Number(v.projectValue) < (await this.invested(c, id))) {
        throw new ApiError('VALIDATION_FAILED', { fields: { projectValue: 'Lower than the amount already invested' } });
      }
      const keys = Object.keys(v);
      if (keys.length) {
        await c.query(`UPDATE prm.projects SET ${keys.map((k, i) => `${PrmGpiService.PCOL[k]} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => v[k])]);
      }
      await this.staffAudit(c, actor, meta, 'PRM_PROJECT_CHANGED', 'prm_project', id, {
        before: Object.fromEntries(keys.map((k) => [k, before[PrmGpiService.PCOL[k]]])), after: v,
      });
      return { id };
    });
  }

  /** Sets the project's payment phases and its return rows (prm.schedule.manage). New investments copy them. */
  async setProjectSchedule(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    const s = parseSchedule(body);
    if (Object.keys(s.fields).length) throw new ApiError('VALIDATION_FAILED', { fields: s.fields });
    return inTx(this.pool, async (c) => {
      await this.projectRow(c, id);
      const before = await this.schedule(c, id);
      await c.query('DELETE FROM prm.project_stages WHERE project_id = $1', [id]);
      await c.query('DELETE FROM prm.project_returns WHERE project_id = $1', [id]);
      for (const st of s.stages) {
        await c.query('INSERT INTO prm.project_stages (project_id, stage_no, percent, due_date, end_date) VALUES ($1, $2, $3, $4, $5)', [id, st.stageNo, st.percent, st.dueDate, st.endDate]);
      }
      for (const r of s.returns) {
        await c.query('INSERT INTO prm.project_returns (project_id, year_no, due_date, kind, value, note, row_type) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, r.yearNo, r.dueDate, r.kind, r.value, r.note, r.rowType]);
      }
      await c.query('UPDATE prm.projects SET updated_at = now() WHERE id = $1', [id]);
      await this.staffAudit(c, actor, meta, 'PRM_PROJECT_SCHEDULE_CHANGED', 'prm_project', id, { before, after: { stages: s.stages, returns: s.returns } });
      return this.schedule(c, id);
    });
  }

  /** Publish (needs the schedule and payment terms) or unpublish (hides it from new investments only). */
  async setProjectStatus(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    const status = body.status;
    if (status !== 'PUBLISHED' && status !== 'UNPUBLISHED') throw new ApiError('VALIDATION_FAILED', { fields: { status: 'Must be PUBLISHED or UNPUBLISHED' } });
    return inTx(this.pool, async (c) => {
      const p = await this.projectRow(c, id);
      if (status === 'PUBLISHED') {
        const sch = await this.schedule(c, id);
        if (!sch.stages.length || !sch.returns.length) throw new ApiError('VALIDATION_FAILED', { fields: { status: 'Set the payment phases and the return schedule first' } }, 'Set the payment phases and the return schedule first.');
      }
      await c.query(`UPDATE prm.projects SET status = $2::varchar, published_at = CASE WHEN $2::varchar = 'PUBLISHED' THEN coalesce(published_at, now()) ELSE published_at END, updated_at = now() WHERE id = $1`, [id, status]);
      await this.staffAudit(c, actor, meta, status === 'PUBLISHED' ? 'PRM_PROJECT_PUBLISHED' : 'PRM_PROJECT_UNPUBLISHED', 'prm_project', id, { before: { status: p.status }, after: { status } });
      return { status };
    });
  }

  async uploadProjectFile(actor: StaffContext, id: string, file: Upload | undefined, meta: RequestMeta) {
    if (!file) throw new ApiError('VALIDATION_FAILED', { fields: { file: 'Choose a file' } });
    return inTx(this.pool, async (c) => {
      await this.projectRow(c, id);
      const f = await this.files.store(c, { kind: 'PROJECT_DOCUMENT', file, dealId: null, partnerId: null, uploadedBy: { type: 'STAFF', id: actor.staffId } });
      await c.query('UPDATE prm.files SET project_id = $2 WHERE id = $1', [f.id, id]);
      await this.staffAudit(c, actor, meta, 'PRM_PROJECT_DOCUMENT_ADDED', 'prm_project', id, { after: { fileId: f.id, name: f.originalFilename } });
      return { id: f.id, name: f.originalFilename };
    });
  }

  async removeProjectFile(actor: StaffContext, id: string, fileId: string, meta: RequestMeta) {
    if (!UUID_RE.test(fileId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const r = await c.query('UPDATE prm.files SET removed_at = now() WHERE id = $1 AND project_id = $2 AND removed_at IS NULL RETURNING id', [fileId, id]);
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
      await this.staffAudit(c, actor, meta, 'PRM_PROJECT_DOCUMENT_REMOVED', 'prm_project', id, { after: { fileId } });
      return { ok: true };
    });
  }

  // =====================================================================================================================
  // Projects (partner): published, not full
  // =====================================================================================================================
  async publishedProjects() {
    const { rows } = await this.pool.query(
      `SELECT p.*, (SELECT coalesce(sum(g.amount), 0) FROM prm.gpi_details g JOIN prm.deals d ON d.id = g.deal_id WHERE g.project_id = p.id AND ${COUNTED}) AS invested,
              ${roiSql('Year ')} AS roi
         FROM prm.projects p WHERE p.status = 'PUBLISHED' ORDER BY p.published_at DESC`,
    );
    const items = [];
    for (const p of rows) {
      const open = Number(p.project_value) - Number(p.invested);
      if (open <= 0) continue; // full projects are hidden
      const legal = await this.legalFor(this.pool, p);
      items.push({
        id: p.id, name: p.name, location: p.location, tenureMonths: p.tenure_months, projectValue: num(p.project_value), open,
        percentInvested: Math.round((Number(p.invested) / Number(p.project_value)) * 1000) / 10,
        legalVerified: legal ? legal.every((l) => l.verified) : null, roi: p.roi ?? null,
      });
    }
    return { items };
  }

  async publishedProject(id: string) {
    const p = await this.projectRow(this.pool, id);
    if (p.status !== 'PUBLISHED') throw new ApiError('NOT_FOUND');
    const invested = await this.invested(this.pool, id);
    const s = await this.settings.view();
    return {
      ...this.projectView(p), sourceDealId: undefined, govtValue: undefined, invested, open: Math.max(0, Number(p.project_value) - invested), ...(await this.schedule(this.pool, id)), // partners do not see the government value (20 Dec 2026)
      legal: await this.legalFor(this.pool, p), documents: await this.projectFiles(this.pool, id), slabs: s.slabs.filter((x) => x.dealType === 'GPI'),
    };
  }

  // =====================================================================================================================
  // GPI form (partner)
  // =====================================================================================================================
  private async lockOwn(c: PoolClient, dealId: string, partnerId: string) {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const d = (await c.query(
      `SELECT d.id, d.status, d.deal_code, g.project_id, g.amount FROM prm.deals d JOIN prm.gpi_details g ON g.deal_id = d.id
        WHERE d.id = $1 AND d.growth_partner_id = $2 AND d.deal_type = 'GPI' FOR UPDATE OF d`, [dealId, partnerId],
    )).rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    if (d.status !== 'DRAFT' && d.status !== 'CHANGES_REQUESTED') throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'This investment can no longer be changed.');
    return d as { id: string; status: DealStatus; deal_code: string | null; project_id: string; amount: string | null };
  }

  /** Copies the project's stages and returns into the investment (keeping which stages were ticked). */
  private async copySchedule(c: PoolClient, dealId: string, projectId: string, amount: number | null) {
    const sch = await this.schedule(c, projectId);
    const old = (await c.query('SELECT stage_no, committed FROM prm.investment_stages WHERE deal_id = $1', [dealId])).rows;
    const ticked = new Set(old.length ? old.filter((r) => r.committed).map((r) => r.stage_no) : ALWAYS_COMMITTED);
    await c.query('DELETE FROM prm.investment_stages WHERE deal_id = $1', [dealId]);
    await c.query('DELETE FROM prm.investment_returns WHERE deal_id = $1', [dealId]);
    for (const s of sch.stages) {
      await c.query('INSERT INTO prm.investment_stages (deal_id, stage_no, percent, amount, due_date, end_date, committed) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [dealId, s.stageNo, s.percent, round2(((amount ?? 0) * (s.percent ?? 0)) / 100), s.dueDate, s.endDate, ticked.has(s.stageNo)]);
    }
    for (const r of sch.returns) {
      await c.query('INSERT INTO prm.investment_returns (deal_id, year_no, due_date, kind, value, amount, note, row_type) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [dealId, r.yearNo, r.dueDate, r.kind, r.value, r.kind === 'PERCENT' ? round2(((amount ?? 0) * (r.value ?? 0)) / 100) : r.value, r.note, r.rowType ?? 'RETURN']);
    }
  }

  /** Recomputes stage and % return amounts after the amount changes. */
  private async reprice(c: PoolClient, dealId: string, amount: number) {
    await c.query('UPDATE prm.investment_stages SET amount = round($2 * percent / 100, 2) WHERE deal_id = $1', [dealId, amount]);
    await c.query(`UPDATE prm.investment_returns SET amount = round($2 * value / 100, 2) WHERE deal_id = $1 AND kind = 'PERCENT'`, [dealId, amount]);
  }

  async createGpi(partnerId: string, body: Record<string, unknown>) {
    const projectId = typeof body.projectId === 'string' ? body.projectId : '';
    return inTx(this.pool, async (c) => {
      const p = UUID_RE.test(projectId) ? (await c.query(`SELECT id, name FROM prm.projects WHERE id = $1 AND status = 'PUBLISHED'`, [projectId])).rows[0] : null;
      if (!p) throw new ApiError('VALIDATION_FAILED', { fields: { projectId: 'Choose a published project' } });
      const { rows } = await c.query(`INSERT INTO prm.deals (deal_type, growth_partner_id, title) VALUES ('GPI', $1, $2) RETURNING id`, [partnerId, p.name]);
      await c.query('INSERT INTO prm.gpi_details (deal_id, project_id) VALUES ($1, $2)', [rows[0].id, p.id]);
      await this.copySchedule(c, rows[0].id, p.id, null);
      return { id: rows[0].id };
    });
  }

  /** Saves the amount and the stages ticked. The amount may not exceed what is still open on the project. */
  async saveGpi(partnerId: string, dealId: string, body: Record<string, unknown>) {
    return inTx(this.pool, async (c) => {
      const d = await this.lockOwn(c, dealId, partnerId);
      const fields: Record<string, string> = {};
      if (body.amount !== undefined) {
        const amount = body.amount === null || body.amount === '' ? null : Number(typeof body.amount === 'string' ? body.amount.replace(/,/g, '') : body.amount);
        if (amount !== null) {
          const p = await this.projectRow(c, d.project_id);
          const open = Number(p.project_value) - (await this.invested(c, d.project_id, dealId));
          if (!Number.isFinite(amount) || amount <= 0) fields.amount = 'Enter the amount in rupees';
          else if (amount > open) fields.amount = `Up to ₹${open.toLocaleString('en-IN')} is still open on this project`;
        }
        if (!fields.amount) {
          await c.query('UPDATE prm.gpi_details SET amount = $2, updated_at = now() WHERE deal_id = $1', [dealId, amount === null ? null : round2(amount)]);
          await this.reprice(c, dealId, amount ?? 0);
          await clearStaleAcceptance(c, dealId); // a new amount changes every investor's part
        }
      }
      if (body.committedStages !== undefined) {
        const list = Array.isArray(body.committedStages) ? body.committedStages.map(Number) : [];
        const count = Number((await c.query('SELECT count(*) AS n FROM prm.investment_stages WHERE deal_id = $1', [dealId])).rows[0].n);
        if (list.some((n) => !Number.isInteger(n) || n < 1 || n > count)) fields.committedStages = `Phases are 1 to ${count}`;
        else {
          // Phases 1 and 2 are always committed. Adding one an investor did not read about needs their acceptance again.
          const added = await c.query('SELECT 1 FROM prm.investment_stages WHERE deal_id = $1 AND stage_no = ANY($2::smallint[]) AND NOT committed', [dealId, ALWAYS_COMMITTED]);
          await c.query('UPDATE prm.investment_stages SET committed = stage_no = ANY($2::smallint[]) WHERE deal_id = $1', [dealId, [...new Set([...list, ...ALWAYS_COMMITTED])]]);
          if (added.rowCount) await c.query('UPDATE prm.co_investors SET accepted_at = NULL, accepted_amount = NULL, accepted_share = NULL, accepted_email = NULL WHERE deal_id = $1 AND accepted_at IS NOT NULL', [dealId]);
        }
      }
      if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
      await c.query('UPDATE prm.deals SET updated_at = now() WHERE id = $1', [dealId]);
      return { id: dealId, savedAt: new Date().toISOString() };
    });
  }

  /** Replaces the co-investor list (cards). Removing a person also removes their files. */
  async setCoInvestors(partnerId: string, dealId: string, body: Record<string, unknown>) {
    const items = Array.isArray(body.items) ? body.items : null;
    if (!items || items.length > 10) throw new ApiError('VALIDATION_FAILED', { fields: { items: 'Up to 10 co-investors' } });
    const fields: Record<string, string> = {};
    const clean = items.map((x: any, i: number) => {
      const name = txt(x?.fullName, 120);
      if (!name) fields[`items.${i}.fullName`] = 'Enter the name';
      const share = Number(x?.sharePercent);
      if (!Number.isFinite(share) || share <= 0 || share > 100) fields[`items.${i}.sharePercent`] = 'Share above 0, up to 100%';
      let mobile: string | null = null;
      if (x?.mobile) { mobile = normaliseIndianMobile(x.mobile); if (!mobile) fields[`items.${i}.mobile`] = 'Enter a valid 10-digit mobile'; }
      let pan: string | null = null;
      if (x?.panNumber) { pan = String(x.panNumber).trim().toUpperCase(); if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) fields[`items.${i}.panNumber`] = 'Enter a valid PAN'; }
      let email: string | null = null;
      if (x?.email) { email = cleanEmail(x.email); if (!email) fields[`items.${i}.email`] = 'Enter a valid email address'; }
      let nomineeMobile: string | null = null;
      if (x?.nomineeMobile) { nomineeMobile = normaliseIndianMobile(x.nomineeMobile); if (!nomineeMobile) fields[`items.${i}.nomineeMobile`] = 'Enter a valid 10-digit mobile'; }
      return { id: typeof x?.id === 'string' && UUID_RE.test(x.id) ? x.id : null, name, share: round2(share), mobile, pan, email, relation: txt(x?.relation, 60) || null,
        adult: x?.isAdult === true, consent: x?.consent === true,
        nomineeName: txt(x?.nomineeName, 120) || null, nomineeRelation: txt(x?.nomineeRelation, 60) || null, nomineeMobile };
    });
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      await this.lockOwn(c, dealId, partnerId);
      const existing = new Set((await c.query('SELECT id FROM prm.co_investors WHERE deal_id = $1', [dealId])).rows.map((r) => r.id));
      const keep = clean.filter((x) => x.id && existing.has(x.id)).map((x) => x.id);
      await c.query(`UPDATE prm.files SET removed_at = now() WHERE deal_id = $1 AND co_investor_id IS NOT NULL AND NOT (co_investor_id = ANY($2::uuid[])) AND removed_at IS NULL`, [dealId, keep]);
      await c.query('DELETE FROM prm.kyc_checks WHERE deal_id = $1 AND subject <> $2 AND NOT (subject = ANY($3::text[]))', [dealId, 'OWNER', keep]);
      await c.query('DELETE FROM prm.co_investors WHERE deal_id = $1 AND NOT (id = ANY($2::uuid[]))', [dealId, keep]);
      const ids: string[] = [];
      for (const [i, x] of clean.entries()) {
        if (x.id && existing.has(x.id)) {
          await c.query(`UPDATE prm.co_investors SET full_name = $2, mobile_e164 = $3, relation = $4, share_percent = $5, pan_number = $6, is_adult = $7, consent = $8, sort_order = $9, email = $10,
                           nominee_name = $11, nominee_relation = $12, nominee_mobile_e164 = $13 WHERE id = $1`,
            [x.id, x.name, x.mobile, x.relation, x.share, x.pan, x.adult, x.consent, i, x.email, x.nomineeName, x.nomineeRelation, x.nomineeMobile]);
          ids.push(x.id);
        } else {
          ids.push((await c.query(
            `INSERT INTO prm.co_investors (deal_id, full_name, mobile_e164, relation, share_percent, pan_number, is_adult, consent, sort_order, email, nominee_name, nominee_relation, nominee_mobile_e164)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
            [dealId, x.name, x.mobile, x.relation, x.share, x.pan, x.adult, x.consent, i, x.email, x.nomineeName, x.nomineeRelation, x.nomineeMobile])).rows[0].id);
        }
      }
      await clearStaleAcceptance(c, dealId);
      await c.query('UPDATE prm.deals SET updated_at = now() WHERE id = $1', [dealId]);
      return { ids };
    });
  }

  /** One KYC file for one co-investor or their nominee (photo, Aadhaar with last 4 digits, PAN); a new one replaces the old. */
  async uploadCoInvestorFile(partnerId: string, dealId: string, body: Record<string, unknown>, file: Upload | undefined) {
    const kind = body.kind as PrmFileKind;
    if (![...Object.values(CO_KINDS), ...Object.values(NOMINEE_KINDS)].includes(kind)) throw new ApiError('VALIDATION_FAILED', { fields: { kind: 'Unknown file kind' } });
    const coId = typeof body.coInvestorId === 'string' ? body.coInvestorId : '';
    if (!file) throw new ApiError('VALIDATION_FAILED', { fields: { file: 'Choose a file' } });
    return inTx(this.pool, async (c) => {
      await this.lockOwn(c, dealId, partnerId);
      if (!UUID_RE.test(coId) || !(await c.query('SELECT 1 FROM prm.co_investors WHERE id = $1 AND deal_id = $2', [coId, dealId])).rowCount) throw new ApiError('NOT_FOUND');
      const f = await this.files.store(c, {
        kind, file, dealId, partnerId, uploadedBy: { type: 'GROWTH_PARTNER', id: partnerId }, aadhaarLast4: typeof body.aadhaarLast4 === 'string' ? body.aadhaarLast4.trim() : null,
      });
      await c.query('UPDATE prm.files SET co_investor_id = $2 WHERE id = $1', [f.id, coId]);
      await c.query('UPDATE prm.files SET removed_at = now() WHERE deal_id = $1 AND co_investor_id = $2 AND kind = $3 AND id <> $4 AND removed_at IS NULL', [dealId, coId, kind, f.id]);
      return { id: f.id, kind, name: f.originalFilename };
    });
  }

  async submitGpi(partnerId: string, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const d = await this.lockOwn(c, dealId, partnerId);
      // One investment at a time per project, so two partners cannot both take the last open amount.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`prm-gpi-${d.project_id}`]);
      const p = await this.projectRow(c, d.project_id);
      const fields: Record<string, string> = {};
      if (p.status !== 'PUBLISHED' && d.status === 'DRAFT') fields.projectId = 'This project is no longer open for investment';
      if (d.status === 'DRAFT') await this.copySchedule(c, dealId, d.project_id, num(d.amount)); // latest project schedule for a new investment
      const amount = num(d.amount);
      const open = Number(p.project_value) - (await this.invested(c, d.project_id, dealId));
      if (!amount) fields.amount = 'Enter the amount';
      else if (amount > open) fields.amount = `Up to ₹${open.toLocaleString('en-IN')} is still open on this project`;
      const missing = await c.query('SELECT 1 FROM prm.investment_stages WHERE deal_id = $1 AND stage_no = ANY($2::smallint[]) AND NOT committed', [dealId, ALWAYS_COMMITTED]);
      if (missing.rowCount) fields.committedStages = 'Payment stages 1 and 2 are always included: open the amount step and save it again';
      const people = (await c.query('SELECT * FROM prm.co_investors WHERE deal_id = $1 ORDER BY sort_order', [dealId])).rows;
      if (!people.length) fields.coInvestors = 'Add at least one investor (add yourself as a row if you invest)';
      const total = people.reduce((a, x) => a + Number(x.share_percent), 0);
      if (people.length && Math.abs(total - 100) > 0.001) fields.coInvestors = `Shares must total exactly 100% (now ${round2(total)}%)`;
      const have = (await c.query(`SELECT co_investor_id, kind FROM prm.files WHERE deal_id = $1 AND co_investor_id IS NOT NULL AND removed_at IS NULL`, [dealId])).rows;
      people.forEach((x, i) => {
        if (!x.mobile_e164) fields[`coInvestors.${i}.mobile`] = `${x.full_name}: enter the mobile number`; // every investor detail is required (18 Dec 2026)
        if (!x.pan_number) fields[`coInvestors.${i}.panNumber`] = `${x.full_name}: enter the PAN`;
        if (!x.is_adult || !x.consent) fields[`coInvestors.${i}.consent`] = `${x.full_name}: tick 18+ and consent`;
        if (!x.email) fields[`coInvestors.${i}.email`] = `${x.full_name}: add the email address`;
        else if (!x.accepted_at) fields[`coInvestors.${i}.accepted`] = `${x.full_name}: has not accepted yet (send the code and enter it)`;
        for (const k of Object.values(CO_KINDS)) if (!have.some((h) => h.co_investor_id === x.id && h.kind === k)) fields[`coInvestors.${i}.${k}`] = `${x.full_name}: add the ${k.replace('CO_INVESTOR_', '').toLowerCase()}`;
        // The nominee: name, relation, mobile and KYC are all required.
        if (!x.nominee_name) fields[`coInvestors.${i}.nomineeName`] = `${x.full_name}: enter the nominee's name`;
        if (!x.nominee_relation) fields[`coInvestors.${i}.nomineeRelation`] = `${x.full_name}: enter the nominee's relation`;
        if (!x.nominee_mobile_e164) fields[`coInvestors.${i}.nomineeMobile`] = `${x.full_name}: enter the nominee's mobile number`;
        for (const k of Object.values(NOMINEE_KINDS)) if (!have.some((h) => h.co_investor_id === x.id && h.kind === k)) fields[`coInvestors.${i}.${k}`] = `${x.full_name}: add the nominee's ${k.replace('NOMINEE_', '').toLowerCase()}`;
      });
      if (body.acceptTerms !== true) fields.acceptTerms = 'Accept the payment terms';
      if (body.declareTrue !== true) fields.declareTrue = 'Tick to confirm the details are true';
      if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields }, 'Some details are still missing.');
      const resubmit = d.status === 'CHANGES_REQUESTED';
      const to: DealStatus = resubmit ? 'RESUBMITTED' : 'SUBMITTED';
      const code = d.deal_code ?? (await c.query(`SELECT prm.next_deal_code('GPI') AS c`)).rows[0].c;
      await c.query(`UPDATE prm.deals SET status = $2, deal_code = $3, submitted_at = coalesce(submitted_at, now()), status_changed_at = now(), updated_at = now() WHERE id = $1`, [dealId, to, code]);
      await c.query('UPDATE prm.gpi_details SET terms_accepted_at = now() WHERE deal_id = $1', [dealId]);
      await c.query(`DELETE FROM prm.kyc_checks k WHERE k.deal_id = $1 AND NOT EXISTS (SELECT 1 FROM prm.files f WHERE f.id = k.file_id AND f.removed_at IS NULL)`, [dealId]);
      await addEvent(c, { dealId, event: resubmit ? 'RESUBMITTED' : 'SUBMITTED', from: d.status, to, partnerVisible: true, actorType: 'GROWTH_PARTNER', actorId: partnerId });
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: resubmit ? 'PRM_GPI_RESUBMITTED' : 'PRM_GPI_SUBMITTED', entityType: 'prm_deal', entityId: dealId,
        before: { status: d.status }, after: { status: to, dealCode: code, amount, projectId: d.project_id, coInvestors: people.length },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { id: dealId, dealCode: code, status: to };
    });
  }

  async deleteGpi(partnerId: string, dealId: string, meta: RequestMeta) {
    const keys = await inTx(this.pool, async (c) => {
      const d = await this.lockOwn(c, dealId, partnerId);
      if (d.status !== 'DRAFT' || d.deal_code) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Only a draft can be deleted.');
      const files = (await c.query('DELETE FROM prm.files WHERE deal_id = $1 RETURNING storage_key', [dealId])).rows.map((r) => r.storage_key as string);
      await c.query('DELETE FROM prm.deals WHERE id = $1', [dealId]); // details, stages, returns and co-investors cascade
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_DRAFT_DELETED', entityType: 'prm_deal', entityId: dealId,
        before: { type: 'GPI', files: files.length }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return files;
    });
    await Promise.all(keys.map((k) => this.storage.delete(k).catch(() => undefined)));
  }

  async removeGpiFile(partnerId: string, dealId: string, fileId: string) {
    if (!UUID_RE.test(fileId)) throw new ApiError('NOT_FOUND');
    await inTx(this.pool, async (c) => {
      await this.lockOwn(c, dealId, partnerId);
      const r = await c.query(`UPDATE prm.files SET removed_at = now() WHERE id = $1 AND deal_id = $2 AND removed_at IS NULL AND uploaded_by_type = 'GROWTH_PARTNER' RETURNING id`, [fileId, dealId]);
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
    });
  }

  // =====================================================================================================================
  // Investment schedule and money (staff)
  // =====================================================================================================================
  /** Adjust this investment's stage dates and return rows until it is approved (prm.schedule.manage). */
  async setInvestmentSchedule(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const s = parseSchedule(body, { percentsFixed: true });
    if (Object.keys(s.fields).length) throw new ApiError('VALIDATION_FAILED', { fields: s.fields });
    return inTx(this.pool, async (c) => {
      if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
      const d = (await c.query(`SELECT d.status, g.amount FROM prm.deals d JOIN prm.gpi_details g ON g.deal_id = d.id WHERE d.id = $1 FOR UPDATE OF d`, [dealId])).rows[0];
      if (!d) throw new ApiError('NOT_FOUND');
      if (!SCHEDULE_OPEN.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'The schedule is fixed once the investment is approved.');
      const count = Number((await c.query('SELECT count(*) AS n FROM prm.investment_stages WHERE deal_id = $1', [dealId])).rows[0].n);
      if (s.stages.length !== count) throw new ApiError('VALIDATION_FAILED', { fields: { stages: `Give the dates for all ${count} payment phases` } });
      const amount = Number(d.amount ?? 0);
      for (const st of s.stages) await c.query('UPDATE prm.investment_stages SET due_date = $3, end_date = $4 WHERE deal_id = $1 AND stage_no = $2', [dealId, st.stageNo, st.dueDate, st.endDate]);
      await c.query('DELETE FROM prm.investment_returns WHERE deal_id = $1', [dealId]);
      for (const r of s.returns) {
        await c.query('INSERT INTO prm.investment_returns (deal_id, year_no, due_date, kind, value, amount, note, row_type) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [dealId, r.yearNo, r.dueDate, r.kind, r.value, r.kind === 'PERCENT' ? round2((amount * r.value) / 100) : r.value, r.note, r.rowType]);
      }
      await addEvent(c, { dealId, event: 'SCHEDULE_CHANGED', partnerVisible: true, comment: 'SGK updated the payment dates or the return schedule.', actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_INVESTMENT_SCHEDULE_CHANGED', 'prm_deal', dealId, { after: { stages: s.stages, returns: s.returns } });
      return { ok: true };
    });
  }

  /** Status of a recorded payment: Success counts as paid; Failed / On hold need a note and proof of the transaction status. */
  private parseStatus(body: Record<string, unknown>, file: Upload | undefined, fields: Record<string, string>) {
    const status = body.status === undefined || body.status === '' ? 'SUCCESS' : String(body.status);
    if (!['SUCCESS', 'FAILED', 'HOLD'].includes(status)) fields.status = 'Must be SUCCESS, FAILED or HOLD';
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (status !== 'SUCCESS' && !note) fields.note = 'Write what happened (the partner sees it)';
    if (status !== 'SUCCESS' && !file) fields.file = 'Add the proof (transaction status image or receipt)';
    return status as 'SUCCESS' | 'FAILED' | 'HOLD';
  }

  /** One row per stage / return: a Failed or On-hold row is updated in place when settled; a Success row is final. */
  private async saveMoney(c: PoolClient, actor: StaffContext, dealId: string, key: { kind: 'STAGE_PAYMENT' | 'RETURN_PAYOUT'; stageNo?: number; returnId?: string },
    v: { amount: number; paidOn: string; mode: string; reference: string | null; note: string | null }, status: string, fileId: string | null) {
    const prev = (await c.query(
      `SELECT id, status, receipt_file_id FROM prm.money_events WHERE deal_id = $1 AND kind = $2 AND ${key.kind === 'STAGE_PAYMENT' ? 'stage_no = $3' : 'return_id = $3'} FOR UPDATE`,
      [dealId, key.kind, key.kind === 'STAGE_PAYMENT' ? key.stageNo : key.returnId],
    )).rows[0];
    if (prev?.status === 'SUCCESS') {
      throw new ApiError('VALIDATION_FAILED', { fields: { [key.kind === 'STAGE_PAYMENT' ? 'stageNo' : 'returnId']: key.kind === 'STAGE_PAYMENT' ? 'This stage is already marked received' : 'Already marked paid' } });
    }
    if (prev) {
      await c.query(
        `UPDATE prm.money_events SET amount = $2, paid_on = $3, mode = $4, reference = $5, receipt_file_id = coalesce($6, receipt_file_id), note = $7, status = $8,
                status_changed_at = now(), recorded_by = $9 WHERE id = $1`,
        [prev.id, v.amount, v.paidOn, v.mode, v.reference, fileId, v.note, status, actor.staffId],
      );
      return prev.status as string;
    }
    await c.query(
      `INSERT INTO prm.money_events (deal_id, kind, stage_no, return_id, amount, paid_on, mode, reference, receipt_file_id, note, recorded_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [dealId, key.kind, key.stageNo ?? null, key.returnId ?? null, v.amount, v.paidOn, v.mode, v.reference, fileId, v.note, actor.staffId, status],
    );
    return null;
  }

  /**
   * "Mark received / failed / on hold" for one payment phase (prm.record.payments or irm.payment.record).
   * IRM (Layer 3): money is recorded per investor (`coInvestorId`), who may pay their part in more than one go; without
   * it the amount is split between the investors by share (one row each). A payment may not take an investor past their
   * part. After the partner's Confirm, the first Success is the Advance, which also opens the investor accounts.
   */
  async recordStagePayment(actor: StaffContext, dealId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const stageNo = Number(body.stageNo);
    const p = parsePayment(body, todayIst());
    if (!Number.isInteger(stageNo) || stageNo < 1 || stageNo > MAX_STAGES) p.fields.stageNo = 'Choose the phase';
    const status = this.parseStatus(body, file, p.fields);
    const coInvestorId = typeof body.coInvestorId === 'string' && body.coInvestorId ? body.coInvestorId : null;
    if (coInvestorId && !UUID_RE.test(coInvestorId)) p.fields.coInvestorId = 'Choose the investor';
    if (Object.keys(p.fields).length) throw new ApiError('VALIDATION_FAILED', { fields: p.fields });
    return inTx(this.pool, async (c) => {
      if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
      const d = (await c.query(`SELECT status, deal_type FROM prm.deals WHERE id = $1 FOR UPDATE`, [dealId])).rows[0];
      if (!d || d.deal_type !== 'GPI') throw new ApiError('NOT_FOUND');
      const allowed: DealStatus[] = ['INTERNAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID'];
      if (!allowed.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status });
      const stage = (await c.query('SELECT amount FROM prm.investment_stages WHERE deal_id = $1 AND stage_no = $2', [dealId, stageNo])).rows[0];
      if (!stage) throw new ApiError('VALIDATION_FAILED', { fields: { stageNo: 'This investment has no such phase' } });
      const people = (await c.query('SELECT id, full_name, share_percent FROM prm.co_investors WHERE deal_id = $1 ORDER BY sort_order, id', [dealId])).rows;
      const who = coInvestorId ? people.find((x) => x.id === coInvestorId) : null;
      if (coInvestorId && !who) throw new ApiError('VALIDATION_FAILED', { fields: { coInvestorId: 'This person is not an investor in this investment' } });
      const fileId = file ? (await this.files.store(c, { kind: 'RECEIPT', file, dealId, partnerId: null, uploadedBy: { type: 'STAFF', id: actor.staffId } })).id : null;
      const v = p.value;
      let was: string | null = null;
      if (status === 'SUCCESS') {
        // Each investor owes their share of the phase; a payment may not take anyone past their part.
        // A payment for the whole phase is one row for the investment, counted for each investor by their share (the
        // commission line stays one per payment); a payment from one investor is their own row.
        const parts = splitByShare(Number(stage.amount), people.map((x) => Number(x.share_percent)));
        const got = await this.receivedByInvestor(c, dealId, stageNo, people);
        const checks = who ? [{ name: who.full_name, amount: v.amount, part: parts[people.indexOf(who)], got: got.get(who.id) ?? 0 }]
          : people.length ? splitByShare(v.amount, people.map((x) => Number(x.share_percent))).map((a, i) => ({ name: people[i].full_name, amount: a, part: parts[i], got: got.get(people[i].id) ?? 0 }))
          : [{ name: 'This investment', amount: v.amount, part: Number(stage.amount), got: (await stageReceivedByDeal(c, dealId)).get(stageNo) ?? 0 }];
        for (const r of checks) {
          const left = round2(r.part - r.got);
          if (r.amount > left + 0.005) {
            throw new ApiError('VALIDATION_FAILED', { fields: { amount: left <= 0 ? `${r.name} has already paid their part of phase ${stageNo}` : `${r.name} has ₹${left.toLocaleString('en-IN')} left to pay for phase ${stageNo}` } });
          }
        }
        await c.query(
          `INSERT INTO prm.money_events (deal_id, kind, stage_no, co_investor_id, amount, paid_on, mode, reference, receipt_file_id, note, recorded_by, status)
           VALUES ($1, 'STAGE_PAYMENT', $2, $3, $4, $5, $6, $7, $8, $9, $10, 'SUCCESS')`,
          [dealId, stageNo, who?.id ?? null, v.amount, v.paidOn, v.mode, v.reference, fileId, v.note, actor.staffId]);
        // An earlier Failed / On-hold row stays as the record of what happened; it never counts as received.
      } else {
        // A Failed / On-hold payment is one row, updated in place until it is settled.
        const prev = (await c.query(
          `SELECT id, status FROM prm.money_events WHERE deal_id = $1 AND kind = 'STAGE_PAYMENT' AND stage_no = $2 AND co_investor_id IS NOT DISTINCT FROM $3 AND status <> 'SUCCESS' FOR UPDATE`,
          [dealId, stageNo, coInvestorId])).rows[0];
        if (prev) {
          was = prev.status;
          await c.query(`UPDATE prm.money_events SET amount = $2, paid_on = $3, mode = $4, reference = $5, receipt_file_id = coalesce($6, receipt_file_id), note = $7, status = $8,
                                status_changed_at = now(), recorded_by = $9 WHERE id = $1`, [prev.id, v.amount, v.paidOn, v.mode, v.reference, fileId, v.note, status, actor.staffId]);
        } else {
          await c.query(
            `INSERT INTO prm.money_events (deal_id, kind, stage_no, co_investor_id, amount, paid_on, mode, reference, receipt_file_id, note, recorded_by, status)
             VALUES ($1, 'STAGE_PAYMENT', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [dealId, stageNo, coInvestorId, v.amount, v.paidOn, v.mode, v.reference, fileId, v.note, actor.staffId, status]);
        }
      }
      let dealStatus = d.status as DealStatus;
      if (status === 'SUCCESS') {
        // An unticked stage that is paid becomes committed.
        await c.query('UPDATE prm.investment_stages SET committed = true WHERE deal_id = $1 AND stage_no = $2', [dealId, stageNo]);
        if (dealStatus === 'PARTNER_CONFIRMED') {
          dealStatus = 'ADVANCE_DONE';
          await c.query(`UPDATE prm.deals SET status = 'ADVANCE_DONE', status_changed_at = now(), updated_at = now() WHERE id = $1`, [dealId]);
        }
      }
      // Commission follows the money: this payment earns the GPI and GPL partners their part, and the landowner theirs.
      if (status === 'SUCCESS' && GPI_EARNING.includes(dealStatus)) {
        const projectId = await this.money.projectOf(c, dealId);
        if (projectId) await this.money.syncProject(c, projectId, staffActor(actor), meta);
      }
      const amt = `₹${v.amount.toLocaleString('en-IN')}`;
      const from = who ? ` from ${who.full_name}` : '';
      const notice = status === 'SUCCESS' ? `Payment for stage ${stageNo}${from} received: ${amt} on ${v.paidOn}.`
        : `Payment for stage ${stageNo}${from} (${amt}) is ${status === 'HOLD' ? 'on hold' : 'failed'}: ${v.note}`;
      await addEvent(c, { dealId, event: status === 'SUCCESS' ? 'STAGE_PAYMENT_RECORDED' : `STAGE_PAYMENT_${status}`, from: d.status, to: dealStatus, comment: notice, attachmentId: fileId, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, status === 'SUCCESS' ? 'PRM_STAGE_PAYMENT_RECORDED' : 'PRM_PAYMENT_STATUS', 'prm_deal', dealId, {
        before: was ? { paymentStatus: was } : null, after: { stageNo, coInvestorId, ...v, status, receiptFileId: fileId, dealStatus }, metadata: { notice },
      });
      // IRM: once the Advance is in, every investor gets their account (one per PAN); and each is told what was received.
      if (dealStatus === 'ADVANCE_DONE' && d.status !== 'ADVANCE_DONE') {
        await createInvestorAccounts(c, this.audit, dealId, staffActor(actor), meta, { welcome: true });
      }
      if (status === 'SUCCESS') await this.tellInvestors(c, actor, meta, dealId, stageNo, people, who?.id ?? null, v.amount, v.paidOn);
      return { status: dealStatus, paymentStatus: status };
    });
  }

  /** What each investor has paid for one phase (their own rows plus their share of any row for the whole investment). */
  private async receivedByInvestor(c: PoolClient, dealId: string, stageNo: number, people: Array<{ id: string; share_percent: unknown }>): Promise<Map<string, number>> {
    const rows = (await c.query(`SELECT m.co_investor_id, m.amount FROM prm.money_events m WHERE m.deal_id = $1 AND m.stage_no = $2 AND ${LIVE_STAGE_PAYMENT}`, [dealId, stageNo])).rows;
    const out = new Map<string, number>();
    for (const r of rows) {
      if (r.co_investor_id) out.set(r.co_investor_id, round2((out.get(r.co_investor_id) ?? 0) + Number(r.amount)));
      else splitByShare(Number(r.amount), people.map((x) => Number(x.share_percent))).forEach((a, i) => out.set(people[i].id, round2((out.get(people[i].id) ?? 0) + a)));
    }
    return out;
  }

  /** "Payment received" to each investor with an account (IRM): their own payment, or their share of a whole-phase one. */
  private async tellInvestors(c: PoolClient, actor: StaffContext, meta: RequestMeta, dealId: string, stageNo: number,
    people: Array<{ id: string; share_percent: unknown }>, coInvestorId: string | null, amount: number, paidOn: string) {
    const split = coInvestorId ? null : splitByShare(amount, people.map((x) => Number(x.share_percent)));
    const hs = (await c.query(`SELECT h.investor_id, h.co_investor_id FROM irm.holdings h WHERE h.deal_id = $1`, [dealId])).rows;
    for (const h of hs) {
      const mine = coInvestorId ? (h.co_investor_id === coInvestorId ? amount : 0) : split![people.findIndex((x) => x.id === h.co_investor_id)] ?? 0;
      if (mine <= 0) continue;
      await this.staffAudit(c, actor, meta, 'IRM_PAYMENT_RECEIVED', 'irm_investor', h.investor_id, {
        after: { dealId, stageNo, amount: mine, paidOn },
        metadata: { dealId, investorNotice: { headline: 'Payment received', message: `SGK received your payment of ₹${mine.toLocaleString('en-IN')} for phase ${stageNo} on ${dayText(paidOn)}.` } },
      });
    }
  }


  /** A return paid to the investors (prm.record.payments), after the Agreement: Success, Failed or On hold with proof. */
  async recordReturnPaid(actor: StaffContext, dealId: string, returnId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    if (!UUID_RE.test(returnId) || !UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const d = (await c.query('SELECT status FROM prm.deals WHERE id = $1 FOR UPDATE', [dealId])).rows[0];
      const r = (await c.query('SELECT * FROM prm.investment_returns WHERE id = $1 AND deal_id = $2', [returnId, dealId])).rows[0];
      if (!d || !r) throw new ApiError('NOT_FOUND');
      if (!['AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID'].includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'Returns are paid after the Agreement.');
      // IRM: once the investors have accounts, each one's payout (with TDS and their bank) is recorded in Investors → Payouts.
      if ((await c.query('SELECT 1 FROM irm.holdings WHERE deal_id = $1 LIMIT 1', [dealId])).rowCount) {
        throw new ApiError('INVALID_STATE_TRANSITION', { use: 'IRM_PAYOUTS' }, 'Record this return per investor in Investors → Payouts.');
      }
      const p = parsePayment({ ...body, amount: body.amount ?? r.amount }, todayIst());
      const status = this.parseStatus(body, file, p.fields);
      if (Object.keys(p.fields).length) throw new ApiError('VALIDATION_FAILED', { fields: p.fields });
      const fileId = file ? (await this.files.store(c, { kind: 'RECEIPT', file, dealId, partnerId: null, uploadedBy: { type: 'STAFF', id: actor.staffId } })).id : null;
      const was = await this.saveMoney(c, actor, dealId, { kind: 'RETURN_PAYOUT', returnId }, p.value, status, fileId);
      const amt = `₹${p.value.amount.toLocaleString('en-IN')}`;
      const notice = status === 'SUCCESS' ? `Year ${r.year_no} return of ${amt} paid on ${p.value.paidOn}.`
        : `Year ${r.year_no} return (${amt}) is ${status === 'HOLD' ? 'on hold' : 'failed'}: ${p.value.note}`;
      await addEvent(c, { dealId, event: status === 'SUCCESS' ? 'RETURN_PAID' : `RETURN_${status}`, comment: notice, attachmentId: fileId, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, status === 'SUCCESS' ? 'PRM_RETURN_PAID' : 'PRM_PAYMENT_STATUS', 'prm_deal', dealId, {
        before: was ? { paymentStatus: was } : null, after: { returnId, ...p.value, status, receiptFileId: fileId }, metadata: { notice },
      });
      return { ok: true, paymentStatus: status };
    });
  }

  // =====================================================================================================================
  // The investment part of a deal screen, and the partner's Payments
  // =====================================================================================================================
  async extras(dealId: string, viewer: { kind: 'PARTNER' } | { kind: 'STAFF'; actor: StaffContext }) {
    const g = (await this.pool.query(
      `SELECT g.*, p.name, p.location, p.tenure_months, p.payment_terms, p.project_value, d.status, d.deal_type FROM prm.gpi_details g
         JOIN prm.projects p ON p.id = g.project_id JOIN prm.deals d ON d.id = g.deal_id WHERE g.deal_id = $1`, [dealId],
    )).rows[0];
    if (!g) return null;
    const [stages, returns, people, files, kyc, paid] = await Promise.all([
      this.pool.query('SELECT * FROM prm.investment_stages WHERE deal_id = $1 ORDER BY stage_no', [dealId]),
      this.pool.query('SELECT * FROM prm.investment_returns WHERE deal_id = $1 ORDER BY due_date, year_no', [dealId]),
      this.pool.query('SELECT * FROM prm.co_investors WHERE deal_id = $1 ORDER BY sort_order', [dealId]),
      this.pool.query(`SELECT id, kind, co_investor_id, original_filename, size_bytes, mime_type, aadhaar_last4, created_at FROM prm.files WHERE deal_id = $1 AND co_investor_id IS NOT NULL AND removed_at IS NULL`, [dealId]),
      this.pool.query(`SELECT k.subject, k.item, k.status, k.note, k.file_id, k.checked_at, s.full_name FROM prm.kyc_checks k JOIN identity.staff_users s ON s.id = k.checked_by WHERE k.deal_id = $1 AND k.subject <> 'OWNER'`, [dealId]),
      this.pool.query(`SELECT m.kind, m.stage_no, m.return_id, m.amount, m.paid_on, m.status, m.note, m.receipt_file_id, m.created_at, m.status_changed_at
                         FROM prm.money_events m WHERE m.deal_id = $1 AND m.kind IN ('STAGE_PAYMENT', 'RETURN_PAYOUT')
                          AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id) ORDER BY m.paid_on, m.created_at`, [dealId]),
    ]);
    // Returns paid through IRM (one payout per investor; gross before TDS counts as paid).
    const irmPaid = (await this.pool.query(
      `SELECT p.return_id, sum(p.gross) AS gross, max(p.paid_on) AS paid_on FROM irm.payouts p JOIN irm.holdings h ON h.id = p.holding_id
        WHERE h.deal_id = $1 AND p.kind = 'PAYOUT' AND NOT EXISTS (SELECT 1 FROM irm.payouts r WHERE r.reverses_id = p.id) GROUP BY p.return_id`, [dealId])).rows;
    /** Sums the Success rows; the latest Failed / On-hold row shows only when nothing came in after it. */
    const moneyState = (rows: Array<Record<string, any>>, due: number) => {
      const ok = rows.filter((m) => m.status === 'SUCCESS');
      const got = round2(ok.reduce((a, m) => a + Number(m.amount), 0));
      const lastOk = ok.length ? ok[ok.length - 1] : null;
      const bad = rows.filter((m) => m.status !== 'SUCCESS').sort((a, b) => +new Date(b.status_changed_at ?? b.created_at) - +new Date(a.status_changed_at ?? a.created_at))[0];
      const badOpen = bad && (!lastOk || +new Date(bad.status_changed_at ?? bad.created_at) > +new Date(lastOk.created_at)) ? bad : null;
      return { got, lastOk, badOpen, full: due > 0 && got >= due - 0.005 };
    };
    const staff = viewer.kind === 'STAFF';
    const perms = staff ? (viewer as { actor: StaffContext }).actor.permissions : [];
    const draft = g.status === 'DRAFT';
    const today = todayIst();
    const moved = (await movedStageDates(this.pool, [dealId], today)).get(dealId);
    const amount = num(g.amount);
    const s = await this.settings.view();
    const rate = amount ? slabRate(s.slabs, 'GPI', amount) : null;
    return {
      project: { id: g.project_id, name: g.name, location: g.location, tenureMonths: g.tenure_months, paymentTerms: g.payment_terms, projectValue: num(g.project_value) },
      amount, commission: rate !== null && amount ? { ratePercent: rate, amount: round2((amount * rate) / 100) } : null,
      stages: stages.rows.map((x) => {
        const m = moneyState(paid.rows.filter((r) => r.kind === 'STAGE_PAYMENT' && r.stage_no === x.stage_no), Number(x.amount));
        const row = m.badOpen ?? m.lastOk;
        const at = moved?.get(x.stage_no) ?? { dueDate: day(x.due_date)!, endDate: day(x.end_date)! }; // after Admin's date changes
        return {
          stageNo: x.stage_no, percent: num(x.percent), amount: num(x.amount), dueDate: at.dueDate, endDate: at.endDate, committed: x.committed,
          paidAmount: m.got > 0 ? m.got : null, paidOn: m.lastOk ? day(m.lastOk.paid_on) : null,
          payment: row ? { status: row.status, amount: num(row.amount), on: day(row.paid_on), note: row.note, proofFileId: row.receipt_file_id } : null,
          state: m.full ? 'PAID' : m.badOpen ? m.badOpen.status : m.got > 0 ? 'PART_PAID'
            : !x.committed ? 'NOT_COMMITTED' : at.endDate < today ? 'OVERDUE' : at.dueDate <= today ? 'DUE' : 'UPCOMING',
        };
      }),
      returns: returns.rows.map((r) => {
        const m = moneyState(paid.rows.filter((p) => p.kind === 'RETURN_PAYOUT' && p.return_id === r.id), Number(r.amount));
        const viaIrm = irmPaid.find((p) => p.return_id === r.id);
        const got = round2(m.got + Number(viaIrm?.gross ?? 0));
        const full = Number(r.amount) > 0 && got >= Number(r.amount) - 0.005;
        const row = m.badOpen ?? m.lastOk;
        const lastPaid = [m.lastOk ? day(m.lastOk.paid_on) : null, viaIrm ? day(viaIrm.paid_on) : null].filter(Boolean).sort().pop() ?? null;
        return {
          id: r.id, yearNo: r.year_no, rowType: r.row_type, dueDate: day(r.due_date), kind: r.kind, value: num(r.value), amount: num(r.amount), note: r.note,
          state: full ? 'PAID' : m.badOpen ? m.badOpen.status : got > 0 ? 'PART_PAID' : day(r.due_date)! <= today ? 'DUE' : 'UPCOMING', paidOn: full ? lastPaid : null,
          paidAmount: got > 0 ? got : null,
          payment: row ? { status: row.status, amount: num(row.amount), on: day(row.paid_on), note: row.note, proofFileId: row.receipt_file_id } : null,
        };
      }),
      coInvestors: people.rows.map((x) => {
        const mine = files.rows.filter((f) => f.co_investor_id === x.id);
        const kycOf = (item: string) => {
          const f = mine.find((m) => m.kind === CO_KINDS[item]);
          const k = kyc.rows.find((r) => r.subject === x.id && r.item === item && f && r.file_id === f.id);
          return { status: k ? k.status : f ? 'PENDING' : 'MISSING', note: k?.status === 'REJECTED' || staff ? k?.note ?? null : null, ...(staff ? { checkedBy: k?.full_name ?? null } : {}) };
        };
        return {
          id: x.id, fullName: x.full_name, mobile: x.mobile_e164 ? x.mobile_e164.replace(/^\+91/, '') : null, relation: x.relation, sharePercent: num(x.share_percent),
          panNumber: x.pan_number, isAdult: x.is_adult, consent: x.consent, email: x.email, acceptedAt: x.accepted_at, acceptedAmount: num(x.accepted_amount),
          nominee: { fullName: x.nominee_name, relation: x.nominee_relation, mobile: x.nominee_mobile_e164 ? x.nominee_mobile_e164.replace(/^\+91/, '') : null },
          files: mine.map((f) => ({
            id: f.id, kind: f.kind, name: f.original_filename, sizeBytes: f.size_bytes, mimeType: f.mime_type, aadhaarLast4: f.aadhaar_last4,
            canOpen: canOpen(f.kind, staff ? { kind: 'STAFF', permissions: perms, isOwner: false, isDraft: false } : { kind: 'PARTNER', permissions: [], isOwner: true, isDraft: draft }),
          })),
          kyc: { PHOTO: kycOf('PHOTO'), AADHAAR: kycOf('AADHAAR'), PAN: kycOf('PAN') },
        };
      }),
      ...(staff ? {
        openBefore: Math.max(0, Number(g.project_value) - (await this.invested(this.pool, g.project_id, dealId))),
        openAfter: Math.max(0, Number(g.project_value) - (await this.invested(this.pool, g.project_id, dealId)) - (amount ?? 0)),
        canSchedule: perms.includes(PRM_PERMISSION.scheduleManage) && SCHEDULE_OPEN.includes(g.status),
        canRecordPayments: perms.includes(PRM_PERMISSION.recordPayments),
        modes: MODES,
      } : {}),
    };
  }

  /** The partner's Payments page: each investment's stages, returns (with co-investor split). */
  async partnerInvestments(partnerId: string) {
    const { rows } = await this.pool.query(
      `SELECT d.id, d.deal_code, d.title, d.status FROM prm.deals d WHERE d.growth_partner_id = $1 AND d.deal_type = 'GPI' AND d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN') ORDER BY d.submitted_at DESC`,
      [partnerId],
    );
    const out = [];
    for (const r of rows) {
      const x = (await this.extras(r.id, { kind: 'PARTNER' }))!;
      out.push({ dealId: r.id, dealCode: r.deal_code, title: r.title, status: r.status, amount: x.amount, stages: x.stages, returns: x.returns,
        coInvestors: x.coInvestors.map((p) => ({ fullName: p.fullName, sharePercent: p.sharePercent })) });
    }
    return out;
  }
}
