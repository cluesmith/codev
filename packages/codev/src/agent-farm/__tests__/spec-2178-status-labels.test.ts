/**
 * Spec 2178 (plan phase 6, R7, R9): `afx status` shows what each agent was started on.
 *
 * - The Builders table's Profile column, and each architect's line, show `<profile> · <harness>`,
 *   `default · (none named)`, nothing for an unrecorded agent (Issue #2229), or `unreadable` with
 *   its reason on the line under it.
 * - `--json` carries `profile`, `harness` (null when unrecorded) and `launchUnreadable` on every
 *   architect and builder.
 * - With Tower down, the architects' lines show the same, and no longer the stored command.
 * - An unrecorded architect started on another program than the workspace default has a line saying
 *   it does not come back on it, and what to do (R6); one on the default's program has none.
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
const mockLoadConfig = vi.fn();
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
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    getWorkspaceStatus: (...a: any[]) => mockGetWorkspaceStatus(...a),
    getOverview: async () => ({ builders: [], heldCount: 0, mailboxEscalated: false }),
    getMachineManager: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
  }),
}));
vi.mock('../../lib/config.js', () => ({ loadConfig: (...a: any[]) => mockLoadConfig(...a) }));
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

function architectRow(name: string, launch?: LaunchRecord | { unreadable: string }, cmd = 'claude --secret-flag') {
  return { name, cmd, startedAt: '2026-12-10T10:00:00.000Z', terminalId: `term-${name}`, ...(launch ? { launch } : {}) };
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
  mockLoadConfig.mockReturnValue({});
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
  it('shows each builder\'s profile and harness, nothing when unrecorded (#2229), or unreadable with its reason under it', async () => {
    await status({});
    const header = rows().find((r) => r[0] === 'ID')!;
    const profileColumn = header.indexOf('Profile');
    expect(profileColumn).toBe(3);
    const byId = Object.fromEntries(rows().filter((r) => r[0].startsWith('builder-')).map((r) => [r[0], r[profileColumn]]));
    expect(byId).toEqual({
      'builder-spir-1': 'codex-high · codex',
      'builder-spir-2': 'default · claude',
      'builder-spir-3': 'default · (none named)',
      'builder-spir-4': '',
      'builder-spir-5': 'unreadable',
    });
    expect(infoLines()).toContain(`  ↳ launch record unreadable: ${brokenRecord}: not JSON`);
  });

  it('is as wide as the longest profile, so the columns after it stay in line', async () => {
    const widthOf = () => new Set(mockLoggerRow.mock.calls.map((c: any[]) => (c[1] as number[])[3]));
    const long = { ...CODEX, profile: 'a-profile-name-of-thirty-two-chr' };
    writeBuilderLaunchRecord(path.join(workspace, '.builders', 'spir-1'), long);
    await status({});
    expect(widthOf()).toEqual(new Set([`${long.profile} · codex`.length]));

    mockLoggerRow.mockClear();
    writeBuilderLaunchRecord(path.join(workspace, '.builders', 'spir-1'), DEFAULT_CLAUDE);
    await status({});
    expect(widthOf()).toEqual(new Set(['default · (none named)'.length]));
  });

  it('shows each architect\'s profile and harness on its line', async () => {
    await status({});
    const lines = infoLines();
    const line = (name: string) => lines.find((l) => l.startsWith(`  ${name} (`));
    expect(line('main')).toBe('  main (pid=4242 terminal=term-main)  default · claude');
    expect(line('review')).toBe('  review (pid=4242 terminal=term-review)  one-off · agy');
    expect(line('wrapper')).toBe('  wrapper (pid=4242 terminal=term-wrapper)  default · (none named)');
    expect(line('older')).toBe('  older (pid=4242 terminal=term-older)');
    const old = lines.indexOf(line('old')!);
    expect(lines[old]).toBe('  old (pid=4242 terminal=term-old)  unreadable');
    expect(lines[old + 1]).toBe(`    ↳ launch record unreadable: ${ROW_UNREADABLE}`);
  });

  it('shows the architects\' profiles, not their commands, with Tower down', async () => {
    mockIsRunning.mockResolvedValue(false);
    await status({});
    const lines = infoLines();
    expect(lines).toContain('  main: default · claude started=2026-12-10T10:00:00.000Z');
    expect(lines).toContain('  older: started=2026-12-10T10:00:00.000Z');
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

describe('afx status: an unrecorded architect the workspace default would not bring back (Spec 2178 R6)', () => {
  const OLD_AGY = '/opt/stand-ins/agy --mode plan';
  const note = (program: string, fallback: string, steps: string) =>
    `    ↳ started on ${program} before profiles: once it exits it does not come back on ${program} (the workspace default is ${fallback}). ` +
    `To keep ${program}, define a profile for it, then ${steps}; that starts a new conversation.`;
  const SIBLING_STEPS = '`afx workspace remove-architect older`, then `afx workspace add-architect --name older --profile <name>`';

  function only(...architects: ReturnType<typeof architectRow>[]) {
    mockLoadState.mockReturnValue({ architects, builders: [], utils: [], annotations: [] });
    mockGetWorkspaceStatus.mockResolvedValue({ name: 'ws', active: true, terminals: architects.map((a) => architectTerminal(a.name)) });
  }
  const underArchitect = (name: string) => {
    const lines = infoLines();
    return lines[lines.findIndex((l) => l.startsWith(`  ${name} (`) || l.startsWith(`  ${name}: `)) + 1];
  };

  it.each([['up', true], ['down', false]])('says so under a sibling on another program, with Tower %s', async (_, running) => {
    mockIsRunning.mockResolvedValue(running);
    only(architectRow('main', DEFAULT_CLAUDE), architectRow('older', undefined, OLD_AGY));
    await status({});
    expect(underArchitect('older')).toBe(note('agy', 'claude', SIBLING_STEPS));
    expect(infoLines().filter((l) => l.includes('before profiles'))).toHaveLength(1);
    expect(infoLines().join('\n')).not.toContain('--mode');
  });

  it('names main\'s own steps, and the default config sets', async () => {
    mockLoadConfig.mockReturnValue({ shell: { architect: ['codex', '--secret-flag'] } });
    only(architectRow('main', undefined, 'claude --secret-flag'));
    await status({});
    expect(underArchitect('main')).toBe(
      note('claude', 'codex', 'stop the workspace, then `afx workspace start --profile <name>`'),
    );
    expect(infoLines().join('\n')).not.toContain('--secret-flag');
  });

  it('says nothing under one on the default\'s program, whatever its path or arguments', async () => {
    only(architectRow('older', undefined, '/usr/local/bin/claude --resume x'));
    await status({});
    expect(infoLines().some((l) => l.includes('↳'))).toBe(false);
  });

  it('says nothing under a recorded one on another program, nor a second line under an unreadable one', async () => {
    only(architectRow('review', AGY_ONE_OFF, OLD_AGY), architectRow('old', { unreadable: ROW_UNREADABLE }, OLD_AGY));
    await status({});
    expect(infoLines().filter((l) => l.includes('↳'))).toEqual([`    ↳ launch record unreadable: ${ROW_UNREADABLE}`]);
  });

  it('says it could not tell when config cannot be read, rather than nothing', async () => {
    mockLoadConfig.mockImplementation(() => { throw new Error('config.json: not JSON'); });
    only(architectRow('older', undefined, OLD_AGY));
    await status({});
    expect(underArchitect('older')).toBe(
      '    ↳ could not tell whether it comes back as it is once it exits: config could not be read (config.json: not JSON)',
    );
  });
});

describe('afx status: an architect that has yet to start on its launch (Spec 2178)', () => {
  const HELD = 'held until codex is signed in, on profile codex-high';
  const WAITS = 'not started yet, on profile codex-high: run `afx workspace start`';
  const SIGN_IN = 'not signed in: run codex login on this machine';
  /** `review`, as a held start leaves its row: a record, and no terminal. */
  const review = () => ({ ...architectRow('review', CODEX), terminalId: undefined });
  const main = () => architectRow('main', DEFAULT_CLAUDE);

  function tower(extra: Record<string, unknown>) {
    mockLoadState.mockReturnValue({ architects: [main(), review()], builders: [], utils: [], annotations: [] });
    mockGetWorkspaceStatus.mockResolvedValue({ name: 'ws', active: true, terminals: [architectTerminal('main')], ...extra });
  }
  const heldForSignIn = [{ agent: 'review', harness: 'codex', since: '2026-12-10T10:00:00.000Z', words: SIGN_IN }];
  /** The lines of the "Architects not started:" section. */
  const section = () => {
    const lines = infoLines();
    const start = lines.indexOf('Architects not started:');
    return start < 0 ? [] : lines.slice(start + 1).filter((l) => l.includes('review') || l.includes('not signed in'));
  };

  it('held: says until when and on what, then how to sign in, once', async () => {
    tower({ heldForSignIn, architectsNotStarted: [{ name: 'review', words: HELD }] });
    await status({});
    expect(section()).toEqual([`  review  ${HELD}`, `    ↳ ${SIGN_IN}`]);
    expect(infoLines().filter((l) => /\breview\b/.test(l))).toHaveLength(1);
  });

  it('not held, as after a Tower restart: says the command that starts it', async () => {
    tower({ heldForSignIn: [], architectsNotStarted: [{ name: 'review', words: WAITS }] });
    await status({});
    expect(section()).toEqual([`  review  ${WAITS}`]);
  });

  it('a held start with nothing recorded keeps its own line', async () => {
    tower({ heldForSignIn, architectsNotStarted: [] });
    await status({});
    expect(section()).toEqual([`  review  ${SIGN_IN}`]);
  });

  it('with Tower down, the row says it has not started, never a start time', async () => {
    tower({});
    mockIsRunning.mockResolvedValue(false);
    await status({});
    expect(infoLines()).toContain(`  review: codex-high · codex ${WAITS}`);
    expect(infoLines()).toContain('  main: default · claude started=2026-12-10T10:00:00.000Z');
  });

  it.each([
    ['Tower says', true, { architectsNotStarted: [{ name: 'review', words: HELD }] }, HELD],
    ['Tower says none waits', true, { architectsNotStarted: [] }, null],
    ['an older Tower says nothing: the row does', true, {}, WAITS],
    ['Tower is down: the row does', false, {}, WAITS],
  ])('--json carries it as `notStarted`, null on one that has started: %s', async (_, running, extra, words) => {
    tower(extra);
    mockIsRunning.mockResolvedValue(running);
    const payload = await runJson();
    expect(payload.architects.map((a: any) => [a.name, a.notStarted])).toEqual([['main', null], ['review', words]]);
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
