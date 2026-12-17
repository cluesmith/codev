/**
 * The lifecycle reporter a launch carries, whatever the harness (Spec 1595; Spec 2410, R4.4–R4.6): every
 * launch path goes through `resolveReporterInjection`.
 *
 * - Claude Code's reporter rides on a settings file (`resolveLifecycleReporterInjection`, unchanged).
 * - Codex's rides on `-c` hook declarations, and only when Codex has shown it takes them: the probe of the
 *   program the launch runs (R4.5) and the trust mark for these declarations and this Codex home (R4.6).
 *   Otherwise the launch is exactly today's. A Codex Machine Manager keeps its terminal (R3.4): nothing.
 *
 * The probe is asynchronous and the launch builders are not, so whoever writes a launch calls
 * `readyReporterProbe` first where it can wait (`afx spawn`, Tower's start of an architect); a launch
 * built before the probe has answered (a restart while it runs) is today's.
 */

import { logger } from './logger.js';
import type { HarnessProvider } from './harness.js';
import {
  resolveLifecycleReporterInjection, type LifecycleReporterInjection, type ReporterIdentity,
} from './lifecycle-reporter.js';
import {
  CODEX_DECLARATIONS_ENV, CODEX_NO_DAEMON, codexDeclarationArgs, codexDeclarationsHash, codexHookDeclarations, codexMarkHome,
  codexTrusts, ensureCodexReporterInstalled,
} from './codex-lifecycle-reporter.js';
import { codexHookPlan, knownCodexProbe, probeCodex } from './codex-probe.js';

/**
 * The program a command runs: an argv's first element; a command line's first word, or its leading quoted
 * path (`"C:\Program Files\…\codex.exe" --model x`, `'/Applications/My Tools/codex'`) without the quotes, as
 * `detectHarnessFromCommand` reads the same line. The probe runs it with no shell.
 */
export function launchProgram(command: string | readonly string[]): string {
  if (typeof command !== 'string') return command[0] ?? '';
  const trimmed = command.trim();
  const quoted = /^(["'])(.+?)\1(?=\s|$)/.exec(trimmed);
  return quoted !== null ? quoted[2] : trimmed.split(/\s+/)[0] ?? '';
}

/** Wait (at most the probe's limit) for what `program` takes, when `harness` would need it. Never throws. */
export async function readyReporterProbe(harness: HarnessProvider, program: string): Promise<void> {
  if (harness.buildHookDeclarationInjection === undefined || program === '') return;
  await probeCodex(program);
}

/**
 * The reporter injection for a launch on `harness` running `program`, or null: the harness has no reporter,
 * the files could not be installed, or (Codex) the probe or the trust mark does not allow it.
 */
export function resolveReporterInjection(
  harness: HarnessProvider,
  identity: ReporterIdentity | undefined,
  program: string,
  dir?: string,
  env: NodeJS.ProcessEnv = process.env,
): LifecycleReporterInjection | null {
  if (harness.buildLifecycleReporterInjection !== undefined) return resolveLifecycleReporterInjection(harness, dir, identity);
  if (harness.buildHookDeclarationInjection === undefined || identity?.kind === 'machine-manager') return null;
  const plan = codexHookPlan(knownCodexProbe(program) ?? null);
  if (!plan.hooks) return null;
  let scriptPath: string;
  try {
    scriptPath = ensureCodexReporterInstalled(dir);
  } catch (err) {
    logger.warn(`Codex's lifecycle reporter not installed; launching without it: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  const declarations = codexHookDeclarations(scriptPath);
  const hash = codexDeclarationsHash(declarations);
  if (!codexTrusts(hash, codexMarkHome(env), dir)) return null;
  return harness.buildHookDeclarationInjection(
    [...codexDeclarationArgs(declarations), ...(plan.noDaemon ? [CODEX_NO_DAEMON] : [])],
    { [CODEX_DECLARATIONS_ENV]: hash },
  );
}
