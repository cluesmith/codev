/**
 * Spec 2093: make a stub agy (`stub-agy.mjs`) runnable as `CODEV_AGY_BIN`, and read what it was
 * asked. POSIX only: the runnable is a shell script that execs Node on the stub.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeShScript } from '../../../__tests__/helpers/warm-executables.js';
import { readCompleteJsonl } from '../../../__tests__/helpers/complete-jsonl.js';

const STUB = path.resolve(import.meta.dirname, 'stub-agy.mjs');

export interface StubAgyAnswer {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  /** Wait this long before anything, its invocation line included: a stub slow to start (#2394). */
  holdMs?: number;
}

export interface StubAgy {
  /** The runnable, for `CODEV_AGY_BIN`. */
  bin: string;
  /** Its state directory: the invocation log and the answer. */
  dir: string;
  /** Every run so far, oldest first. */
  invocations(): Array<{ args: string[]; cwd: string }>;
  /** Answer the next runs with this instead of the recorded shape. */
  answer(answer: StubAgyAnswer): void;
}

/** Install a stub agy in `dir` (made if needed), or in a new temporary directory. */
export function createStubAgy(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-stub-agy-'))): StubAgy {
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, 'agy');
  writeShScript(bin, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "${dir}" "$@"\n`); // not a new executable: its first run is slow on macOS (#2277)
  const log = path.join(dir, 'invocations.jsonl');
  return {
    bin,
    dir,
    invocations: () => readCompleteJsonl<{ args: string[]; cwd: string }>(log),
    answer: (answer) => fs.writeFileSync(path.join(dir, 'answer.json'), JSON.stringify(answer)),
  };
}
