/**
 * Spec 2178: install the agent stand-ins (`agent-stand-in.mjs`) as executables named `agy`, `codex`
 * and `claude` in one directory, read what they were run with and typed, and build the guarded
 * `PATH` every launch-profile e2e run gives its Tower and its CLI. POSIX only: each executable is a
 * shell script that execs Node on the stand-in.
 *
 * Profiles in the suites name the stand-ins by absolute path. The guarded `PATH` (the stand-in
 * directory, Node's directory, `/usr/bin:/bin`) is for everything else that looks a program up,
 * such as the sign-in and quota checks; {@link assertGuardedPath} proves that no lookup through it
 * can reach a real agy, codex or claude.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STAND_IN = path.resolve(import.meta.dirname, 'agent-stand-in.mjs');

/** The programs a stand-in is installed for. */
export const STAND_IN_NAMES = ['agy', 'codex', 'claude'] as const;
export type StandInName = (typeof STAND_IN_NAMES)[number];

export interface StandInRun {
  name: StandInName;
  argv: string[];
  cwd: string;
  pid: number;
  /** `CODEV_ARCHITECT_NAME` of the terminal it ran in; null outside an architect's. */
  architect: string | null;
}

export interface StandInInput {
  name: StandInName;
  architect: string | null;
  text: string;
}

export interface AgentStandIns {
  /** The directory holding the executables (and their logs). */
  dir: string;
  /** The absolute path of one stand-in. */
  bin(name: StandInName): string;
  /** The guarded `PATH`: the stand-ins, Node's directory, `/usr/bin:/bin`. */
  path: string;
  /** Every run so far, oldest first. */
  runs(): StandInRun[];
  /** Every line typed into a stand-in so far, oldest first. */
  inputs(): StandInInput[];
  /** Have architect `name`'s running stand-in exit: `/crash` with 1, `/exit-clean` with 0. */
  command(architect: string, word: '/crash' | '/exit-clean'): void;
}

function readJsonl<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as T);
}

/** Install the stand-ins in a new temporary directory (a real path). */
export function installAgentStandIns(): AgentStandIns {
  if (/\s/.test(process.execPath) || /\s/.test(STAND_IN)) {
    throw new Error(`the stand-in's launcher quotes its paths, but a profile command is split on whitespace: ${STAND_IN}`);
  }
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2178-stand-ins-')));
  for (const name of STAND_IN_NAMES) {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${STAND_IN}" "${dir}" ${name} "$@"\n`, { mode: 0o755 });
  }
  return {
    dir,
    bin: (name) => path.join(dir, name),
    path: [dir, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    runs: () => readJsonl<StandInRun>(path.join(dir, 'runs.jsonl')),
    inputs: () => readJsonl<StandInInput>(path.join(dir, 'input.jsonl')),
    command: (architect, word) => fs.writeFileSync(path.join(dir, `command-${architect}`), word),
  };
}

/**
 * Fail unless `command -v` finds every stand-in name in the stand-in directory under `standIns.path`:
 * a lookup through that `PATH` then cannot reach a real agy, codex or claude.
 */
export function assertGuardedPath(standIns: AgentStandIns): void {
  for (const name of STAND_IN_NAMES) {
    const found = execFileSync('/bin/sh', ['-c', `command -v ${name}`], { env: { PATH: standIns.path }, encoding: 'utf8' }).trim();
    if (found !== standIns.bin(name)) {
      throw new Error(`under the guarded PATH, \`command -v ${name}\` is ${JSON.stringify(found)}, not the stand-in ${standIns.bin(name)}`);
    }
  }
}
