/**
 * Spec 2041: a test Tower never starts a real-harness Machine Manager.
 *
 * A Tower started by a test (or by an evidence script, a harness or a probe) would otherwise
 * start a Machine Manager on the machine's real harness, spending the owner's quota. Every place
 * that launches one either goes through `startTower` (which sets the switch off), sets
 * `CODEV_TOWER_MACHINE_MANAGER: 'off'` in the environment it gives Tower, or gives it a stub in
 * `CODEV_TOWER_MACHINE_MANAGER_COMMAND` (a test of the Machine Manager itself). Tower itself refuses
 * to start a real harness under a test runner without a stub (`resolveMachineManagerSettings`),
 * which covers in-process vitest; this covers what runs outside one.
 *
 * A file launches Tower when it names the built server (`servers/tower-server.js`) or runs
 * `afx tower start` (`'tower', 'start'`). A new file that does either must do one of these.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO = path.resolve(PACKAGE, '../..');

const LAUNCHES_TOWER = /servers\/tower-server\.js|['"]tower['"],\s*['"]start['"]/;
// An object-literal key (`CODEV_TOWER_MACHINE_MANAGER: 'off'`) or an assignment
// (`env.CODEV_TOWER_MACHINE_MANAGER = 'off'`, `env['CODEV_TOWER_MACHINE_MANAGER'] = 'off'`).
const SWITCH_OFF = /CODEV_TOWER_MACHINE_MANAGER['"]?\]?\s*[:=]\s*['"]off['"]/;
const GIVES_A_STUB = /CODEV_TOWER_MACHINE_MANAGER_COMMAND['"]?\]?\s*[:=]/;

/** Files that match the launch pattern but start no Tower, with the reason. */
const NOT_LAUNCHERS: Record<string, string> = {
  'packages/codev/src/agent-farm/__tests__/spec-2041-test-tower-switch.test.ts': 'this test: the patterns are its own',
  'packages/codev/src/agent-farm/__tests__/spec-2093-playwright-isolation.test.ts': "reads the Playwright configs' text; starts no Tower",
};

function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, accept, out);
    else if (accept(full)) out.push(full);
  }
  return out;
}

const SCRIPT = /\.(ts|mts|mjs|js|cjs)$/;

/** Test sources, test helpers, Playwright configs, evidence scripts, harnesses and probes. */
function candidateFiles(): string[] {
  const files = [
    ...walk(path.join(PACKAGE, 'src'), (f) => SCRIPT.test(f) && (f.includes(`${path.sep}__tests__${path.sep}`) || /\.test\.[mc]?[jt]s$/.test(f))),
    ...fs.readdirSync(PACKAGE).filter((f) => /^playwright.*\.config\.ts$/.test(f)).map((f) => path.join(PACKAGE, f)),
    ...walk(path.join(PACKAGE, 'scripts'), (f) => SCRIPT.test(f)),
    ...walk(path.join(REPO, 'apps', 'vscode', 'scripts'), (f) => SCRIPT.test(f)),
    ...walk(path.join(REPO, 'scripts'), (f) => SCRIPT.test(f)),
  ];
  return [...new Set(files)].sort();
}

const relative = (file: string): string => path.relative(REPO, file).split(path.sep).join('/');

describe('Spec 2041 — every test launcher keeps the Machine Manager off', () => {
  const launchers = candidateFiles().filter((file) => LAUNCHES_TOWER.test(fs.readFileSync(file, 'utf8')));

  it('finds the launchers (the scan is not vacuous)', () => {
    const found = launchers.map(relative);
    for (const known of [
      'packages/codev/src/agent-farm/__tests__/helpers/tower-test-utils.ts',
      'packages/codev/playwright.config.ts',
      'packages/codev/src/__tests__/tower-lifecycle.windows.test.ts',
      'scripts/windows-probe.mjs',
    ]) {
      expect(found).toContain(known);
    }
  });

  it("each one sets CODEV_TOWER_MACHINE_MANAGER: 'off' for the Tower it starts, or gives it a stub", () => {
    const missing = launchers
      .map(relative)
      .filter((file) => !(file in NOT_LAUNCHERS))
      .filter((file) => {
        const source = fs.readFileSync(path.join(REPO, file), 'utf8');
        return !SWITCH_OFF.test(source) && !GIVES_A_STUB.test(source);
      });
    expect(missing, `these start a Tower that would run a real harness: set CODEV_TOWER_MACHINE_MANAGER: 'off' (or use startTower): ${missing.join(', ')}`).toEqual([]);
  });

  it('recognizes both ways of setting it', () => {
    for (const form of [
      "CODEV_TOWER_MACHINE_MANAGER: 'off'",
      'env.CODEV_TOWER_MACHINE_MANAGER = "off"',
      "env['CODEV_TOWER_MACHINE_MANAGER'] = 'off'",
    ]) {
      expect(SWITCH_OFF.test(form), form).toBe(true);
    }
    expect(SWITCH_OFF.test("CODEV_TOWER_MACHINE_MANAGER: ''")).toBe(false);
    expect(GIVES_A_STUB.test("env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = stub")).toBe(true);
  });

  it('startTower sets it off before the caller\'s extraEnv, so only a test that asks runs a stub', () => {
    const source = fs.readFileSync(path.join(PACKAGE, 'src/agent-farm/__tests__/helpers/tower-test-utils.ts'), 'utf8');
    const off = source.search(/CODEV_TOWER_MACHINE_MANAGER: 'off'/);
    const extra = source.indexOf('...extraEnv', off);
    expect(off).toBeGreaterThan(-1);
    expect(extra).toBeGreaterThan(off);
  });
});
