import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { deletePartners } from '../scripts/delete-partners';
import { Jar, TestClock, createTestApp, uniqueMobile } from './helpers';
import { irmKit, person } from './irm-helpers';
import { activePartner, confirmed } from './ops-helpers';
import { testDatabaseUrl, testPool } from './test-db';
import { Staff, staffJars } from './workflow-helpers';

/**
 * delete-partners --with-projects / --erase-guests (dummy data on the live system, 31 Dec 2026): a project published from
 * a dummy partner's land goes with the investment a partner who stays made in it and its Investor RM records, real
 * projects are untouched, test guests are erased from kept bookings, and the deleted GP IDs are not handed out again.
 */
jest.setTimeout(120_000);

describe('delete-partners with projects and test guests', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let admin: Jar;
  const kit = irmKit(() => app, () => pool);
  const count = async (sql: string, p: unknown[]) => (await pool.query(sql, p)).rowCount;
  const gpIdOf = async (id: string) => (await pool.query('SELECT gp_id FROM partner.growth_partners WHERE id = $1', [id])).rows[0].gp_id as string;

  beforeAll(async () => {
    app = await createTestApp(new TestClock(new Date('2027-01-11T09:00:00+05:30')));
    pool = testPool();
    s = await staffJars(app, pool);
    admin = s.admin;
  });
  afterAll(async () => { await app.close(); await pool.end(); });

  /** A project published from `owner`'s land deal, set up for investors, with one investment by a partner who stays. */
  async function dummyProject(ownerId: string, investor = person('Dummy Investor', 100)) {
    const pid = await kit.project(admin);
    const gpl = (await pool.query(
      `INSERT INTO prm.deals (deal_type, deal_code, growth_partner_id, title, status, submitted_at) VALUES ('GPL', prm.next_deal_code('GPL'), $1, 'Dummy land', 'CLOSED', now()) RETURNING id`,
      [ownerId])).rows[0].id as string;
    await pool.query('UPDATE prm.projects SET source_deal_id = $2 WHERE id = $1', [pid, gpl]);
    await kit.setUp(admin, pid);
    const inv = await kit.investment(admin, pid, 1000000, [investor]);
    return { pid, gpl, inv, investorId: inv.holdings[0].investor_id as string };
  }

  it('refuses without --with-projects; with it removes the project everywhere and nothing of a real project', async () => {
    const owner = await activePartner(app, pool);
    const d = await dummyProject(owner.id);
    const h = d.inv.holdings[0].id;
    const staff = (await pool.query('SELECT id FROM identity.staff_users LIMIT 1')).rows[0].id;
    await pool.query(`INSERT INTO irm.stage_overrides (holding_id, stage_no, defaulted, reason, decided_by) VALUES ($1, 2, true, 'test', $2)`, [h, staff]);
    const file = (await pool.query(
      `INSERT INTO irm.files (investor_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
       VALUES ($1, 'BANK_PROOF', 'irm/dummy-' || gen_random_uuid(), 'image/png', 'b.png', 10, repeat('a', 64), 'STAFF', $2) RETURNING id, storage_key`, [d.investorId, staff])).rows[0];
    await pool.query(
      `INSERT INTO irm.investor_bank (investor_id, holder_name, account_number_enc, account_last4, ifsc, proof_file_id) VALUES ($1, 'Dummy', '\\x00', '1234', 'SBIN0000708', $2)`, [d.investorId, file.id]);

    const real = await kit.project(admin);
    await kit.setUp(admin, real);
    const realInv = await kit.investment(admin, real, 500000, [person('Real Investor', 100)]);

    const gpId = await gpIdOf(owner.id);
    await expect(deletePartners(testDatabaseUrl(), [gpId], { confirm: true, resetNumbering: false })).rejects.toThrow(/Other partners invested/);

    const dry = await deletePartners(testDatabaseUrl(), [gpId], { confirm: false, resetNumbering: false, withProjects: true });
    expect(dry).toMatchObject({ committed: false, investors: ['Dummy Investor'], projects: [expect.stringContaining('IRM project')], otherDeals: [expect.stringContaining('GPI-')] });
    expect(await count('SELECT 1 FROM prm.projects WHERE id = $1', [d.pid])).toBe(1);

    const done = await deletePartners(testDatabaseUrl(), [gpId], { confirm: true, resetNumbering: false, withProjects: true });
    expect(done.fileKeys).toContain(file.storage_key);
    for (const [sql, p] of [
      ['SELECT 1 FROM partner.growth_partners WHERE id = $1', owner.id],
      ['SELECT 1 FROM prm.projects WHERE id = $1', d.pid],
      ['SELECT 1 FROM prm.deals WHERE id = $1', d.gpl],
      ['SELECT 1 FROM prm.deals WHERE id = $1', d.inv.gid],
      ['SELECT 1 FROM irm.phases WHERE project_id = $1', d.pid],
      ['SELECT 1 FROM irm.project_settings WHERE project_id = $1', d.pid],
      ['SELECT 1 FROM irm.investors WHERE id = $1', d.investorId],
      ['SELECT 1 FROM platform.notifications WHERE investor_id = $1', d.investorId],
    ] as const) expect([sql, await count(sql, [p])]).toEqual([sql, 0]);
    // The partner who invested stays, and so does everything of the real project.
    expect(await count(`SELECT 1 FROM partner.growth_partners WHERE id = $1 AND status = 'ACTIVE'`, [d.inv.gp.id])).toBe(1);
    expect(await count('SELECT 1 FROM irm.holdings WHERE deal_id = $1', [realInv.gid])).toBe(1);
    expect(await count('SELECT 1 FROM irm.phases WHERE project_id = $1', [real])).toBeGreaterThan(0);
  });

  it('keeps an investor account that also holds a real investment', async () => {
    const owner = await activePartner(app, pool);
    const who = person('Shared Investor', 100);
    const real = await kit.project(admin);
    const realInv = await kit.investment(admin, real, 500000, [who]);
    const d = await dummyProject(owner.id, who);
    expect(d.investorId).toBe(realInv.holdings[0].investor_id);
    const done = await deletePartners(testDatabaseUrl(), [await gpIdOf(owner.id)], { confirm: true, resetNumbering: false, withProjects: true });
    expect(done.investors).toEqual([]);
    expect(await count('SELECT 1 FROM irm.holdings WHERE investor_id = $1', [d.investorId])).toBe(1);
  });

  it('erases a test guest from a kept past booking, refuses one with an upcoming booking, and never reissues the GP ID', async () => {
    const mobile = uniqueMobile();
    const kept = await confirmed(app, pool, s, { date: '2027-01-19', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'iuuu', mobile }] });
    const dummy = await activePartner(app, pool);
    const gpId = await gpIdOf(dummy.id);
    const n = Number(gpId.slice(7));
    const opts = { confirm: true, resetNumbering: false, eraseGuests: [`+91${mobile}`] };
    await expect(deletePartners(testDatabaseUrl(), [gpId], { ...opts, today: '2027-01-19' })).rejects.toThrow(/upcoming booking/);
    await expect(deletePartners(testDatabaseUrl(), [gpId], { ...opts, eraseGuests: ['+919000000001'] })).rejects.toThrow(/No guest/);
    expect(await count('SELECT 1 FROM partner.growth_partners WHERE id = $1', [dummy.id])).toBe(1);

    await pool.query(`SELECT setval('partner.gp_number_seq', $1::bigint, false)`, [n]); // the line would hand out this number next
    const done = await deletePartners(testDatabaseUrl(), [gpId], { ...opts, today: '2027-01-20' });
    expect(done.guests).toEqual(['iuuu']);
    expect((await pool.query('SELECT name_as_entered FROM booking.booking_guests WHERE booking_id = $1', [kept.id])).rows).toEqual([{ name_as_entered: 'Deleted guest' }]);
    expect(await count(`SELECT 1 FROM booking.bookings WHERE id = $1 AND status = 'CONFIRMED'`, [kept.id])).toBe(1);
    expect(Number((await pool.query(`SELECT nextval('partner.gp_number_seq') AS n`)).rows[0].n)).toBe(n + 1);
  });

  it('keeps a real guest whose only booking goes with the dummy partner, and names the guests it removes', async () => {
    const [real, fake] = [uniqueMobile(), uniqueMobile()];
    const b = await confirmed(app, pool, s, { date: '2027-01-20', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Real Guest', mobile: real }, { name: 'Fake Guest', mobile: fake }] });
    const gpId = await gpIdOf(b.p.id);
    const base = { confirm: true, resetNumbering: false, keepGuests: [`+91${real}`] };
    await expect(deletePartners(testDatabaseUrl(), [gpId], { ...base, eraseGuests: [`+91${real}`] })).rejects.toThrow(/erase and to keep/);
    await expect(deletePartners(testDatabaseUrl(), [gpId], { ...base, keepGuests: ['+919000000001'] })).rejects.toThrow(/No guest/);
    const done = await deletePartners(testDatabaseUrl(), [gpId], base);
    expect(done).toMatchObject({ keptGuests: ['Real Guest'], guestsWithBookings: ['Fake Guest'] });
    expect(await count('SELECT 1 FROM booking.bookings WHERE id = $1', [b.id])).toBe(0);
    expect((await pool.query('SELECT full_name, deleted_at FROM guest.guests WHERE mobile_e164 = ANY($1)', [[`+91${real}`, `+91${fake}`]])).rows)
      .toEqual([{ full_name: 'Real Guest', deleted_at: null }]);
  });
});
