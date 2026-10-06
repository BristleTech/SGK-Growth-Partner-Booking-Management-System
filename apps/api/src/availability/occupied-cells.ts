/**
 * BOOKED / HELD CELLS INPUT (founder decision P4-1 = A).
 *
 * Phase 4 provided an empty source. Phase 5 connects it to booking.booking_resources
 * (see bookings/booking-occupied-cells.ts). The availability engine and Admin blocks treat every
 * cell returned here as occupied.
 */
export interface OccupiedCell {
  kind: 'HOLD' | 'BOOKING';
  resourceId: string;
  resourceType: string;
  bookingId: string | null;
  referenceId: string | null;
  status: string | null;
  partnerId: string | null;
  partnerName: string | null;
  holdExpiresAt: string | null;
}

export interface OccupiedCellsSource {
  /** Cells "YYYY-MM-DD|CAB-XXX|SGK-0N" occupied by a booking or an unexpired hold on that date. */
  occupiedOn(date: string): Promise<Map<string, OccupiedCell>>;
  /** True when one-booking-per-day applies and the partner already has a booking that day. */
  partnerDayTaken(partnerId: string, date: string, excludeBookingId?: string | null): Promise<boolean>;
  /** Optional batch form of occupiedOn for a date range (Phase 12, D-06: same rows, one query). */
  occupiedBetween?(from: string, to: string): Promise<Map<string, OccupiedCell>>;
  /** Optional batch form of partnerDayTaken for a date range: the dates the partner already has taken. */
  partnerDaysTaken?(partnerId: string, from: string, to: string): Promise<Set<string>>;
}

export const OCCUPIED_CELLS = Symbol('OCCUPIED_CELLS');
export const cellKey = (date: string, cabinCode: string, slotCode: string) => `${date}|${cabinCode}|${slotCode}`;
