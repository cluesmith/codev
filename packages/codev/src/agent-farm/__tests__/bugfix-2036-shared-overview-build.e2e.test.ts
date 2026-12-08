/**
 * E2E for #2036: Tower shares a settled overview build for a short window, and any SSE
 * broadcast (each one makes clients refetch) ends that sharing, so the refetch a broadcast triggers always
 * sees state from after the change. The drop lives in tower-server's `broadcastNotification`,
 * which only a real Tower process exercises.
 *
 * Observable: `feedbackMode` is read from the workspace's `.vscode/settings.json` during the
 * build. Changing that file without a broadcast is not visible inside the sharing window; after
 * `POST /api/notify` with `overview-changed`, it is.
 */

import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { OVERVIEW_VOLATILE_FIELDS } from '@cluesmith/codev-sdk/builder-helpers';
import { differingKeys } from '../../__tests__/helpers/json-diff-keys.js';
import { waitForPort } from './helpers/tower-test-utils.js';
import { socketTempRoot } from './helpers/socket-temp-root.js';

const TOWER_SERVER_PATH = resolve(import.meta.dirname, '../../../dist/agent-farm/servers/tower-server.js');
const PORT = 14936;
const START_TIMEOUT = 20_000;

const dirs: string[] = [];
let proc: ChildProcess | null = null;

function makeDir(prefix: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterAll(async () => {
  if (proc) {
    proc.kill('SIGTERM');
    await new Promise<void>((done) => {
      proc!.on('exit', () => done());
      setTimeout(() => { proc!.kill('SIGKILL'); done(); }, 2000);
    });
  }
  for (const dir of dirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('#2036 shared overview builds end at an overview-changed broadcast', () => {
  it('a change is hidden inside the sharing window without a broadcast, and visible right after one', async () => {
    const fakeHome = makeDir('codev-2036-home-');
    const agentFarm = makeDir('codev-2036-af-');
    const key = randomBytes(32).toString('hex');
    writeFileSync(resolve(agentFarm, 'local-key'), key, { mode: 0o600 });
    const socketDir = mkdtempSync(join(socketTempRoot(), 'codev-sock-2036-'));
    dirs.push(socketDir);

    const workspace = makeDir('codev-2036-ws-');
    mkdirSync(resolve(workspace, '.vscode'));
    // Keep the forge out of it: every concept the overview reads is disabled.
    mkdirSync(resolve(workspace, '.codev'));
    writeFileSync(resolve(workspace, '.codev', 'config.json'), JSON.stringify({
      forge: { 'overview-bundle': null, 'pr-list': null, 'issue-list': null, 'recently-closed': null, 'recently-merged': null, 'user-identity': null },
    }));

    proc = spawn('node', [TOWER_SERVER_PATH, String(PORT)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
      env: {
        ...process.env,
        HOME: fakeHome,
        NODE_ENV: 'test',
        AF_TEST_DB: `test-${PORT}.db`,
        SHELLPER_SOCKET_DIR: socketDir,
        CODEV_AGENT_FARM_DIR: agentFarm,
        // Spec 2041: a test Tower runs no Machine Manager, so it never launches a real harness.
        CODEV_TOWER_MACHINE_MANAGER: 'off',
      },
    });
    let stderr = '';
    proc.stderr?.on('data', (d) => (stderr += d.toString()));
    expect(await waitForPort(PORT, START_TIMEOUT), `Tower did not start. stderr: ${stderr}`).toBe(true);

    const headers = { [TOWER_KEY_HEADER]: key };
    const overviewUrl = `http://127.0.0.1:${PORT}/api/overview?workspace=${encodeURIComponent(workspace)}`;
    const feedbackMode = async (): Promise<string> => {
      const res = await fetch(overviewUrl, { headers });
      expect(res.ok).toBe(true);
      return ((await res.json()) as { feedbackMode: string }).feedbackMode;
    };

    const firstAt = Date.now();
    expect(await feedbackMode()).toBe('forward');

    writeFileSync(resolve(workspace, '.vscode', 'settings.json'), JSON.stringify({ 'codev.diffCodelensMode': 'comment' }));
    // No broadcast yet: the settled build is still shared (the window is 1 s). On a runner too
    // loaded to make the second request inside the window, that half proves nothing: skip it.
    const hidden = await feedbackMode();
    if (Date.now() - firstAt < 900) {
      expect(hidden).toBe('forward');
    }

    const notify = await fetch(`http://127.0.0.1:${PORT}/api/notify`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'overview-changed', title: 'test', body: 'changed', workspace }),
    });
    expect(notify.ok).toBe(true);
    // The broadcast dropped the shared build: the next request builds from the new state.
    expect(await feedbackMode()).toBe('queue');

    // Every broadcast type makes clients refetch, so every type drops the shared build: a window
    // refetching right after a `builder-spawned` must not get a build from before the spawn.
    writeFileSync(resolve(workspace, '.vscode', 'settings.json'), JSON.stringify({ 'codev.diffCodelensMode': 'forward' }));
    const spawned = await fetch(`http://127.0.0.1:${PORT}/api/notify`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'builder-spawned', title: 'test', body: 'spawned', workspace }),
    });
    expect(spawned.ok).toBe(true);
    expect(await feedbackMode()).toBe('forward');

    // Two real responses for the now-unchanged workspace, from two separate builds (a broadcast
    // between them), differ only in the known volatile fields. Any other per-request field would
    // make every client redraw on every event.
    const overview = async (): Promise<unknown> => (await fetch(overviewUrl, { headers })).json();
    const before = await overview();
    for (const type of ['architects-updated', 'builder-spawned']) {
      const sent = await fetch(`http://127.0.0.1:${PORT}/api/notify`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ type, title: 'test', body: 'unchanged' }),
      });
      expect(sent.ok).toBe(true);
    }
    const after = await overview();
    const changed = [...differingKeys(before, after)].filter(k => !OVERVIEW_VOLATILE_FIELDS.includes(k));
    expect(changed).toEqual([]);
  }, 60_000);
});
