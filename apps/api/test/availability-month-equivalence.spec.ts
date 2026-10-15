import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AvailabilityService } from '../src/availability/availability.service';
import { activePartner, api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { A } from './ops-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars } from './workflow-helpers';

/**
 * Phase 12 — D-06 regression: the batched month calendar must return EXACTLY the per-day dayGrid state for every
 * day (holds, bookings, blocks, holiday, suggested-slot date, one-per-day, window edges). Clock: 2 Aug 2027 IST (dates used: Aug–Sep 2027 only).
 */
describe('Phase 12 — D-06: month calendar = per-day states', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2027-08-02T09:00:00+05:30'));

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('every day of two months matches dayGrid, for an anonymous view and for partners with bookings, holds and a suggested slot', async () => {
    const av = app.get(AvailabilityService);
    const p1 = await request(app, pool, { date: '2027-08-04', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });   // booking (one-per-day)
    const p2 = await request(app, pool, { date: '2027-08-05', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'BDM' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${p2.id}/route`);
    await A(app, s.BDM).post(`/api/v1/leadership/requests/${p2.id}/suggest-slot`, { date: '2027-08-10', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-03' }); // suggested date
    const holder = await activePartner(app, pool);
    await api(app, holder.jar).post('/api/v1/booking-holds', { date: '2027-08-06', cabinCode: 'CAB-SURYA', slotCode: 'SGK-04' });                 // a live hold
    await A(app, s.admin).post('/api/v1/admin/cabin-blocks', { date: '2027-08-07', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-05', reasonCode: 'MAINTENANCE' });
    await A(app, s.admin).post('/api/v1/admin/holidays', { date: '2027-08-13', name: 'Equivalence holiday' });
    // fill every cell of one day so it is FULLY_BOOKED for everyone else
    const cabins = ['CAB-LOTUS', 'CAB-NANDI', 'CAB-VAJRA', 'CAB-AAKASH', 'CAB-SURYA'];
    const slots = ['SGK-01', 'SGK-02', 'SGK-03', 'SGK-04', 'SGK-05', 'SGK-06', 'SGK-07'];
    for (const c of cabins) for (const sl of slots) await request(app, pool, { date: '2027-08-09', cabinCode: c, slotCode: sl, dm: 'NONE' });
    const viewers: Array<string | undefined> = [undefined, (await pool.query('SELECT growth_partner_id FROM booking.bookings WHERE id = $1', [p1.id])).rows[0].growth_partner_id,
      (await pool.query('SELECT growth_partner_id FROM booking.bookings WHERE id = $1', [p2.id])).rows[0].growth_partner_id, holder.id];
    const seen = new Set<string>();
    for (const month of ['2027-08', '2027-09']) {
      for (const v of viewers) {
        const batched = await av.monthStates(month, v);
        for (const d of batched) {
          const single = (await av.dayGrid(d.date, v)).state;
          expect([month, v ?? 'anon', d.date, d.state]).toEqual([month, v ?? 'anon', d.date, single]);
          seen.add(d.state);
        }
      }
    }
    // the data set really exercises every date state
    expect([...seen].sort()).toEqual(['ALREADY_BOOKED_BY_YOU', 'AVAILABLE', 'FULLY_BOOKED', 'HOLIDAY', 'NON_WORKING', 'OUTSIDE_WINDOW']);
  },
  // Explicit timeout for THIS test only (the global Jest default of 5 s is unchanged). Measured: 2.1–2.6 s alone and
  // 2.9 s inside the full suite (2 CPUs), 3.1 s on a 1-CPU sandbox; > 5 s on the GitHub CI runner. About 70 % is the
  // setup that fills one day: 35 different partners (the one-booking-per-partner-per-day rule requires that), each
  // signing in and booking through the real API. The code under test is fast (8 month calculations ≈ 40 ms;
  // 488 single-day comparisons ≈ 400 ms). 30 s ≈ 10× the worst measured time, yet still fails a genuine hang quickly.
  30_000);
});
