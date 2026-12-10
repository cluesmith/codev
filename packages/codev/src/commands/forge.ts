/**
 * `codev forge <concept> [CODEV_NAME=value ...]`: run one forge concept the way porch runs it
 * (Spec 1229, the architect's ruling on the printed merge line).
 *
 * A command porch prints for a person to paste (the merge task's `pr-merge`, `porch repair`'s
 * `pr-create`) must carry no configured value: the printed text reaches the terminal, Tower's
 * state and logs, and a forge configuration key may hold a token. So the printed line is this
 * command with the caller's own inputs only. The forge configuration is read here, inside the
 * process, and the concept runs through `executeForgeCommandDetailed`, the same path porch's own
 * forge calls take: the same resolution, the same environment, the same launch on every platform.
 *
 * - The concept's stdout goes to stdout and, when it fails, its stderr to stderr; its exit code is
 *   this command's exit code. Nothing else is printed on success.
 * - Refused, with exit 2 and nothing run: an unknown concept (a configuration key that is not a
 *   concept, such as a token's key, is never run as a command), a concept this workspace's forge
 *   configuration disables, and an input whose name is not `CODEV_*`.
 * - Nothing it prints names the environment, the resolved command or a configured value. A
 *   refused input is named by what precedes its `=`, never by its value.
 */

import { executeForgeCommandDetailed, getForgeCommand, getKnownConcepts, loadForgeConfig, type ForgeConfig } from '../lib/forge.js';
import { findWorkspaceRoot } from '../agent-farm/utils/index.js';

/** A concept run by hand may take longer than porch's 30 s probe limit; a merge is not cut short. */
export const FORGE_RUN_TIMEOUT_MS = 10 * 60_000;

/** The exit code for a refusal: nothing was run. */
export const FORGE_RUN_REFUSED = 2;

const INPUT = /^(CODEV_[A-Z0-9_]+)=(.*)$/s;

export interface ForgeRunOptions {
  /** Where the command was run; the workspace whose configuration is read is found from here. */
  cwd: string;
  /** The workspace root, when the caller already knows it (tests). */
  workspaceRoot?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  timeoutMs?: number;
}

function withNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

/** Runs `codev forge <concept> [CODEV_NAME=value ...]` and returns its exit code. */
export async function forgeRun(args: string[], options: ForgeRunOptions): Promise<number> {
  const out = options.stdout ?? ((text: string) => { process.stdout.write(text); });
  const err = options.stderr ?? ((text: string) => { process.stderr.write(text); });
  const refuse = (why: string): number => {
    err(`codev forge: ${why}\n`);
    return FORGE_RUN_REFUSED;
  };

  const [concept, ...rest] = args;
  if (!concept) return refuse('name a concept: codev forge <concept> [CODEV_NAME=value ...]');
  if (!getKnownConcepts().includes(concept)) {
    return refuse(`'${concept}' is not a forge concept. The concepts: ${getKnownConcepts().join(', ')}.`);
  }

  const inputs: Record<string, string> = {};
  for (const [index, arg] of rest.entries()) {
    const match = INPUT.exec(arg);
    if (!match) {
      const name = arg.includes('=') ? `'${arg.slice(0, arg.indexOf('='))}'` : `argument ${index + 2}`;
      return refuse(`${name} is not an input: give each input as CODEV_NAME=value.`);
    }
    inputs[match[1]] = match[2];
  }

  const workspaceRoot = options.workspaceRoot ?? findWorkspaceRoot(options.cwd);
  let forgeConfig: ForgeConfig | null;
  try {
    forgeConfig = loadForgeConfig(workspaceRoot);
  } catch {
    // The parse error can quote the file's text, a token among it: it is not printed.
    return refuse(`this workspace's configuration (${workspaceRoot}) could not be read; run codev doctor.`);
  }
  if (getForgeCommand(concept, forgeConfig) === null) {
    return refuse(`${concept} is disabled in this workspace's forge configuration.`);
  }

  const timeoutMs = options.timeoutMs ?? FORGE_RUN_TIMEOUT_MS;
  const result = await executeForgeCommandDetailed(concept, inputs, {
    forgeConfig,
    workspaceRoot,
    cwd: workspaceRoot,
    raw: true,
    timeoutMs,
  });
  if (result.error === null) {
    if (typeof result.data === 'string') out(withNewline(result.data));
    return 0;
  }
  const { stdout, stderr, exitCode, timedOut } = result.error;
  if (stdout) out(withNewline(stdout));
  if (stderr) err(withNewline(stderr));
  if (timedOut) {
    err(`codev forge: ${concept} was stopped after ${timeoutMs / 1000}s; the forge may have acted on it, so look before running it again.\n`);
    return 124;
  }
  if (exitCode === null || exitCode === 0) {
    err(`codev forge: ${concept} could not run.\n`);
    return 1;
  }
  err(`codev forge: ${concept} exited ${exitCode}.\n`);
  return exitCode;
}
