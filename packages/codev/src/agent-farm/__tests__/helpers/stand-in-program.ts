/**
 * Spec 2178: a program file for the launch check (R4h) to find by its path, in suites where nothing
 * is ever run. POSIX takes any executable file; Windows takes one with a `PATHEXT` extension, and
 * finds `codex.exe` for a command naming `codex`, so the path a command names is the same on both.
 */

import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeShScript } from '../../../__tests__/helpers/warm-executables.js';

const onDisk = (program: string): string => (process.platform === 'win32' ? `${program}.exe` : program);

/** Make the stand-in for `program`, an absolute path; returns it as a command names it. */
export function makeStandIn(program: string): string {
  mkdirSync(dirname(program), { recursive: true });
  writeShScript(onDisk(program), '#!/bin/sh\nexit 1\n');
  return program;
}

/** Remove `program`'s stand-in, as an uninstall would. */
export function removeStandIn(program: string): void {
  rmSync(onDisk(program));
}
