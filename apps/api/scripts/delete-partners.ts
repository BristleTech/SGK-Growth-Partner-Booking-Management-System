/**
 * Permanently deletes Growth Partners (named by GP ID) and everything that belongs to them: KYC documents and their
 * encrypted files, registration details, sessions, bookings with all their parts (guests on the booking, resources /
 * holds, decisions, references, special requirements, QR passes, check-ins, outcomes), notifications, and guest
 * records used only by those bookings, and their GP PRM work (land deals / investments with every part, their uploaded
 * files, bank, nominee and WhatsApp preference, and an investment project published from their own land deal when no
 * other partner has invested in it). Meant for removing test / dummy partners from a live system.
 *
 * Kept on purpose: platform.audit_events (immutable by design — a trigger refuses deletes). One PARTNER_DELETED
 * event per partner is added so the removal itself is on record (GP ID only, no name or mobile).
 *
 * Without --confirm it only reports what it would delete and changes nothing. With --confirm everything is deleted in
 * one transaction (all or nothing); the files are removed after the commit.
 * --reset-numbering: when no partner at all is left afterwards, the next activated partner gets SGP-GP-000001 again.
 *
 *   node dist/scripts/delete-partners.js --gp-ids SGP-GP-000001,SGP-GP-000002 [--confirm] [--reset-numbering]
 *   (on the server: deploy/scripts/delete-partners.sh <environment> <gp-ids> [--confirm] [--reset-numbering])
 */
import { Client } from 'pg';
import { rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

type Counts = Record<string, number>;

export interface DeleteResult {
  partners: { id: string; gpId: string }[];
  counts: Counts;
  fileKeys: string[];
  numberingReset: boolean;
  committed: boolean;
}

export async function deletePartners(
  databaseUrl: string,
  gpIds: string[],
  opts: { confirm: boolean; resetNumbering: boolean },
): Promise<DeleteResult> {
  if (gpIds.length === 0) throw new Error('--gp-ids is required (comma-separated, e.g. SGP-GP-000001,SGP-GP-000002)');
  const bad = gpIds.filter((g) => !/^SGP-GP-[0-9]{6,}$/.test(g));
  if (bad.length) throw new Error(`Not a GP ID: ${bad.join(', ')}`);

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const counts: Counts = {};
  const del = async (label: string, sql: string, params: unknown[]) => {
    const r = await client.query(sql, params);
    counts[label] = (counts[label] ?? 0) + (r.rowCount ?? 0);
  };
  try {
    await client.query('BEGIN');
    const { rows: partners } = await client.query<{ id: string; gp_id: string; profile_image_key: string }>(
      `SELECT id, gp_id, profile_image_key FROM partner.growth_partners WHERE gp_id = ANY($1) FOR UPDATE`,
      [gpIds],
    );
    const missing = gpIds.filter((g) => !partners.some((p) => p.gp_id === g));
    if (missing.length) throw new Error(`No partner with GP ID ${missing.join(', ')} — nothing was deleted`);
    const P = partners.map((p) => p.id);

    const B = (await client.query<{ id: string }>(`SELECT id FROM booking.bookings WHERE growth_partner_id = ANY($1)`, [P]))
      .rows.map((r) => r.id);
    const outside = await client.query(
      `SELECT reference_id FROM booking.bookings
        WHERE NOT (id = ANY($1)) AND (parent_booking_id = ANY($1) OR rescheduled_to_booking_id = ANY($1))`,
      [B],
    );
    if (outside.rowCount) {
      throw new Error(`Bookings of other partners point at these partners' bookings (${outside.rows.map((r) => r.reference_id).join(', ')}) — nothing was deleted`);
    }
    const G = (await client.query<{ guest_id: string }>(
      `SELECT DISTINCT guest_id FROM booking.booking_guests WHERE booking_id = ANY($1)`, [B])).rows.map((r) => r.guest_id);
    const kycKeys = (await client.query<{ storage_key: string }>(
      `SELECT storage_key FROM partner.kyc_documents WHERE growth_partner_id = ANY($1)`, [P])).rows.map((r) => r.storage_key);

    // GP PRM (Layer 2): the partners' deals, and investment projects published from their own land deals.
    const D = (await client.query<{ id: string }>(`SELECT id FROM prm.deals WHERE growth_partner_id = ANY($1)`, [P])).rows.map((r) => r.id);
    const PJ = (await client.query<{ id: string }>(`SELECT id FROM prm.projects WHERE source_deal_id = ANY($1)`, [D])).rows.map((r) => r.id);
    const othersInvested = await client.query(
      `SELECT DISTINCT d.deal_code FROM prm.gpi_details g JOIN prm.deals d ON d.id = g.deal_id
        WHERE g.project_id = ANY($1) AND NOT (g.deal_id = ANY($2))`, [PJ, D]);
    if (othersInvested.rowCount) {
      throw new Error(`Other partners invested in a project published from these partners' land deal (${othersInvested.rows.map((r) => r.deal_code).join(', ')}) — nothing was deleted`);
    }
    // Phase-wise money (0060): a commission or landowner payout earned from one deal's payment can sit on another deal.
    const crossMoney = await client.query(
      `SELECT DISTINCT d.deal_code FROM prm.deals d WHERE NOT (d.id = ANY($1)) AND (
          EXISTS (SELECT 1 FROM prm.commissions c JOIN prm.money_events m ON m.id = c.source_event_id
                   WHERE c.deal_id = d.id AND m.deal_id = ANY($1))
       OR EXISTS (SELECT 1 FROM prm.commissions c WHERE c.deal_id = d.id AND c.source_deal_id = ANY($1))
       OR EXISTS (SELECT 1 FROM prm.landowner_payouts l JOIN prm.money_events m ON m.id = l.source_event_id
                   WHERE l.gpl_deal_id = d.id AND m.deal_id = ANY($1))
       OR EXISTS (SELECT 1 FROM prm.landowner_payouts l JOIN prm.money_events m ON m.id = l.source_event_id
                   WHERE m.deal_id = d.id AND l.gpl_deal_id = ANY($1)))`, [D]);
    if (crossMoney.rowCount) {
      throw new Error(`Commissions or landowner payouts link these partners' deals with other partners' deals (${crossMoney.rows.map((r) => r.deal_code).join(', ')}) — nothing was deleted`);
    }
    // IRM (Layer 3): investor accounts hold money in these partners' deals or follow a project made from their land.
    const irmLinked = await client.query(
      `SELECT DISTINCT d.deal_code FROM prm.deals d WHERE d.id = ANY($1) AND (
          EXISTS (SELECT 1 FROM irm.holdings h WHERE h.deal_id = d.id)
       OR EXISTS (SELECT 1 FROM prm.projects p JOIN irm.project_settings s ON s.project_id = p.id WHERE p.source_deal_id = d.id))`, [D]);
    if (irmLinked.rowCount) {
      throw new Error(`Investor (IRM) records are linked to these partners' deals (${irmLinked.rows.map((r) => r.deal_code).join(', ')}) — nothing was deleted`);
    }
    const prmKeys = (await client.query<{ storage_key: string }>(
      `SELECT storage_key FROM prm.files WHERE growth_partner_id = ANY($1) OR deal_id = ANY($2) OR project_id = ANY($3)`, [P, D, PJ]))
      .rows.map((r) => r.storage_key);

    const N = `SELECT id FROM platform.notifications WHERE partner_id = ANY($1) OR booking_id = ANY($2) OR prm_deal_id = ANY($3)`;
    await del('notification attempts', `DELETE FROM platform.notification_attempts WHERE notification_id IN (${N})`, [P, B, D]);
    await del('notifications', `DELETE FROM platform.notifications WHERE partner_id = ANY($1) OR booking_id = ANY($2) OR prm_deal_id = ANY($3)`, [P, B, D]);
    // Rows that point at PRM files go first, then the files, then the projects and the deals (the rest cascades).
    await del('PRM landowner payouts', `DELETE FROM prm.landowner_payouts WHERE gpl_deal_id = ANY($1)`, [D]);
    await del('PRM commissions', `DELETE FROM prm.commissions WHERE deal_id = ANY($1)`, [D]);
    await del('PRM payments', `DELETE FROM prm.money_events WHERE deal_id = ANY($1)`, [D]);
    await del('PRM milestones', `DELETE FROM prm.milestones WHERE deal_id = ANY($1)`, [D]);
    await del('PRM office visits', `DELETE FROM prm.appointments WHERE deal_id = ANY($1)`, [D]);
    await del('PRM deal history', `DELETE FROM prm.deal_events WHERE deal_id = ANY($1)`, [D]);
    await del('PRM KYC checks', `DELETE FROM prm.kyc_checks WHERE deal_id = ANY($1)`, [D]);
    await del('PRM stage marks', `DELETE FROM prm.stage_marks WHERE deal_id = ANY($1)`, [D]);
    await del('PRM investment details', `DELETE FROM prm.gpi_details WHERE deal_id = ANY($1)`, [D]);
    await del('PRM nominee', `DELETE FROM prm.partner_nominee WHERE growth_partner_id = ANY($1)`, [P]);
    await del('PRM bank details', `DELETE FROM prm.partner_bank WHERE growth_partner_id = ANY($1)`, [P]);
    await del('PRM preferences', `DELETE FROM prm.partner_preferences WHERE growth_partner_id = ANY($1)`, [P]);
    await del('PRM files', `DELETE FROM prm.files WHERE growth_partner_id = ANY($1) OR deal_id = ANY($2) OR project_id = ANY($3)`, [P, D, PJ]);
    await del('PRM investment projects', `DELETE FROM prm.projects WHERE id = ANY($1)`, [PJ]);
    await del('PRM deals', `DELETE FROM prm.deals WHERE id = ANY($1)`, [D]);
    await del('QR passes', `DELETE FROM booking.qr_passes WHERE booking_id = ANY($1)`, [B]);
    await del('check-ins', `DELETE FROM booking.check_ins WHERE booking_id = ANY($1)`, [B]);
    await del('meeting outcomes', `DELETE FROM booking.meeting_outcomes WHERE booking_id = ANY($1)`, [B]);
    await del('booking decisions', `DELETE FROM booking.booking_decisions WHERE booking_id = ANY($1)`, [B]);
    await del('special requirements', `DELETE FROM booking.booking_special_requirements WHERE booking_id = ANY($1)`, [B]);
    await del('guests on bookings', `DELETE FROM booking.booking_guests WHERE booking_id = ANY($1)`, [B]);
    await del('cabin resources / holds', `DELETE FROM booking.booking_resources WHERE booking_id = ANY($1) OR hold_owner_gp_id = ANY($2)`, [B, P]);
    await client.query(`UPDATE booking.booking_references SET superseded_by = NULL WHERE booking_id = ANY($1)`, [B]);
    await del('booking references', `DELETE FROM booking.booking_references WHERE booking_id = ANY($1)`, [B]);
    await client.query(`UPDATE booking.bookings SET parent_booking_id = NULL, rescheduled_to_booking_id = NULL WHERE id = ANY($1)`, [B]);
    await del('bookings', `DELETE FROM booking.bookings WHERE id = ANY($1)`, [B]);
    await del('guest records (used by no other booking)',
      `DELETE FROM guest.guests g WHERE g.id = ANY($1) AND NOT EXISTS (SELECT 1 FROM booking.booking_guests x WHERE x.guest_id = g.id)`, [G]);
    await del('KYC documents', `DELETE FROM partner.kyc_documents WHERE growth_partner_id = ANY($1)`, [P]);
    await del('registration details', `DELETE FROM partner.registration_details WHERE growth_partner_id = ANY($1)`, [P]);
    await del('sessions', `DELETE FROM identity.sessions WHERE subject_type = 'GROWTH_PARTNER' AND subject_id = ANY($1)`, [P]);
    await del('partners', `DELETE FROM partner.growth_partners WHERE id = ANY($1)`, [P]);

    for (const p of partners) {
      await client.query(
        `INSERT INTO platform.audit_events (category, actor_type, action, entity_type, entity_id, metadata)
         VALUES ('BUSINESS', 'SYSTEM_JOB', 'PARTNER_DELETED', 'growth_partner', $1, $2)`,
        [p.id, JSON.stringify({ via: 'delete-partners', gpId: p.gp_id })],
      );
    }

    let numberingReset = false;
    if (opts.resetNumbering) {
      const left = Number((await client.query(`SELECT count(*) AS n FROM partner.growth_partners`)).rows[0].n);
      if (left === 0) {
        await client.query(`SELECT setval('partner.gp_number_seq', 1, false)`);
        numberingReset = true;
      } else {
        console.log(`--reset-numbering skipped: ${left} partner(s) still exist.`);
      }
    }

    await client.query(opts.confirm ? 'COMMIT' : 'ROLLBACK');
    const fileKeys = [...partners.map((p) => p.profile_image_key), ...kycKeys, ...prmKeys].filter((k) => k && !k.startsWith('test/'));
    return { partners: partners.map((p) => ({ id: p.id, gpId: p.gp_id })), counts, fileKeys, numberingReset, committed: opts.confirm };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

/** Removes the encrypted files (<FILE_STORAGE_DIR>/<key>.bin, as LocalEncryptedFileStorage stores them). */
export async function deleteFiles(storageDir: string, keys: string[]): Promise<number> {
  const root = resolve(storageDir);
  let n = 0;
  for (const key of keys) {
    const p = resolve(join(root, `${key}.bin`));
    if (!p.startsWith(root + sep)) continue; // never outside the storage folder
    await rm(p, { force: true });
    n++;
  }
  return n;
}

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? '' : '';
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const confirm = process.argv.includes('--confirm');
  const gpIds = arg('gp-ids').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  deletePartners(url, gpIds, { confirm, resetNumbering: process.argv.includes('--reset-numbering') })
    .then(async (r) => {
      console.log(confirm ? 'DELETED:' : 'DRY RUN — nothing changed. Would delete:');
      console.log(`  partners: ${r.partners.map((p) => p.gpId).join(', ')}`);
      for (const [k, v] of Object.entries(r.counts)) if (k !== 'partners') console.log(`  ${k}: ${v}`);
      console.log(`  stored files: ${r.fileKeys.length}`);
      if (r.numberingReset) console.log(`  numbering: next activated partner gets SGP-GP-000001`);
      if (!confirm) {
        console.log('Run again with --confirm to delete.');
        return;
      }
      const dir = process.env.FILE_STORAGE_DIR;
      if (dir) console.log(`  files removed: ${await deleteFiles(dir, r.fileKeys)}`);
      else console.log('  FILE_STORAGE_DIR not set — stored files were not removed.');
    })
    .catch((e) => {
      console.error(e.message || e.code || String(e));
      process.exit(1);
    });
}
