import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { PartnerContext, RequestMeta } from '../auth/auth-context';
import { ensureActivePartner } from '../partners/active-partner';

/** The exact words the partner agrees to; stored with the answer (Meta requires a recorded opt-in for WhatsApp). */
export const WHATSAPP_CONSENT_TEXT =
  'Send me WhatsApp messages from SGK about my projects: reminders and status updates. Messages may carry charges. '
  + 'I can turn them off for any project at any time. Login codes still come by email.';

export interface DealListItem {
  id: string;
  code: string | null;
  dealType: 'GPL' | 'GPI';
  name: string | null;
  status: string;
  statusChangedAt: string;
  createdAt: string;
}

const DEAL_COLUMNS = 'd.id, d.code, d.deal_type, d.name, d.status, d.status_changed_at, d.created_at';
const toItem = (r: any): DealListItem => ({
  id: r.id, code: r.code, dealType: r.deal_type, name: r.name, status: r.status,
  statusChangedAt: r.status_changed_at.toISOString(), createdAt: r.created_at.toISOString(),
});

/**
 * GP PRM Phase 1 (migration 0049): the partner's Projects home (own deals + the WhatsApp opt-in question) and the
 * staff deal list. Deals are created from Phase 2 (land deal form); until then the lists are empty.
 */
@Injectable()
export class PrmDealsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  async partnerHome(gp: PartnerContext) {
    await ensureActivePartner(this.pool, gp.partnerId);
    const [pref, deals] = await Promise.all([
      this.pool.query('SELECT whatsapp_opt_in, answered_at FROM prm.partner_preferences WHERE growth_partner_id = $1', [gp.partnerId]),
      this.pool.query(`SELECT ${DEAL_COLUMNS} FROM prm.deals d WHERE d.growth_partner_id = $1 AND d.archived_at IS NULL ORDER BY d.created_at DESC`, [gp.partnerId]),
    ]);
    const p = pref.rows[0];
    return {
      whatsapp: { answered: !!p, optIn: p ? p.whatsapp_opt_in : null, consentText: WHATSAPP_CONSENT_TEXT },
      deals: deals.rows.map(toItem),
      // Land deals open in Phase 2 and investments in Phase 4.
      canAddProject: false,
    };
  }

  async setWhatsappPreference(gp: PartnerContext, input: Record<string, unknown>, meta: RequestMeta) {
    await ensureActivePartner(this.pool, gp.partnerId);
    if (typeof input.optIn !== 'boolean') throw new ApiError('VALIDATION_FAILED', { fields: { optIn: 'Must be true or false' } });
    const before = (await this.pool.query('SELECT whatsapp_opt_in FROM prm.partner_preferences WHERE growth_partner_id = $1', [gp.partnerId])).rows[0];
    await this.pool.query(
      `INSERT INTO prm.partner_preferences (growth_partner_id, whatsapp_opt_in, consent_text) VALUES ($1, $2, $3)
       ON CONFLICT (growth_partner_id) DO UPDATE SET whatsapp_opt_in = EXCLUDED.whatsapp_opt_in, consent_text = EXCLUDED.consent_text,
         answered_at = now(), updated_at = now()`,
      [gp.partnerId, input.optIn, WHATSAPP_CONSENT_TEXT],
    );
    await this.audit.record({
      category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: gp.partnerId, action: 'PRM_WHATSAPP_PREFERENCE_SET',
      entityType: 'growth_partner', entityId: gp.partnerId,
      before: before ? { whatsappOptIn: before.whatsapp_opt_in } : null, after: { whatsappOptIn: input.optIn, consentText: WHATSAPP_CONSENT_TEXT },
      ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
    return { answered: true, optIn: input.optIn };
  }

  async staffList(query: Record<string, unknown>): Promise<{ items: Array<DealListItem & { partnerName: string }> }> {
    const type = query.type === 'GPL' || query.type === 'GPI' ? query.type : null;
    const { rows } = await this.pool.query(
      `SELECT ${DEAL_COLUMNS}, g.full_name AS partner_name FROM prm.deals d JOIN partner.growth_partners g ON g.id = d.growth_partner_id
        WHERE d.archived_at IS NULL AND d.status <> 'DRAFT' AND ($1::prm.deal_type IS NULL OR d.deal_type = $1)
        ORDER BY d.status_changed_at LIMIT 500`,
      [type],
    );
    return { items: rows.map((r) => ({ ...toItem(r), partnerName: r.partner_name })) };
  }
}
