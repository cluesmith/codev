/**
 * Spec 2104 (I7, F1): the Claude Code first-run screens an imported workspace's agents will
 * still show on this machine, predicted from this machine's state before any agent starts.
 *
 * - Onboarding and theme: `<home>/.claude.json` does not exist, or does not record
 *   `hasCompletedOnboarding: true`.
 * - Folder trust: for each path, `projects["<path>"].hasTrustDialogAccepted` is not true
 *   (read by `readTrustFlags`, the one reader of that boolean).
 * - The bypass-permissions warning: a configured agent command passes
 *   `--dangerously-skip-permissions`, and `<home>/.claude/settings.json` does not record
 *   `skipDangerousModePermissionPrompt: true`.
 *
 * It only reads, and only on this machine: nothing it reads leaves it. A file it cannot read is
 * said so, never taken as "no screen".
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE_STATE_FILE, readTrustFlags } from './claude-trust.js';

/** Claude Code's user settings, relative to the home directory. */
export const CLAUDE_USER_SETTINGS = join('.claude', 'settings.json');

export const BYPASS_FLAG = '--dangerously-skip-permissions';

export type FirstRunScreen =
  | { kind: 'onboarding' }
  | { kind: 'trust'; path: string }
  | { kind: 'bypass' };

export interface FirstRunPrediction {
  screens: FirstRunScreen[];
  /** What could not be predicted, and why (a file that could not be read). */
  unknown: string[];
}

type JsonRead = { ok: true; value: Record<string, unknown> | null } | { ok: false; reason: string };

/** A JSON object file: null when it does not exist; a reason when it cannot be read as one. */
function readJsonObject(file: string): JsonRead {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: true, value: null };
    return { ok: false, reason: `${file} could not be read (${code ?? 'unknown error'})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: `${file} is not valid JSON` };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: `${file} does not hold a JSON object` };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

/** True when `command` passes the bypass-permissions flag as one of its words. */
export function passesBypassFlag(command: string): boolean {
  return command.split(/\s+/).includes(BYPASS_FLAG);
}

/**
 * The first-run screens Claude Code will show agents on this machine: onboarding once, the
 * trust question for each of `paths` not trusted here, and the bypass-permissions warning when
 * any of `commands` passes the flag and it has not been accepted here.
 */
export function predictFirstRunScreens(homeDir: string, paths: readonly string[], commands: readonly string[]): FirstRunPrediction {
  const screens: FirstRunScreen[] = [];
  const unknown: string[] = [];

  const state = readJsonObject(join(homeDir, CLAUDE_STATE_FILE));
  if (!state.ok) unknown.push(`onboarding: ${state.reason}`);
  else if (state.value === null || state.value.hasCompletedOnboarding !== true) screens.push({ kind: 'onboarding' });

  if (state.ok && state.value === null) {
    for (const p of paths) screens.push({ kind: 'trust', path: p });
  } else {
    const trust = readTrustFlags(homeDir, paths);
    if (trust.reason !== null) unknown.push(`folder trust: ${trust.reason}`);
    else {
      const trusted = new Set(trust.flags.filter((f) => f.trusted).map((f) => f.path));
      for (const p of paths) if (!trusted.has(p)) screens.push({ kind: 'trust', path: p });
    }
  }

  if (commands.some(passesBypassFlag)) {
    const settings = readJsonObject(join(homeDir, CLAUDE_USER_SETTINGS));
    if (!settings.ok) unknown.push(`bypass-permissions warning: ${settings.reason}`);
    else if (settings.value?.skipDangerousModePermissionPrompt !== true) screens.push({ kind: 'bypass' });
  }
  return { screens, unknown };
}
