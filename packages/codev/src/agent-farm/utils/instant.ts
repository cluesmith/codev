/** Dates and times a person or a program writes, read strictly: nothing is guessed, and no day that is not one is taken. */

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether the calendar has this day: `Date` would take 30 February for 2 March. */
function isDay(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Epoch ms of an ISO 8601 time with its zone (`2026-12-01T09:00:00Z`, `…+02:00`), or null for anything else. */
export function parseInstant(written: string): number | null {
  const match = INSTANT.exec(written);
  if (match === null || !isDay(Number(match[1]), Number(match[2]), Number(match[3]))) return null;
  const ms = Date.parse(written);
  return Number.isNaN(ms) ? null : ms;
}

/** Epoch ms of the start of a day (`2026-12-01`) in this process's time zone, or {@link parseInstant}'s of a full time. */
export function parseDayOrInstant(written: string): number | null {
  const match = DAY.exec(written);
  if (match === null) return parseInstant(written);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return isDay(year, month, day) ? new Date(year, month - 1, day).getTime() : null;
}
