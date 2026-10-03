import { buildCabinSlotGrid, maxGuests } from '../src/master-data/cabin-slot-grid';
import { Cabin, Slot } from '../src/master-data/master-data.types';

const cabin = (code: string, order: number, capacity = 5, isActive = true): Cabin => ({
  id: code, code, name: code, descriptor: '', capacityTotal: capacity, hasPresentationScreen: false, displayOrder: order, isActive,
});
const slot = (code: string, order: number, isActive = true): Slot => ({
  id: code, code, startTime: '10:00', endTime: '11:00', displayOrder: order, isActive,
});

describe('cabin-slot grid (unit)', () => {
  it('multiplies active cabins by active slots only', () => {
    const grid = buildCabinSlotGrid('2026-10-05', [cabin('CAB-A', 1), cabin('CAB-B', 2, 5, false)], [slot('S1', 1), slot('S2', 2)]);
    expect(grid).toHaveLength(2);
    expect(grid.map((k) => k.cabinCode)).toEqual(['CAB-A', 'CAB-A']);
  });

  it('rejects a malformed date', () => {
    expect(() => buildCabinSlotGrid('05-10-2026', [], [])).toThrow('Invalid business date');
  });

  it('counts the Growth Partner as one person', () => {
    expect(maxGuests(cabin('CAB-A', 1, 5))).toBe(4);
    expect(maxGuests(cabin('CAB-S', 1, 10))).toBe(9);
  });
});
