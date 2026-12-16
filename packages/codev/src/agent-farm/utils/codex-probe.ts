/**
 * What a Codex program takes, learned by asking it (Spec 2410, R4.5): `codex features list` (its `hooks`
 * and `daemon_auto_start` rows) and `codex --help` (whether `--no-daemon` is listed), each with no
 * sign-in and no model call, each given 5 s. An unknown `-c` key or flag stops Codex from starting, so
 * nothing is ever added to a Codex launch that this probe has not shown Codex takes.
 *
 * Only a definite answer is kept, for the life of the process: both commands exited (with whatever
 * status). One that timed out, was killed or could not start is not kept, so the next launch asks again;
 * that launch adds nothing. Under a test runner nothing is probed unless the test asks
 * (`probeCodexFeaturesInThisTest`): no real Codex runs in a test.
 */

import type { ChildProcess } from 'node:child_process';
import { commandLaunch } from '../../lib/platform/command-launch.js';
import { isUnderTestRunner, registerTestReset } from '../../lib/test-env.js';
import { CODEX_NO_DAEMON } from './codex-lifecycle-reporter.js';
import { logger } from './logger.js';

/** How long each probe command may run. */
const PROBE_TIMEOUT_MS = 5000;

/** What the two commands said. */
export interface CodexProbe {
  /** `features list`'s rows by name (on or off), or null when it printed none Codev recognises, or failed. */
  features: ReadonlyMap<string, boolean> | null;
  /** Whether `--help` lists `--no-daemon`. */
  noDaemon: boolean;
}

/** What a launch adds for the reporter (R4.5), before the trust mark is read. */
export type CodexHookPlan =
  | { hooks: true; noDaemon: boolean }
  | { hooks: false; why: string };

const probes = new Map<string, CodexProbe>();
/** Probes under way, so callers at once share one. */
const inFlight = new Map<string, Promise<CodexProbe | null>>();
let probeTimeoutMs = PROBE_TIMEOUT_MS;
let probing = !isUnderTestRunner();

registerTestReset(() => {
  probes.clear();
  inFlight.clear();
  probeTimeoutMs = PROBE_TIMEOUT_MS;
  probing = false;
});

/** Test seam: probe (a stand-in program) in this test, each command given `timeoutMs`. */
export function probeCodexFeaturesInThisTest(opts: { timeoutMs?: number } = {}): void {
  probes.clear();
  inFlight.clear();
  probeTimeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  probing = true;
}

/**
 * `features list`'s rows: each line whose first word is a name and whose last is `true` or `false`
 * (Codex prints the name, its stage, and whether it is on). Null when no line is one.
 */
export function parseCodexFeatures(text: string): Map<string, boolean> | null {
  const rows = new Map<string, boolean>();
  for (const line of text.split(/\r?\n/)) {
    const words = line.trim().split(/\s+/);
    if (words.length < 2) continue;
    const last = words[words.length - 1];
    if ((last === 'true' || last === 'false') && /^[a-z][a-z0-9_]*$/.test(words[0])) rows.set(words[0], last === 'true');
  }
  return rows.size === 0 ? null : rows;
}

/** Whether `--help`'s text lists the flag that keeps Codex from its shared server. */
export function helpListsNoDaemon(text: string): boolean {
  return new RegExp(`(^|[\\s,])${CODEX_NO_DAEMON}($|[\\s,=])`, 'm').test(text);
}

/**
 * R4.5, given what the probe found: the hooks only when `hooks` is on; `--no-daemon` only with them, when
 * `--help` lists it; without the flag, the hooks only when no shared server runs them (`daemon_auto_start`
 * not on), since in that server they could not know their agent.
 */
export function codexHookPlan(probe: CodexProbe | null): CodexHookPlan {
  if (probe === null) return { hooks: false, why: 'Codex did not answer the probe' };
  if (probe.features === null) return { hooks: false, why: "Codex's features list said nothing Codev recognises" };
  if (probe.features.get('hooks') !== true) return { hooks: false, why: 'this Codex has no hooks, or they are off' };
  if (probe.noDaemon) return { hooks: true, noDaemon: true };
  if (probe.features.get('daemon_auto_start') !== true) return { hooks: true, noDaemon: false };
  return { hooks: false, why: "this Codex runs hooks in its shared server and does not list --no-daemon, so a hook could not tell which agent it is" };
}

type CommandResult = { exited: true; status: number; stdout: string } | { exited: false; why: string };

/** Run `program args`, collecting standard output, for at most the probe's time. */
function run(program: string, args: string[]): Promise<CommandResult> {
  return new Promise(resolve => {
    let child: ChildProcess;
    try {
      child = commandLaunch().spawn(program, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch (err) {
      resolve({ exited: false, why: err instanceof Error ? err.message : String(err) });
      return;
    }
    let stdout = '';
    let settled = false;
    const settle = (result: CommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      settle({ exited: false, why: `no answer in ${probeTimeoutMs} ms` });
    }, probeTimeoutMs);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < 256 * 1024) stdout += chunk;
    });
    child.on('error', err => settle({ exited: false, why: err.message }));
    child.on('close', (status, signal) => {
      if (status === null) settle({ exited: false, why: `stopped by ${signal ?? 'a signal'}` });
      else settle({ exited: true, status, stdout });
    });
  });
}

/**
 * What `program` takes, probed once per process (both commands at once), or null when it gave no definite
 * answer this time (not kept: the next call asks again). A command that exits non-zero is a definite "no"
 * for what it would have shown.
 */
export async function probeCodex(program: string): Promise<CodexProbe | null> {
  if (!probing) return null;
  const known = probes.get(program);
  if (known !== undefined) return known;
  let running = inFlight.get(program);
  if (running === undefined) {
    running = ask(program).finally(() => inFlight.delete(program));
    inFlight.set(program, running);
  }
  return running;
}

async function ask(program: string): Promise<CodexProbe | null> {
  const [features, help] = await Promise.all([run(program, ['features', 'list']), run(program, ['--help'])]);
  const failed = [features, help].find((result): result is { exited: false; why: string } => !result.exited);
  if (failed !== undefined) {
    logger.warn(`Codex probe of ${program} did not answer (${failed.why}): launching without Codev's reporter; the next launch asks again.`);
    return null;
  }
  const probe: CodexProbe = {
    features: features.exited && features.status === 0 ? parseCodexFeatures(features.stdout) : null,
    noDaemon: help.exited && help.status === 0 && helpListsNoDaemon(help.stdout),
  };
  probes.set(program, probe);
  return probe;
}

/** The probe of `program` already made in this process, or undefined when none gave a definite answer yet. */
export function knownCodexProbe(program: string): CodexProbe | undefined {
  return probes.get(program);
}
