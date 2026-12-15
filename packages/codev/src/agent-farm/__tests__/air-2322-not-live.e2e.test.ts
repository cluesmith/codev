/**
 * #2322, for real: a Tower started from an installed package, another build installed over it, then
 * a restart. The package is a copy of this one's build in a scratch folder, so its stamp can be
 * replaced as an install replaces it; `afx` is run from the same folder, as a person runs it.
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TowerVersionInfo } from '@cluesmith/codev-types';
import { freeLoopbackPorts, startTower, type TowerHandle } from './helpers/tower-test-utils.js';

const PACKAGE = path.resolve(import.meta.dirname, '../../..');
const STARTED_WITH = { tree: 'a'.repeat(40), commit: 'a1'.repeat(20), uncommitted: false, builtAt: '2026-12-14T20:00:00.000Z', unknown: null };
const INSTALLED_LATER = { ...STARTED_WITH, commit: 'b2'.repeat(20), uncommitted: true, builtAt: '2026-12-14T21:00:00.000Z' };

describe('installed but not live (#2322)', () => {
  let installed: string;
  let port: number;
  let tower: TowerHandle | null = null;

  function install(stamp: unknown): void {
    fs.writeFileSync(path.join(installed, 'dist/build-stamp.json'), JSON.stringify(stamp));
  }

  async function start(): Promise<void> {
    tower = await startTower(port, { CODEV_TOWER_MACHINE_MANAGER: 'off' }, { server: path.join(installed, 'dist/agent-farm/servers/tower-server.js') });
  }

  async function stop(): Promise<void> {
    await tower?.stop();
    tower = null;
  }

  const answer = async () => (await fetch(`http://127.0.0.1:${port}/api/version`)).json() as Promise<TowerVersionInfo>;

  async function afx(...args: string[]): Promise<string> {
    const env = { ...process.env, CODEV_AGENT_FARM_DIR: tower!.agentFarmDir, CODEV_TOWER_PORT: String(port), NO_COLOR: '1', FORCE_COLOR: '0' };
    return (await promisify(execFile)(process.execPath, [path.join(installed, 'bin/afx.js'), ...args], { cwd: installed, env })).stdout;
  }

  beforeAll(async () => {
    installed = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'air-2322-install-')));
    for (const entry of ['dist', 'bin', 'package.json']) fs.cpSync(path.join(PACKAGE, entry), path.join(installed, entry), { recursive: true });
    for (const entry of ['node_modules', 'skeleton', 'templates']) fs.symlinkSync(path.join(PACKAGE, entry), path.join(installed, entry), 'junction');
    [port] = await freeLoopbackPorts(1);
    install(STARTED_WITH);
    await start();
  });

  afterAll(async () => {
    await stop();
    fs.rmSync(installed, { recursive: true, force: true });
  });

  it('is said from the install until the restart, by Tower and by both status commands', async () => {
    expect(await answer()).toMatchObject({ build: { commit: STARTED_WITH.commit, uncommitted: false }, notLive: null });
    expect(await afx('tower', 'status')).toMatch(/Build: \S+ · a1a1a1a1a · built 2026-12-14 20:00Z/);

    install(INSTALLED_LATER);
    const line = /Installed but not live: the installed build \(\S+ · b2b2b2b2b \+ uncommitted changes · built 2026-12-14 21:00Z\) is newer than the running Tower\. A restart makes it live\./;
    const after = await answer();
    expect(after.build?.commit).toBe(STARTED_WITH.commit);
    expect(after.notLive).toMatch(line);
    for (const command of [['tower', 'status'], ['status']]) {
      const printed = await afx(...command);
      expect(printed).toContain('· a1a1a1a1a ·');
      expect(printed).toMatch(line);
    }
    expect(JSON.parse(await afx('status', '--json')).tower).toMatchObject({ build: { commit: STARTED_WITH.commit }, notLive: expect.stringMatching(line), buildError: null });

    await stop();
    await start();
    expect(await answer()).toMatchObject({ build: { commit: INSTALLED_LATER.commit, uncommitted: true }, notLive: null });
    const printed = await afx('tower', 'status');
    expect(printed).toContain('· b2b2b2b2b + uncommitted changes ·');
    expect(printed).not.toContain('Installed but not live');
  });
});
