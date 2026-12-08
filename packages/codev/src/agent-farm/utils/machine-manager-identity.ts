/**
 * The Machine Manager's identity variable (Spec 2041).
 *
 * Tower sets `CODEV_MACHINE_MANAGER=1` in the Machine Manager's terminal and in no other, and
 * clears `CODEV_ARCHITECT_NAME` there, as it sets `CODEV_ARCHITECT_NAME` in an architect's.
 * The trust model is the architect's (#1214): the variable is what Tower put in the
 * terminal it started. Reading it never guesses: absent means "not the Machine Manager", and a
 * value Tower never writes is reported, not read either way.
 */

/** The variable Tower injects into the Machine Manager's terminal, and only there. */
export const MACHINE_MANAGER_ENV = 'CODEV_MACHINE_MANAGER';

/** The one value Tower writes to it. */
export const MACHINE_MANAGER_ENV_VALUE = '1';

/**
 * The variable Codev 4.0.0 set there instead (Issue #2126: the Site Manager is now the Machine
 * Manager). A Machine Manager that a 4.0.0 Tower started and this Tower reconnected still has it,
 * and not the new one, until it is started again. It is never read as an identity: a terminal with
 * it alone is refused, saying how to start it again.
 */
export const RETIRED_MACHINE_MANAGER_ENV = 'CODEV_SITE_MANAGER';

/** Why a terminal with only {@link RETIRED_MACHINE_MANAGER_ENV} is refused, and what to do. */
export const RETIRED_MACHINE_MANAGER_ENV_MESSAGE =
  `this terminal is the Machine Manager as Codev 4.0.0 started it (${RETIRED_MACHINE_MANAGER_ENV} is set, and this ` +
  `version reads ${MACHINE_MANAGER_ENV}). Ask the person to run \`afx manager restart\`: it starts again under ` +
  'this version and resumes its conversation';

/** What this environment says about the Machine Manager variable. */
export type MachineManagerFlag =
  | { state: 'absent' }
  | { state: 'set' }
  /** Set to something Tower never writes: a signal to report, never to read. */
  | { state: 'invalid'; value: string }
  /** Only the 4.0.0 variable is set: refused, never read ({@link RETIRED_MACHINE_MANAGER_ENV}). */
  | { state: 'retired' };

/** Read the Machine Manager variable. Unset and empty are both absent. */
export function readMachineManagerFlag(env: NodeJS.ProcessEnv = process.env): MachineManagerFlag {
  const value = env[MACHINE_MANAGER_ENV]?.trim();
  if (!value) return env[RETIRED_MACHINE_MANAGER_ENV]?.trim() ? { state: 'retired' } : { state: 'absent' };
  if (value === MACHINE_MANAGER_ENV_VALUE) return { state: 'set' };
  return { state: 'invalid', value };
}
