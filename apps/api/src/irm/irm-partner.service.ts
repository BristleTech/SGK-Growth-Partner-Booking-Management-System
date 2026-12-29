import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FileLinkService } from '../files/file-links';
import { loadBooks } from './irm-book';
import { IrmMeService } from './irm-me.service';
import { STAGE_LABEL, todayIst } from './irm-status';

/**
 * IRM Phase 5 — the Growth Partner's view of their own GPI (PRD FR-GP-01, screen G01 inside PRM):
 *   Project progress — the same published feed and pipeline investors see;
 *   Investor payments — each investor's name, share and phase statuses with dates. Never PAN, bank, email, mobile or
 *   amounts (the decision on GP views: name and statuses only).
 * The deal must be this partner's own GPI; anything else is 404.
 */
@Injectable()
export class IrmPartnerService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly me: IrmMeService, private readonly links: FileLinkService) {}

  private async projectOf(partnerId: string, dealId: string): Promise<string> {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(
      `SELECT g.project_id FROM prm.deals d JOIN prm.gpi_details g ON g.deal_id = d.id WHERE d.id = $1 AND d.growth_partner_id = $2 AND d.deal_type = 'GPI'`,
      [dealId, partnerId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    return r.project_id;
  }

  async progress(partnerId: string, dealId: string, q: Record<string, unknown>) {
    return this.me.projectProgress(await this.projectOf(partnerId, dealId), q);
  }

  /** A stamped photo or video of a published update of this project. */
  async media(partnerId: string, dealId: string, mediaId: string) {
    const projectId = await this.projectOf(partnerId, dealId);
    if (!UUID_RE.test(mediaId)) throw new ApiError('NOT_FOUND');
    const m = (await this.pool.query(
      `SELECT f.storage_key, f.mime_type FROM irm.media m JOIN irm.files f ON f.id = m.stamped_file_id JOIN irm.site_updates u ON u.id = m.update_id
        WHERE m.id = $1 AND m.project_id = $2 AND m.removed_at IS NULL AND m.processing = 'DONE' AND u.status = 'PUBLISHED'`, [mediaId, projectId])).rows[0];
    if (!m) throw new ApiError('NOT_FOUND');
    return { ...this.links.create(m.storage_key, m.mime_type), mimeType: m.mime_type };
  }

  async investorPayments(partnerId: string, dealId: string) {
    const projectId = await this.projectOf(partnerId, dealId);
    const today = todayIst();
    const books = await loadBooks(this.pool, { dealIds: [dealId] }, today);
    // G01 summary line: "N% built · <current phase> · Latest: <update>, <when>". Site progress only, never money.
    const p = (await this.me.projectProgress(projectId, {})) as unknown as { setUp: boolean; progress?: number; phaseName?: string | null; feed?: Array<{ milestoneName: string; note: string | null; publishedAt: string }> };
    const last = p.feed?.[0];
    return {
      today,
      progress: p.setUp ? {
        percent: Number(p.progress ?? 0), phaseName: p.phaseName ?? null,
        latest: last ? { title: (last.note || last.milestoneName).slice(0, 120), at: last.publishedAt } : null,
      } : null,
      investors: books.map((b) => ({
        name: b.investorName, sharePercent: b.sharePercent,
        stages: b.stages.map((s) => ({ stageNo: s.stageNo, status: s.status, statusLabel: STAGE_LABEL[s.status], dueDate: s.dueDate, endDate: s.endDate, daysOverdue: s.daysOverdue })),
      })),
    };
  }
}
