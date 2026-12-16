/**
 * What to say when this CLI meets a Tower, or a global.db, from before it.
 *
 * Right after an upgrade every user is in this state: the new CLI is on the path and the
 * Tower that was already running is the old one, with the old routes and a database it
 * has not migrated. The remedy is the same each time, so it is worded once.
 */

/** Restarts Tower. `afx tower stop` exits 0 when Tower is not running, so this also starts one. */
export const TOWER_RESTART_COMMAND = 'afx tower stop && afx tower start';

/**
 * Why one of Tower's own routes gave no answer, from a client call's failure. `older` finishes "its Codev …" for
 * a Tower that has no such route: `has no /api/machine`.
 */
export function towerFailureError(failure: { error: string; unknownRoute?: boolean; unanswered?: boolean }, older: string): Error {
  if (failure.unknownRoute) return new Error(`this Tower is older: its Codev ${older}. Update it, then restart Tower`);
  if (failure.unanswered) return new Error(`Tower did not answer (${failure.error}); is it running? Start it with \`afx tower start\``);
  return new Error(`Tower refused: ${failure.error}`);
}

/** For a route the running Tower does not have. `lacks` finishes "it …": `has no address book`. */
export function olderTowerError(lacks: string): string {
  return `The running Tower is older than this CLI: it ${lacks}. Restart Tower to pick up the new version: ${TOWER_RESTART_COMMAND}`;
}
