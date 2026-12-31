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
 * --with-projects: for dummy projects. Also deletes the investment projects published from these partners' land deals when
 * other partners invested in them: those investments (of partners who stay), the project's Investor RM work (steps,
 * approvals, photos, materials) and the investor accounts that hold nothing else. Without it such a delete is refused.
 * --erase-guests +91…,+91…: test guests to remove as well. One still on a booking of a partner who stays is erased the way
 * the recycle bin does it: the booking stays and reads "Deleted guest". Refused while the guest has an upcoming booking.
 * --keep-guests +91…: real guests to keep in the guest list although their only bookings go with the deleted partners.
 *
 * GP IDs of deleted partners are never given out automatically again; Admin can still type one of them at activation.
 *
 * --reset-numbering: when no partner at all is left afterwards, the next activated partner gets SGP-GP-000001 again.
 *
 *   node dist/scripts/delete-partners.js --gp-ids SGP-GP-000001,SGP-GP-000002 [--with-projects] [--erase-guests +91…] [--keep-guests +91…] [--confirm] [--reset-numbering]
 *   (on the server: deploy/scripts/delete-partners.sh <environment> <gp-ids> [the same options])
 */
import { Client } from 'pg';
import { rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { OPEN_BOOKING } from '../src/partners/partner-open-work';

type Counts = Record<string, number>;

export interface DeleteResult {
  partners: { id: string; gpId: string; name: string }[];
  /** Named in the report, so the person running it can check them before --confirm. */
  projects: string[];
  otherDeals: string[];
  investors: string[];
  guests: string[];
  /** Removed because no booking of a partner who stays has them. */
  guestsWithBookings: string[];
  keptGuests: string[];
  counts: Counts;
  fileKeys: string[];
  numberingReset: boolean;
  committed: boolean;
}

export async function deletePartners(
  databaseUrl: string,
  gpIds: string[],
  opts: { confirm: boolean; resetNumbering: boolean; withProjects?: boolean; eraseGuests?: string[]; keepGuests?: string[]; /** Office date (tests only). */ today?: string },
): Promise<DeleteResult> {
  if (gpIds.length === 0) throw new Error('--gp-ids is required (comma-separated, e.g. SGP-GP-000001,SGP-GP-000002)');
  const bad = gpIds.filter((g) => !/^SGP-GP-[0-9]{6,}$/.test(g));
  if (bad.length) throw new Error(`Not a GP ID: ${bad.join(', ')}`);

  const guestMobiles = opts.eraseGuests ?? [];
  const keepMobiles = opts.keepGuests ?? [];
  const both = keepMobiles.filter((m) => guestMobiles.includes(m));
  if (both.length) throw new Error(`Guest to erase and to keep at the same time: ${both.join(', ')}`);
  const badMobile = [...guestMobiles, ...keepMobiles].filter((m) => !/^\+91[6-9][0-9]{9}$/.test(m));
  if (badMobile.length) throw new Error(`Not a mobile number (+91 and 10 digits): ${badMobile.join(', ')}`);

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const counts: Counts = {};
  const del = async (label: string, sql: string, params: unknown[]) => {
    const r = await client.query(sql, params);
    counts[label] = (counts[label] ?? 0) + (r.rowCount ?? 0);
  };
  try {
    await client.query('BEGIN');
    const { rows: partners } = await client.query<{ id: string; gp_id: string; full_name: string; profile_image_key: string }>(
      `SELECT id, gp_id, full_name, profile_image_key FROM partner.growth_partners WHERE gp_id = ANY($1) FOR UPDATE`,
      [gpIds],
    );
    const missing = gpIds.filter((g) => !partners.some((p) => p.gp_id === g));
    if (missing.length) throw new Error(`No partner with GP ID ${missing.join(', ')} — nothing was deleted`);
    const P = partners.map((p) => p.id);

    const testGuests = (await client.query<{ id: string; mobile_e164: string; full_name: string }>(
      `SELECT id, mobile_e164, full_name FROM guest.guests WHERE mobile_e164 = ANY($1) FOR UPDATE`, [guestMobiles])).rows;
    const kept = (await client.query<{ id: string; mobile_e164: string; full_name: string }>(
      `SELECT id, mobile_e164, full_name FROM guest.guests WHERE mobile_e164 = ANY($1) FOR UPDATE`, [keepMobiles])).rows;
    const noGuest = [...guestMobiles, ...keepMobiles].filter((m) => ![...testGuests, ...kept].some((g) => g.mobile_e164 === m));
    if (noGuest.length) throw new Error(`No guest with mobile ${noGuest.join(', ')} — nothing was deleted`);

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
    const projects = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM prm.projects WHERE source_deal_id = ANY($1) ORDER BY name`, [D])).rows;
    const PJ = projects.map((r) => r.id);
    let otherDeals: string[] = [];
    if (opts.withProjects) {
      const others = (await client.query<{ id: string; label: string }>(
        `SELECT d.id, coalesce(d.deal_code, 'draft') || ' by ' || p.full_name || ' (' || coalesce(p.gp_id, 'no GP ID') || ')' AS label
           FROM prm.gpi_details g JOIN prm.deals d ON d.id = g.deal_id JOIN partner.growth_partners p ON p.id = d.growth_partner_id
          WHERE g.project_id = ANY($1) AND NOT (d.id = ANY($2)) ORDER BY 2`, [PJ, D])).rows;
      otherDeals = others.map((o) => o.label);
      D.push(...others.map((o) => o.id));
    }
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
    if (irmLinked.rowCount && !opts.withProjects) {
      throw new Error(`Investor (IRM) records are linked to these partners' deals (${irmLinked.rows.map((r) => r.deal_code).join(', ')}) — nothing was deleted`);
    }
    const irm = opts.withProjects ? await deleteIrm(client, del, D, PJ) : { investors: [], fileKeys: [] };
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
    const unused = `g.id = ANY($1) AND NOT (g.id = ANY($2)) AND NOT EXISTS (SELECT 1 FROM booking.booking_guests x WHERE x.guest_id = g.id)`;
    const keepIds = kept.map((g) => g.id);
    const guestsWithBookings = (await client.query<{ full_name: string }>(`SELECT g.full_name FROM guest.guests g WHERE ${unused} ORDER BY 1`, [G, keepIds]))
      .rows.map((g) => g.full_name);
    await del('guest records (used by no other booking)', `DELETE FROM guest.guests g WHERE ${unused}`, [G, keepIds]);
    // Test guests that are still on a booking of a partner who stays: erased as the recycle bin does it.
    for (const g of testGuests) {
      if (!(await client.query('SELECT 1 FROM guest.guests WHERE id = $1', [g.id])).rowCount) continue; // went with the bookings above
      const open = (await client.query(
        `SELECT b.reference_id FROM booking.booking_guests x JOIN booking.bookings b ON b.id = x.booking_id
          WHERE x.guest_id = $1 AND b.status IN ${OPEN_BOOKING} AND b.booking_date >= coalesce($2::date, (now() AT TIME ZONE 'Asia/Kolkata')::date)`, [g.id, opts.today ?? null])).rows;
      if (open.length) throw new Error(`Guest ${g.full_name} is on an upcoming booking (${open.map((r) => r.reference_id).join(', ')}) — nothing was deleted`);
      await client.query(`UPDATE guest.guests SET deleted_at = least(coalesce(deleted_at, now()), now() - interval '8 days') WHERE id = $1`, [g.id]);
      const { done } = (await client.query('SELECT guest.purge_deleted_guest($1) AS done', [g.id])).rows[0];
      if (!done) throw new Error(`Guest ${g.full_name} could not be erased — nothing was deleted`);
      counts['guests erased (booking kept)'] = (counts['guests erased (booking kept)'] ?? 0) + 1;
      await client.query(
        `INSERT INTO platform.audit_events (category, actor_type, action, entity_type, entity_id, metadata)
         VALUES ('BUSINESS', 'SYSTEM_JOB', 'GUEST_ERASED', 'guest', $1, '{"via":"delete-partners"}')`, [g.id]);
    }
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

    // The automatic line moves past the deleted numbers, so none of them is handed out again by itself.
    await client.query(
      `SELECT setval('partner.gp_number_seq', $1::bigint, true) FROM partner.gp_number_seq
        WHERE last_value < $1::bigint OR (last_value = $1::bigint AND NOT is_called)`,
      [Math.max(...partners.map((p) => Number(p.gp_id.slice('SGP-GP-'.length))))]);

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
    const fileKeys = [...partners.map((p) => p.profile_image_key), ...kycKeys, ...prmKeys, ...irm.fileKeys].filter((k) => k && !k.startsWith('test/'));
    return {
      partners: partners.map((p) => ({ id: p.id, gpId: p.gp_id, name: p.full_name })), projects: projects.map((p) => p.name), otherDeals,
      investors: irm.investors, guests: testGuests.map((g) => g.full_name),
      guestsWithBookings, keptGuests: kept.map((g) => g.full_name), counts, fileKeys, numberingReset, committed: opts.confirm,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

/** The Investor RM (Layer 3) side of these deals and projects, and the investor accounts left with no other investment. */
async function deleteIrm(
  client: Client, del: (label: string, sql: string, params: unknown[]) => Promise<void>, D: string[], PJ: string[],
): Promise<{ investors: string[]; fileKeys: string[] }> {
  const ids = async (sql: string, params: unknown[]) => (await client.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
  const H = await ids('SELECT id FROM irm.holdings WHERE deal_id = ANY($1)', [D]);
  const gone = (await client.query<{ id: string; full_name: string }>(
    `SELECT i.id, i.full_name FROM irm.investors i
      WHERE EXISTS (SELECT 1 FROM irm.holdings h WHERE h.investor_id = i.id AND h.id = ANY($1))
        AND NOT EXISTS (SELECT 1 FROM irm.holdings h WHERE h.investor_id = i.id AND NOT (h.id = ANY($1)))
        AND NOT EXISTS (SELECT 1 FROM irm.holding_transfers t WHERE i.id IN (t.from_investor_id, t.to_investor_id) AND NOT (t.holding_id = ANY($1)))
      ORDER BY i.full_name`, [H])).rows;
  const I = gone.map((r) => r.id);
  const R = await ids('SELECT id FROM irm.requests WHERE holding_id = ANY($1) OR investor_id = ANY($2)', [H, I]);
  const files = (await client.query<{ id: string; storage_key: string }>(
    `SELECT id, storage_key FROM irm.files WHERE project_id = ANY($1) OR investor_id = ANY($2)
        OR id IN (SELECT receipt_file_id FROM irm.payouts WHERE holding_id = ANY($3))
        OR id IN (SELECT unnest(ARRAY[certificate_file_id, kyc_file_id]) FROM irm.requests WHERE id = ANY($4))`, [PJ, I, H, R])).rows;

  const N = `SELECT id FROM platform.notifications WHERE investor_id = ANY($1) OR (recipient_type = 'INVESTOR' AND recipient_id = ANY($1))
     OR source_audit_id IN (SELECT id FROM platform.audit_events WHERE entity_type IN ('irm_project', 'prm_project') AND entity_id::text = ANY($2::text[]))`;
  await client.query(`DELETE FROM platform.notification_attempts WHERE notification_id IN (${N})`, [I, PJ]);
  await del('IRM notifications', `DELETE FROM platform.notifications WHERE id IN (${N})`, [I, PJ]);
  await del('IRM transfers', 'DELETE FROM irm.holding_transfers WHERE holding_id = ANY($1)', [H]);
  await del('IRM request messages', 'DELETE FROM irm.request_messages WHERE request_id = ANY($1)', [R]);
  await del('IRM requests', 'DELETE FROM irm.requests WHERE id = ANY($1)', [R]);
  await del('IRM payouts', 'DELETE FROM irm.payouts WHERE holding_id = ANY($1)', [H]);
  await del('IRM return holds', 'DELETE FROM irm.return_holds WHERE holding_id = ANY($1)', [H]);
  await del('IRM due date changes', 'DELETE FROM irm.stage_overrides WHERE holding_id = ANY($1)', [H]);
  await del('IRM reminders', 'DELETE FROM irm.reminders_sent WHERE holding_id = ANY($1)', [H]);
  await del('IRM holdings', 'DELETE FROM irm.holdings WHERE id = ANY($1)', [H]);
  await del('IRM photo and video parts', 'DELETE FROM irm.media_chunks WHERE media_id IN (SELECT id FROM irm.media WHERE project_id = ANY($1))', [PJ]);
  await del('IRM photos and videos', 'DELETE FROM irm.media WHERE project_id = ANY($1)', [PJ]);
  await del('IRM quality records', 'DELETE FROM irm.quality_records WHERE project_id = ANY($1)', [PJ]);
  await del('IRM materials', 'DELETE FROM irm.material_arrivals WHERE project_id = ANY($1)', [PJ]);
  await del('IRM site updates', 'DELETE FROM irm.site_updates WHERE project_id = ANY($1)', [PJ]);
  await del('IRM approvals', 'DELETE FROM irm.approvals WHERE project_id = ANY($1)', [PJ]);
  await del('IRM steps', 'DELETE FROM irm.milestones WHERE phase_id IN (SELECT id FROM irm.phases WHERE project_id = ANY($1))', [PJ]);
  await del('IRM phases', 'DELETE FROM irm.phases WHERE project_id = ANY($1)', [PJ]);
  await client.query('DELETE FROM irm.development_phases WHERE project_id = ANY($1)', [PJ]);
  await client.query('DELETE FROM irm.project_managers WHERE project_id = ANY($1)', [PJ]);
  await client.query('DELETE FROM irm.project_settings WHERE project_id = ANY($1)', [PJ]);
  await client.query('UPDATE irm.templates SET source_project_id = NULL WHERE source_project_id = ANY($1)', [PJ]); // a saved template stays
  await client.query('DELETE FROM irm.investor_bank WHERE investor_id = ANY($1)', [I]);
  await client.query('DELETE FROM irm.investor_bank_history WHERE investor_id = ANY($1)', [I]);
  await client.query('DELETE FROM irm.contact_changes WHERE investor_id = ANY($1)', [I]);
  await del('IRM files', 'DELETE FROM irm.files WHERE id = ANY($1)', [files.map((f) => f.id)]);
  await client.query(`DELETE FROM identity.sessions WHERE subject_type = 'INVESTOR' AND subject_id = ANY($1)`, [I]);
  await del('IRM investor accounts', 'DELETE FROM irm.investors WHERE id = ANY($1)', [I]);
  return { investors: gone.map((r) => r.full_name), fileKeys: files.map((f) => f.storage_key) };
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
  deletePartners(url, gpIds, {
    confirm, resetNumbering: process.argv.includes('--reset-numbering'), withProjects: process.argv.includes('--with-projects'),
    eraseGuests: arg('erase-guests').split(',').map((s) => s.trim()).filter(Boolean),
    keepGuests: arg('keep-guests').split(',').map((s) => s.trim()).filter(Boolean),
  })
    .then(async (r) => {
      console.log(confirm ? 'DELETED:' : 'DRY RUN — nothing changed. Would delete:');
      console.log(`  partners: ${r.partners.map((p) => `${p.name} (${p.gpId})`).join(', ')}`);
      if (r.projects.length) console.log(`  investment projects: ${r.projects.join(', ')}`);
      if (r.otherDeals.length) console.log(`  investments of other partners in them: ${r.otherDeals.join(', ')}`);
      if (r.investors.length) console.log(`  investor accounts: ${r.investors.join(', ')}`);
      if (r.guests.length) console.log(`  test guests: ${r.guests.join(', ')}`);
      if (r.guestsWithBookings.length) console.log(`  guests removed with these bookings: ${r.guestsWithBookings.join(', ')}`);
      if (r.keptGuests.length) console.log(`  GUESTS KEPT: ${r.keptGuests.join(', ')}`);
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
