/**
 * Spec 2136, phase 1 (SC1.2, Tower half): the conversation view's setting on a scratch Tower.
 *
 * One value for the whole Tower: written under one workspace's base, read back under another's and
 * at the root; announced on `api/events` to every page; kept in global.db's `owner_settings`, never
 * in a workspace's `.codev/config.json` or in `~/.codev/config.json` (the scratch HOME's).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  cleanupTestWorkspace,
  createTestWorkspace,
  encodeWorkspacePath,
  startTower,
  type TowerHandle,
} from './helpers/tower-test-utils.js';

describe('Spec 2136: the conversation view setting (scratch Tower)', () => {
  let tower: TowerHandle;
  let home: string;
  let base: string;
  const workspaces: string[] = [];

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'spec-2136-home-'));
    tower = await startTower(undefined, { HOME: home });
    base = `http://localhost:${tower.port}`;
    workspaces.push(realpathSync(createTestWorkspace()), realpathSync(createTestWorkspace()));
  }, 60_000);

  afterAll(async () => {
    await tower?.stop();
    for (const ws of workspaces) cleanupTestWorkspace(ws);
    if (home) rmSync(home, { recursive: true, force: true });
  });

  const settingUrl = (ws?: string): string =>
    ws === undefined
      ? `${base}/api/conversation-view/setting`
      : `${base}/workspace/${encodeWorkspacePath(ws)}/api/conversation-view/setting`;

  async function read(ws?: string): Promise<unknown> {
    const res = await fetch(settingUrl(ws));
    expect(res.status).toBe(200);
    return res.json();
  }

  async function write(ws: string | undefined, value: 'on' | 'off'): Promise<Response> {
    return fetch(settingUrl(ws), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationView: value }),
    });
  }

  /** Read `api/events` until a `conversation-view-setting` event arrives, and return its payload. */
  async function nextSettingEvent(trigger: () => Promise<void>): Promise<unknown> {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    expect(res.ok).toBe(true);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let triggered = false;
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error('event stream ended before the setting event');
        buffer += decoder.decode(value, { stream: true });
        if (!triggered && buffer.includes('"connected"')) {
          triggered = true;
          await trigger();
        }
        for (const frame of buffer.split('\n\n')) {
          const data = frame.split('\n').find((line) => line.startsWith('data: '));
          if (!data) continue;
          const envelope = JSON.parse(data.slice('data: '.length)) as { type: string; body: string };
          if (envelope.type === 'conversation-view-setting') return JSON.parse(envelope.body);
        }
      }
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }

  it('is off before anything is written, everywhere', async () => {
    expect(await read()).toEqual({ conversationView: 'off' });
    expect(await read(workspaces[0])).toEqual({ conversationView: 'off' });
  });

  it('written under one workspace, reads the same under another and at the root, and is announced', async () => {
    const configs = workspaces.map((ws) => readFileSync(join(ws, '.codev', 'config.json'), 'utf8'));

    const announced = await nextSettingEvent(async () => {
      const res = await write(workspaces[0], 'on');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ conversationView: 'on' });
    });
    expect(announced).toEqual({ conversationView: 'on' });

    expect(await read(workspaces[1])).toEqual({ conversationView: 'on' });
    expect(await read()).toEqual({ conversationView: 'on' });

    // Held in global.db, never in a config file.
    const db = new Database(join(tower.agentFarmDir, `test-${tower.port}.db`), { readonly: true });
    try {
      expect(db.prepare("SELECT value FROM owner_settings WHERE key = 'conversation-view'").all()).toEqual([{ value: 'on' }]);
    } finally {
      db.close();
    }
    workspaces.forEach((ws, i) => expect(readFileSync(join(ws, '.codev', 'config.json'), 'utf8')).toBe(configs[i]));
    expect(existsSync(join(home, '.codev', 'config.json'))).toBe(false);
  });

  it('turned off at the root reads off under every workspace', async () => {
    const announced = await nextSettingEvent(async () => {
      expect((await write(undefined, 'off')).status).toBe(200);
    });
    expect(announced).toEqual({ conversationView: 'off' });
    for (const ws of workspaces) expect(await read(ws)).toEqual({ conversationView: 'off' });
  });

  it('answers 405 to other methods at the root and under a workspace alike', async () => {
    for (const url of [settingUrl(), settingUrl(workspaces[0])]) {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, PUT');
    }
  });

  it('refuses a body that is not the setting', async () => {
    const res = await fetch(settingUrl(workspaces[1]), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationView: 'everywhere' }),
    });
    expect(res.status).toBe(400);
    expect(await read()).toEqual({ conversationView: 'off' });
  });
});
