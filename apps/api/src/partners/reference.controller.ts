import { Controller, Get, Inject, Param, UseGuards } from '@nestjs/common';
import { Pool } from 'pg';
import { AuthGuard, RequireActor } from '../auth/guards';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';

/** Schema V1.2 §20.2 — the 29 categories (public) and option lists. */
@Controller()
export class ReferenceController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  @Get('categories')
  async categories() {
    const { rows } = await this.pool.query('SELECT id, label, requires_specify FROM master.categories ORDER BY display_order');
    return rows.map((r) => ({ id: r.id, label: r.label, requiresSpecify: r.requires_specify }));
  }

  /** Only the KYC rejection reasons exist in Phase 3 (P3-19); they are for SGK staff. */
  @Get('reference-options/:listKey')
  @UseGuards(AuthGuard)
  @RequireActor('STAFF')
  async options(@Param('listKey') listKey: string) {
    if (listKey !== 'KYC_REJECTION_REASON') throw new ApiError('NOT_FOUND');
    const { rows } = await this.pool.query(
      `SELECT code, label, requires_text FROM master.reference_options WHERE list_key = $1 AND is_active ORDER BY display_order`, [listKey],
    );
    return rows.map((r) => ({ code: r.code, label: r.label, requiresText: r.requires_text }));
  }
}
