import { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from '../auth/auth-context';
import { round2, splitByShare } from './irm-status';

export interface AccountActor { actorType: 'STAFF' | 'GROWTH_PARTNER' | 'SYSTEM_JOB'; actorId: string | null; actorRole?: string }

export interface AccountsResult {
  created: Array<{ investorId: string; name: string }>;
  linked: Array<{ investorId: string; name: string }>;
  skipped: Array<{ coInvestorId: string; name: string; reason: string }>;
}

/**
 * Investor accounts for one GPI (BR-ACC-01..04), made when its Advance is recorded: one account per PAN. A person who
 * already has an account (same PAN) gets this investment added to it. Each accepted co-investor row becomes a holding.
 * A row without mobile, PAN or accepted email is skipped and listed for Admin; so is a mobile already used by another
 * PAN. Safe to run again (holdings are unique per co-investor row).
 * `welcome`: send the welcome notice to new accounts now (the live Advance path); the backfill leaves it to Admin.
 */
export async function createInvestorAccounts(
  c: PoolClient, audit: AuditService, dealId: string, actor: AccountActor, meta: RequestMeta, opts: { welcome: boolean },
): Promise<AccountsResult> {
  const out: AccountsResult = { created: [], linked: [], skipped: [] };
  const deal = (await c.query(`SELECT d.deal_type, d.deal_code, g.amount FROM prm.deals d JOIN prm.gpi_details g ON g.deal_id = d.id WHERE d.id = $1`, [dealId])).rows[0];
  if (!deal || deal.deal_type !== 'GPI') return out;
  const people = (await c.query('SELECT * FROM prm.co_investors WHERE deal_id = $1 ORDER BY sort_order, id', [dealId])).rows;
  const parts = splitByShare(Number(deal.amount ?? 0), people.map((p) => Number(p.share_percent)));
  const base = { category: 'BUSINESS' as const, actorType: actor.actorType, actorId: actor.actorId, ...(actor.actorRole ? { actorRole: actor.actorRole } : {}), ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };

  for (const [i, p] of people.entries()) {
    if ((await c.query('SELECT 1 FROM irm.holdings WHERE co_investor_id = $1', [p.id])).rowCount) continue;
    const email = p.accepted_email ?? p.email;
    const missing = [!p.pan_number && 'PAN', !p.mobile_e164 && 'mobile', !(p.accepted_at && email) && 'accepted email'].filter(Boolean);
    if (missing.length) { out.skipped.push({ coInvestorId: p.id, name: p.full_name, reason: `No ${missing.join(', ')}` }); continue; }
    // One account per PAN. Lock the PAN so two payments recorded at once cannot make two accounts.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`irm-pan-${p.pan_number}`]);
    let inv = (await c.query('SELECT id, full_name, mobile_e164 FROM irm.investors WHERE pan_number = $1', [p.pan_number])).rows[0];
    let isNew = false;
    if (!inv) {
      const clash = (await c.query('SELECT 1 FROM irm.investors WHERE mobile_e164 = $1', [p.mobile_e164])).rowCount;
      if (clash) { out.skipped.push({ coInvestorId: p.id, name: p.full_name, reason: 'This mobile number is already used by an investor with another PAN' }); continue; }
      inv = (await c.query(
        `INSERT INTO irm.investors (pan_number, full_name, mobile_e164, email) VALUES ($1, $2, $3, $4) RETURNING id, full_name, mobile_e164`,
        [p.pan_number, p.full_name, p.mobile_e164, String(email).toLowerCase()])).rows[0];
      isNew = true;
    }
    const committed = round2(parts[i] ?? 0);
    const h = (await c.query(
      `INSERT INTO irm.holdings (investor_id, deal_id, co_investor_id, share_percent, committed_amount) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (co_investor_id) DO NOTHING RETURNING id`,
      [inv.id, dealId, p.id, p.share_percent, committed])).rows[0];
    if (!h) continue;
    (isNew ? out.created : out.linked).push({ investorId: inv.id, name: inv.full_name });
    await audit.record({
      ...base, action: isNew ? 'IRM_ACCOUNT_CREATED' : 'IRM_HOLDING_ADDED', entityType: 'irm_investor', entityId: inv.id,
      after: { holdingId: h.id, dealId, dealCode: deal.deal_code, sharePercent: Number(p.share_percent), committed, ...(inv.mobile_e164 !== p.mobile_e164 ? { mobileOnDealDiffers: true } : {}) },
      metadata: isNew ? {} : { dealId, investorNotice: { headline: 'New investment added', message: `Investment ${deal.deal_code ?? ''} has been added to your account. Your part: ₹${committed.toLocaleString('en-IN')}.` } },
    }, c);
    if (isNew && opts.welcome) {
      await c.query('UPDATE irm.investors SET welcome_sent_at = now() WHERE id = $1', [inv.id]);
      await audit.record({ ...base, action: 'IRM_WELCOME_SENT', entityType: 'irm_investor', entityId: inv.id, metadata: { dealId } }, c);
    }
  }
  if (out.skipped.length) {
    await audit.record({ ...base, action: 'IRM_ACCOUNTS_SKIPPED', entityType: 'prm_deal', entityId: dealId, after: { skipped: out.skipped } }, c);
  }
  return out;
}
