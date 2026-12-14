/**
 * A stuck terminal (Spec 2294): one that cannot go on without a person. Wire shape only.
 *
 * Tower judges each terminal in one place (`servers/stuck.ts`), on read, from what it already holds.
 * The agent's served state, the "Message delivery is STUCK" notice and this record all come from that
 * judgment. A record is never stored: it appears with its cause and goes with it.
 */

/** Whose terminal it is. */
export type StuckTerminalKind = 'architect' | 'builder' | 'shell' | 'machine-manager';

/**
 * What stops it, in the order that names a terminal with more than one:
 *
 * - `screen`: it shows a screen Tower recognises as one only a person answers;
 * - `no-input-box`: Tower has found no input box on it for a while, and messages are held for it;
 * - `asks`: the agent reported a permission prompt or a question;
 * - `messages-held`: its messages have been held past the time Tower reports it.
 *
 * An open set: a reader that does not know a cause shows `why` and `action` as they are.
 */
export type StuckCause = 'screen' | 'no-input-box' | 'asks' | 'messages-held' | (string & {});

/**
 * One stuck terminal. It names no workspace: a reader takes it from the workspace it is listed under.
 * `why` and `action` are plain text worded by Tower, which every surface renders as text, never as
 * markup. `why` can hold a command the agent asks permission for. Neither says an age or a number of
 * messages (`since` and `heldMessages` do), so they stay the same while the cause does.
 */
export interface StuckTerminal {
  /**
   * `stuck.<kind>.<agent>` (`stuck.architect.main`), or `stuck.manager` for the Machine Manager. The
   * same for as long as any cause holds, and unique in its workspace.
   */
  id: string;
  kind: StuckTerminalKind;
  /** The agent's name in its workspace, as messages address it. */
  agent: string;
  /** The cause that names it. `since`, `why` and `action` describe this one. */
  cause: StuckCause;
  /** ISO 8601 time the cause began. */
  since: string;
  /** Why it is stuck. */
  why: string;
  /** What a person does about it. It names no key as safe on a screen Tower has not recognised. */
  action: string;
  /** How many messages wait for it that could be delivered now; 0 for none. Never their contents. */
  heldMessages: number;
  /** Its tab on the workspace's own page, or null when it has none. */
  tabId: string | null;
  /** Its live terminal, or null when it has no running session. */
  terminalId: string | null;
  /** The harness Tower identifies in it (`claude`), or null. */
  harness: string | null;
}

/**
 * The prefix of every stuck terminal's id. It is Tower's alone: the decisions file's check reports an
 * item whose id begins with it, as it does for a request's (`REQUEST_ID_PREFIX`).
 */
export const STUCK_ID_PREFIX = 'stuck.';

/** Whether an Attention id is a stuck terminal's: one that begins {@link STUCK_ID_PREFIX}. */
export function isStuckId(id: string): boolean {
  return id.startsWith(STUCK_ID_PREFIX);
}
