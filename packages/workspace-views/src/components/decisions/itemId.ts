/**
 * The architect an Attention item's id names: `<architect>-<n>` (`web-4` is web's), null for an id
 * that does not follow it. The rule Tower uses to choose who a question goes to (Spec 2209); one copy
 * for the card and the Tower page's list.
 */
export function architectOfItemId(id: string): string | null {
  const match = /^(.+)-\d+$/.exec(id);
  return match ? match[1] : null;
}

/**
 * Spec 2269: how every request id begins. Equal to codev-types' `REQUEST_ID_PREFIX` (a test holds them
 * together); a literal here because the views import codev-types as types only.
 */
export const REQUEST_ID_PREFIX = 'request.';

/** Spec 2269: whether an Attention id is a request's: one that begins {@link REQUEST_ID_PREFIX}, the one test Tower uses too. */
export function isRequestId(id: string): boolean {
  return id.startsWith(REQUEST_ID_PREFIX);
}

/** Spec 2294: how every stuck terminal's id begins. Equal to codev-types' `STUCK_ID_PREFIX`, as {@link REQUEST_ID_PREFIX} is to its own. */
export const STUCK_ID_PREFIX = 'stuck.';

/** Spec 2294: whether an Attention id is a stuck terminal's: one that begins {@link STUCK_ID_PREFIX}. */
export function isStuckId(id: string): boolean {
  return id.startsWith(STUCK_ID_PREFIX);
}
