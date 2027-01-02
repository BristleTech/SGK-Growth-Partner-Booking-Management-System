import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { RULES } from '../scripts/integrity-check';
import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { PG_POOL } from '../src/database/database.module';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service';
import { TestClock, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { A, activePartner, confirmed } from './ops-helpers';
import { testPool } from './test-db';
import { Staff, request as book, staffJars } from './workflow-helpers';

/** Admin-only delete with a 7-day recycle bin (0073), with the app on the production least-privilege database role. */
describe('Recycle bin: Growth Partners and guests', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let bin: RecycleBinService;
  // A week no other test file books: all files share one test database, in an order that changes from run to run.
  const clock = new TestClock(new Date('2027-09-13T09:00:00+05:30'));
  const saved = process.env.TEST_APP_DB_ROLE;

  beforeAll(async () => {
    process.env.TEST_APP_DB_ROLE = 'sgk_app_role';
    app = await createTestApp(clock);
    if (saved === undefined) delete process.env.TEST_APP_DB_ROLE; else process.env.TEST_APP_DB_ROLE = saved;
    pool = testPool();
    s = await staffJars(app, pool);
    bin = app.get(RecycleBinService);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  const age = (table: string, id: string, days: number) => pool.query(`UPDATE ${table} SET deleted_at = now() - $2 * interval '1 day' WHERE id = $1`, [id, days]);
  const binIds = async () => (await A(app, s.admin).get('/api/v1/admin/recycle-bin')).body.items.map((x: { id: string }) => x.id);
  /** Forgets earlier codes, so a second sign-in does not hit the resend wait. */
  const noOtpWait = (mobile: string) => pool.query('DELETE FROM identity.otp_challenges WHERE mobile_e164 = $1', [`+91${mobile}`]);
  const guestId = async (mobile: string) => (await pool.query('SELECT id FROM guest.guests WHERE mobile_e164 = $1', [`+91${mobile}`])).rows[0]?.id as string;

  it('only the Admin role can delete, see the bin and restore; not Sub Admin', async () => {
    const id = await createPartner(pool, uniqueMobile());
    const sub = await createStaff(pool, 'SUB_ADMIN');
    const subJar = await loginStaff(app, sub.email);
    for (const jar of [subJar, s.MD, s.RECEPTION]) {
      expect((await A(app, jar).del(`/api/v1/admin/growth-partners/${id}`)).status).toBe(403);
      expect((await A(app, jar).del(`/api/v1/admin/guests/${randomUUID()}`)).status).toBe(403);
      expect((await A(app, jar).get('/api/v1/admin/recycle-bin')).status).toBe(403);
      expect((await A(app, jar).post(`/api/v1/admin/recycle-bin/partner/${id}/restore`)).status).toBe(403);
    }
  });

  it('a deleted partner is signed out, leaves the list and cannot sign in or be reactivated; restore brings them back as they were', async () => {
    const p = await activePartner(app, pool);
    expect((await A(app, s.admin).del(`/api/v1/admin/growth-partners/${p.id}`)).body).toEqual({ deleted: true });
    expect((await A(app, p.jar).get('/api/v1/auth/me')).status).toBe(401);
    await noOtpWait(p.mobile);
    await expect(loginPartner(app, p.mobile)).rejects.toThrow(/GP_DEACTIVATED/);
    expect((await A(app, s.admin).get(`/api/v1/admin/growth-partners?q=${p.mobile}`)).body.items).toEqual([]);
    expect((await A(app, s.admin).get(`/api/v1/admin/growth-partners/${p.id}`)).status).toBe(404);
    expect((await A(app, s.admin).post(`/api/v1/admin/growth-partners/${p.id}/reactivate`)).status).toBe(404);
    expect((await A(app, s.admin).del(`/api/v1/admin/growth-partners/${p.id}`)).status).toBe(404);

    const item = (await A(app, s.admin).get('/api/v1/admin/recycle-bin')).body.items.find((x: { id: string }) => x.id === p.id);
    expect(item).toMatchObject({ kind: 'partner', name: 'Test Partner', mobile: `+91${p.mobile}`, deletedBy: 'Test ADMIN' });
    expect(new Date(item.removedAt).getTime() - new Date(item.deletedAt).getTime()).toBe(7 * 86_400_000);

    expect((await A(app, s.admin).post(`/api/v1/admin/recycle-bin/partner/${p.id}/restore`)).status).toBe(200);
    expect((await A(app, s.admin).get(`/api/v1/admin/growth-partners/${p.id}`)).body.status).toBe('ACTIVE');
    await noOtpWait(p.mobile);
    await loginPartner(app, p.mobile);
    expect(await binIds()).not.toContain(p.id);
  });

  it('a pending partner comes back as pending', async () => {
    const id = await createPartner(pool, uniqueMobile(), 'PENDING_ACTIVATION');
    await A(app, s.admin).del(`/api/v1/admin/growth-partners/${id}`);
    await A(app, s.admin).post(`/api/v1/admin/recycle-bin/partner/${id}/restore`);
    expect((await A(app, s.admin).get(`/api/v1/admin/growth-partners/${id}`)).body.status).toBe('PENDING_ACTIVATION');
  });

  it('refuses while a booking is open (partner and guest) and when a PRM project was ever sent', async () => {
    const mobile = uniqueMobile();
    const b = await confirmed(app, pool, s, { date: '2027-09-14', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Open Guest', mobile }] });
    const p = await A(app, s.admin).del(`/api/v1/admin/growth-partners/${b.p.id}`);
    expect([p.status, p.body.error.code, p.body.error.message]).toEqual([409, 'RECORD_IN_USE', expect.stringContaining('1 cabin booking still open')]);
    const g = await A(app, s.admin).del(`/api/v1/admin/guests/${await guestId(mobile)}`);
    expect([g.status, g.body.error.message]).toEqual([409, expect.stringContaining(b.ref)]);

    const id = await createPartner(pool, uniqueMobile());
    await pool.query(`INSERT INTO prm.deals (deal_type, deal_code, growth_partner_id, title, status) VALUES ('GPL', 'GPL-99901', $1, 'Old land', 'REJECTED')`, [id]);
    const d = await A(app, s.admin).del(`/api/v1/admin/growth-partners/${id}`);
    expect([d.status, d.body.error.message]).toEqual([409, expect.stringContaining('1 PRM project on record')]);
  });

  it('nothing is erased before 7 days, by the job or by the database function itself', async () => {
    const id = await createPartner(pool, uniqueMobile());
    await A(app, s.admin).del(`/api/v1/admin/growth-partners/${id}`);
    await age('partner.growth_partners', id, 6.9);
    await bin.purgeDue();
    expect((await app.get<Pool>(PG_POOL).query('SELECT partner.purge_deleted_partner($1) AS done', [id])).rows[0].done).toBe(false);
    expect(await binIds()).toContain(id);
    const live = await createPartner(pool, uniqueMobile());
    expect((await app.get<Pool>(PG_POOL).query('SELECT partner.purge_deleted_partner($1) AS done', [live])).rows[0].done).toBe(false);
  });

  it('after 7 days a partner is erased with files, drafts and notices; old bookings stay as "Deleted partner"; the number is free again', async () => {
    const guestMobile = uniqueMobile();
    const b = await book(app, pool, { date: '2027-09-15', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Kept Guest', mobile: guestMobile }] });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${b.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' });
    const id = b.p.id;
    const storage = app.get<FileStorage>(FILE_STORAGE);
    const keys = ['profile', 'kyc', 'prm'].map((k) => `${k}/${id}/${randomUUID()}`);
    for (const k of keys) await storage.put(k, Buffer.from('x'));
    const name = `Erase Me ${id}`;
    await pool.query('UPDATE partner.growth_partners SET full_name = $2, profile_image_key = $3 WHERE id = $1', [id, name, keys[0]]);
    await pool.query(`INSERT INTO partner.kyc_documents (growth_partner_id, document_type, storage_key, original_filename, mime_type, file_size_bytes, sha256)
      VALUES ($1, 'PAN', $2, 'pan.png', 'image/png', 1, repeat('a', 64))`, [id, keys[1]]);
    const deal = (await pool.query(`INSERT INTO prm.deals (deal_type, growth_partner_id, title) VALUES ('GPL', $1, 'Draft land') RETURNING id`, [id])).rows[0].id;
    await pool.query(`INSERT INTO prm.files (deal_id, growth_partner_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
      VALUES ($1, $2, 'OWNER_PHOTO', $3, 'image/png', 'o.png', 1, repeat('b', 64), 'GROWTH_PARTNER', $2)`, [deal, id, keys[2]]);
    await pool.query(`INSERT INTO prm.partner_preferences (growth_partner_id, whatsapp_opt_in) VALUES ($1, false)`, [id]);
    expect((await pool.query('SELECT count(*)::int AS n FROM platform.notifications WHERE booking_id = $1', [b.id])).rows[0].n).toBeGreaterThan(0);

    expect((await A(app, s.admin).del(`/api/v1/admin/growth-partners/${id}`)).status).toBe(200);
    await age('partner.growth_partners', id, 7.1);
    // Over 7 days: already gone from the bin and no longer restorable, even before the hourly job runs.
    expect(await binIds()).not.toContain(id);
    expect((await A(app, s.admin).post(`/api/v1/admin/recycle-bin/partner/${id}/restore`)).status).toBe(404);
    expect(await bin.purgeDue()).toBeGreaterThanOrEqual(1);

    const row = (await pool.query('SELECT * FROM partner.growth_partners WHERE id = $1', [id])).rows[0];
    expect(JSON.stringify(row)).not.toContain(b.p.mobile);
    expect(row).toMatchObject({ full_name: 'Deleted partner', status: 'DEACTIVATED', profile_image_key: 'deleted' });
    for (const k of keys) await expect(storage.get(k)).rejects.toThrow();
    for (const [t, c] of [['partner.kyc_documents', 'growth_partner_id'], ['prm.deals', 'growth_partner_id'], ['prm.files', 'growth_partner_id'],
      ['prm.partner_preferences', 'growth_partner_id'], ['identity.sessions', 'subject_id'], ['platform.notifications', 'recipient_id']]) {
      expect([t, (await pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE ${c} = $1`, [id])).rows[0].n]).toEqual([t, 0]);
    }
    expect((await pool.query('SELECT count(*)::int AS n FROM platform.notifications WHERE booking_id = $1', [b.id])).rows[0].n).toBe(0);

    const view = await A(app, s.admin).get(`/api/v1/admin/bookings/${b.id}`);
    expect(view.body).toMatchObject({ referenceId: b.ref, partner: { name: 'Deleted partner', mobile: '—' }, guests: [{ name: 'Kept Guest', mobile: `+91${guestMobile}` }] });
    const events = (await pool.query(`SELECT action, metadata, before_state, after_state FROM platform.audit_events WHERE entity_id = $1 AND action IN ('PARTNER_MOVED_TO_BIN', 'PARTNER_ERASED') ORDER BY id`, [id])).rows;
    expect(events.map((e) => e.action)).toEqual(['PARTNER_MOVED_TO_BIN', 'PARTNER_ERASED']);
    expect(JSON.stringify(events)).not.toContain(name);

    const again = await createPartner(pool, b.p.mobile);
    expect(again).not.toBe(id);
    expect(await bin.purgeDue()).toBe(0);
  });

  it('a guest: hidden at once, restorable, and after 7 days erased from the list and from old bookings', async () => {
    const mobile = uniqueMobile();
    const b = await book(app, pool, { date: '2027-09-16', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Gone Guest', mobile, email: 'gone@example.test' }] });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${b.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' });
    const id = await guestId(mobile);
    expect((await A(app, s.admin).del(`/api/v1/admin/guests/${id}`)).status).toBe(200);
    expect((await A(app, s.admin).get(`/api/v1/admin/guests?q=${mobile}`)).body.items).toEqual([]);
    expect((await A(app, s.admin).get('/api/v1/admin/guests?q=Gone')).body.items).toEqual([]);
    expect((await A(app, s.admin).get(`/api/v1/admin/guests/${id}`)).status).toBe(404);
    expect((await A(app, s.admin).post(`/api/v1/admin/recycle-bin/guest/${id}/restore`)).status).toBe(200);
    expect((await A(app, s.admin).get(`/api/v1/admin/guests/${id}`)).body.name).toBe('Gone Guest');

    await A(app, s.admin).del(`/api/v1/admin/guests/${id}`);
    await age('guest.guests', id, 7.1);
    await bin.purgeDue();
    const row = (await pool.query('SELECT * FROM guest.guests WHERE id = $1', [id])).rows[0];
    expect(row).toMatchObject({ full_name: 'Deleted guest', email: null });
    const view = await A(app, s.admin).get(`/api/v1/admin/bookings/${b.id}`);
    expect(view.body.guests).toEqual([expect.objectContaining({ name: 'Deleted guest', email: null, mobile: '—', mobileMasked: '—' })]);
    const di03 = RULES.find(([code]) => code === 'DI-03')!;
    expect(Number((await pool.query(di03[2])).rows[0].count)).toBe(0);
  });

  it('a guest in the bin who comes on a new booking is restored, not erased later', async () => {
    const mobile = uniqueMobile();
    const guests = [{ name: 'Back Again', mobile }];
    const b = await book(app, pool, { date: '2027-09-17', slotCode: 'SGK-01', dm: 'NONE', guests });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${b.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' });
    const id = await guestId(mobile);
    await A(app, s.admin).del(`/api/v1/admin/guests/${id}`);
    await book(app, pool, { date: '2027-09-17', slotCode: 'SGK-02', dm: 'NONE', guests });
    expect(await binIds()).not.toContain(id);
    expect((await A(app, s.admin).get(`/api/v1/admin/guests/${id}`)).body.bookings).toHaveLength(2);
  });

  it('the number of a partner in the bin cannot register a second account until it is erased', async () => {
    const p = await activePartner(app, pool);
    await A(app, s.admin).del(`/api/v1/admin/growth-partners/${p.id}`);
    await expect(createPartner(pool, p.mobile)).rejects.toThrow(/duplicate key/);
  });
});
