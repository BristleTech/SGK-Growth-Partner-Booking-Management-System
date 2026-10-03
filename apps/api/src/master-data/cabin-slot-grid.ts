import { BookingResourceKey } from './booking-resource-key';
import { Cabin, Slot } from './master-data.types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Every bookable cabin-slot for one business date: active cabins × active slots.
 * With the frozen master data this is 5 × 7 = 35 (PRD §04, AC-05).
 * Whether a date is a working day, a holiday or inside the booking window is decided by the
 * availability engine in a later phase; this function only builds the grid for a given date.
 */
export function buildCabinSlotGrid(bookingDate: string, cabins: Cabin[], slots: Slot[]): BookingResourceKey[] {
  if (!DATE_RE.test(bookingDate)) throw new Error(`Invalid business date: ${bookingDate}`);
  const activeCabins = cabins.filter((c) => c.isActive).sort((a, b) => a.displayOrder - b.displayOrder);
  const activeSlots = slots.filter((s) => s.isActive).sort((a, b) => a.displayOrder - b.displayOrder);
  const grid: BookingResourceKey[] = [];
  for (const cabin of activeCabins) {
    for (const slot of activeSlots) {
      grid.push({ bookingDate, cabinCode: cabin.code, slotCode: slot.code });
    }
  }
  return grid;
}

/** Maximum guests = capacity − 1, because the Growth Partner counts as one person (C25, C28). */
export function maxGuests(cabin: Cabin): number {
  return cabin.capacityTotal - 1;
}
