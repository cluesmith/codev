/**
 * Issue #2417: Codex's start-up update question, kept off the Codex agents Codev starts.
 *
 * With a newer Codex release out, Codex started with no prompt (an architect, a relaunch, the
 * Machine Manager) opens on "Update available · <old> → <new>" with "Update now" marked, and waits
 * there for a key. Tower holds every message to it, so the agent never comes up (Spec 2410, R12a).
 * Codex's `-c check_for_update_on_startup=false` turns the question off, so every Codex launch by
 * Codev carries it, with two exceptions:
 *
 * - the Codex being launched does not take the key. An unknown `-c` key stops Codex before it runs
 *   anything, so the key is added only when a probe shows the program takes it:
 *   `<program> -c check_for_update_on_startup=false features list` exiting 0 within a short
 *   deadline. A program that refuses it, fails, or times out starts exactly as it did before.
 * - the command already sets the key, either way: a person's own choice in a profile wins.
 *
 * The cost: Codex agents Codev starts no longer offer Codex's update; a person's own Codex does.
 */

import { commandLaunch } from '../../lib/platform/command-launch.js';
import { isUnderTestRunner, registerTestReset } from '../../lib/test-env.js';

/** Codex's configuration key for its start-up update question. */
export const CODEX_UPDATE_CHECK_KEY = 'check_for_update_on_startup';

/** The words that turn the question off, as a Codex command line takes them. */
export const CODEX_UPDATE_CHECK_OFF: readonly string[] = ['-c', `${CODEX_UPDATE_CHECK_KEY}=false`];

/** How long the probe may run before it counts as failed. */
const PROBE_TIMEOUT_MS = 5000;

/** Each program's answer, asked once in this process. */
const takesKey = new Map<string, boolean>();
let probeTimeoutMs = PROBE_TIMEOUT_MS;
/** Under a test runner nothing is probed unless the test asks: no real Codex runs in a test. */
let probing = !isUnderTestRunner();

registerTestReset(() => {
  takesKey.clear();
  probeTimeoutMs = PROBE_TIMEOUT_MS;
  probing = false;
});

/** Test seam: probe (a stand-in program) in this test, each probe given `timeoutMs`. */
export function probeCodexInThisTest(opts: { timeoutMs?: number } = {}): void {
  takesKey.clear();
  probeTimeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  probing = true;
}

/**
 * Whether `program` takes {@link CODEX_UPDATE_CHECK_OFF}: it ran `features list` with the key and
 * exited 0 within the deadline. A refusal, a program that cannot start, a signal or a timeout is
 * no. Asked once per program in a process; the answer is kept, whatever it was.
 */
export function codexTakesUpdateCheckKey(program: string): boolean {
  if (!probing) return false;
  const known = takesKey.get(program);
  if (known !== undefined) return known;
  let takes = false;
  try {
    const result = commandLaunch().spawnSync(program, [...CODEX_UPDATE_CHECK_OFF, 'features', 'list'], {
      encoding: 'utf-8',
      stdio: 'ignore',
      timeout: probeTimeoutMs,
    });
    takes = result.error === undefined && result.status === 0;
  } catch {
    takes = false;
  }
  takesKey.set(program, takes);
  return takes;
}

/**
 * The words a launch of Codex `program` adds after its command, `commandText` (the whole command,
 * as written): {@link CODEX_UPDATE_CHECK_OFF}, or none when the command already names the key or
 * the program does not take it.
 */
export function codexUpdateCheckArgs(program: string, commandText: string): string[] {
  if (commandText.includes(CODEX_UPDATE_CHECK_KEY)) return [];
  return codexTakesUpdateCheckKey(program) ? [...CODEX_UPDATE_CHECK_OFF] : [];
}
