/** Server time source. Tests replace it to check dates and times precisely; production uses the real clock. */
export interface Clock {
  now(): Date;
}
export const CLOCK = Symbol('CLOCK');
export const systemClock: Clock = { now: () => new Date() };
