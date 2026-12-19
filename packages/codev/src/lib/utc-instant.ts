/**
 * What counts as a real UTC instant, in one place (Spec 2458).
 *
 * Tower-to-Tower reads (`agent-farm/peer/reads.ts`) and a builder's estimate record
 * (`lib/builder-estimate.ts`) both accept only a time written as an ISO 8601 UTC instant that names
 * a time that exists. Moved here from the peer reads unchanged, so the two cannot drift apart.
 */

import { PEER_READ_INSTANT_PATTERN } from '@cluesmith/codev-types';

/** A time's calendar fields, as ISO 8601 writes them: date, hours, minutes, and seconds if given. */
const TIME_FIELDS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/;

/**
 * Does `text` name a time that exists: a month of the year, a day of that month, an hour of the
 * day, a minute and a second? `Date.parse` would read 30 February as 2 March, and 24:00 as the next
 * day: such a time is refused, never moved. The month's last day is day 0 of the next month, and
 * `setUTCFullYear` counts months from 0, so the month as written (from 1) names that next month.
 */
export function namesARealTime(text: string): boolean {
  const fields = TIME_FIELDS.exec(text);
  if (fields === null) return false;
  const [year, month, day, hour, minute, second] = fields.slice(1).map((field) => (field === undefined ? 0 : Number(field)));
  const lastOfMonth = new Date(0);
  lastOfMonth.setUTCFullYear(year, month, 0);
  return month >= 1 && month <= 12 && day >= 1 && day <= lastOfMonth.getUTCDate() && hour <= 23 && minute <= 59 && second <= 59;
}

/** Is `text` an ISO 8601 UTC instant (`YYYY-MM-DDTHH:MM:SS[.fraction]Z`) naming a time that exists? */
export function isUtcInstant(text: string): boolean {
  return PEER_READ_INSTANT_PATTERN.test(text) && namesARealTime(text);
}
