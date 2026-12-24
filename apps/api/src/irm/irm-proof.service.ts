import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { FileLinkService } from '../files/file-links';
import { ScannerUnavailableError, UPLOAD_SCANNER, UploadScanner } from '../files/upload-scanner';
import { IrmNotice } from '../notifications/notification.service';
import { inTx } from '../prm/prm-gpl.service';
import { IrmSettings, irmSettings } from './irm-book';
import { Upload } from './irm-files.service';
import { IRM_PERMISSION } from './irm-permissions';
import { approvalClears, loadPipelines } from './irm-pipeline';
import { Check, assertProjectScope, isPm } from './irm-pipeline.service';
import { IrmMediaProcessor } from './irm-media.processor';
import { distanceM } from './irm-stamp';
import { todayIst } from './irm-status';

type Db = Pool | PoolClient;
export const CHUNK_BYTES = 5 * 1024 * 1024;
const MAX_BYTES = { PHOTO: 25 * 1024 * 1024, VIDEO: 250 * 1024 * 1024 } as const;
const MIME = { PHOTO: ['image/jpeg', 'image/png', 'image/webp'], VIDEO: ['video/mp4', 'video/webm', 'video/quicktime'] } as const;
export const UPDATE_LABEL: Record<string, string> = { DRAFT: 'Draft', WAITING: 'Waiting to publish', SENT_BACK: 'Sent back', PUBLISHED: 'Published', REJECTED: 'Rejected' };

/** What the file really is, from its first bytes (a renamed file is refused). */
function sniff(b: Buffer): { kind: 'PHOTO' | 'VIDEO'; mime: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: 'PHOTO', mime: 'image/jpeg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'PHOTO', mime: 'image/png' };
  if (b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return { kind: 'PHOTO', mime: 'image/webp' };
  if (b.length > 12 && b.subarray(4, 8).toString() === 'ftyp') return { kind: 'VIDEO', mime: b.subarray(8, 10).toString() === 'qt' ? 'video/quicktime' : 'video/mp4' };
  if (b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3) return { kind: 'VIDEO', mime: 'video/webm' };
  return null;
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** One media row as screens see it (never the storage keys). */
export function mediaView(m: Record<string, any>, s: Pick<IrmSettings, 'proofClockGapMinutes'>) {
  return {
    id: m.id, kind: m.kind as 'PHOTO' | 'VIDEO', processing: m.processing as string, failureReason: m.failure_reason,
    capturedAt: iso(m.captured_at)!, receivedAt: iso(m.received_at), timeGapS: m.time_gap_s as number,
    clockFlag: Math.abs(m.time_gap_s) > s.proofClockGapMinutes * 60,
    offline: !!m.received_at && new Date(m.received_at).getTime() - new Date(m.captured_at).getTime() > 15 * 60_000,
    source: m.source as 'CAMERA' | 'GALLERY',
    latitude: Number(m.latitude), longitude: Number(m.longitude), accuracyM: Number(m.accuracy_m), distanceM: m.distance_m as number | null, inside: m.inside_geofence as boolean,
    durationS: num(m.duration_s), stamped: !!m.stamped_file_id && m.stamped_file_id !== m.original_file_id,
  };
}

/**
 * IRM Phase 3 — site proof (FR-PROOF-01..08, Architecture §5). A Project Manager posts an update on a milestone of an
 * assigned project; photos and videos come from the in-app camera or the phone's gallery, always with the GPS and time of
 * the capture (gallery: of the upload). They are uploaded in 5 MB chunks, checked (24 h, duplicate fingerprint, real file
 * type, phone clock), scanned and stamped, then reviewed: Admin / Sub Admin publish, send back or reject. No location is
 * refused: distance from the pin and GPS accuracy are recorded and shown to the reviewer. Publishing tells the project's investors and Growth Partners.
 */
@Injectable()
export class IrmProofService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(UPLOAD_SCANNER) private readonly scanner: UploadScanner,
    private readonly links: FileLinkService,
    private readonly audit: AuditService,
    private readonly processor: IrmMediaProcessor,
  ) {}

  private record(actor: StaffContext, meta: RequestMeta, action: string, projectId: string, extra: Record<string, unknown>, c?: PoolClient) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_project', entityId: projectId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  private async updateRow(db: Db, id: string, lock = false) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const u = (await db.query(
      `SELECT u.*, m.name AS milestone_name, m.status AS milestone_status, ph.name AS phase_name, p.name AS project_name, s.auto_publish, s.geofence_radius_m,
              p.latitude, p.longitude, st.full_name AS posted_by_name
         FROM irm.site_updates u JOIN irm.milestones m ON m.id = u.milestone_id JOIN irm.phases ph ON ph.id = m.phase_id
         JOIN prm.projects p ON p.id = u.project_id JOIN irm.project_settings s ON s.project_id = u.project_id
         JOIN identity.staff_users st ON st.id = u.posted_by
        WHERE u.id = $1 ${lock ? 'FOR UPDATE OF u' : ''}`, [id])).rows[0];
    if (!u) throw new ApiError('NOT_FOUND');
    return u;
  }

  /** The poster keeps editing their own draft; Admin / Sub Admin may too. */
  private assertEditable(actor: StaffContext, u: Record<string, any>) {
    if (!['DRAFT', 'SENT_BACK'].includes(u.status)) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This update is already sent for review.');
    if (u.posted_by !== actor.staffId && !actor.permissions.includes(IRM_PERMISSION.updatePublish)) throw new ApiError('FORBIDDEN');
  }

  // ---------------------------------------------------------------- PM assignment (FR-PIPE-08)
  async managersPicker() {
    const rows = (await this.pool.query(
      `SELECT u.id, u.full_name, u.mobile_e164, u.totp_confirmed_at IS NOT NULL AS ready FROM identity.staff_users u
         JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id JOIN identity.roles r ON r.id = ur.role_id
        WHERE r.code = 'PROJECT_MANAGER' AND u.is_active AND u.deleted_at IS NULL ORDER BY u.full_name`)).rows;
    return rows.map((r) => ({ staffId: r.id, name: r.full_name, mobile: r.mobile_e164, authenticatorReady: r.ready }));
  }

  async assignManager(actor: StaffContext, projectId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const staffId = typeof body.staffId === 'string' && UUID_RE.test(body.staffId) ? body.staffId : null;
    if (!staffId) throw new ApiError('VALIDATION_FAILED', { fields: { staffId: 'Choose a Project Manager' } });
    return inTx(this.pool, async (c) => {
      if (!(await c.query('SELECT 1 FROM irm.project_settings WHERE project_id = $1', [projectId])).rowCount) throw new ApiError('NOT_FOUND');
      const pm = (await c.query(
        `SELECT u.full_name FROM identity.staff_users u JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id JOIN identity.roles r ON r.id = ur.role_id
          WHERE u.id = $1 AND r.code = 'PROJECT_MANAGER' AND u.is_active AND u.deleted_at IS NULL`, [staffId])).rows[0];
      if (!pm) throw new ApiError('VALIDATION_FAILED', { fields: { staffId: 'Choose an active Project Manager' } });
      await c.query(
        `INSERT INTO irm.project_managers (project_id, staff_user_id, assigned_by) VALUES ($1, $2, $3)
         ON CONFLICT (project_id, staff_user_id) DO UPDATE SET assigned_at = now(), assigned_by = $3, removed_at = NULL, removed_by = NULL
         WHERE irm.project_managers.removed_at IS NOT NULL`, [projectId, staffId, actor.staffId]);
      const project = (await c.query('SELECT name FROM prm.projects WHERE id = $1', [projectId])).rows[0];
      const notice: IrmNotice = { headline: 'New site assigned', message: `You can now post site updates for ${project.name}.`, staffIds: [staffId], staffHref: `/staff/irm/projects/${projectId}` };
      await this.record(actor, meta, 'IRM_PM_ASSIGNED', projectId, { after: { staffId, name: pm.full_name }, metadata: { irmNotice: notice } }, c);
      return { ok: true };
    });
  }

  async removeManager(actor: StaffContext, projectId: string, staffId: string, meta: RequestMeta) {
    if (!UUID_RE.test(projectId) || !UUID_RE.test(staffId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const r = await c.query('UPDATE irm.project_managers SET removed_at = now(), removed_by = $3 WHERE project_id = $1 AND staff_user_id = $2 AND removed_at IS NULL', [projectId, staffId, actor.staffId]);
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
      await this.record(actor, meta, 'IRM_PM_REMOVED', projectId, { before: { staffId } }, c);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- M01 / M02 (PM phone)
  /** M01 My sites: the projects this person may post to, with progress, sent-back and draft updates. */
  async sites(actor: StaffContext) {
    const today = todayIst();
    const rows = (await this.pool.query(
      `SELECT s.project_id, s.kind, p.name, p.location FROM irm.project_settings s JOIN prm.projects p ON p.id = s.project_id
        WHERE s.status = 'ACTIVE' ${isPm(actor) ? 'AND EXISTS (SELECT 1 FROM irm.project_managers pm WHERE pm.project_id = s.project_id AND pm.staff_user_id = $1 AND pm.removed_at IS NULL)' : ''}
        ORDER BY p.name`, isPm(actor) ? [actor.staffId] : [])).rows;
    const pls = await loadPipelines(this.pool, rows.map((r) => r.project_id), today);
    const mine = (await this.pool.query(
      `SELECT u.id, u.project_id, u.status, u.caption, u.review_note, u.updated_at, m.name AS milestone_name, p.name AS project_name
         FROM irm.site_updates u JOIN irm.milestones m ON m.id = u.milestone_id JOIN prm.projects p ON p.id = u.project_id
        WHERE u.posted_by = $1 AND u.status IN ('DRAFT', 'SENT_BACK', 'WAITING') ORDER BY u.updated_at DESC`, [actor.staffId])).rows;
    const name = (await this.pool.query('SELECT full_name FROM identity.staff_users WHERE id = $1', [actor.staffId])).rows[0]?.full_name ?? '';
    const st = await irmSettings(this.pool);
    return {
      name, today,
      // M05 offline banner: shots older than this are refused, so the PM is told to upload within it.
      rules: { maxAgeHours: st.proofMaxAgeHours },
      sites: rows.map((r) => {
        const pl = pls.get(r.project_id)!;
        return {
          projectId: r.project_id, name: r.name, location: r.location, kind: r.kind, progress: pl.progress, inProgress: pl.inProgress, delayed: pl.delayed,
          sentBack: mine.filter((u) => u.project_id === r.project_id && u.status === 'SENT_BACK').length,
          current: pl.current?.phaseName ?? null,
        };
      }),
      updates: mine.map((u) => ({ id: u.id, projectId: u.project_id, projectName: u.project_name, milestoneName: u.milestone_name, status: u.status, statusLabel: UPDATE_LABEL[u.status], caption: u.caption, reviewNote: u.review_note, at: iso(u.updated_at) })),
    };
  }

  /** M02: one site for the PM: pin and boundary (for the camera), milestones with locks, approvals, their own updates. */
  async site(actor: StaffContext, projectId: string) {
    await assertProjectScope(this.pool, actor, projectId);
    const s = (await this.pool.query(
      `SELECT s.*, p.name, p.location, p.latitude, p.longitude FROM irm.project_settings s JOIN prm.projects p ON p.id = s.project_id WHERE s.project_id = $1`, [projectId])).rows[0];
    if (!s) throw new ApiError('NOT_FOUND');
    const today = todayIst();
    const pl = (await loadPipelines(this.pool, [projectId], today)).get(projectId)!;
    const approvals = (await this.pool.query(`SELECT id, name, authority, status, expected_on, approved_on, number FROM irm.approvals WHERE project_id = $1 ORDER BY sort_order, name`, [projectId])).rows;
    const updates = (await this.pool.query(
      `SELECT u.id, u.milestone_id, u.status, u.caption, u.review_note, u.updated_at, u.override_reason, u.exception_reason FROM irm.site_updates u
        WHERE u.project_id = $1 AND u.posted_by = $2 AND u.status IN ('DRAFT', 'SENT_BACK', 'WAITING') ORDER BY u.updated_at DESC`, [projectId, actor.staffId])).rows;
    const st = await irmSettings(this.pool);
    return {
      project: {
        id: projectId, name: s.name, location: s.location, latitude: num(s.latitude), longitude: num(s.longitude), radius: s.geofence_radius_m, autoPublish: s.auto_publish,
      },
      rules: { maxAccuracyM: st.proofMaxAccuracyM, maxVideoSeconds: st.proofMaxVideoSeconds, maxPhotos: st.proofMaxPhotos, maxVideos: st.proofMaxVideos, maxAgeHours: st.proofMaxAgeHours, chunkBytes: CHUNK_BYTES },
      pipeline: pl,
      approvals: approvals.map((a) => ({ id: a.id, name: a.name, authority: a.authority, status: a.status, expectedOn: a.expected_on ? todayOf(a.expected_on) : null, approvedOn: a.approved_on ? todayOf(a.approved_on) : null, number: a.number })),
      updates: updates.map((u) => ({ id: u.id, milestoneId: u.milestone_id, status: u.status, statusLabel: UPDATE_LABEL[u.status], caption: u.caption, reviewNote: u.review_note, at: iso(u.updated_at), exception: u.override_reason ? 'GRANTED' : u.exception_reason ? 'ASKED' : null })),
    };
  }

  // ---------------------------------------------------------------- M04 New update
  async create(actor: StaffContext, body: Record<string, unknown>, meta: RequestMeta) {
    const milestoneId = typeof body.milestoneId === 'string' && UUID_RE.test(body.milestoneId) ? body.milestoneId : null;
    if (!milestoneId) throw new ApiError('VALIDATION_FAILED', { fields: { milestoneId: 'Choose the milestone' } });
    return inTx(this.pool, async (c) => {
      const m = (await c.query(
        `SELECT m.id, m.name, m.status, p.project_id FROM irm.milestones m JOIN irm.phases p ON p.id = m.phase_id WHERE m.id = $1`, [milestoneId])).rows[0];
      if (!m) throw new ApiError('NOT_FOUND');
      await assertProjectScope(c, actor, m.project_id);
      if (m.status === 'NOT_STARTED') {
        const waiting = (await c.query(
          `SELECT a.name, a.status FROM irm.milestone_approvals ma JOIN irm.approvals a ON a.id = ma.approval_id WHERE ma.milestone_id = $1`, [milestoneId])).rows.filter((a) => !approvalClears(a.status));
        if (waiting.length) throw new ApiError('VALIDATION_FAILED', { fields: { milestoneId: `It waits for ${waiting.map((a) => a.name).join(', ')}.` }, locked: true });
      }
      // One open draft per person and milestone: opening "Post update" again continues it.
      const open = (await c.query(`SELECT id FROM irm.site_updates WHERE milestone_id = $1 AND posted_by = $2 AND status IN ('DRAFT', 'SENT_BACK') ORDER BY created_at DESC LIMIT 1`, [milestoneId, actor.staffId])).rows[0];
      if (open) return { id: open.id, existing: true };
      const id = (await c.query(
        `INSERT INTO irm.site_updates (project_id, milestone_id, caption, marks_done, posted_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [m.project_id, milestoneId, typeof body.caption === 'string' ? body.caption.trim().slice(0, 1000) || null : null, body.marksDone === true, actor.staffId])).rows[0].id;
      await this.record(actor, meta, 'IRM_UPDATE_STARTED', m.project_id, { after: { updateId: id, milestoneId, milestone: m.name } }, c);
      return { id, existing: false };
    });
  }

  async patch(actor: StaffContext, id: string, body: Record<string, unknown>) {
    return inTx(this.pool, async (c) => {
      const u = await this.updateRow(c, id, true);
      await assertProjectScope(c, actor, u.project_id);
      this.assertEditable(actor, u);
      const caption = body.caption === undefined ? u.caption : typeof body.caption === 'string' ? body.caption.trim().slice(0, 1000) || null : null;
      const marksDone = body.marksDone === undefined ? u.marks_done : body.marksDone === true;
      await c.query('UPDATE irm.site_updates SET caption = $2, marks_done = $3, updated_at = now() WHERE id = $1', [id, caption, marksDone]);
      return { ok: true };
    });
  }

  /** Staff view of one update (A03 detail, M04): media with check results, links to stamped files, checks summary. */
  async view(actor: StaffContext, id: string) {
    const u = await this.updateRow(this.pool, id);
    await assertProjectScope(this.pool, actor, u.project_id);
    if (isPm(actor) && u.posted_by !== actor.staffId && u.status !== 'PUBLISHED') throw new ApiError('NOT_FOUND');
    const st = await irmSettings(this.pool);
    const media = (await this.pool.query(
      `SELECT m.*, fo.storage_key AS orig_key, fo.mime_type AS orig_mime, fs.storage_key AS stamp_key, fs.mime_type AS stamp_mime
         FROM irm.media m LEFT JOIN irm.files fo ON fo.id = m.original_file_id LEFT JOIN irm.files fs ON fs.id = m.stamped_file_id
        WHERE m.update_id = $1 AND m.removed_at IS NULL ORDER BY m.captured_at`, [id])).rows;
    const canPublish = actor.permissions.includes(IRM_PERMISSION.updatePublish);
    const list = media.map((m) => ({
      ...mediaView(m, st),
      url: m.stamp_key ? this.links.create(m.stamp_key, m.stamp_mime).url : null,
      originalUrl: canPublish && m.orig_key ? this.links.create(m.orig_key, m.orig_mime).url : null,
    }));
    return {
      id: u.id, projectId: u.project_id, projectName: u.project_name, milestoneId: u.milestone_id, milestoneName: u.milestone_name, milestoneStatus: u.milestone_status, phaseName: u.phase_name,
      caption: u.caption, marksDone: u.marks_done, status: u.status, statusLabel: UPDATE_LABEL[u.status], postedBy: u.posted_by_name, postedById: u.posted_by,
      createdAt: iso(u.created_at), submittedAt: iso(u.submitted_at), reviewedAt: iso(u.reviewed_at), reviewNote: u.review_note, publishedAt: iso(u.published_at),
      exception: { reason: u.exception_reason, requestedAt: iso(u.exception_requested_at), distanceM: u.exception_distance_m, granted: u.override_reason, grantedAt: iso(u.override_at) },
      site: { latitude: num(u.latitude), longitude: num(u.longitude), radius: u.geofence_radius_m },
      autoPublish: u.auto_publish,
      media: list,
      checks: checks(list, u.geofence_radius_m, st),
    };
  }

  // ---------------------------------------------------------------- chunked upload (Architecture §5 steps 4–7)
  async initMedia(actor: StaffContext, updateId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const st = await irmSettings(this.pool);
    const { kind, source, mime, size, lat, lng, acc, capturedDevice, captured, clientNow, gapS, durationS } = this.captureChecks(body, st);
    return inTx(this.pool, async (c) => {
      const u = await this.updateRow(c, updateId, true);
      await assertProjectScope(c, actor, u.project_id);
      this.assertEditable(actor, u);
      const { dist, inside } = fromPin(lat, lng, u);
      const count = Number((await c.query(`SELECT count(*) AS n FROM irm.media WHERE update_id = $1 AND kind = $2 AND removed_at IS NULL`, [updateId, kind])).rows[0].n);
      const max = kind === 'PHOTO' ? st.proofMaxPhotos : st.proofMaxVideos;
      if (count >= max) throw new ApiError('VALIDATION_FAILED', { fields: { kind: `An update can have at most ${max} ${kind === 'PHOTO' ? 'photos' : 'videos'}` } });
      const id = (await c.query(
        `INSERT INTO irm.media (project_id, update_id, kind, mime_type, size_bytes, chunks_expected, captured_at_device, captured_at, client_now, time_gap_s,
                                latitude, longitude, accuracy_m, distance_m, inside_geofence, duration_s, device, uploaded_by, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
        [u.project_id, updateId, kind, mime, size, Math.ceil(size / CHUNK_BYTES), capturedDevice, captured, clientNow, gapS,
          lat.toFixed(6), lng.toFixed(6), acc.toFixed(1), dist, inside, kind === 'VIDEO' ? durationS : null,
          typeof body.device === 'string' ? body.device.slice(0, 200) : (meta.userAgent ?? '').slice(0, 200), actor.staffId, source])).rows[0].id;
      return { mediaId: id, chunkBytes: CHUNK_BYTES, chunks: Math.ceil(size / CHUNK_BYTES), inside, distanceM: dist };
    });
  }

  /**
   * The checks every photo or video passes before upload (BR-PROOF-01..03): type and size, GPS present, video length, and the clock check (server minus phone time corrects the capture time; too old is refused).
   * Also used for material arrival photos (Phase 4).
   */
  captureChecks(body: Record<string, unknown>, st: IrmSettings) {
    const ck = new Check();
    const kind = body.kind === 'PHOTO' || body.kind === 'VIDEO' ? body.kind : null;
    if (!kind) ck.fields.kind = 'Choose photo or video';
    // Phones still running the previous version send no source: those are always camera shots.
    const source = body.source === 'GALLERY' ? 'GALLERY' : 'CAMERA';
    const mime = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim().toLowerCase() : '';
    if (kind && !(MIME[kind] as readonly string[]).includes(mime)) ck.fields.mimeType = 'This file type is not accepted';
    const size = Number(body.sizeBytes);
    if (!Number.isInteger(size) || size <= 0 || (kind && size > MAX_BYTES[kind])) ck.fields.sizeBytes = `The file is too large (${kind === 'VIDEO' ? 250 : 25} MB at most)`;
    // Missing is missing, never 0 (Number(null) is 0, a real place in the Atlantic).
    const gps = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(v));
    const lat = gps(body.latitude);
    const lng = gps(body.longitude);
    const acc = gps(body.accuracyM);
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) ck.fields.location = 'Location is missing. Allow location for this app.';
    if (!Number.isFinite(acc) || acc < 0) ck.fields.accuracyM = 'Location accuracy is missing';
    const capturedDevice = typeof body.capturedAt === 'string' ? new Date(body.capturedAt) : null;
    const clientNow = typeof body.clientNow === 'string' ? new Date(body.clientNow) : null;
    if (!capturedDevice || Number.isNaN(capturedDevice.getTime())) ck.fields.capturedAt = 'Capture time is missing';
    if (!clientNow || Number.isNaN(clientNow.getTime())) ck.fields.clientNow = 'Phone time is missing';
    const durationS = body.durationS === undefined || body.durationS === null ? null : Number(body.durationS);
    // Some phones cannot read a gallery video's length; the server measures it when stamping and applies the same limit.
    const lengthUnknown = durationS === null && source === 'GALLERY';
    if (kind === 'VIDEO' && !lengthUnknown && (durationS === null || !Number.isFinite(durationS) || durationS <= 0)) ck.fields.durationS = 'Video length is missing';
    ck.done();
    if (kind === 'VIDEO' && durationS !== null && durationS > st.proofMaxVideoSeconds + 0.5) throw new ApiError('VALIDATION_FAILED', { fields: { durationS: `Videos can be at most ${st.proofMaxVideoSeconds} seconds` } });
    // Clock check: server time minus phone time; the capture time is corrected by it (step 6).
    const now = Date.now();
    const gapS = Math.round((now - clientNow!.getTime()) / 1000);
    const captured = new Date(capturedDevice!.getTime() + gapS * 1000);
    if (now - captured.getTime() > st.proofMaxAgeHours * 3_600_000) throw new ApiError('VALIDATION_FAILED', { fields: { capturedAt: `Captured more than ${st.proofMaxAgeHours} hours ago. Take a fresh photo or video.` }, reason: 'TOO_OLD' });
    if (captured.getTime() - now > 5 * 60_000) throw new ApiError('VALIDATION_FAILED', { fields: { capturedAt: 'The capture time is in the future. Set the phone to automatic date and time.' } });
    return { kind: kind!, source, mime, size, lat, lng, acc: Math.min(acc, 999_999), capturedDevice: capturedDevice!, captured, clientNow: clientNow!, gapS, durationS };
  }

  private async mediaForUpload(c: Db, actor: StaffContext, mediaId: string) {
    if (!UUID_RE.test(mediaId)) throw new ApiError('NOT_FOUND');
    const m = (await c.query('SELECT * FROM irm.media WHERE id = $1 AND removed_at IS NULL', [mediaId])).rows[0];
    if (!m || m.uploaded_by !== actor.staffId) throw new ApiError('NOT_FOUND');
    return m;
  }

  /** PUT a chunk again to resume: the same number replaces what was there. */
  async chunk(actor: StaffContext, mediaId: string, nRaw: string, file: Upload | undefined) {
    const n = Number(nRaw);
    const m = await this.mediaForUpload(this.pool, actor, mediaId);
    if (m.processing !== 'UPLOADING') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This file is already uploaded.');
    if (!Number.isInteger(n) || n < 0 || n >= m.chunks_expected) throw new ApiError('VALIDATION_FAILED', { fields: { n: 'Wrong part number' } });
    if (!file || !file.buffer?.length) throw new ApiError('VALIDATION_FAILED', { fields: { chunk: 'The part is empty' } });
    const expected = n < m.chunks_expected - 1 ? CHUNK_BYTES : m.size_bytes - CHUNK_BYTES * (m.chunks_expected - 1);
    if (file.buffer.length !== expected) throw new ApiError('VALIDATION_FAILED', { fields: { chunk: `This part should be ${expected} bytes` } });
    await this.pool.query(
      `INSERT INTO irm.media_chunks (media_id, n, content) VALUES ($1, $2, $3) ON CONFLICT (media_id, n) DO UPDATE SET content = EXCLUDED.content, created_at = now()`,
      [mediaId, n, file.buffer]);
    return this.uploadState(mediaId, m.chunks_expected);
  }

  private async uploadState(mediaId: string, expected: number) {
    const got = (await this.pool.query('SELECT n FROM irm.media_chunks WHERE media_id = $1 ORDER BY n', [mediaId])).rows.map((r) => r.n as number);
    return { received: got, missing: Array.from({ length: expected }, (_, i) => i).filter((i) => !got.includes(i)) };
  }

  /** Where an upload stands (the phone asks after a dropped connection, then sends only the missing parts). */
  async uploadStatus(actor: StaffContext, mediaId: string) {
    const m = await this.mediaForUpload(this.pool, actor, mediaId);
    return { processing: m.processing, failureReason: m.failure_reason, ...(m.processing === 'UPLOADING' ? await this.uploadState(mediaId, m.chunks_expected) : { received: [], missing: [] }) };
  }

  async complete(actor: StaffContext, mediaId: string, meta: RequestMeta) {
    const st = await irmSettings(this.pool);
    const result = await inTx(this.pool, async (c) => {
      const m = (await c.query('SELECT * FROM irm.media WHERE id = $1 AND removed_at IS NULL FOR UPDATE', [mediaId])).rows[0];
      if (!m || m.uploaded_by !== actor.staffId) throw new ApiError('NOT_FOUND');
      if (m.processing !== 'UPLOADING') return { processing: m.processing };
      const parts = (await c.query('SELECT n, content FROM irm.media_chunks WHERE media_id = $1 ORDER BY n', [mediaId])).rows;
      if (parts.length !== m.chunks_expected) throw new ApiError('VALIDATION_FAILED', { fields: { chunks: 'Some parts are missing' }, ...(await this.uploadState(mediaId, m.chunks_expected)) });
      const content = Buffer.concat(parts.map((p) => p.content as Buffer));
      if (content.length !== m.size_bytes) throw new ApiError('VALIDATION_FAILED', { fields: { chunks: 'The file size does not match' } });
      const refuse = async (reason: string, field: string, text: string) => {
        await c.query(`UPDATE irm.media SET removed_at = now(), failure_reason = $2 WHERE id = $1`, [mediaId, reason]);
        await c.query('DELETE FROM irm.media_chunks WHERE media_id = $1', [mediaId]);
        return { refused: { field, text, reason } };
      };
      // Step 5: within 24 h of capture, a real image / video of the declared kind, never seen before.
      if (Date.now() - new Date(m.captured_at).getTime() > st.proofMaxAgeHours * 3_600_000) {
        return refuse('TOO_OLD', 'capturedAt', `Uploaded more than ${st.proofMaxAgeHours} hours after capture. Take a fresh photo or video.`);
      }
      const real = sniff(content);
      if (!real || real.kind !== m.kind) return refuse('NOT_A_MEDIA_FILE', 'file', m.kind === 'PHOTO' ? 'This is not a photo.' : 'This is not a video.');
      const sha256 = createHash('sha256').update(content).digest('hex');
      if ((await c.query('SELECT 1 FROM irm.media WHERE sha256 = $1', [sha256])).rowCount) return refuse('DUPLICATE', 'file', 'This exact file was uploaded before. Take a fresh photo or video.');
      try {
        const scan = await this.scanner.scan(content, `${m.kind.toLowerCase()}-${mediaId}`);
        if (!scan.clean) return refuse('VIRUS', 'file', 'This file was refused by the virus check.');
      } catch (e) {
        if (e instanceof ScannerUnavailableError) throw new ApiError('UPLOAD_SCAN_UNAVAILABLE', { reason: e.reason });
        throw e;
      }
      const fileId = randomUUID();
      const key = `irm/${m.project_id}/${fileId}`;
      await this.storage.put(key, content);
      await c.query(
        `INSERT INTO irm.files (id, project_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
         VALUES ($1, $2, 'MEDIA_ORIGINAL', $3, $4, $5, $6, $7, 'STAFF', $8)`,
        [fileId, m.project_id, key, real.mime, `${m.kind.toLowerCase()}-${mediaId}`, content.length, sha256, actor.staffId]);
      await c.query(`UPDATE irm.media SET sha256 = $2, original_file_id = $3, mime_type = $4, received_at = now(), processing = 'QUEUED' WHERE id = $1`, [mediaId, sha256, fileId, real.mime]);
      await c.query('DELETE FROM irm.media_chunks WHERE media_id = $1', [mediaId]);
      await this.record(actor, meta, 'IRM_MEDIA_UPLOADED', m.project_id, {
        after: { mediaId, updateId: m.update_id, materialId: m.material_id, kind: m.kind, sha256, distanceM: m.distance_m, inside: m.inside_geofence, timeGapS: m.time_gap_s, source: m.source },
      }, c);
      return { processing: 'QUEUED' };
    });
    if ('refused' in result && result.refused) {
      throw new ApiError('VALIDATION_FAILED', { fields: { [result.refused.field]: result.refused.text }, reason: result.refused.reason });
    }
    this.processor.enqueue(mediaId);
    return result;
  }

  async removeMedia(actor: StaffContext, mediaId: string) {
    return inTx(this.pool, async (c) => {
      const m = await this.mediaForUpload(c, actor, mediaId);
      if (m.update_id) {
        const u = await this.updateRow(c, m.update_id, true);
        this.assertEditable(actor, u);
      }
      // The fingerprint is freed so the same gallery photo can be picked again (the audit log keeps it).
      await c.query('UPDATE irm.media SET removed_at = now(), sha256 = NULL WHERE id = $1', [mediaId]);
      await c.query('DELETE FROM irm.media_chunks WHERE media_id = $1', [mediaId]);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- submit, exception, review (A03)
  async submit(actor: StaffContext, id: string, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const u = await this.updateRow(c, id, true);
      await assertProjectScope(c, actor, u.project_id);
      this.assertEditable(actor, u);
      const fields: Record<string, string> = {};
      if (!u.caption || u.caption.trim().length < 5) fields.caption = 'Write what was done (investors read this)';
      const media = (await c.query(`SELECT kind, processing FROM irm.media WHERE update_id = $1 AND removed_at IS NULL`, [id])).rows;
      if (media.some((m) => m.processing === 'UPLOADING' || m.processing === 'QUEUED')) fields.media = 'Wait until every photo and video has uploaded';
      else if (media.some((m) => m.processing === 'FAILED')) fields.media = 'Remove the item that could not be processed, then send again';
      else if (!media.some((m) => m.kind === 'PHOTO') || !media.some((m) => m.kind === 'VIDEO')) fields.media = 'Add at least 1 photo and 1 video';
      if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
      await c.query(`UPDATE irm.site_updates SET status = 'WAITING', submitted_at = now(), review_note = NULL, updated_at = now() WHERE id = $1`, [id]);
      if (u.auto_publish) {
        await this.doPublish(c, actor, { ...u, status: 'WAITING' }, meta, true);
        return { status: 'PUBLISHED' };
      }
      const notice: IrmNotice = {
        headline: 'Update to publish', message: `${u.project_name} · ${u.milestone_name}: ${u.caption}`.slice(0, 300),
        staffPerm: IRM_PERMISSION.updatePublish, exceptStaffId: actor.staffId, staffHref: `/admin/irm/updates/${id}`,
      };
      await this.record(actor, meta, 'IRM_UPDATE_SUBMITTED', u.project_id, { after: { updateId: id, milestone: u.milestone_name, marksDone: u.marks_done }, metadata: { irmNotice: notice } }, c);
      return { status: 'WAITING' };
    });
  }

  /** "Ask Admin for an exception" from the outside-site screen (M03). */
  async askException(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const reason = ck.text(body, 'reason', 'reason', 300);
    ck.done();
    const dist = Number(body.distanceM);
    return inTx(this.pool, async (c) => {
      const u = await this.updateRow(c, id, true);
      await assertProjectScope(c, actor, u.project_id);
      this.assertEditable(actor, u);
      if (u.override_reason) return { ok: true };
      await c.query('UPDATE irm.site_updates SET exception_reason = $2, exception_requested_at = now(), exception_distance_m = $3, updated_at = now() WHERE id = $1',
        [id, reason, Number.isFinite(dist) && dist >= 0 ? Math.round(dist) : null]);
      const notice: IrmNotice = {
        headline: 'Exception asked', message: `${u.posted_by_name} asks to post ${u.project_name} · ${u.milestone_name} from outside the boundary${Number.isFinite(dist) ? ` (${Math.round(dist)} m away)` : ''}: ${reason}`,
        staffPerm: IRM_PERMISSION.updatePublish, exceptStaffId: actor.staffId, staffHref: `/admin/irm/updates/${id}`,
      };
      await this.record(actor, meta, 'IRM_EXCEPTION_ASKED', u.project_id, { after: { updateId: id, reason, distanceM: dist }, metadata: { irmNotice: notice } }, c);
      return { ok: true };
    });
  }

  /** Admin's one-time exception for one update (FR-PROOF-04): it is audited and the published update shows a badge. */
  async grantException(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const reason = ck.text(body, 'reason', 'reason for the exception', 300);
    ck.done();
    return inTx(this.pool, async (c) => {
      const u = await this.updateRow(c, id, true);
      if (!['DRAFT', 'SENT_BACK'].includes(u.status)) throw new ApiError('INVALID_STATE_TRANSITION');
      await c.query('UPDATE irm.site_updates SET override_reason = $2, override_by = $3, override_at = now(), updated_at = now() WHERE id = $1', [id, reason, actor.staffId]);
      const notice: IrmNotice = { headline: 'Exception granted', message: `${u.project_name} · ${u.milestone_name}: you can capture outside the boundary for this update. ${reason}`, staffIds: [u.posted_by], staffHref: `/staff/irm/updates/${id}` };
      await this.record(actor, meta, 'IRM_EXCEPTION_GRANTED', u.project_id, { after: { updateId: id, reason }, metadata: { irmNotice: notice } }, c);
      return { ok: true };
    });
  }

  async publish(actor: StaffContext, id: string, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const u = await this.updateRow(c, id, true);
      if (u.status !== 'WAITING') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Only an update waiting to publish can be published.');
      await this.doPublish(c, actor, u, meta, false);
      return { ok: true };
    });
  }

  private async doPublish(c: PoolClient, actor: StaffContext, u: Record<string, any>, meta: RequestMeta, auto: boolean) {
    const media = (await c.query(`SELECT kind, processing FROM irm.media WHERE update_id = $1 AND removed_at IS NULL`, [u.id])).rows;
    if (media.some((m) => m.processing !== 'DONE')) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Some files are still being processed.');
    await c.query(`UPDATE irm.site_updates SET status = 'PUBLISHED', published_at = now(), reviewed_by = $2, reviewed_at = now(), updated_at = now() WHERE id = $1`, [u.id, auto ? null : actor.staffId]);
    // The milestone moves with its proof: Done when the update marks it Done (FR-PIPE-05), otherwise In progress.
    const m = (await c.query('SELECT status FROM irm.milestones WHERE id = $1 FOR UPDATE', [u.milestone_id])).rows[0];
    let milestone = m.status as string;
    if (u.marks_done && m.status !== 'DONE') {
      await c.query(`UPDATE irm.milestones SET status = 'DONE', done_at = now(), started_at = coalesce(started_at, now()), hold_reason = NULL, updated_at = now() WHERE id = $1`, [u.milestone_id]);
      milestone = 'DONE';
    } else if (m.status === 'NOT_STARTED') {
      await c.query(`UPDATE irm.milestones SET status = 'IN_PROGRESS', started_at = now(), updated_at = now() WHERE id = $1`, [u.milestone_id]);
      milestone = 'IN_PROGRESS';
    }
    const photos = media.filter((x) => x.kind === 'PHOTO').length;
    const videos = media.length - photos;
    const counts = `${photos} photo${photos === 1 ? '' : 's'}, ${videos} video${videos === 1 ? '' : 's'}`;
    const notice: IrmNotice = {
      headline: `New site update · ${u.project_name}`.slice(0, 150),
      message: `${u.milestone_name}${milestone === 'DONE' && u.marks_done ? ' is done' : ''}: ${u.caption} ${counts}.`.slice(0, 600),
      projectId: u.project_id, investorTab: 'progress', investorPath: `/investor/updates/${u.id}`, partners: true,
      staffIds: [u.posted_by], exceptStaffId: actor.staffId, staffHref: `/staff/irm/updates/${u.id}`,
    };
    await this.record(actor, meta, auto ? 'IRM_UPDATE_AUTO_PUBLISHED' : 'IRM_UPDATE_PUBLISHED', u.project_id, {
      after: { updateId: u.id, milestoneId: u.milestone_id, milestone: u.milestone_name, marksDone: u.marks_done, milestoneStatus: milestone, override: u.override_reason ?? null },
      metadata: { irmNotice: notice },
    }, c);
  }

  async sendBack(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const note = ck.text(body, 'note', 'what to fix (the PM sees it)', 500);
    ck.done();
    return this.review(actor, id, 'SENT_BACK', note!, meta);
  }

  async reject(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const reason = ck.text(body, 'reason', 'reason', 500);
    ck.done();
    return this.review(actor, id, 'REJECTED', reason!, meta);
  }

  private async review(actor: StaffContext, id: string, to: 'SENT_BACK' | 'REJECTED', note: string, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const u = await this.updateRow(c, id, true);
      if (u.status !== 'WAITING') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Only an update waiting to publish can be reviewed.');
      await c.query('UPDATE irm.site_updates SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now() WHERE id = $1', [id, to, note, actor.staffId]);
      const notice: IrmNotice = {
        headline: to === 'SENT_BACK' ? 'Update sent back' : 'Update rejected', message: `${u.project_name} · ${u.milestone_name}: “${note}”`,
        staffIds: [u.posted_by], staffHref: `/staff/irm/updates/${id}`,
      };
      await this.record(actor, meta, to === 'SENT_BACK' ? 'IRM_UPDATE_SENT_BACK' : 'IRM_UPDATE_REJECTED', u.project_id, { after: { updateId: id, note }, metadata: { irmNotice: notice } }, c);
      return { ok: true };
    });
  }

  /** A03 queue: waiting updates oldest first, exception requests, and recent decisions. */
  async queue(actor: StaffContext, q: Record<string, unknown>) {
    const st = await irmSettings(this.pool);
    const status = typeof q.status === 'string' && ['WAITING', 'PUBLISHED', 'SENT_BACK', 'REJECTED'].includes(q.status) ? q.status : 'WAITING';
    const pmFilter = isPm(actor) ? 'AND EXISTS (SELECT 1 FROM irm.project_managers pm WHERE pm.project_id = u.project_id AND pm.staff_user_id = $2 AND pm.removed_at IS NULL)' : '';
    const rows = (await this.pool.query(
      `SELECT u.id, u.project_id, u.caption, u.marks_done, u.status, u.submitted_at, u.published_at, u.reviewed_at, u.review_note, u.override_reason, u.exception_reason,
              u.exception_requested_at, u.exception_distance_m, m.name AS milestone_name, p.name AS project_name, s.geofence_radius_m, st.full_name AS posted_by_name
         FROM irm.site_updates u JOIN irm.milestones m ON m.id = u.milestone_id JOIN prm.projects p ON p.id = u.project_id
         JOIN irm.project_settings s ON s.project_id = u.project_id JOIN identity.staff_users st ON st.id = u.posted_by
        WHERE (u.status = $1 OR ($1 = 'WAITING' AND u.status IN ('DRAFT', 'SENT_BACK') AND u.exception_reason IS NOT NULL AND u.override_reason IS NULL)) ${pmFilter}
        ORDER BY ${status === 'WAITING' ? 'coalesce(u.submitted_at, u.exception_requested_at) ASC' : 'coalesce(u.published_at, u.reviewed_at) DESC'} LIMIT 200`, isPm(actor) ? [status, actor.staffId] : [status])).rows;
    const ids = rows.map((r) => r.id);
    const media = ids.length ? (await this.pool.query(`SELECT * FROM irm.media WHERE update_id = ANY($1::uuid[]) AND removed_at IS NULL`, [ids])).rows : [];
    const items = rows.map((r) => {
      const list = media.filter((m) => m.update_id === r.id).map((m) => mediaView(m, st));
      return {
        id: r.id, projectId: r.project_id, projectName: r.project_name, milestoneName: r.milestone_name, caption: r.caption, marksDone: r.marks_done, status: r.status,
        statusLabel: UPDATE_LABEL[r.status], postedBy: r.posted_by_name, submittedAt: iso(r.submitted_at), publishedAt: iso(r.published_at), reviewedAt: iso(r.reviewed_at),
        reviewNote: r.review_note, exceptionGranted: r.override_reason,
        exceptionAsked: r.exception_reason && !r.override_reason ? { reason: r.exception_reason, at: iso(r.exception_requested_at), distanceM: r.exception_distance_m } : null,
        photos: list.filter((m) => m.kind === 'PHOTO').length, videos: list.filter((m) => m.kind === 'VIDEO').length,
        checks: checks(list, r.geofence_radius_m, st),
      };
    });
    const waiting = items.filter((i) => i.status === 'WAITING');
    return {
      items,
      counts: { waiting: waiting.length, exceptions: items.filter((i) => i.exceptionAsked).length },
      oldestDays: waiting.length && waiting[0].submittedAt ? Math.floor((Date.now() - Date.parse(waiting[0].submittedAt)) / 86_400_000) : 0,
    };
  }

  /** Staff link to one stamped file (or the private original, for those who publish). */
  async staffMediaLink(actor: StaffContext, mediaId: string, original: boolean) {
    if (!UUID_RE.test(mediaId)) throw new ApiError('NOT_FOUND');
    const m = (await this.pool.query(
      `SELECT m.project_id, f.storage_key, f.mime_type FROM irm.media m JOIN irm.files f ON f.id = ${original ? 'm.original_file_id' : 'm.stamped_file_id'} WHERE m.id = $1`, [mediaId])).rows[0];
    if (!m) throw new ApiError('NOT_FOUND');
    await assertProjectScope(this.pool, actor, m.project_id);
    if (original && !actor.permissions.includes(IRM_PERMISSION.updatePublish)) throw new ApiError('FORBIDDEN');
    return { ...this.links.create(m.storage_key, m.mime_type), mimeType: m.mime_type };
  }

  // ---------------------------------------------------------------- investor feed (I02, I03)
  /** Published updates of a project, newest first, 10 at a time. */
  async feed(projectId: string, q: Record<string, unknown>) {
    const before = typeof q.before === 'string' && !Number.isNaN(Date.parse(q.before)) ? q.before : null;
    const rows = (await this.pool.query(
      `SELECT u.id, u.caption, u.marks_done, u.published_at, u.override_reason IS NOT NULL AS exception, m.name AS milestone_name, ph.name AS phase_name, st.full_name, r.code AS role
         FROM irm.site_updates u JOIN irm.milestones m ON m.id = u.milestone_id JOIN irm.phases ph ON ph.id = m.phase_id
         JOIN identity.staff_users st ON st.id = u.posted_by
         LEFT JOIN identity.staff_user_roles ur ON ur.staff_user_id = st.id LEFT JOIN identity.roles r ON r.id = ur.role_id
        WHERE u.project_id = $1 AND u.status = 'PUBLISHED' ${before ? 'AND u.published_at < $2' : ''}
        ORDER BY u.published_at DESC LIMIT 11`, before ? [projectId, before] : [projectId])).rows;
    const page = rows.slice(0, 10);
    const media = page.length ? (await this.pool.query(
      `SELECT id, update_id, kind, source, captured_at, duration_s FROM irm.media WHERE update_id = ANY($1::uuid[]) AND removed_at IS NULL AND processing = 'DONE' ORDER BY kind DESC, captured_at`,
      [page.map((r) => r.id)])).rows : [];
    return {
      feed: page.map((r) => feedItem(r, media.filter((m) => m.update_id === r.id))),
      nextCursor: rows.length > 10 ? iso(page[page.length - 1].published_at) : null,
    };
  }

  /** I03: one published update of a project the investor holds (404 otherwise). */
  async investorUpdate(investorId: string, id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(
      `SELECT u.id, u.project_id, u.caption, u.marks_done, u.published_at, u.override_reason IS NOT NULL AS exception, u.reviewed_by IS NOT NULL AS reviewed,
              m.name AS milestone_name, m.status AS milestone_status, ph.name AS phase_name, p.name AS project_name, s.geofence_radius_m, st.full_name, r.code AS role,
              (SELECT h.deal_id FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE h.investor_id = $2 AND g.project_id = u.project_id LIMIT 1) AS deal_id
         FROM irm.site_updates u JOIN irm.milestones m ON m.id = u.milestone_id JOIN irm.phases ph ON ph.id = m.phase_id JOIN prm.projects p ON p.id = u.project_id
         JOIN irm.project_settings s ON s.project_id = u.project_id JOIN identity.staff_users st ON st.id = u.posted_by
         LEFT JOIN identity.staff_user_roles ur ON ur.staff_user_id = st.id LEFT JOIN identity.roles r ON r.id = ur.role_id
        WHERE u.id = $1 AND u.status = 'PUBLISHED'`, [id, investorId])).rows[0];
    if (!r || !r.deal_id) throw new ApiError('NOT_FOUND');
    const media = (await this.pool.query(`SELECT * FROM irm.media WHERE update_id = $1 AND removed_at IS NULL AND processing = 'DONE' ORDER BY kind DESC, captured_at`, [id])).rows;
    const st = await irmSettings(this.pool);
    const views = media.map((m) => mediaView(m, st));
    const first = views.find((v) => v.kind === 'PHOTO') ?? views[0];
    return {
      ...feedItem(r, media), dealId: r.deal_id, projectName: r.project_name, milestoneStatus: r.milestone_status,
      proof: {
        liveCapture: views.every((v) => v.source === 'CAMERA'), inside: views.every((v) => v.inside), maxDistanceM: farthest(views), radius: r.geofence_radius_m,
        worstAccuracyM: Math.max(0, ...views.map((v) => v.accuracyM)), capturedAt: first?.capturedAt ?? null, reviewed: r.reviewed, exception: r.exception,
        latitude: first?.latitude ?? null, longitude: first?.longitude ?? null,
      },
    };
  }

  /** An investor's 5-minute link to a stamped photo or video of a published update of their project. */
  async investorMedia(investorId: string, mediaId: string) {
    if (!UUID_RE.test(mediaId)) throw new ApiError('NOT_FOUND');
    const m = (await this.pool.query(
      `SELECT f.storage_key, f.mime_type FROM irm.media m JOIN irm.files f ON f.id = m.stamped_file_id
         LEFT JOIN irm.site_updates u ON u.id = m.update_id
        WHERE m.id = $1 AND m.removed_at IS NULL AND m.processing = 'DONE'
          AND ((u.id IS NOT NULL AND u.status = 'PUBLISHED') OR (m.material_id IS NOT NULL AND $3::boolean AND EXISTS (SELECT 1 FROM irm.material_arrivals ma WHERE ma.id = m.material_id AND ma.removed_at IS NULL)))
          AND EXISTS (SELECT 1 FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE h.investor_id = $2 AND g.project_id = m.project_id)`,
      [mediaId, investorId, await this.materialsVisible()])).rows[0];
    if (!m) throw new ApiError('NOT_FOUND');
    return { ...this.links.create(m.storage_key, m.mime_type), mimeType: m.mime_type };
  }

  /** Material arrival photos are visible to investors once IRM Phase 4 (materials) exists. */
  private async materialsVisible(): Promise<boolean> {
    return !!(await this.pool.query(`SELECT to_regclass('irm.material_arrivals') AS t`)).rows[0].t;
  }
}

const todayOf = (v: unknown) => new Date(v as string).toISOString().slice(0, 10);

function feedItem(r: Record<string, any>, media: Array<Record<string, any>>) {
  return {
    id: r.id, milestoneName: r.milestone_name, phaseName: r.phase_name, note: r.caption, publishedAt: iso(r.published_at)!, marksDone: r.marks_done, exception: !!r.exception,
    postedBy: r.full_name, postedByRole: r.role === 'PROJECT_MANAGER' ? 'Project Manager' : 'SGK',
    capturedAt: media.length ? iso(media.map((m) => m.captured_at).sort()[0]) : null,
    media: media.map((m) => ({ id: m.id, kind: m.kind as 'PHOTO' | 'VIDEO', source: m.source as 'CAMERA' | 'GALLERY', capturedAt: iso(m.captured_at)!, durationS: num(m.duration_s) })),
  };
}

/** Distance from the project pin (null without a pin) and whether it is within the site radius. Never a refusal. */
export function fromPin(lat: number, lng: number, site: Record<string, any>): { dist: number | null; inside: boolean } {
  if (site.latitude === null || site.longitude === null) return { dist: null, inside: false };
  const dist = distanceM(lat, lng, Number(site.latitude), Number(site.longitude));
  return { dist, inside: dist <= site.geofence_radius_m };
}

/** The largest known distance from the pin; null when there is none. */
const farthest = (list: Array<{ distanceM: number | null }>) => list.reduce<number | null>((max, m) => (m.distanceM === null ? max : Math.max(max ?? 0, m.distanceM)), null);

/** The proof checks a reviewer sees (A03 "Proof checks"). */
export function checks(list: Array<ReturnType<typeof mediaView>>, radius: number, st: Pick<IrmSettings, 'proofMaxAccuracyM' | 'proofClockGapMinutes'>) {
  const done = list.filter((m) => m.processing !== 'FAILED');
  return {
    liveCapture: done.every((m) => m.source === 'CAMERA'),
    inside: done.every((m) => m.inside), maxDistanceM: farthest(done), radius,
    worstAccuracyM: Math.max(0, ...done.map((m) => m.accuracyM)), accuracyOk: done.every((m) => m.accuracyM <= st.proofMaxAccuracyM),
    maxClockGapS: Math.max(0, ...done.map((m) => Math.abs(m.timeGapS))), clockFlag: done.some((m) => m.clockFlag),
    offline: done.some((m) => m.offline), duplicates: 0, scanned: done.every((m) => m.processing === 'DONE' || m.processing === 'QUEUED'),
    processing: list.filter((m) => m.processing === 'QUEUED' || m.processing === 'UPLOADING').length, failed: list.filter((m) => m.processing === 'FAILED').length,
    notStamped: done.filter((m) => m.processing === 'DONE' && !m.stamped).length,
  };
}
