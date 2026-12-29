import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { inTx } from '../prm/prm-gpl.service';
import { irmSettings } from './irm-book';
import { ffmpegAvailable, stampLines, stampPhoto, stampVideo } from './irm-stamp';

const ROLE_SHORT: Record<string, string> = { PROJECT_MANAGER: 'PM', ADMIN: 'Admin', SUB_ADMIN: 'Sub Admin', INTERNAL: 'SGK', ACCOUNTS: 'SGK', LEGAL: 'SGK' };

/**
 * Architecture §5 step 8: stamps queued media one at a time, in this API process (videos are heavy, so never two at
 * once). Runs on every complete and once at start-up for anything left QUEUED (a restart mid-way, or a claim older than
 * 15 minutes). Fail closed: a file that cannot be stamped is FAILED, never shown unstamped — except that a development
 * machine without ffmpeg may set IRM_DEV_SKIP_VIDEO_STAMP=1 (refused in production) to try the flow; such videos are
 * marked "not stamped" to reviewers.
 */
@Injectable()
export class IrmMediaProcessor implements OnApplicationBootstrap {
  private readonly log = new Logger('IrmMedia');
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(FILE_STORAGE) private readonly storage: FileStorage) {}

  private timer: NodeJS.Timeout | null = null;

  onApplicationBootstrap() {
    setTimeout(() => void this.sweep().catch((e) => this.log.warn(`media sweep: ${e}`)), 2000).unref?.();
    // The irm-media sweep (Phase 4): every 5 minutes pick up anything left QUEUED, e.g. after a crash mid-stamp.
    if (process.env.NODE_ENV !== 'test') {
      this.timer = setInterval(() => void this.sweep().catch((e) => this.log.warn(`media sweep: ${e}`)), 5 * 60_000);
      this.timer.unref?.();
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Anything QUEUED and not being worked on (also the irm-media job). */
  async sweep(): Promise<number> {
    if (!(await this.pool.query(`SELECT to_regclass('irm.media') AS t`)).rows[0].t) return 0;
    const ids = (await this.pool.query(
      `SELECT id FROM irm.media WHERE processing = 'QUEUED' AND removed_at IS NULL AND (claimed_at IS NULL OR claimed_at < now() - interval '15 minutes') ORDER BY received_at LIMIT 50`)).rows;
    for (const r of ids) this.enqueue(r.id);
    return ids.length;
  }

  enqueue(mediaId: string) {
    this.pending += 1;
    this.chain = this.chain.then(() => this.process(mediaId)).catch((e) => this.log.error(`media ${mediaId}: ${e}`)).finally(() => { this.pending -= 1; });
  }

  /** Resolves when nothing is waiting (tests). */
  async idle(): Promise<void> {
    while (this.pending > 0) await this.chain;
  }

  private async process(mediaId: string): Promise<void> {
    const claimed = (await this.pool.query(
      `UPDATE irm.media SET claimed_at = now() WHERE id = $1 AND processing = 'QUEUED' AND (claimed_at IS NULL OR claimed_at < now() - interval '15 minutes') RETURNING *`, [mediaId])).rows[0];
    if (!claimed) return;
    const info = (await this.pool.query(
      `SELECT p.name AS project_name, u.full_name, r.code AS role, f.storage_key FROM irm.media m JOIN prm.projects p ON p.id = m.project_id
         JOIN identity.staff_users u ON u.id = m.uploaded_by LEFT JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id LEFT JOIN identity.roles r ON r.id = ur.role_id
         JOIN irm.files f ON f.id = m.original_file_id WHERE m.id = $1`, [mediaId])).rows[0];
    const fail = (reason: string) => this.pool.query(`UPDATE irm.media SET processing = 'FAILED', failure_reason = $2 WHERE id = $1`, [mediaId, reason.slice(0, 200)]);
    try {
      const original = await this.storage.get(info.storage_key);
      const lines = stampLines({
        projectName: info.project_name, capturedAt: new Date(claimed.captured_at), lat: Number(claimed.latitude), lng: Number(claimed.longitude),
        accuracyM: Number(claimed.accuracy_m), byName: info.full_name, byRole: ROLE_SHORT[info.role] ?? 'SGK', fromGallery: claimed.source === 'GALLERY',
      });
      let body: Buffer;
      let mime: string;
      let duration: number | null = claimed.duration_s === null ? null : Number(claimed.duration_s);
      if (claimed.kind === 'PHOTO') {
        body = (await stampPhoto(original, lines).catch(() => { throw new Error('This is not a photo the server can read.'); })).body;
        mime = 'image/jpeg';
      } else {
        const st = await irmSettings(this.pool);
        if (!(await ffmpegAvailable())) {
          if (process.env.IRM_DEV_SKIP_VIDEO_STAMP === '1' && process.env.NODE_ENV !== 'production') {
            await this.pool.query(`UPDATE irm.media SET processing = 'DONE', stamped_file_id = original_file_id WHERE id = $1`, [mediaId]);
            return;
          }
          throw new Error('Video processing is not available on this server. Try again later.');
        }
        try {
          const v = await stampVideo(original, lines, st.proofMaxVideoSeconds);
          body = v.body; mime = 'video/mp4'; duration = v.durationS;
        } catch (e) {
          const msg = (e as Error).message;
          throw new Error(msg === 'TOO_LONG' ? `The video is longer than ${st.proofMaxVideoSeconds} seconds.` : msg === 'NOT_A_VIDEO' ? 'This is not a video the server can read.' : msg);
        }
      }
      const fileId = randomUUID();
      const key = `irm/${claimed.project_id}/${fileId}`;
      await this.storage.put(key, body);
      await inTx(this.pool, async (c) => {
        await c.query(
          `INSERT INTO irm.files (id, project_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
           VALUES ($1, $2, 'MEDIA_STAMPED', $3, $4, $5, $6, $7, 'STAFF', $8)`,
          [fileId, claimed.project_id, key, mime, `${claimed.kind.toLowerCase()}-${mediaId}-stamped`, body.length, createHash('sha256').update(body).digest('hex'), claimed.uploaded_by]);
        await c.query(`UPDATE irm.media SET processing = 'DONE', stamped_file_id = $2, duration_s = $3, failure_reason = NULL WHERE id = $1`, [mediaId, fileId, duration]);
      });
    } catch (e) {
      await fail((e as Error).message || 'Could not process this file.');
    }
  }
}
