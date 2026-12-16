/**
 * Codex's home directory as Codex itself finds it: `CODEX_HOME` when set and not empty, else `~/.codex`.
 * One function for every reader of Codex's files in Tower (Spec 2093's usage and token readers, and the
 * conversation view, Spec 2410 R5.2), so they never disagree about where Codex keeps its sessions.
 */

import os from 'node:os';
import path from 'node:path';

export function codexHome(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return env.CODEX_HOME || path.join(home, '.codex');
}
