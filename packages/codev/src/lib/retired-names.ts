/**
 * The Machine Manager's old names (Issue #2126). Codev 4.0.0 called it the Site Manager; 4.0.1
 * renamed its settings and its role file, and reads only the new names, with no fallback. These
 * find the old names a person may still have, so Tower can refuse to start, and `codev doctor` and
 * the package's postinstall can say so, each naming the file, the old name and the new one.
 *
 * Dependency-free (Node's own modules only): the postinstall script imports the built file.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** One old setting in one config file. */
export interface RetiredSetting {
  /** The config file, as found. */
  file: string;
  /** The file as a person reads it: `~/…` under the home directory. */
  shown: string;
  oldKey: string;
  newKey: string;
}

/** The old section and shell keys, with the new names (Codev 4.0.1). */
const RETIRED_SECTION = { old: 'siteManager', new: 'machineManager' };
const RETIRED_SHELL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['siteManager', 'machineManager'],
  ['siteManagerHarness', 'machineManagerHarness'],
];

/** The Machine Manager's role override under its old name, and the name read now. */
export const RETIRED_ROLE_FILE = 'site-manager.md';
export const ROLE_FILE = 'machine-manager.md';

/** `file` under `home` as `~/…`, else as given. */
export function shownPath(file: string, home: string = homedir()): string {
  return file === home || file.startsWith(home + '/') || file.startsWith(home + '\\')
    ? `~${file.slice(home.length).replace(/\\/g, '/')}`
    : file;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The old Machine Manager settings in a parsed config, as `[oldKey, newKey]` pairs: each key of a
 * `siteManager` section (the section itself when it has none), `shell.siteManager` and
 * `shell.siteManagerHarness`.
 */
export function retiredKeysIn(config: unknown): Array<[string, string]> {
  if (!isPlainObject(config)) return [];
  const found: Array<[string, string]> = [];
  if (Object.prototype.hasOwnProperty.call(config, RETIRED_SECTION.old)) {
    const section = config[RETIRED_SECTION.old];
    const keys = isPlainObject(section) ? Object.keys(section) : [];
    if (keys.length === 0) found.push([RETIRED_SECTION.old, RETIRED_SECTION.new]);
    for (const key of keys) found.push([`${RETIRED_SECTION.old}.${key}`, `${RETIRED_SECTION.new}.${key}`]);
  }
  const shell = config.shell;
  if (isPlainObject(shell)) {
    for (const [oldKey, newKey] of RETIRED_SHELL_KEYS) {
      if (Object.prototype.hasOwnProperty.call(shell, oldKey)) found.push([`shell.${oldKey}`, `shell.${newKey}`]);
    }
  }
  return found;
}

/**
 * The old Machine Manager settings in each of `files` that exists. A file that is not valid JSON is
 * skipped here: the config loader reports it.
 */
export function findRetiredSettings(files: readonly string[], home: string = homedir()): RetiredSetting[] {
  const found: RetiredSetting[] = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf-8'));
    } catch {
      continue;
    }
    for (const [oldKey, newKey] of retiredKeysIn(parsed)) {
      found.push({ file, shown: shownPath(file, home), oldKey, newKey });
    }
  }
  return found;
}

/**
 * What to tell a person about old settings: each file, each old name and its new one, and that
 * nothing reads the old names. `lead` opens it ("Tower will not start", for one).
 */
export function retiredSettingsMessage(found: readonly RetiredSetting[], lead: string): string {
  const files = [...new Set(found.map((setting) => setting.shown))];
  const lines = [
    `${lead}: the Site Manager is now the Machine Manager (Codev 4.0.1), and its settings were renamed. ` +
      `The old names are no longer read. Rename ${found.length === 1 ? 'this setting' : 'these settings'}:`,
  ];
  for (const file of files) {
    for (const setting of found.filter((s) => s.shown === file)) {
      lines.push(`  ${file}: ${setting.oldKey} → ${setting.newKey}`);
    }
  }
  return lines.join('\n');
}

/**
 * The Machine Manager's test switches under their old names (Issue #2147), with the names read
 * now. Like the settings, the old names are not read; one still set is refused, not ignored.
 */
const RETIRED_ENV: ReadonlyArray<readonly [string, string]> = [
  ['CODEV_TOWER_SITE_MANAGER', 'CODEV_TOWER_MACHINE_MANAGER'],
  ['CODEV_TOWER_SITE_MANAGER_COMMAND', 'CODEV_TOWER_MACHINE_MANAGER_COMMAND'],
  ['CODEV_TOWER_SITE_MANAGER_READY_GRACE_MS', 'CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS'],
];

/** The old environment names set (to anything) in `env`, as `[oldName, newName]` pairs. */
export function retiredEnvIn(env: NodeJS.ProcessEnv): Array<[string, string]> {
  return RETIRED_ENV.filter(([old]) => env[old] !== undefined).map(([old, renamed]) => [old, renamed]);
}

/** What to tell a person about old environment names: each, its new name, and that it is not read. */
export function retiredEnvMessage(found: ReadonlyArray<readonly [string, string]>, lead: string): string {
  return [
    `${lead}: the Site Manager is now the Machine Manager (Codev 4.0.1), and its environment ` +
      `${found.length === 1 ? 'variable was' : 'variables were'} renamed. The old names are no longer read. Use:`,
    ...found.map(([old, renamed]) => `  ${old} → ${renamed}`),
  ].join('\n');
}

/** The old-named role override in `home`'s `~/.codev/roles/`, or null. */
export function findRetiredRoleOverride(home: string = homedir()): string | null {
  const file = join(home, '.codev', 'roles', RETIRED_ROLE_FILE);
  return existsSync(file) ? file : null;
}

/** What to tell a person about the old-named role override at `file`. */
export function retiredRoleMessage(file: string, home: string = homedir()): string {
  const shown = shownPath(file, home);
  const renamed = shown.slice(0, shown.length - RETIRED_ROLE_FILE.length) + ROLE_FILE;
  return `${shown} overrides the Machine Manager's role under its old name, which Codev 4.0.1 no longer reads: ` +
    `the Machine Manager starts with the packaged role. Rename it to ${renamed} to keep using it.`;
}

/** A finding for `codev doctor`: what is there, and what to do. */
export interface RetiredNameFinding {
  issue: string;
  recommendation: string;
}

/** `codev doctor`'s findings: each old setting in `files`, and the old-named role override. */
export function retiredNameFindings(files: readonly string[], home: string = homedir()): RetiredNameFinding[] {
  const findings: RetiredNameFinding[] = findRetiredSettings(files, home).map((setting) => ({
    issue: `${setting.shown} sets ${setting.oldKey}, the Machine Manager's old setting name: nothing reads it, and Tower will not start while it is there`,
    recommendation: `rename it to ${setting.newKey}`,
  }));
  const role = findRetiredRoleOverride(home);
  if (role !== null) {
    const shown = shownPath(role, home);
    findings.push({
      issue: `${shown} is the Machine Manager's role override under its old name: nothing reads it`,
      recommendation: `rename it to ${shown.slice(0, shown.length - RETIRED_ROLE_FILE.length) + ROLE_FILE}`,
    });
  }
  return findings;
}

/**
 * The postinstall's notices, from what it can see: `~/.codev/config.json` and the role override.
 * Empty when neither has an old name.
 */
export function retiredNameNotices(home: string = homedir()): string[] {
  const notices: string[] = [];
  const settings = findRetiredSettings([join(home, '.codev', 'config.json')], home);
  if (settings.length > 0) notices.push(retiredSettingsMessage(settings, 'Codev: Tower will not start until this is done'));
  const role = findRetiredRoleOverride(home);
  if (role !== null) notices.push(`Codev: ${retiredRoleMessage(role, home)}`);
  return notices;
}
