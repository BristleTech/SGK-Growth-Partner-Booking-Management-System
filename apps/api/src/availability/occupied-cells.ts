/**
 * BOOKED / HELD CELLS INPUT (founder decision P4-1 = A).
 *
 * Phase 4 has no bookings or holds, so this source is intentionally EMPTY. In Phase 5 it is replaced by a
 * source that reads active rows of booking.booking_resources (bookings, review holds, suggested slots,
 * reschedules). The availability engine and Admin blocks already treat any cell it returns as occupied.
 */
export interface OccupiedCellsSource {
  /** Keys "YYYY-MM-DD|CAB-XXX|SGK-0N" occupied by a booking or hold on that date. */
  occupiedOn(date: string): Promise<Set<string>>;
}

export class NoBookingsYetOccupiedCells implements OccupiedCellsSource {
  async occupiedOn(): Promise<Set<string>> {
    return new Set();
  }
}

export const OCCUPIED_CELLS = Symbol('OCCUPIED_CELLS');
export const cellKey = (date: string, cabinCode: string, slotCode: string) => `${date}|${cabinCode}|${slotCode}`;
