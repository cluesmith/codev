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
 *   A program not named `codex` is a wrapper that starts Codex (Issue #2083's
 *   `./start-agent.sh codex`): its probe carries the words before its first option, which the
 *   wrapper may need, as the launch does. The probe runs in the launch's own folder, where a
 *   relative program resolves; its answer is kept for the program it resolved to. A wrapper is
 *   run for real by the probe: one that ignores its arguments starts whatever it starts, with no
 *   terminal, until the deadline. On Windows a timed-out `.cmd` wrapper (not an npm shim, which
 *   runs node directly) is ended, but a program it started may outlive it.
 * - the command already sets the key, either way: a person's own choice in a profile wins.
 *
 * Only a definite answer is kept: exit 0 is yes, a non-zero exit is no, each for the life of the
 * process. A probe that times out, is killed by a signal or cannot start is never kept as a refusal:
 * that command's launches go without the key, unprobed, for {@link NO_ANSWER_PAUSE_MS}, and the next
 * one after it asks again. So one slow probe on a loaded machine does not leave every later Codex
 * without the key, and a relaunch loop does not pay the deadline on every pass while it struggles.
 *
 * The probe is synchronous, because every launch funnel and the session manager's relaunch
 * (`FreshLaunch.next`) are. Inside Tower, the worst case is a block of up to the deadline once per
 * Codex command after a Tower start and, while its probe gets no answer, at most once per pause.
 *
 * The evidence: Spec 2410's early check (R12a, on Codex 0.177.4) saw the key take away both the
 * question and the update banner. An earlier A/B on Codex 0.167.0 (Spec 2041's readiness evidence)
 * did not prove it: the question showed 2 of 2 with the key and without, where the same command had
 * shown none 3 of 3 that morning. Spec 2410's R13 sees it on a real agent. Where the key does
 * nothing, a launch is what it was before.
 *
 * The cost: Codex agents Codev starts no longer offer Codex's update; a person's own Codex does.
 */

import path from 'node:path';
import { commandLaunch } from '../../lib/platform/command-launch.js';
import { isUnderTestRunner, registerTestReset } from '../../lib/test-env.js';
import { logger } from './logger.js';

/** Codex's configuration key for its start-up update question. */
export const CODEX_UPDATE_CHECK_KEY = 'check_for_update_on_startup';

/** The words that turn the question off, as a Codex command line takes them. */
export const CODEX_UPDATE_CHECK_OFF: readonly string[] = ['-c', `${CODEX_UPDATE_CHECK_KEY}=false`];

/** How long the probe may run before it counts as failed. */
const PROBE_TIMEOUT_MS = 5000;

/** After a probe that got no answer, how long that command's launches go without the key, unprobed. */
export const NO_ANSWER_PAUSE_MS = 60_000;

/** Each probed command's definite answer, kept for the life of this process. */
const takesKey = new Map<string, boolean>();
/** Each probed command that got no answer, and when its launches may ask again. */
const askAgainAt = new Map<string, number>();
let probeTimeoutMs = PROBE_TIMEOUT_MS;
/** Under a test runner nothing is probed unless the test asks: no real Codex runs in a test. */
let probing = !isUnderTestRunner();

registerTestReset(() => {
  takesKey.clear();
  askAgainAt.clear();
  probeTimeoutMs = PROBE_TIMEOUT_MS;
  probing = false;
});

/**
 * Test seam: probe (a stand-in program) in this test, each probe given `timeoutMs`. Answers already
 * kept stay kept, as in a running Tower; each test starts with none.
 */
export function probeCodexInThisTest(opts: { timeoutMs?: number } = {}): void {
  probeTimeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  probing = true;
}

/**
 * The words of `command` its probe runs, ahead of the key and `features list`: Codex itself (a
 * program named `codex`) alone, as the issue gives the probe; any other program, a wrapper that
 * starts Codex, with the words after it up to its first option, which the wrapper may need to start
 * it (`./start-agent.sh codex`).
 */
export function probeWordsOf(command: readonly string[]): string[] {
  const [program, ...rest] = command;
  if (!program) return [];
  const name = program.split(/[\\/]/).pop() ?? program;
  if (/^codex(\.(cmd|exe|ps1))?$/i.test(name)) return [program];
  const words = [program];
  for (const word of rest) {
    if (word.startsWith('-')) break;
    words.push(word);
  }
  return words;
}

/** Whether `program` names a path relative to a folder (`./start-agent.sh`, `bin/codex`), not one found on PATH. */
function isRelativePath(program: string): boolean {
  return /[\\/]/.test(program) && !path.isAbsolute(program) && !path.win32.isAbsolute(program);
}

/**
 * Whether the Codex `probeWords` start, run in `cwd` (the launch's folder), takes
 * {@link CODEX_UPDATE_CHECK_OFF}: they ran `features list` with the key and exited 0 within the
 * deadline. A non-zero exit is no, and one log line says so. Both are kept for the life of the
 * process, for the program as it resolved: a relative one in its folder. A timeout, a signal or a
 * program that cannot start is no, never kept as a refusal: one log line says so, launches in the
 * next {@link NO_ANSWER_PAUSE_MS} are not probed, and the first after it asks again. A relative
 * program with no folder to resolve it in is no, unprobed.
 */
export function codexTakesUpdateCheckKey(probeWords: readonly string[], cwd?: string): boolean {
  if (!probing || probeWords.length === 0) return false;
  const relative = isRelativePath(probeWords[0]);
  if (relative && cwd === undefined) return false;
  const words = relative ? [path.resolve(cwd!, probeWords[0]), ...probeWords.slice(1)] : [...probeWords];
  const key = words.join('\0');
  const known = takesKey.get(key);
  if (known !== undefined) return known;
  const pausedUntil = askAgainAt.get(key);
  if (pausedUntil !== undefined && Date.now() < pausedUntil) return false;
  const shown = words.join(' ');
  let why: string;
  try {
    const result = commandLaunch().spawnSync(words[0], [...words.slice(1), ...CODEX_UPDATE_CHECK_OFF, 'features', 'list'], {
      cwd,
      encoding: 'utf-8',
      stdio: 'ignore',
      timeout: probeTimeoutMs,
      // Past the deadline, a child that ignores SIGTERM would hold Tower's thread: kill it outright.
      killSignal: 'SIGKILL',
    });
    if (result.error === undefined && result.signal === null && typeof result.status === 'number') {
      const takes = result.status === 0;
      takesKey.set(key, takes);
      askAgainAt.delete(key);
      if (!takes) logger.info(`Codex at ${shown} exited ${result.status} on its update-check probe (${CODEX_UPDATE_CHECK_OFF.join(' ')} features list): its agents launch without the key, and may stop at Codex's update question.`);
      return takes;
    }
    why = result.error
      ? ((result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? `no answer in ${probeTimeoutMs} ms` : result.error.message)
      : `stopped by ${result.signal}`;
  } catch (err) {
    why = err instanceof Error ? err.message : String(err);
  }
  askAgainAt.set(key, Date.now() + NO_ANSWER_PAUSE_MS);
  logger.warn(`Codex update-check probe of ${shown} did not answer (${why}): its launches go without ${CODEX_UPDATE_CHECK_OFF.join(' ')} for ${NO_ANSWER_PAUSE_MS / 1000} s, and the next one after that asks again.`);
  return false;
}

/**
 * The words a launch of Codex `command` (its words, the program first) in folder `cwd` adds after
 * it, `commandText` being the whole command as written: {@link CODEX_UPDATE_CHECK_OFF}, or none when
 * the command already names the key or the Codex it starts does not take it.
 */
export function codexUpdateCheckArgs(command: readonly string[], commandText: string, cwd: string): string[] {
  if (commandText.includes(CODEX_UPDATE_CHECK_KEY)) return [];
  return codexTakesUpdateCheckKey(probeWordsOf(command), cwd) ? [...CODEX_UPDATE_CHECK_OFF] : [];
}
