/**
 * Spec 2093 (R11): every Tower a browser suite starts sets `CODEV_TOWER_USAGE_HOME`.
 *
 * A Playwright Tower is not "under test" (`isUnderTest()`), so one without it would read the real
 * Claude credential, call Claude's usage endpoint and run agy as soon as its Overview is open. This
 * reads each Playwright config's text (loading one would start a run) and fails if any webServer
 * that starts `tower-server.js` goes without the variable. And the helpers behind it: the empty
 * home refuses a directory with anything in it and a path that is empty or relative, and the usage
 * Tower's environment names a fixture home and a loopback endpoint.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptyUsageHome, USAGE_HOME_ENV } from './e2e/usage-home-env.js';
import { usageTower, usageTowerEnv } from './e2e/machine-manager-usage-tower.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '../../..');

/** The innermost object literal around offset `at` in `text`: from its `{` to its matching `}`. */
function enclosingObject(text: string, at: number): string {
  let depth = 0;
  let start = -1;
  for (let i = at; i >= 0; i--) {
    if (text[i] === '}') depth++;
    else if (text[i] === '{') {
      if (depth === 0) { start = i; break; }
      depth--;
    }
  }
  if (start < 0) throw new Error(`no object encloses offset ${at}`);
  depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`the object at offset ${start} is not closed`);
}

/** The webServer entries in a config that start a Tower, as source text. */
function towerServers(text: string): string[] {
  const servers: string[] = [];
  for (const match of text.matchAll(/command:\s*`node dist\/agent-farm\/servers\/tower-server\.js/g)) {
    servers.push(enclosingObject(text, match.index));
  }
  return servers;
}

describe('Spec 2093 — every browser-suite Tower reads usage from a fixture home', () => {
  const configs = fs.readdirSync(PACKAGE_ROOT).filter((f) => /^playwright(\..+)?\.config\.ts$/.test(f)).sort();

  it('finds the configs', () => {
    expect(configs).toEqual([
      'playwright.config.ts',
      'playwright.conversation.config.ts',
      'playwright.decisions.config.ts',
      'playwright.machine-conversation.config.ts',
      'playwright.machine-manager.config.ts',
      'playwright.notifications.config.ts',
      'playwright.peers.config.ts',
    ]);
  });

  it.each(configs)('%s: each Tower webServer sets CODEV_TOWER_USAGE_HOME', (config) => {
    const text = fs.readFileSync(path.join(PACKAGE_ROOT, config), 'utf-8');
    const servers = towerServers(text);
    expect(servers.length).toBeGreaterThan(0);
    for (const server of servers) {
      expect(server, `a Tower webServer in ${config}`).toMatch(/env:\s*(usageTowerEnv\(|\{[^]*\.\.\.emptyUsageHome\()/);
    }
  });

  it('the machine-manager config starts three Towers and the stub usage endpoint', () => {
    const text = fs.readFileSync(path.join(PACKAGE_ROOT, 'playwright.machine-manager.config.ts'), 'utf-8');
    expect(towerServers(text)).toHaveLength(3);
    expect(text).toContain('${USAGE_STUB_SERVER} ${usage.stubPort}');
  });

  it('finds a Tower webServer that lacks the variable', () => {
    const bad = 'webServer: [{ command: `node dist/agent-farm/servers/tower-server.js ${port}`, env: { CODEV_TOWER_MACHINE_MANAGER: \'off\' } }]';
    const [server] = towerServers(bad);
    expect(server).not.toMatch(/env:\s*(usageTowerEnv\(|\{[^]*\.\.\.emptyUsageHome\()/);
  });
});

describe('Spec 2093 — the browser suites\' usage homes', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-pw-home-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('the empty home is made, and refused once anything is in it', () => {
    const dir = path.join(root, 'empty-usage-home');
    expect(emptyUsageHome(dir)).toEqual({ [USAGE_HOME_ENV]: dir });
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.mkdirSync(path.join(dir, '.claude'));
    expect(() => emptyUsageHome(dir)).toThrow(/not empty \(\.claude\)/);
  });

  it('the empty home refuses an empty or relative path: Tower would read no usage, or depend on its cwd', () => {
    for (const dir of ['', 'empty-usage-home', path.join('.', 'x')]) {
      expect(() => emptyUsageHome(dir)).toThrow(/must be an absolute path/);
    }
  });

  it('the usage Tower: a fixture home, stubs, a loopback endpoint, and never the live port', () => {
    const tower = usageTower({ agentFarm: path.join(root, 'agent-farm'), socket: path.join(root, 'socket'), home: path.join(root, 'home') }, 14103);
    expect([tower.port, tower.stubPort]).toEqual([14105, 14106]);
    const env = usageTowerEnv(tower);
    expect(env[USAGE_HOME_ENV]).toBe(path.join(root, 'usage-tower', 'usage-home'));
    expect(env.CODEV_TOWER_CLAUDE_USAGE_URL).toBe('http://127.0.0.1:14106/api/oauth/usage');
    expect(env.CODEV_TEST_ISOLATION).toBe('1');
    expect(env.CODEV_AGY_BIN).toBe(path.join(root, 'usage-tower', 'agy', 'agy'));
    expect(env.CODEV_TOWER_HARNESS_PATH).toBe(path.join(root, 'usage-tower', 'harness-bin'));
    expect(env.HOME).toBe(path.join(root, 'usage-tower', 'home'));
    expect(() => usageTower({ agentFarm: path.join(root, 'a'), socket: '', home: '' }, 4098)).toThrow(/may not be 4100/);
  });
});
