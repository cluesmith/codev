/**
 * Times in the conversation (Spec 2136, R5.9): items show none inline; each item's time is in its
 * tooltip and accessible name, and a quiet time line names the later item's time after a long gap.
 */

/** "14:02": the time of day, for an accessible name. Empty for a time that does not parse. */
export function shortTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** "9 Dec 2026, 14:02:07": the whole time, for a tooltip and a time line. Empty for a time that does not parse. */
export function fullTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** "1.2 MB": a size for a cut's mark (R4.3), in decimal units (1 KB is 1,000 bytes). */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} byte${bytes === 1 ? '' : 's'}`;
  if (bytes < 999_950) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Whole seconds, minutes and hours in an elapsed time (never negative). */
function parts(ms: number): { hours: number; minutes: number; seconds: number } {
  const total = Math.max(0, Math.floor(ms / 1000));
  return { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60 };
}

/** "12 s", "1 min 4 s", "1 h 2 min": an elapsed time on the state line and the live card (R6.6, R7.1). */
export function elapsedShort(ms: number): string {
  const { hours, minutes, seconds } = parts(ms);
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return `${minutes} min ${seconds} s`;
  return `${seconds} s`;
}

function unit(count: number, name: string): string {
  return `${count} ${name}${count === 1 ? '' : 's'}`;
}

/** "12 seconds", "1 minute 4 seconds": the same time, for an accessible name. */
export function elapsedSpoken(ms: number): string {
  const { hours, minutes, seconds } = parts(ms);
  if (hours > 0) return `${unit(hours, 'hour')} ${unit(minutes, 'minute')}`;
  if (minutes > 0) return `${unit(minutes, 'minute')} ${unit(seconds, 'second')}`;
  return unit(seconds, 'second');
}
