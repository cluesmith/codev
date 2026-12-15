/**
 * Issue #2349: no two browser suites that list workspaces on the Tower page run at once.
 *
 * The Tower page counts what waits on the owner across every workspace it lists. `spec-2269-requests`
 * asserts those counts; once `spec-2299-track` ran beside it on the same Tower, each saw the other's
 * items, and the first try failed in every run. `playwright.decisions.config.ts` gives the suites that
 * list a workspace one worker between them. This reads the configs' and the suites' text (loading a
 * config would start a run) and fails if a suite that lists one is outside that project.
 *
 * A workspace is listed when it is outside the temp directory; the suites put such workspaces under
 * `~/.agent-farm/test-workspaces`. A suite counts as listing one when it, or a module of the e2e folder
 * it imports (at any depth), names that folder. A suite that put one anywhere else would not be found.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { enclosingObject } from './helpers/config-text.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '../../..');
const E2E = path.join(import.meta.dirname, 'e2e');

const config = fs.readFileSync(path.join(PACKAGE_ROOT, 'playwright.decisions.config.ts'), 'utf-8');
const base = fs.readFileSync(path.join(PACKAGE_ROOT, 'playwright.config.ts'), 'utf-8');

/** The constants the config's list `name` holds. */
function listed(name: string): string[] {
  const list = new RegExp(`const ${name}\\s*=\\s*\\[([^\\]]*)\\]`).exec(config);
  if (!list) throw new Error(`playwright.decisions.config.ts has no ${name}`);
  return list[1].split(',').map((suite) => suite.trim()).filter(Boolean);
}

/** The suite files the config's list `name` holds, by the globs `playwright.config.ts` gives them. */
function suitesOf(name: string): string[] {
  return listed(name).map((suite) => {
    const glob = new RegExp(`export const ${suite}\\s*=\\s*'\\*\\*/([^']+)'`).exec(base);
    if (!glob) throw new Error(`playwright.config.ts has no ${suite}`);
    return glob[1];
  });
}

/** Whether `file`, or a module of the e2e folder it imports at any depth, names the folder the Tower page lists. */
function listsAWorkspace(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const text = fs.readFileSync(file, 'utf-8');
  if (text.includes('test-workspaces')) return true;
  return [...text.matchAll(/from '(\.\/[^']+)\.js'/g)]
    .map(([, module]) => path.join(path.dirname(file), `${module}.ts`))
    .some((module) => fs.existsSync(module) && listsAWorkspace(module, seen));
}

/** The object of `projects` whose name is `name`. */
function project(name: string): string {
  const at = new RegExp(`name:\\s*'${name}'`).exec(config);
  if (!at) throw new Error(`playwright.decisions.config.ts has no project ${name}`);
  return enclosingObject(config, at.index);
}

describe('Issue #2349 — the suites that list a workspace on the Tower page run one at a time', () => {
  it('each suite that lists one is in the project of one worker, and no other suite is', () => {
    const all = [...suitesOf('LISTED_SUITES'), ...suitesOf('UNLISTED_SUITES')];
    expect(suitesOf('LISTED_SUITES').sort()).toEqual(all.filter((suite) => listsAWorkspace(path.join(E2E, suite))).sort());
    expect(suitesOf('LISTED_SUITES')).toEqual(expect.arrayContaining(['spec-2269-requests.test.ts', 'spec-2299-track.test.ts']));
  });

  it('a suite that gets its listed workspace from a module it imports is found', () => {
    expect(listsAWorkspace(path.join(E2E, 'spec-2299-track.test.ts'))).toBe(true);
    expect(fs.readFileSync(path.join(E2E, 'spec-2299-track.test.ts'), 'utf-8')).not.toContain('test-workspaces');
  });

  it('the config runs them in one worker, and every suite it names in one project', () => {
    expect(project('listed')).toMatch(/testMatch:\s*LISTED_SUITES\b/);
    expect(project('listed')).toMatch(/\bworkers:\s*1\b/);
    expect(project('unlisted')).toMatch(/testMatch:\s*UNLISTED_SUITES\b/);
    const imported = /import base, \{([^}]*)\}/.exec(config)![1].split(',').map((name) => name.trim()).sort();
    expect([...listed('LISTED_SUITES'), ...listed('UNLISTED_SUITES')].sort()).toEqual(imported);
  });
});
