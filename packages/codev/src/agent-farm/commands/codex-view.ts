/**
 * `afx codex-view` (Spec 2410, R4.6): the person asks, once, for Codex agents to show their conversation.
 *
 * Codex stops at start-up while a hook it has not been told to trust is declared, so Codev never gives an
 * agent its hooks until it has seen Codex run them here. This command probes Codex (R4.5), then runs it in
 * the foreground, in the current folder, with exactly the agents' declarations (and `--no-daemon` when
 * they get it) and no prompt. Codex shows its own review of the hooks; the person trusts them there and
 * quits. As Codex shuts down it runs the trusted `SessionEnd` hook, and the reporter writes the trust mark.
 * The command then reads the mark and says what changed. No model call is needed.
 *
 * `--off` deletes this Codex home's entry from the mark: launches go back to today's.
 */

import { commandLaunch } from '../../lib/platform/command-launch.js';
import {
  CODEX_DECLARATIONS_ENV, CODEX_NO_DAEMON, codexDeclarationArgs, codexDeclarationsHash, codexHookDeclarations, codexMarkHome,
  ensureCodexReporterInstalled, forgetCodexTrust, readCodexTrustMark,
} from '../utils/codex-lifecycle-reporter.js';
import { codexHookPlan, probeCodex } from '../utils/codex-probe.js';
import { codexUpdateCheckArgs } from '../utils/codex-update-check.js';
import { lifecycleReporterDir } from '../utils/lifecycle-reporter.js';

export const CODEX_VIEW_ON = "Codex runs Codev's reporter: Codex agents started from now on show their conversation.";
export const CODEX_VIEW_NOTHING = "Codex did not run Codev's reporter, so nothing changes.";

export interface CodexViewOptions {
  /** Delete this Codex home's trust instead. */
  off?: boolean;
  /** The Codex program; `codex` by default. */
  program?: string;
  /** Where Codex runs; the current folder by default. */
  cwd?: string;
  /** The environment Codex runs with (and the Codex home is read from); this process's by default. */
  env?: NodeJS.ProcessEnv;
  /** Codev's hooks folder; the agent-farm folder's by default. */
  dir?: string;
  /** Where the command's lines go. */
  say?: (line: string) => void;
}

/** Run the command; returns its exit code: 0 when Codex now runs the reporter (or `--off` did its work). */
export async function codexView(options: CodexViewOptions = {}): Promise<number> {
  const program = options.program ?? 'codex';
  const env = options.env ?? process.env;
  const dir = options.dir ?? lifecycleReporterDir();
  const say = options.say ?? ((line: string) => console.log(line));
  const home = codexMarkHome(env);

  if (options.off === true) {
    say(forgetCodexTrust(home, dir)
      ? `Codev's reporter is off for Codex at ${home}: Codex agents started from now on launch as before, without it.`
      : `Codex at ${home} was not running Codev's reporter: nothing to turn off.`);
    return 0;
  }

  const plan = codexHookPlan(await probeCodex(program));
  if (!plan.hooks) {
    say(`Codex cannot run Codev's reporter: ${plan.why}. Nothing changes.`);
    return 1;
  }
  const declarations = codexHookDeclarations(ensureCodexReporterInstalled(dir));
  const hash = codexDeclarationsHash(declarations);
  const cwd = options.cwd ?? process.cwd();
  // Issue #2417's key, as on every agent's launch: with a newer Codex out, Codex would otherwise open on its
  // update question before the hooks' review, which these words do not mention (R13 met it).
  const args = [...codexDeclarationArgs(declarations), ...(plan.noDaemon ? [CODEX_NO_DAEMON] : []), ...codexUpdateCheckArgs([program], program, cwd)];

  say("Starting Codex with Codev's reporter. Codex asks you to review Codev's hooks: trust them, then quit Codex.");
  const started = Date.now();
  const exited = await runInForeground(program, args, cwd, {
    ...env,
    [CODEX_DECLARATIONS_ENV]: hash,
    // This run is no agent's: its hooks write the mark and report nothing.
    CODEV_BUILDER_WORKTREE: '',
    CODEV_ARCHITECT_WORKSPACE: '',
    CODEV_ARCHITECT_NAME: '',
  });
  if (exited !== null) {
    say(`Could not run ${program}: ${exited}. ${CODEX_VIEW_NOTHING}`);
    return 1;
  }
  const entry = readCodexTrustMark(dir)[home];
  const ran = entry !== undefined && entry.declarations === hash && entry.at >= started;
  say(ran ? CODEX_VIEW_ON : CODEX_VIEW_NOTHING);
  return ran ? 0 : 1;
}

/**
 * Run `program` with the terminal handed to it, until it exits. Ctrl+C belongs to Codex meanwhile: this
 * process ignores it, so quitting Codex never ends this command before it reads the mark. Resolves null
 * once the program has exited, or with why it could not start.
 */
function runInForeground(program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const ignore = (): void => {};
  process.on('SIGINT', ignore);
  return new Promise<string | null>(resolve => {
    let settled = false;
    const settle = (result: string | null): void => {
      if (settled) return;
      settled = true;
      process.off('SIGINT', ignore);
      resolve(result);
    };
    try {
      const child = commandLaunch().spawn(program, args, { cwd, env, stdio: 'inherit' });
      child.on('error', err => settle(err.message));
      child.on('close', () => settle(null));
    } catch (err) {
      settle(err instanceof Error ? err.message : String(err));
    }
  });
}
