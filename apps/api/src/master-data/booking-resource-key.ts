/**
 * The ONLY bookable / lockable resource in the system: Date + GP Cabin + Fixed Slot
 * (PRD §10, TS §2.1, Schema V1.2 §8.2 and §9). There is no second key and no leader-room
 * resource (founder decision C30). The database-level unique index that enforces this key
 * (ux_booking_resources_active_key) is created with booking_resources in the booking-engine phase.
 */
export interface BookingResourceKey {
  readonly bookingDate: string; // YYYY-MM-DD, IST business date
  readonly cabinCode: string; // e.g. CAB-LOTUS
  readonly slotCode: string; // e.g. SGK-02
}

export const BOOKING_RESOURCE_KEY_FIELDS = ['bookingDate', 'cabinCode', 'slotCode'] as const;

export function resourceKeyString(key: BookingResourceKey): string {
  return `${key.bookingDate}|${key.cabinCode}|${key.slotCode}`;
}
