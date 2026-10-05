import { addDays, isValidDate } from '../availability/business-time';
import { ApiError } from '../errors/api-error';

export const MAX_RANGE_DAYS = 366;
export interface Range { from: string; to: string; cabin: string | null; dm: string | null }

/** IST calendar days, inclusive, at most 366 days (P11-6). Filters only where the report supports them. */
export function parseRange(q: Record<string, unknown>, allow: { cabin: boolean; dm: boolean }): Range {
  const fields: Record<string, string> = {};
  if (!isValidDate(q.from)) fields.from = 'Choose a start date';
  if (!isValidDate(q.to)) fields.to = 'Choose an end date';
  const from = q.from as string;
  const to = q.to as string;
  if (!Object.keys(fields).length) {
    if (from > to) fields.to = 'The end date must be on or after the start date';
    else if (addDays(from, MAX_RANGE_DAYS - 1) < to) fields.to = `Choose at most ${MAX_RANGE_DAYS} days`;
  }
  const cabin = typeof q.cabin === 'string' && q.cabin ? q.cabin : null;
  const dm = typeof q.decisionMaker === 'string' && q.decisionMaker ? q.decisionMaker : null;
  if (cabin && !allow.cabin) fields.cabin = 'This report has no cabin filter';
  if (dm && !allow.dm) fields.decisionMaker = 'This report has no decision-maker filter';
  if (cabin && !/^CAB-[A-Z]+$/.test(cabin)) fields.cabin = 'Unknown cabin';
  if (dm && !['MD', 'CEO', 'BDM', 'NONE'].includes(dm)) fields.decisionMaker = 'Unknown decision maker';
  if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
  return { from, to, cabin, dm };
}
