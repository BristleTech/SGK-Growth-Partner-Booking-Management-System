import { Pool } from 'pg';
import { ApiError } from '../errors/api-error';

/** Booking is blocked until the partner is ACTIVE (PRD §08, AC-02). Used by the booking phases. */
export async function ensureActivePartner(pool: Pool, partnerId: string): Promise<void> {
  const { rows } = await pool.query('SELECT status FROM partner.growth_partners WHERE id = $1', [partnerId]);
  if (rows[0]?.status !== 'ACTIVE') throw new ApiError('GP_NOT_ACTIVE');
}
