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
import { checkUpload } from '../partners/uploads';
import { inTx } from '../prm/prm-gpl.service';
import { irmSettings } from './irm-book';
import { Upload } from './irm-files.service';
import { Check, assertProjectScope } from './irm-pipeline.service';
import { CHUNK_BYTES, IrmProofService, mediaView } from './irm-proof.service';
import { distanceM } from './irm-stamp';
import { addDays, dayText, todayIst, ymd } from './irm-status';
import { watermark } from './irm-watermark';

type Db = Pool | PoolClient;
export const MATERIAL_UNITS = ['bags', 'tonnes', 'kg', 'cubic metres', 'loads', 'numbers', 'metres', 'litres'] as const;
export const QUALITY_KIND: Record<string, string> = { CUBE_TEST: 'Cube test', STEEL_CERTIFICATE: 'Steel certificate', SOIL_REPORT: 'Soil report', OTHER: 'Other test' };
const FILE_MAX = 10 * 1024 * 1024;
const MAX_MATERIAL_PHOTOS = 3;
const day = (v: unknown): string | null => (v ? ymd(v) : null);
const num = (v: unknown): number => Number(v ?? 0);

/**
 * IRM Phase 4 — material arrivals and quality records (PRD 4.5, FR-MAT-01..03; screens M06, I05).
 * A PM logs an arrival with material (from the Admin list), quantity, unit, supplier, the invoice or challan and a live
 * site photo (same camera, GPS and boundary checks as a site update). Investors see material, quantity, date, milestone
 * and the stamped photo only: supplier, invoice and notes never leave SGK. Quality records (cube test, steel certificate,
 * soil report) are shown to investors only when marked so, with the report as a watermarked view-only copy.
 */
@Injectable()
export class IrmMaterialsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(UPLOAD_SCANNER) private readonly scanner: UploadScanner,
    private readonly links: FileLinkService,
    private readonly audit: AuditService,
    private readonly proof: IrmProofService,
  ) {}

  private record(actor: StaffContext, meta: RequestMeta, action: string, projectId: string, extra: Record<string, unknown>, c?: PoolClient) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_project', entityId: projectId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  /** The Admin material list (IRM settings) and the units a quantity can be in. */
  async options() {
    const v = (await this.pool.query(`SELECT value FROM platform.system_settings WHERE key = 'irm_material_list'`)).rows[0]?.value;
    return { materials: Array.isArray(v) ? v.map(String) : [], units: [...MATERIAL_UNITS], qualityKinds: Object.entries(QUALITY_KIND).map(([code, label]) => ({ code, label })) };
  }

  /** Stores an invoice / challan or a quality report in the IRM file store (scanned, fail closed). */
  private async storeFile(c: PoolClient, actor: StaffContext, projectId: string, kind: 'MATERIAL_INVOICE' | 'QUALITY_REPORT', file: Upload, field: string): Promise<string> {
    const checked = await checkUpload(file, ['PDF', 'JPEG', 'PNG'], FILE_MAX, this.scanner, 'PROFILE').catch((e) => {
      if (e instanceof ApiError && (e.code === 'FILE_INVALID' || e.code === 'FILE_TOO_LARGE')) throw new ApiError('VALIDATION_FAILED', { fields: { [field]: 'Use a PDF, JPEG or PNG up to 10 MB' } });
      throw e;
    });
    if (kind === 'QUALITY_REPORT') {
      // Investors may get a watermarked copy, so a report that cannot be stamped is refused now.
      await watermark(checked.content, checked.mimeType, 'SGK check').catch(() => {
        throw new ApiError('VALIDATION_FAILED', { fields: { [field]: 'This file could not be opened. Save it again as PDF or JPEG and upload it.' } });
      });
    }
    const id = randomUUID();
    const key = `irm/${projectId}/${id}`;
    await this.storage.put(key, checked.content);
    await c.query(
      `INSERT INTO irm.files (id, project_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'STAFF', $9)`,
      [id, projectId, kind, key, checked.mimeType, checked.originalFilename, checked.sizeBytes, checked.sha256, actor.staffId]);
    return id;
  }

  private async milestoneOf(db: Db, projectId: string, milestoneId: unknown, fields: Record<string, string>): Promise<string | null> {
    if (milestoneId === undefined || milestoneId === null || milestoneId === '') return null;
    if (typeof milestoneId !== 'string' || !UUID_RE.test(milestoneId)
      || !(await db.query('SELECT 1 FROM irm.milestones m JOIN irm.phases p ON p.id = m.phase_id WHERE m.id = $1 AND p.project_id = $2', [milestoneId, projectId])).rowCount) {
      fields.milestoneId = 'Choose a milestone of this project';
      return null;
    }
    return milestoneId;
  }

  // ---------------------------------------------------------------- M06 Log material (PM / staff)
  async create(actor: StaffContext, body: Record<string, unknown>, invoice: Upload | undefined, meta: RequestMeta) {
    const projectId = typeof body.projectId === 'string' && UUID_RE.test(body.projectId) ? body.projectId : null;
    if (!projectId) throw new ApiError('NOT_FOUND');
    await assertProjectScope(this.pool, actor, projectId);
    const { materials } = await this.options();
    const ck = new Check();
    const material = ck.text(body, 'material', 'material', 80);
    if (material && !materials.includes(material)) ck.fields.material = 'Choose a material from the list';
    const quantity = ck.num(body, 'quantity', 'quantity', 0.01, 10_000_000);
    const unit = typeof body.unit === 'string' && (MATERIAL_UNITS as readonly string[]).includes(body.unit) ? body.unit : null;
    if (!unit) ck.fields.unit = 'Choose the unit';
    // Supplier and the invoice or challan are required (M06); both stay inside SGK.
    const supplier = ck.text(body, 'supplier', 'supplier', 120);
    if (!invoice) ck.fields.invoice = 'Attach the invoice or delivery challan';
    const note = ck.text(body, 'note', 'note', 300, false);
    const today = todayIst();
    const arrivedOn = ck.day(body, 'arrivedOn', 'arrival date', true);
    if (arrivedOn && (arrivedOn > today || arrivedOn < addDays(today, -30))) ck.fields.arrivedOn = 'Choose a date in the last 30 days';
    const milestoneId = await this.milestoneOf(this.pool, projectId, body.milestoneId, ck.fields);
    ck.done();
    return inTx(this.pool, async (c) => {
      if (!(await c.query('SELECT 1 FROM irm.project_settings WHERE project_id = $1', [projectId])).rowCount) throw new ApiError('NOT_FOUND');
      const fileId = await this.storeFile(c, actor, projectId, 'MATERIAL_INVOICE', invoice!, 'invoice');
      const id = (await c.query(
        `INSERT INTO irm.material_arrivals (project_id, milestone_id, material, quantity, unit, supplier, invoice_file_id, arrived_on, note, logged_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [projectId, milestoneId, material, quantity, unit, supplier, fileId, arrivedOn, note, actor.staffId])).rows[0].id;
      await this.record(actor, meta, 'IRM_MATERIAL_LOGGED', projectId, { after: { materialId: id, material, quantity, unit, arrivedOn, milestoneId, invoice: !!fileId } }, c);
      return { id };
    });
  }

  /** The site photo of an arrival: live capture inside the boundary (no exception for materials), at most 3. */
  async initPhoto(actor: StaffContext, materialId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(materialId)) throw new ApiError('NOT_FOUND');
    const st = await irmSettings(this.pool);
    const cap = this.proof.captureChecks({ ...body, kind: 'PHOTO' }, st);
    return inTx(this.pool, async (c) => {
      const a = (await c.query(
        `SELECT a.id, a.project_id, a.logged_by, a.created_at, p.name AS project_name, p.latitude, p.longitude, s.geofence_radius_m
           FROM irm.material_arrivals a JOIN prm.projects p ON p.id = a.project_id JOIN irm.project_settings s ON s.project_id = a.project_id
          WHERE a.id = $1 AND a.removed_at IS NULL FOR UPDATE OF a`, [materialId])).rows[0];
      if (!a) throw new ApiError('NOT_FOUND');
      await assertProjectScope(c, actor, a.project_id);
      if (a.logged_by !== actor.staffId) throw new ApiError('FORBIDDEN', {}, 'Only the person who logged this arrival can add its photos.');
      if (a.latitude === null || a.longitude === null) throw new ApiError('VALIDATION_FAILED', { fields: { location: 'The site pin is not set yet. Ask Admin to set it in Projects (PRM).' } });
      const dist = distanceM(cap.lat, cap.lng, Number(a.latitude), Number(a.longitude));
      if (dist > a.geofence_radius_m) {
        throw new ApiError('VALIDATION_FAILED', { fields: { location: `You are ${dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${dist} m`} from ${a.project_name}. Take the material photo at the site.` }, reason: 'OUTSIDE_SITE', distanceM: dist, radius: a.geofence_radius_m });
      }
      const count = Number((await c.query(`SELECT count(*) AS n FROM irm.media WHERE material_id = $1 AND removed_at IS NULL`, [materialId])).rows[0].n);
      if (count >= MAX_MATERIAL_PHOTOS) throw new ApiError('VALIDATION_FAILED', { fields: { kind: `An arrival can have at most ${MAX_MATERIAL_PHOTOS} photos` } });
      const chunks = Math.ceil(cap.size / CHUNK_BYTES);
      const id = (await c.query(
        `INSERT INTO irm.media (project_id, material_id, kind, mime_type, size_bytes, chunks_expected, captured_at_device, captured_at, client_now, time_gap_s,
                                latitude, longitude, accuracy_m, distance_m, inside_geofence, duration_s, device, uploaded_by)
         VALUES ($1, $2, 'PHOTO', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, NULL, $14, $15) RETURNING id`,
        [a.project_id, materialId, cap.mime, cap.size, chunks, cap.capturedDevice, cap.captured, cap.clientNow, cap.gapS,
          cap.lat.toFixed(6), cap.lng.toFixed(6), cap.acc.toFixed(1), dist,
          typeof body.device === 'string' ? body.device.slice(0, 200) : (meta.userAgent ?? '').slice(0, 200), actor.staffId])).rows[0].id;
      return { mediaId: id, chunkBytes: CHUNK_BYTES, chunks, inside: true, distanceM: dist };
    });
  }

  /** Staff list for a project (A02 / M02 Materials): everything, supplier and invoice included. */
  async staffList(actor: StaffContext, projectId: string) {
    if (!UUID_RE.test(projectId)) throw new ApiError('NOT_FOUND');
    await assertProjectScope(this.pool, actor, projectId);
    const st = await irmSettings(this.pool);
    const rows = (await this.pool.query(
      `SELECT a.*, m.name AS milestone_name, u.full_name AS logged_by_name FROM irm.material_arrivals a
         LEFT JOIN irm.milestones m ON m.id = a.milestone_id JOIN identity.staff_users u ON u.id = a.logged_by
        WHERE a.project_id = $1 AND a.removed_at IS NULL ORDER BY a.arrived_on DESC, a.created_at DESC LIMIT 200`, [projectId])).rows;
    const media = rows.length ? (await this.pool.query(
      `SELECT m.*, f.storage_key AS stamped_key, f.mime_type AS stamped_mime FROM irm.media m LEFT JOIN irm.files f ON f.id = m.stamped_file_id
        WHERE m.material_id = ANY($1::uuid[]) AND m.removed_at IS NULL ORDER BY m.captured_at`, [rows.map((r) => r.id)])).rows : [];
    const quality = (await this.pool.query(
      `SELECT q.*, m.name AS milestone_name, u.full_name AS recorded_by_name FROM irm.quality_records q
         LEFT JOIN irm.milestones m ON m.id = q.milestone_id JOIN identity.staff_users u ON u.id = q.recorded_by
        WHERE q.project_id = $1 AND q.removed_at IS NULL ORDER BY q.tested_on DESC, q.created_at DESC`, [projectId])).rows;
    return {
      arrivals: rows.map((a) => ({
        id: a.id, material: a.material, quantity: num(a.quantity), unit: a.unit, supplier: a.supplier, hasInvoice: !!a.invoice_file_id, arrivedOn: day(a.arrived_on)!,
        note: a.note, milestoneId: a.milestone_id, milestoneName: a.milestone_name, loggedBy: a.logged_by_name, loggedById: a.logged_by, createdAt: new Date(a.created_at).toISOString(),
        photos: media.filter((m) => m.material_id === a.id).map((m) => ({
          ...mediaView(m, st), url: m.processing === 'DONE' && m.stamped_key ? this.links.create(m.stamped_key, m.stamped_mime).url : null,
        })),
      })),
      quality: quality.map((q) => this.qualityRow(q, true)),
    };
  }

  private qualityRow(q: Record<string, any>, staff: boolean) {
    return {
      id: q.id, kind: q.kind, kindLabel: QUALITY_KIND[q.kind], title: q.title, result: q.result, passed: q.passed as boolean | null, testedOn: day(q.tested_on)!,
      milestoneName: q.milestone_name ?? null, hasReport: !!q.file_id,
      ...(staff ? { investorVisible: q.investor_visible as boolean, recordedBy: q.recorded_by_name as string } : {}),
    };
  }

  async invoiceLink(actor: StaffContext, materialId: string) {
    if (!UUID_RE.test(materialId)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(
      `SELECT a.project_id, f.storage_key, f.mime_type FROM irm.material_arrivals a JOIN irm.files f ON f.id = a.invoice_file_id WHERE a.id = $1`, [materialId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    await assertProjectScope(this.pool, actor, r.project_id);
    return this.links.create(r.storage_key, r.mime_type);
  }

  /** Admin removes a wrong entry (it disappears for investors); the row stays for the audit trail. */
  async remove(actor: StaffContext, materialId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(materialId)) throw new ApiError('NOT_FOUND');
    const ck = new Check();
    const reason = ck.text(body, 'reason', 'reason', 300);
    ck.done();
    return inTx(this.pool, async (c) => {
      const a = (await c.query('SELECT project_id, material, quantity, unit FROM irm.material_arrivals WHERE id = $1 AND removed_at IS NULL FOR UPDATE', [materialId])).rows[0];
      if (!a) throw new ApiError('NOT_FOUND');
      await assertProjectScope(c, actor, a.project_id);
      await c.query('UPDATE irm.material_arrivals SET removed_at = now(), removed_by = $2, remove_reason = $3 WHERE id = $1', [materialId, actor.staffId, reason]);
      await this.record(actor, meta, 'IRM_MATERIAL_REMOVED', a.project_id, { before: { materialId, material: a.material, quantity: num(a.quantity), unit: a.unit }, after: { reason } }, c);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- quality records
  async createQuality(actor: StaffContext, body: Record<string, unknown>, report: Upload | undefined, meta: RequestMeta) {
    const projectId = typeof body.projectId === 'string' && UUID_RE.test(body.projectId) ? body.projectId : null;
    if (!projectId) throw new ApiError('NOT_FOUND');
    await assertProjectScope(this.pool, actor, projectId);
    const ck = new Check();
    const kind = typeof body.kind === 'string' && QUALITY_KIND[body.kind] ? body.kind : null;
    if (!kind) ck.fields.kind = 'Choose the kind of test';
    const title = ck.text(body, 'title', 'name of the test', 120);
    const result = ck.text(body, 'result', 'result', 200);
    const passed = body.passed === true || body.passed === 'true' ? true : body.passed === false || body.passed === 'false' ? false : null;
    const testedOn = ck.day(body, 'testedOn', 'test date', true);
    if (testedOn && testedOn > todayIst()) ck.fields.testedOn = 'The test date cannot be in the future';
    const visible = body.investorVisible === true || body.investorVisible === 'true';
    const milestoneId = await this.milestoneOf(this.pool, projectId, body.milestoneId, ck.fields);
    let materialId: string | null = null;
    if (typeof body.materialId === 'string' && body.materialId) {
      if (!UUID_RE.test(body.materialId) || !(await this.pool.query('SELECT 1 FROM irm.material_arrivals WHERE id = $1 AND project_id = $2 AND removed_at IS NULL', [body.materialId, projectId])).rowCount) ck.fields.materialId = 'Choose an arrival of this project';
      else materialId = body.materialId;
    }
    if (visible && !report) ck.fields.report = 'Attach the report to show it to investors';
    ck.done();
    return inTx(this.pool, async (c) => {
      if (!(await c.query('SELECT 1 FROM irm.project_settings WHERE project_id = $1', [projectId])).rowCount) throw new ApiError('NOT_FOUND');
      const fileId = report ? await this.storeFile(c, actor, projectId, 'QUALITY_REPORT', report, 'report') : null;
      const id = (await c.query(
        `INSERT INTO irm.quality_records (project_id, milestone_id, material_id, kind, title, result, passed, tested_on, file_id, investor_visible, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [projectId, milestoneId, materialId, kind, title, result, passed, testedOn, fileId, visible, actor.staffId])).rows[0].id;
      await this.record(actor, meta, 'IRM_QUALITY_RECORDED', projectId, { after: { qualityId: id, kind, title, result, passed, testedOn, investorVisible: visible } }, c);
      return { id };
    });
  }

  /** Show or hide a quality record for investors (needs a report to show). */
  async setQualityVisible(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const visible = body.investorVisible === true;
    return inTx(this.pool, async (c) => {
      const q = (await c.query('SELECT project_id, file_id, investor_visible FROM irm.quality_records WHERE id = $1 AND removed_at IS NULL FOR UPDATE', [id])).rows[0];
      if (!q) throw new ApiError('NOT_FOUND');
      await assertProjectScope(c, actor, q.project_id);
      if (visible && !q.file_id) throw new ApiError('VALIDATION_FAILED', { fields: { investorVisible: 'Attach the report first' } });
      await c.query('UPDATE irm.quality_records SET investor_visible = $2 WHERE id = $1', [id, visible]);
      await this.record(actor, meta, 'IRM_QUALITY_VISIBILITY', q.project_id, { before: { qualityId: id, investorVisible: q.investor_visible }, after: { qualityId: id, investorVisible: visible } }, c);
      return { ok: true };
    });
  }

  async qualityReportLink(actor: StaffContext, id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(
      `SELECT q.project_id, f.storage_key, f.mime_type FROM irm.quality_records q JOIN irm.files f ON f.id = q.file_id WHERE q.id = $1`, [id])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    await assertProjectScope(this.pool, actor, r.project_id);
    return this.links.create(r.storage_key, r.mime_type);
  }

  // ---------------------------------------------------------------- I05 Materials tab (investor)
  private async investorProject(investorId: string, dealId: string): Promise<string> {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(
      `SELECT g.project_id FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE h.investor_id = $1 AND h.deal_id = $2 LIMIT 1`, [investorId, dealId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    return r.project_id;
  }

  /** FR-MAT-03: material, quantity, date and site photo only (an arrival shows once its photo is stamped). */
  async forInvestor(investorId: string, dealId: string) {
    const projectId = await this.investorProject(investorId, dealId);
    const rows = (await this.pool.query(
      `SELECT a.id, a.material, a.quantity, a.unit, a.arrived_on, m.name AS milestone_name FROM irm.material_arrivals a LEFT JOIN irm.milestones m ON m.id = a.milestone_id
        WHERE a.project_id = $1 AND a.removed_at IS NULL
          AND EXISTS (SELECT 1 FROM irm.media x WHERE x.material_id = a.id AND x.removed_at IS NULL AND x.processing = 'DONE')
        ORDER BY a.arrived_on DESC, a.created_at DESC LIMIT 200`, [projectId])).rows;
    const media = rows.length ? (await this.pool.query(
      `SELECT id, material_id, captured_at FROM irm.media WHERE material_id = ANY($1::uuid[]) AND removed_at IS NULL AND processing = 'DONE' ORDER BY captured_at`,
      [rows.map((r) => r.id)])).rows : [];
    const quality = (await this.pool.query(
      `SELECT q.*, m.name AS milestone_name FROM irm.quality_records q LEFT JOIN irm.milestones m ON m.id = q.milestone_id
        WHERE q.project_id = $1 AND q.removed_at IS NULL AND q.investor_visible ORDER BY q.tested_on DESC`, [projectId])).rows;
    // I05 tiles: deliveries this month (IST) and what has arrived so far per material, in the unit it was logged in.
    const shown = `a.project_id = $1 AND a.removed_at IS NULL AND EXISTS (SELECT 1 FROM irm.media x WHERE x.material_id = a.id AND x.removed_at IS NULL AND x.processing = 'DONE')`;
    const month = todayIst().slice(0, 7);
    const [monthCount, sums] = await Promise.all([
      this.pool.query(`SELECT count(*)::int AS n FROM irm.material_arrivals a WHERE ${shown} AND to_char(a.arrived_on, 'YYYY-MM') = $2`, [projectId, month]),
      this.pool.query(`SELECT a.material, a.unit, sum(a.quantity) AS q FROM irm.material_arrivals a WHERE ${shown} GROUP BY a.material, a.unit ORDER BY sum(a.quantity) DESC, a.material`, [projectId]),
    ]);
    return {
      summary: { thisMonth: monthCount.rows[0].n as number, totals: sums.rows.map((r) => ({ material: r.material as string, unit: r.unit as string, quantity: num(r.q) })) },
      arrivals: rows.map((a) => ({
        id: a.id, material: a.material, quantity: num(a.quantity), unit: a.unit, arrivedOn: day(a.arrived_on)!, milestoneName: a.milestone_name ?? null,
        photos: media.filter((m) => m.material_id === a.id).map((m) => ({ id: m.id, capturedAt: new Date(m.captured_at).toISOString() })),
      })),
      quality: quality.map((q) => this.qualityRow(q, false)),
    };
  }

  /** The quality report as a watermarked, view-only copy, for an investor in that project. */
  async investorReport(investorId: string, id: string): Promise<{ body: Buffer; mimeType: string; name: string }> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const q = (await this.pool.query(
      `SELECT q.title, f.storage_key, f.mime_type, i.full_name FROM irm.quality_records q JOIN irm.files f ON f.id = q.file_id JOIN irm.investors i ON i.id = $2
        WHERE q.id = $1 AND q.investor_visible AND q.removed_at IS NULL
          AND EXISTS (SELECT 1 FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE h.investor_id = $2 AND g.project_id = q.project_id)`,
      [id, investorId])).rows[0];
    if (!q) throw new ApiError('NOT_FOUND');
    const out = await watermark(await this.storage.get(q.storage_key), q.mime_type, `SGK · view only · ${q.full_name} · ${dayText(todayIst())}`);
    return { ...out, name: `${q.title}.${out.mimeType === 'application/pdf' ? 'pdf' : 'jpg'}` };
  }

}
