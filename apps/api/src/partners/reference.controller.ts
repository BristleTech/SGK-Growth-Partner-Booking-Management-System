import { Controller, Get, Inject, Param, UseGuards } from '@nestjs/common';
import { Pool } from 'pg';
import { AuthContext } from '../auth/auth-context';
import { Auth, AuthGuard } from '../auth/guards';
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

  /**
   * Option lists: KYC rejection reasons (P3-3) and block reasons (P4-3) for SGK staff; meeting purposes (P5-1)
   * and special requirements (C47, C51) for partners and staff.
   */
  @Get('reference-options/:listKey')
  @UseGuards(AuthGuard)
  async options(@Param('listKey') listKey: string, @Auth() auth: AuthContext) {
    const staffOnly = ['KYC_REJECTION_REASON', 'BLOCK_REASON', 'REJECTION_REASON', 'CANCELLATION_REASON', 'MEETING_OUTCOME', 'FOLLOW_UP_OWNER'];
    const shared = ['MEETING_PURPOSE', 'SPECIAL_REQUIREMENT'];
    if (![...staffOnly, ...shared].includes(listKey)) throw new ApiError('NOT_FOUND');
    if (staffOnly.includes(listKey) && auth.actorType !== 'STAFF') throw new ApiError('FORBIDDEN');
    const { rows } = await this.pool.query(
      `SELECT code, label, requires_text, requires_presentation_screen FROM master.reference_options WHERE list_key = $1 AND is_active ORDER BY display_order`, [listKey],
    );
    return rows.map((r) => ({ code: r.code, label: r.label, requiresText: r.requires_text, requiresPresentationScreen: r.requires_presentation_screen }));
  }
}
