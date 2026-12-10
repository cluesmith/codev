/**
 * Run a `codev forge` line porch prints, as a person pastes it (Spec 1229).
 *
 * The shell parses the line: `codev` is a shell function that prints its arguments, so quoting,
 * escapes and newlines are the shell's own reading. Those arguments then go to `forgeRun`, this
 * checkout's `codev forge`, in this process. An installed `codev` on PATH is never run.
 */

import { spawnSync } from 'node:child_process';
import { forgeRun } from '../../../forge.js';

export interface PrintedLineRun {
  status: number;
  stdout: string;
  stderr: string;
  /** The arguments the shell gave `codev`. */
  argv: string[];
}

export async function runPrintedLine(line: string, cwd: string): Promise<PrintedLineRun> {
  const parsed = spawnSync('sh', ['-c', `codev() { printf '%s\\0' "$@"; }\n${line}`], { cwd, encoding: 'utf-8' });
  if (parsed.status !== 0) throw new Error(`sh could not parse the printed line (${parsed.status}): ${parsed.stderr}\n${line}`);
  const argv = parsed.stdout.split('\0').slice(0, -1);
  if (argv[0] !== 'forge') throw new Error(`not a codev forge line: ${line}`);
  let stdout = '';
  let stderr = '';
  const status = await forgeRun(argv.slice(1), {
    cwd,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
  });
  return { status, stdout, stderr, argv };
}
