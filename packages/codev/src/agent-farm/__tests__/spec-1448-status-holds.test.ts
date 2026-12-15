/**
 * Spec 1448 — `afx status` lists holds: every locked worktree under `.builders/`, with or
 * without a registry row, whatever owner filter is set. A list that cannot be read says so
 * (text: `Holds: could not be read`; JSON: `holds: null` plus `holdsError`), so a missing
 * section always means there are no holds.
 *
 * Real git in a scratch repository; Tower, the state rows and the logger are faked (the
 * harness of bugfix-1901-status-json.test.ts).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Builder } from '../types.js';
import { createFixture, type Fixture } from '../../commands/check/__tests__/helpers/git-fixture.js';

const shared = vi.hoisted(() => ({
  workspaceRoot: '',
  builders: [] as Array<import('../types.js').Builder>,
  towerUp: false,
  workspaceActive: false,
  info: [] as string[],
}));

vi.mock('../utils/config.js', () => ({ getConfig: () => ({ workspaceRoot: shared.workspaceRoot }) }));
vi.mock('../state.js', () => ({
  loadState: () => ({ architect: null, architects: [], builders: shared.builders, utils: [], annotations: [] }),
}));
vi.mock('../lib/tower-client.js', () => ({
  getTowerClient: () => ({
    probeHealth: async () => (shared.towerUp ? { state: 'running' } : { state: 'not-running' }),
    getHealth: async () => ({ status: 'healthy', uptime: 1, activeWorkspaces: 0, memoryUsage: 0 }),
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    // null: Tower up but this workspace not active in it, the text path that returns early.
    getWorkspaceStatus: async () => (shared.workspaceActive ? { name: 'w', active: true, terminals: [] } : null),
    getOverview: async () => null,
    getMachineManager: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
    getPeerStatus: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
  }),
}));
vi.mock('../../lib/config.js', () => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(), success: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(),
    info: vi.fn((msg: string) => { shared.info.push(msg); }),
    kv: vi.fn(), blank: vi.fn(), row: vi.fn(),
  },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

const { status } = await import('../commands/status.js');

/** chalk may colour a cell; compare text only. */
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');

let fx: Fixture;
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fx = createFixture();
  shared.workspaceRoot = fx.main;
  shared.builders = [];
  shared.towerUp = false;
  shared.workspaceActive = false;
  shared.info = [];
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
  fx.cleanup();
});

function row(id: string, dir: string, spawnedByArchitect: string): Builder {
  return { id, name: id, status: 'implementing', phase: 'x', worktree: path.join(fx.main, '.builders', dir), branch: `builder/${dir}`, type: 'spec', spawnedByArchitect };
}

const CODEV_HOLD = '{"codevHold":1,"by":"architect:streamdeck","at":"2026-12-04T18:00:00Z","reason":"Elgato sideload target"}';

/** One registered, Codev-held builder; one left-behind worktree with a foreign lock; one unheld builder. */
function seedHolds(): { held: string; foreign: string } {
  const held = fx.addWorktree('pir-1463', 'builder/pir-1463');
  const foreign = fx.addWorktree('air-1709', 'builder/air-1709');
  fx.addWorktree('spir-5', 'builder/spir-5');
  fx.git(fx.main, 'worktree', 'lock', '--reason', CODEV_HOLD, held);
  fx.git(fx.main, 'worktree', 'lock', '--reason', 'kept for bisect', foreign);
  shared.builders = [row('builder-pir-1463', 'pir-1463', 'streamdeck'), row('builder-spir-5', 'spir-5', 'main')];
  return { held, foreign };
}

async function statusJson(options: Parameters<typeof status>[0] = {}): Promise<Record<string, unknown>> {
  await status({ ...options, json: true });
  expect(logSpy).toHaveBeenCalledTimes(1);
  return JSON.parse(String(logSpy.mock.calls[0][0]));
}

describe('Spec 1448 — afx status --json holds', () => {
  it('lists a Codev hold on a registered builder and a foreign lock on a left-behind worktree', async () => {
    const { held, foreign } = seedHolds();
    const payload = await statusJson();
    expect(payload.holdsError).toBeNull();
    expect(payload.holds).toEqual([
      { worktree: foreign, builderId: null, by: null, at: null, reason: 'kept for bisect', foreign: true },
      { worktree: held, builderId: 'builder-pir-1463', by: 'architect:streamdeck', at: '2026-12-04T18:00:00Z', reason: 'Elgato sideload target', foreign: false },
    ]);
  });

  it('an owner filter that hides every builder keeps every hold', async () => {
    seedHolds();
    const payload = await statusJson({ architect: 'nobody' });
    expect(payload.builders).toEqual([]);
    expect((payload.holds as unknown[]).length).toBe(2);
  });

  it('no locked worktree gives an empty list, not null', async () => {
    fx.addWorktree('spir-5', 'builder/spir-5');
    const payload = await statusJson();
    expect(payload.holds).toEqual([]);
    expect(payload.holdsError).toBeNull();
  });

  it('a worktree list that cannot be read gives holds: null and holdsError', async () => {
    const notARepo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1448-norepo-')));
    try {
      shared.workspaceRoot = notARepo;
      const payload = await statusJson();
      expect(payload.holds).toBeNull();
      expect(String(payload.holdsError)).toMatch(/^git worktree list failed: /);
    } finally {
      fs.rmSync(notARepo, { recursive: true, force: true });
    }
  });
});

describe('Spec 1448 — afx status Holds section', () => {
  const holdLines = () => shared.info.map(plain).filter((l) => l.startsWith('Holds') || l.startsWith('  .builders/'));

  it.each([
    ['Tower down', false, false],
    ['Tower up, workspace not active', true, false],
    ['Tower up, workspace active', true, true],
  ])('%s: prints each hold, whatever the owner filter', async (_note, towerUp, workspaceActive) => {
    seedHolds();
    shared.towerUp = towerUp;
    shared.workspaceActive = workspaceActive;
    await status({ mine: true });
    expect(holdLines()).toEqual([
      'Holds:',
      '  .builders/air-1709  locked outside Codev: kept for bisect',
      '  .builders/pir-1463  by architect:streamdeck  since 2026-12-04 18:00Z  Elgato sideload target',
    ]);
  });

  it('prints no Holds section when nothing is held', async () => {
    fx.addWorktree('spir-5', 'builder/spir-5');
    await status({});
    expect(holdLines()).toEqual([]);
  });

  it('says the holds could not be read rather than printing nothing', async () => {
    const notARepo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1448-norepo-')));
    try {
      shared.workspaceRoot = notARepo;
      await status({});
      const lines = holdLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Holds: could not be read: git worktree list failed: /);
    } finally {
      fs.rmSync(notARepo, { recursive: true, force: true });
    }
  });

  it("prints a foreign lock's control characters as escapes", async () => {
    const foreign = fx.addWorktree('air-1709', 'builder/air-1709');
    fx.git(fx.main, 'worktree', 'lock', '--reason', 'evil \u001b[2J here', foreign);
    await status({});
    expect(holdLines()[1]).toBe('  .builders/air-1709  locked outside Codev: evil \\u001b[2J here');
  });
});
