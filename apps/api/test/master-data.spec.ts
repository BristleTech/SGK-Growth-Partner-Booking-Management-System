import { Pool } from 'pg';
import { buildCabinSlotGrid, maxGuests } from '../src/master-data/cabin-slot-grid';
import { resourceKeyString } from '../src/master-data/booking-resource-key';
import { MasterDataRepository } from '../src/master-data/master-data.repository';
import { testPool } from './test-db';

const PRD_CATEGORIES = [
  'Lawyer', 'Judge', 'CA', 'IT Sector', 'Doctor', 'Sub-Registrar', 'District Registrar', 'Journalist', 'Politician',
  'Retd. IAS / IPS Officer', 'Teacher', 'NRI', 'HNI / UHNI', 'Industrialist', 'Architect', 'Wealth Manager',
  'Sr. Channel Partner Head', 'Community Head', 'Referrals', 'Retd. Civilians', 'Business Owner',
  'Banking Sector (Manager Grade)', 'CXO', 'Stock Market Trader', 'Real Estate Developer', 'Land Consultant',
  'Retd. Tahsildar / MRO / VRO', 'Financial & Investment Professional', 'Others',
];

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

describe('Phase 1 master data (PostgreSQL)', () => {
  let pool: Pool;
  let repo: MasterDataRepository;

  beforeAll(() => {
    pool = testPool();
    repo = new MasterDataRepository(pool);
  });
  afterAll(() => pool.end());

  it('has exactly 5 cabins, in the approved order', async () => {
    const cabins = await repo.cabins();
    expect(cabins.map((c) => c.code)).toEqual(['CAB-LOTUS', 'CAB-NANDI', 'CAB-VAJRA', 'CAB-AAKASH', 'CAB-SURYA']);
    expect(cabins.every((c) => c.isActive)).toBe(true);
  });

  it('gives every standard cabin a capacity of 5 (1 partner + 4 guests)', async () => {
    const standard = (await repo.cabins()).filter((c) => c.code !== 'CAB-SURYA');
    expect(standard).toHaveLength(4);
    for (const c of standard) {
      expect(c.capacityTotal).toBe(5);
      expect(maxGuests(c)).toBe(4);
    }
  });

  it('gives SURYA a capacity of 10 (1 partner + 9 guests)', async () => {
    const surya = (await repo.cabins()).find((c) => c.code === 'CAB-SURYA')!;
    expect(surya.capacityTotal).toBe(10);
    expect(maxGuests(surya)).toBe(9);
  });

  it('gives a Presentation Screen to SURYA only', async () => {
    const withScreen = (await repo.cabins()).filter((c) => c.hasPresentationScreen).map((c) => c.code);
    expect(withScreen).toEqual(['CAB-SURYA']);
  });

  it('has exactly 7 active fixed one-hour slots with the approved times', async () => {
    const slots = (await repo.slots()).filter((s) => s.isActive);
    expect(slots.map((s) => [s.code, s.startTime, s.endTime])).toEqual([
      ['SGK-01', '10:00', '11:00'],
      ['SGK-02', '11:00', '12:00'],
      ['SGK-03', '12:00', '13:00'],
      ['SGK-04', '15:00', '16:00'],
      ['SGK-05', '16:00', '17:00'],
      ['SGK-06', '17:00', '18:00'],
      ['SGK-07', '18:00', '19:00'],
    ]);
    for (const s of slots) expect(toMinutes(s.endTime) - toMinutes(s.startTime)).toBe(60);
  });

  it('produces exactly 5 × 7 = 35 unique cabin-slots for a working day', async () => {
    const grid = buildCabinSlotGrid('2026-10-05', await repo.cabins(), await repo.slots()); // a Monday
    expect(grid).toHaveLength(35);
    expect(new Set(grid.map(resourceKeyString)).size).toBe(35);
  });

  it('keeps the buffer and lunch periods outside every bookable slot', async () => {
    const periods = await repo.nonBookablePeriods();
    expect(periods.map((p) => [p.label, p.startTime, p.endTime])).toEqual([
      ['BUFFER', '13:00', '13:20'],
      ['LUNCH', '13:20', '14:30'],
      ['BUFFER', '14:30', '15:00'],
    ]);
    const slots = await repo.slots();
    for (const p of periods) {
      for (const s of slots) {
        const overlaps = toMinutes(p.startTime) < toMinutes(s.endTime) && toMinutes(s.startTime) < toMinutes(p.endTime);
        expect(overlaps).toBe(false);
      }
    }
  });

  it('refuses a slot that is not exactly one hour', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await expect(
        client.query(`INSERT INTO master.slots (code, start_time, end_time, display_order) VALUES ('X-1', '13:00', '14:30', 99)`),
      ).rejects.toThrow(/slots_one_hour/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('has exactly the 29 PRD categories, and only "Others" needs "Please specify"', async () => {
    const categories = await repo.categories();
    expect(categories.map((c) => c.label)).toEqual(PRD_CATEGORIES);
    expect(categories.filter((c) => c.requiresSpecify).map((c) => c.label)).toEqual(['Others']);
  });
});
