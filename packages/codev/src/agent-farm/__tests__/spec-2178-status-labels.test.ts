/**
 * Spec 2178 (plan phase 6, R7, R9): `afx status` shows what each agent was started on.
 *
 * - The Builders table's Profile column, and each architect's line, show `<profile> · <harness>`,
 *   `default · (none named)`, `unrecorded`, or `unreadable` with its reason on the line under it.
 * - `--json` carries `profile`, `harness` (null when unrecorded) and `launchUnreadable` on every
 *   architect and builder.
 * - With Tower down, the architects' lines show the same, and no longer the stored command.
 * - No command argument appears in any of it (R9).
 *
 * Drives the real `status()` against a temp workspace whose builder worktrees hold real record
 * files; Tower and the architect rows (`loadState`) are mocked.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LaunchRecord } from '../utils/launch-profiles.js';

const mockGetConfig = vi.fn();
const mockLoadState = vi.fn();
const mockIsRunning = vi.fn();
const mockGetWorkspaceStatus = vi.fn();
const mockLoggerRow = vi.fn();
const mockLoggerInfo = vi.fn();

vi.mock('../utils/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/config.js')>()),
  getConfig: () => mockGetConfig(),
}));
vi.mock('../state.js', () => ({ loadState: (...a: any[]) => mockLoadState(...a) }));
vi.mock('../lib/tower-client.js', () => ({
  getTowerClient: () => ({
    isRunning: (...a: any[]) => mockIsRunning(...a),
    probeHealth: async () => ((await mockIsRunning()) ? { state: 'running' } : { state: 'not-running' }),
    getHealth: async () => ({ uptime: 1, activeWorkspaces: 1, memoryUsage: 0 }),
    getWorkspaceStatus: (...a: any[]) => mockGetWorkspaceStatus(...a),
    getOverview: async () => ({ builders: [], heldCount: 0, mailboxEscalated: false }),
    getMachineManager: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
  }),
}));
vi.mock('../../lib/config.js', () => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    info: (...a: any[]) => mockLoggerInfo(...a),
    kv: vi.fn(),
    blank: vi.fn(),
    row: (...a: any[]) => mockLoggerRow(...a),
  },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

const { status } = await import('../commands/status.js');
const { writeBuilderLaunchRecord } = await import('../utils/builder-launch-record.js');

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

const CODEX: LaunchRecord = {
  profile: 'codex-high',
  command: ['/opt/stand-ins/codex', '-c', 'model_reasoning_effort=high'],
  harness: 'codex',
};
const DEFAULT_CLAUDE: LaunchRecord = { profile: 'default', command: 'claude --secret-flag', harness: 'claude' };
const DEFAULT_NAMING_NONE: LaunchRecord = { profile: 'default', command: './bin/wrapper --fast', harness: null };
const AGY_ONE_OFF: LaunchRecord = { profile: 'one-off', command: ['/opt/stand-ins/agy', '--mode', 'plan'], harness: 'agy' };
const ROW_UNREADABLE = 'architect launch record of old in /w: "command" is not JSON';

/** Words only a command's arguments carry: none may appear anywhere (R9). */
const ARGUMENT_WORDS = ['model_reasoning_effort', '--secret-flag', '--fast', '--mode', 'stand-ins'];

let workspace: string;

function builderRow(id: string, worktreeName: string, record?: LaunchRecord | string) {
  const worktree = path.join(workspace, '.builders', worktreeName);
  fs.mkdirSync(worktree, { recursive: true });
  if (typeof record === 'string') fs.writeFileSync(path.join(worktree, '.builder-launch.json'), record);
  else if (record) writeBuilderLaunchRecord(worktree, record);
  return {
    id, name: worktreeName, type: 'protocol', status: 'implementing', phase: 'init', worktree,
    branch: `builder/${worktreeName}`, terminalId: `term-${id}`, spawnedByArchitect: 'main', protocolName: 'spir',
  };
}

function architectRow(name: string, launch?: LaunchRecord | { unreadable: string }) {
  return { name, cmd: 'claude --secret-flag', startedAt: '2026-12-10T10:00:00.000Z', ...(launch ? { launch } : {}) };
}

function architectTerminal(name: string) {
  const id = name === 'main' ? 'architect' : `architect:${name}`;
  return { type: 'architect', id, label: name, url: '', active: true, architectName: name, pid: 4242, terminalId: `term-${name}` };
}

const rows = () => mockLoggerRow.mock.calls
  .map((c: any[]) => (c[0] as string[]).map((cell) => stripAnsi(String(cell))));
const infoLines = () => mockLoggerInfo.mock.calls.map((c: any[]) => stripAnsi(String(c[0])));

async function runJson(): Promise<any> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await status({ json: true });
    return JSON.parse(log.mock.calls[0][0]);
  } finally {
    log.mockRestore();
  }
}

let brokenRecord: string;

beforeEach(() => {
  vi.clearAllMocks();
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2178-status-'));
  mockGetConfig.mockReturnValue({ workspaceRoot: workspace });
  brokenRecord = path.join(workspace, '.builders', 'spir-5', '.builder-launch.json');
  mockLoadState.mockReturnValue({
    architects: [
      architectRow('main', DEFAULT_CLAUDE),
      architectRow('review', AGY_ONE_OFF),
      architectRow('wrapper', DEFAULT_NAMING_NONE),
      architectRow('older'),
      architectRow('old', { unreadable: ROW_UNREADABLE }),
    ],
    builders: [
      builderRow('builder-spir-1', 'spir-1', CODEX),
      builderRow('builder-spir-2', 'spir-2', DEFAULT_CLAUDE),
      builderRow('builder-spir-3', 'spir-3', DEFAULT_NAMING_NONE),
      builderRow('builder-spir-4', 'spir-4'),
      builderRow('builder-spir-5', 'spir-5', '{ not json'),
    ],
    utils: [],
    annotations: [],
  });
  mockIsRunning.mockResolvedValue(true);
  mockGetWorkspaceStatus.mockResolvedValue({
    name: 'ws', active: true,
    terminals: ['main', 'review', 'wrapper', 'older', 'old'].map(architectTerminal),
  });
});

afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe('afx status: the Profile column (Spec 2178 R7)', () => {
  it('shows each builder\'s profile and harness, unrecorded, or unreadable with its reason under it', async () => {
    await status({});
    const header = rows().find((r) => r[0] === 'ID')!;
    const profileColumn = header.indexOf('Profile');
    expect(profileColumn).toBe(3);
    const byId = Object.fromEntries(rows().filter((r) => r[0].startsWith('builder-')).map((r) => [r[0], r[profileColumn]]));
    expect(byId).toEqual({
      'builder-spir-1': 'codex-high · codex',
      'builder-spir-2': 'default · claude',
      'builder-spir-3': 'default · (none named)',
      'builder-spir-4': 'unrecorded',
      'builder-spir-5': 'unreadable',
    });
    expect(infoLines()).toContain(`  ↳ launch record unreadable: ${brokenRecord}: not JSON`);
  });

  it('shows each architect\'s profile and harness on its line', async () => {
    await status({});
    const lines = infoLines();
    const line = (name: string) => lines.find((l) => l.startsWith(`  ${name} (`));
    expect(line('main')).toBe('  main (pid=4242 terminal=term-main)  default · claude');
    expect(line('review')).toBe('  review (pid=4242 terminal=term-review)  one-off · agy');
    expect(line('wrapper')).toBe('  wrapper (pid=4242 terminal=term-wrapper)  default · (none named)');
    expect(line('older')).toBe('  older (pid=4242 terminal=term-older)  unrecorded');
    const old = lines.indexOf(line('old')!);
    expect(lines[old]).toBe('  old (pid=4242 terminal=term-old)  unreadable');
    expect(lines[old + 1]).toBe(`    ↳ launch record unreadable: ${ROW_UNREADABLE}`);
  });

  it('shows the architects\' profiles, not their commands, with Tower down', async () => {
    mockIsRunning.mockResolvedValue(false);
    await status({});
    const lines = infoLines();
    expect(lines).toContain('  main: default · claude started=2026-12-10T10:00:00.000Z');
    expect(lines).toContain('  older: unrecorded started=2026-12-10T10:00:00.000Z');
    expect(lines).toContain(`    ↳ launch record unreadable: ${ROW_UNREADABLE}`);
    expect(lines.some((l) => l.includes('cmd='))).toBe(false);
    const byId = Object.fromEntries(rows().filter((r) => r[0].startsWith('builder-')).map((r) => [r[0], r[3]]));
    expect(byId['builder-spir-1']).toBe('codex-high · codex');
  });

  it('prints no command argument, Tower up or down (R9)', async () => {
    await status({});
    mockIsRunning.mockResolvedValue(false);
    await status({});
    const printed = [...infoLines(), ...rows().flat()].join('\n');
    for (const word of ARGUMENT_WORDS) expect(printed).not.toContain(word);
  });
});

describe('afx status --json: profile and harness (Spec 2178 R7)', () => {
  it('carries profile, harness and launchUnreadable on every architect and builder', async () => {
    const payload = await runJson();
    expect(payload.architects.map((a: any) => [a.name, a.profile, a.harness, a.launchUnreadable])).toEqual([
      ['main', 'default', 'claude', null],
      ['review', 'one-off', 'agy', null],
      ['wrapper', 'default', null, null],
      ['older', null, null, null],
      ['old', null, null, ROW_UNREADABLE],
    ]);
    expect(payload.builders.map((b: any) => [b.id, b.profile, b.harness, b.launchUnreadable])).toEqual([
      ['builder-spir-1', 'codex-high', 'codex', null],
      ['builder-spir-2', 'default', 'claude', null],
      ['builder-spir-3', 'default', null, null],
      ['builder-spir-4', null, null, null],
      ['builder-spir-5', null, null, `${brokenRecord}: not JSON`],
    ]);
  });

  it('carries no command argument (R9)', async () => {
    const payload = await runJson();
    const text = JSON.stringify({ architects: payload.architects, builders: payload.builders.map((b: any) => ({ ...b, worktree: null })) });
    for (const word of ARGUMENT_WORDS) expect(text).not.toContain(word);
  });
});
