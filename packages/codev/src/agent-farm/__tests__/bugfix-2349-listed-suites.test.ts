/**
 * Issue #2349: no two browser suites that list workspaces on the Tower page run at once.
 *
 * The Tower page counts what waits on the owner across every workspace it lists. `spec-2269-requests`
 * asserts those counts; once `spec-2299-track` ran beside it on the same Tower, each saw the other's
 * items, and the first try failed in every run. `playwright.decisions.config.ts` gives the suites that
 * list a workspace one worker between them. This reads the configs' and the suites' text (loading a
 * config would start a run) and fails if a suite that lists one is outside that project.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '../../..');
const E2E = path.join(import.meta.dirname, 'e2e');

const config = fs.readFileSync(path.join(PACKAGE_ROOT, 'playwright.decisions.config.ts'), 'utf-8');
const base = fs.readFileSync(path.join(PACKAGE_ROOT, 'playwright.config.ts'), 'utf-8');

/** The suite files the config's constant `name` lists, by the globs `playwright.config.ts` gives them. */
function suitesOf(name: string): string[] {
  const list = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(config);
  if (!list) throw new Error(`playwright.decisions.config.ts has no ${name}`);
  return list[1].split(',').map((suite) => suite.trim()).filter(Boolean).map((suite) => {
    const glob = new RegExp(`export const ${suite} = '\\*\\*/([^']+)'`).exec(base);
    if (!glob) throw new Error(`playwright.config.ts has no ${suite}`);
    return glob[1];
  });
}

/** Whether a suite starts a workspace the Tower page lists: in the folder itself, or through a helper's `listed`. */
function listsAWorkspace(file: string): boolean {
  return /['"]test-workspaces['"]|\blisted: true\b/.test(fs.readFileSync(path.join(E2E, file), 'utf-8'));
}

describe('Issue #2349 — the suites that list a workspace on the Tower page run one at a time', () => {
  it('each suite that lists one is in the project of one worker, and no other suite is', () => {
    const all = [...suitesOf('LISTED_SUITES'), ...suitesOf('UNLISTED_SUITES')];
    expect(suitesOf('LISTED_SUITES').sort()).toEqual(all.filter(listsAWorkspace).sort());
    expect(suitesOf('LISTED_SUITES')).toEqual(expect.arrayContaining(['spec-2269-requests.test.ts', 'spec-2299-track.test.ts']));
  });

  it('the config runs them in one worker, and every suite it names in one project', () => {
    expect(config).toMatch(/\{ name: 'listed', testMatch: LISTED_SUITES, workers: 1 \}/);
    expect(config).toMatch(/\{ name: 'unlisted', testMatch: UNLISTED_SUITES \}/);
    const imported = /import base, \{([^}]*)\}/.exec(config)![1].split(',').map((name) => name.trim()).sort();
    const named = [.../const (?:UN)?LISTED_SUITES = \[([^\]]*)\]/g[Symbol.matchAll](config)].flatMap((list) => list[1].split(',').map((name) => name.trim())).sort();
    expect(named).toEqual(imported);
  });
});
