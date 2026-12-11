/**
 * Spec 2178 (R8): the person picks what a new builder or architect runs on.
 *
 * The entries come from `afx profiles --json`, run in the workspace, so what is offered is what
 * `afx spawn --profile` (or `add-architect --profile`) would start there. With no profile to choose
 * there is no pick, and the start runs on the workspace default as it always has. A profile marked `"choose": "person"` is
 * confirmed in a modal naming its harness; only that confirmation lets a start pass
 * `--a-human-explicitly-approved-this`.
 *
 * The pick is the person's act: no command takes a profile as an argument.
 */

import * as vscode from 'vscode';
import type { LaunchProfileListing } from '@cluesmith/codev-types';
import { execCodevCli } from '../cli-process.js';
import { DEFAULT_NAME, harnessWords, parseListing, startableEntries, type LaunchRole, type ProfileChoice } from './profile-choice.js';

/**
 * `start` carries what was picked, or no choice when only the workspace default starts here and
 * nothing was asked. `stop` starts nothing: the person cancelled, or was told what is wrong.
 */
export type ProfilePick = { kind: 'start'; choice?: ProfileChoice } | { kind: 'stop' };

const CONFIRM = 'Confirm';
const ROLE_WORDS: Record<LaunchRole, string> = { builder: 'a builder', architect: 'an architect' };
/** A hung `afx` must not leave the command waiting with nothing on screen. */
const LIST_TIMEOUT_MS = 20_000;

/** Why `afx profiles` failed: what it said (a config it cannot load, say), else how it failed. */
function failureWords(err: unknown): string {
  const { code, killed, stderr, message } = err as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
  if (code === 'ENOENT') { return 'afx was not found on PATH (install @cluesmith/codev)'; }
  if (killed) { return `afx profiles did not answer within ${LIST_TIMEOUT_MS / 1000} seconds`; }
  const said = stderr?.trim().replace(/^\[error\]\s*/, '');
  return said || message || String(err);
}

/** Ask the person what to run the new `role` agent on, in the workspace at `workspacePath`. */
export async function pickProfile(role: LaunchRole, workspacePath: string): Promise<ProfilePick> {
  let entries: LaunchProfileListing[];
  try {
    const { stdout } = await execCodevCli('afx', ['profiles', '--json'], { cwd: workspacePath, timeout: LIST_TIMEOUT_MS });
    entries = parseListing(stdout);
  } catch (err) {
    vscode.window.showErrorMessage(`Codev: could not list the profiles to start ${ROLE_WORDS[role]} on: ${failureWords(err)}`);
    return { kind: 'stop' };
  }

  const startable = startableEntries(entries, role);
  if (startable.length === 0) {
    const why = entries.find(e => e.name === DEFAULT_NAME && e.for.includes(role))?.why;
    vscode.window.showErrorMessage(`Codev: nothing can start ${ROLE_WORDS[role]} here${why ? `: ${why}` : ''}`);
    return { kind: 'stop' };
  }
  if (startable.every(e => e.name === DEFAULT_NAME)) { return { kind: 'start' }; }

  const picked = await vscode.window.showQuickPick(
    startable.map(entry => ({
      label: entry.name,
      description: `${harnessWords(entry)}${entry.choose === 'person' ? ' · asks you to confirm' : ''}`,
      entry,
    })),
    { placeHolder: `Select the profile to start ${ROLE_WORDS[role]} on` },
  );
  if (!picked) { return { kind: 'stop' }; }

  const { entry } = picked;
  if (entry.choose !== 'person') { return { kind: 'start', choice: { name: entry.name, confirmed: false } }; }
  const answer = await vscode.window.showWarningMessage(
    `Start ${ROLE_WORDS[role]} on the profile "${entry.name}", which runs on ${harnessWords(entry)}?`,
    { modal: true, detail: 'Config marks this profile for a person to choose each time.' },
    CONFIRM,
  );
  if (answer !== CONFIRM) { return { kind: 'stop' }; }
  return { kind: 'start', choice: { name: entry.name, confirmed: true } };
}
