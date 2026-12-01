/**
 * The codex reviewer's Windows sandbox selection (#2037). Windows only: the shared lane
 * (`../codex-isolation.ts`) calls in here behind its one `win32` branch.
 *
 * On Windows, Codex starts commands in read-only mode only under a selected Windows sandbox
 * (`[windows] sandbox = "mxc" | "elevated" | "unelevated"`). With none, every command the reviewer
 * runs is refused ("blocked by policy") and it reads nothing. When the user's Codex config selects
 * none, the lane passes `CODEX_DEFAULT_WINDOWS_SANDBOX` as a per-process `--config` override; the
 * user's own selection always wins and their config files are never written.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * The selection the reviewer gets when the user has none. `unelevated` needs no admin setup:
 * `elevated` needs a one-time admin step and `mxc` is gated by machine requirements. Verified on a
 * Windows machine with Codex 0.167.0 (#2037): a review under it reads and a write is refused.
 */
export const CODEX_DEFAULT_WINDOWS_SANDBOX = 'unelevated';

/**
 * TEST-ONLY switch: `CODEV_CODEX_WINDOWS_SANDBOX=off` skips the default Windows sandbox selection,
 * so the Windows check for #2037 can reproduce a blind run on purpose. It does not touch the
 * blind-run rule (`../codex-commands.ts`): a review that cannot read the workspace still fails.
 * Not a user setting; a user who wants another selection sets `[windows] sandbox` in their Codex
 * config.
 */
export const CODEX_WINDOWS_SANDBOX_TEST_SWITCH = 'CODEV_CODEX_WINDOWS_SANDBOX';

/** Where the reviewer's Windows sandbox selection comes from, on Windows. */
export type WindowsSandboxSelection =
  /** The user's Codex config selects one (or might: the scan errs toward this). Left alone. */
  | { kind: 'user'; source: string }
  /** No user selection: the lane passes `CODEX_DEFAULT_WINDOWS_SANDBOX`. */
  | { kind: 'default'; mode: string }
  /** The test-only switch is set: nothing is passed. */
  | { kind: 'test-switch-off' };

/**
 * Feature flags Codex still maps to a Windows sandbox selection when `windows.sandbox` is unset,
 * each only when `true` (Codex 0.167.0, `core/src/windows_sandbox.rs`
 * `legacy_windows_sandbox_mode_from_entries`, and the alias in `features/src/legacy.rs`):
 * `elevated_windows_sandbox` → elevated, `experimental_windows_sandbox` or its legacy alias
 * `enable_experimental_windows_sandbox` → unelevated. A flag set to `false` selects nothing.
 */
const LEGACY_WINDOWS_SANDBOX_FEATURES = [
  'elevated_windows_sandbox',
  'experimental_windows_sandbox',
  'enable_experimental_windows_sandbox',
];

/** A TOML scalar as written, without a trailing comment or surrounding quotes. */
function scalarValue(raw: string): string {
  return raw.replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
}

/** A TOML key path as written (`a.b`, `"a".b`), with quotes and spaces removed. */
function normalizeKeyPath(raw: string): string[] {
  return raw.split('.').map((part) => part.trim().replace(/^["']|["']$/g, ''));
}

/**
 * Whether one Codex config file's text selects a Windows sandbox, read line by line (the repo has
 * no TOML parser, and this needs one key). It errs toward "selected": anything it cannot read with
 * certainty, such as an inline `windows = { ... }` table, counts as a selection, so the user's own
 * config is never overridden by mistake.
 *
 * A selection under `[profiles.<name>...]` counts only when `<name>` is the active profile (the
 * root `profile = "<name>"` key): the reviewer runs with no `--profile`, so an inactive profile's
 * selection does not apply, and counting it would withhold the default and leave the reviewer blind.
 */
export function configTextSelectsWindowsSandbox(text: string): boolean {
  let table: string[] = [];
  let activeProfile: string | null = null;
  const selectionScopes: Array<string | null> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s+/, '');
    if (line === '' || line.startsWith('#')) continue;
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line);
    if (header) {
      table = normalizeKeyPath(header[1]);
      continue;
    }
    const assignment = /^([A-Za-z0-9_\-."' ]+?)\s*=\s*(.*)$/.exec(line);
    if (!assignment) continue;
    const keyPath = [...table, ...normalizeKeyPath(assignment[1])];
    const value = assignment[2].trim();
    if (keyPath.length === 1 && keyPath[0] === 'profile') {
      activeProfile = scalarValue(value);
      continue;
    }
    const last = keyPath[keyPath.length - 1];
    const parent = keyPath[keyPath.length - 2];
    const selects = (last === 'sandbox' && parent === 'windows')
      || (last === 'windows' && value.startsWith('{'))
      || (parent === 'features' && LEGACY_WINDOWS_SANDBOX_FEATURES.includes(last) && scalarValue(value) === 'true');
    if (!selects) continue;
    selectionScopes.push(keyPath[0] === 'profiles' && keyPath.length > 2 ? keyPath[1] : null);
  }
  return selectionScopes.some((scope) => scope === null || scope === activeProfile);
}

/** The Codex config files whose Windows selection the reviewer would inherit: user, then project. */
export function codexConfigFiles(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const codexHome = env.CODEX_HOME && env.CODEX_HOME.trim() !== ''
    ? env.CODEX_HOME
    : path.join(os.homedir(), '.codex');
  return [path.join(codexHome, 'config.toml'), path.join(workspaceRoot, '.codex', 'config.toml')];
}

/**
 * The reviewer's Windows sandbox selection: the user's own if their Codex config has one, else
 * `CODEX_DEFAULT_WINDOWS_SANDBOX`. A config file that exists but cannot be read counts as a
 * selection. Managed (admin) requirements still win inside Codex over any `--config` override.
 */
export function resolveWindowsSandboxSelection(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): WindowsSandboxSelection {
  if (env[CODEX_WINDOWS_SANDBOX_TEST_SWITCH] === 'off') return { kind: 'test-switch-off' };
  for (const file of codexConfigFiles(workspaceRoot, env)) {
    if (!fs.existsSync(file)) continue;
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf-8');
    } catch {
      return { kind: 'user', source: file };
    }
    if (configTextSelectsWindowsSandbox(text)) return { kind: 'user', source: file };
  }
  return { kind: 'default', mode: CODEX_DEFAULT_WINDOWS_SANDBOX };
}

/** The Windows part of the `[CODEX] isolation:` line. */
export function describeWindowsSandboxSelection(selection: WindowsSandboxSelection): string {
  switch (selection.kind) {
    case 'user':
      return `, windows sandbox from your config (${selection.source})`;
    case 'default':
      return `, windows sandbox ${selection.mode} (default)`;
    case 'test-switch-off':
      return `, windows sandbox not selected (${CODEX_WINDOWS_SANDBOX_TEST_SWITCH}=off, test only)`;
  }
}

/**
 * What to do when Codex refused the reviewer's commands under this selection, as lines. Shared by
 * the lane's failure message and `codev doctor`, so the same state reads the same in both.
 */
export function windowsSandboxRemedy(selection: WindowsSandboxSelection): string[] {
  switch (selection.kind) {
    case 'default':
      return [
        `The lane already selected the Windows sandbox "${selection.mode}" (codev default), and Codex still refused commands under it.`,
        'Try another selection in ~/.codex/config.toml: [windows] sandbox = "elevated" (needs a one-time admin setup) or "mxc".',
        'Please report this on https://github.com/cluesmith/codev/issues/2037.',
      ];
    case 'user':
      return [
        `Your Codex config (${selection.source}) selects the Windows sandbox, and Codex refused commands under it.`,
        'Check that selection works on this machine, or try another one.',
      ];
    case 'test-switch-off':
      return [
        `${CODEX_WINDOWS_SANDBOX_TEST_SWITCH}=off (test only) skipped the default selection. Select a sandbox in ~/.codex/config.toml:`,
        '  [windows]',
        `  sandbox = "${CODEX_DEFAULT_WINDOWS_SANDBOX}"`,
      ];
  }
}

/** The selection the lane passed, in one sentence. */
function describeSelectionPassed(selection: WindowsSandboxSelection): string {
  switch (selection.kind) {
    case 'default':
      return `The lane passed the Windows sandbox "${selection.mode}" (codev default).`;
    case 'user':
      return `The Windows sandbox came from your Codex config (${selection.source}).`;
    case 'test-switch-off':
      return `No Windows sandbox was selected (${CODEX_WINDOWS_SANDBOX_TEST_SWITCH}=off, test only).`;
  }
}

/** What to try when a code review on Windows ends with no command run. */
function zeroCommandsNextStep(selection: WindowsSandboxSelection): string {
  switch (selection.kind) {
    case 'default':
      return 'try [windows] sandbox = "elevated" (needs a one-time admin setup) or "mxc" in ~/.codex/config.toml, and please report it on https://github.com/cluesmith/codev/issues/2037.';
    case 'user':
      return `check the selection in ${selection.source}, or try another one.`;
    case 'test-switch-off':
      return `unset ${CODEX_WINDOWS_SANDBOX_TEST_SWITCH} so the lane selects "${CODEX_DEFAULT_WINDOWS_SANDBOX}".`;
  }
}

/**
 * Why a code review on Windows that ran no command fails, with no sandboxed read behind it. On
 * Windows the lane does not use `codex sandbox` to tell a blind reviewer from one that chose not to
 * look: measured on the Windows runners (#2037), `codex sandbox` read a file with no selection, the
 * state in which the issue reports the review refusing every command, so a read there is no
 * evidence about the review. The review type decides instead.
 */
export function windowsZeroCommandsMessage(selection: WindowsSandboxSelection): string {
  return [
    'codex reviewer ran no commands, so this code review did not read the code it was asked to review.',
    describeSelectionPassed(selection),
    `Re-run the consultation once. If it ends the same way, Codex is not starting commands for the reviewer: ${zeroCommandsNextStep(selection)}`,
  ].join('\n');
}
