/**
 * The Site Manager's state (Spec 2041): the one contract the CLI (`afx manager status --json`,
 * `afx status`), Tower's routes (`GET /api/site-manager`, `/api/status`'s `siteManager`) and the
 * landing page read. Every field is always present, so a reader never has to tell "absent"
 * from "unknown".
 */

/**
 * Tower's lifecycle states for its Site Manager.
 *
 * - `starting`: launched, and its ready prompt not yet seen.
 * - `running`: its ready prompt was seen since this launch; or its readiness cannot be read
 *   (`readinessKnown: false`, with the reason): the harness has no screen profile, or past the
 *   grace period the render gate's classifier cannot read its screen.
 * - `not-ready`: launched, and past the grace period its screen, which the classifier reads,
 *   is not a ready prompt. Its terminal often shows the harness's folder-trust or sign-in
 *   prompt.
 * - `stopped`: not running: Tower has not started it yet, or a person stopped it.
 * - `off`: turned off by configuration (`siteManager.enabled: false`), or by the test switch.
 * - `failed`: it could not start, or its terminal ended and was not restarted.
 */
export type SiteManagerStateName = 'starting' | 'running' | 'not-ready' | 'stopped' | 'off' | 'failed';

export interface SiteManagerState {
  state: SiteManagerStateName;
  /**
   * The harness it runs under, or ran or tried to run under in this state; null when none was
   * resolved (it is off, or its settings could not be read).
   */
  harness: string | null;
  /**
   * For a person to read: why it is not ready, off, failed or stopped, or why its readiness
   * cannot be read. Always set for `not-ready`, `failed` and `off`, and for `running` with
   * `readinessKnown: false`; null for `starting` and for `running` with its readiness known.
   */
  reason: string | null;
  /**
   * Spec 2104 (F1, #2047): the harness first-run screen its terminal shows, when the render gate
   * positively identified one (Claude Code only): `folder-trust`, `onboarding`,
   * `bypass-permissions-warning` or `sign-in` (the sdk's `FirstRunScreen`, whose words are
   * `firstRunScreenWords`). Set only with `not-ready`; null otherwise. Absent from a Tower older
   * than Spec 2104.
   */
  firstRunScreen?: string | null;
  /**
   * Whether Tower can tell a ready prompt from any other screen for this harness: false for a
   * harness the render gate has no screen profile for (opencode today), and for one whose
   * screen its classifier cannot read (codex while #1858 is open). Its state then reads
   * "running (readiness not known)" with the reason, rather than a guess either way.
   */
  readinessKnown: boolean;
  /** Its address: always `manager`. */
  address: 'manager';
  /** When this state began (ISO 8601). */
  since: string;
  /** The terminal a client attaches to; null when it has none (`stopped`, `off`, `failed`). */
  terminalId: string | null;
}

/** The controls `POST /api/site-manager/<action>` accepts. */
export type SiteManagerAction = 'start' | 'stop' | 'restart';

/**
 * The 200 response of `POST /api/site-manager/<action>`. An action that finds nothing to do
 * (start on a live Site Manager, stop on one that is not live) succeeds with `changed: false`
 * and the current state. A start that fails is still answered 200, with `state: 'failed'` and
 * its reason: the caller reads the state.
 */
export interface SiteManagerActionResponse {
  action: SiteManagerAction;
  changed: boolean;
  siteManager: SiteManagerState;
}

/** The SSE notification type Tower broadcasts once per launch when it is not ready. */
export const SITE_MANAGER_NOT_READY_EVENT = 'site-manager-not-ready';
