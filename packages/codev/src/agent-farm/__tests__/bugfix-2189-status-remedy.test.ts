/**
 * Issue #2189 — `afx status` names the remedy for escalated held mail from each hold's reason.
 *
 * It used to print one remedy for every escalation that was not at a screen: "a stuck composer
 * may be starving delivery … clear a stuck composer: afx interrupt <id>". That was wrong for a
 * hold with no running session (`no-live-pty`). A stopped builder has nothing to interrupt and
 * waits to be resumed, a builder whose listed session is not running needs resuming too, and a
 * shell has no resume command at all.
 *
 * Drives the real `status()` with a mocked Tower client whose overview carries `heldReasons`, as
 * Tower serves it (reason, escalation, and the registry's facts for a no-live-pty hold). One case
 * per reason. No no-session case names `afx interrupt`, and each is worded from the same sdk words
 * the owner notice uses.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { HeldAgentReason } from '@cluesmith/codev-types';
import { NO_INPUT_BOX_WORDS, OLD_SESSION_PROCESS_WORDS } from '@cluesmith/codev-sdk/hold-verdict';

const mockLoadState = vi.fn();
const mockGetOverview = vi.fn();
const mockLoggerInfo = vi.fn();
const mockLoggerKv = vi.fn();

vi.mock('../utils/config.js', () => ({
  getConfig: vi.fn(() => ({ workspaceRoot: '/fake/workspace' })),
}));

vi.mock('../state.js', () => ({
  loadState: (...args: any[]) => mockLoadState(...args),
}));

vi.mock('../lib/tower-client.js', () => ({
  getTowerClient: () => ({
    isRunning: async () => true,
    probeHealth: async () => ({ state: 'running' }),
    getHealth: async () => ({ uptime: 100, activeWorkspaces: 1, memoryUsage: 1024 * 1024 }),
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    getWorkspaceStatus: async () => ({
      path: '/fake/workspace',
      name: 'project',
      active: true,
      terminals: [
        { type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main', pid: 1, terminalId: 's1' },
      ],
    }),
    getOverview: (...a: any[]) => mockGetOverview(...a),
    getMachineManager: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
  }),
}));

vi.mock('../../lib/config.js', () => ({
  loadConfig: vi.fn(() => ({})),
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    info: (...args: any[]) => mockLoggerInfo(...args),
    kv: (...args: any[]) => mockLoggerKv(...args),
    blank: vi.fn(),
    row: vi.fn(),
  },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

import { status } from '../commands/status.js';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

/** Every line `afx status` printed through `logger.info`, ANSI-stripped. */
function printed(): string[] {
  return mockLoggerInfo.mock.calls.map((c) => stripAnsi(String(c[0])));
}

/** The mailbox summary's lines: everything `logger.info` printed after the `Held messages` line. */
function summary(): string[] {
  const at = mockLoggerKv.mock.calls.findIndex((c) => stripAnsi(String(c[0])) === 'Held messages');
  expect(at).toBeGreaterThanOrEqual(0);
  const after = mockLoggerKv.mock.invocationCallOrder[at];
  return mockLoggerInfo.mock.calls
    .filter((_, i) => mockLoggerInfo.mock.invocationCallOrder[i] > after)
    .map((c) => stripAnsi(String(c[0])));
}

/** An overview with one escalated agent, held for `held`, and the gate detail on its newest row. */
function overviewWith(held: HeldAgentReason | null, detail?: string) {
  const key = held?.agent.toLowerCase() ?? 'bugfix-9';
  return {
    builders: [{ roleId: 'bugfix-9', heldCount: 1 }],
    heldCount: 1,
    mailboxEscalated: true,
    heldDetails: detail === undefined ? {} : { [key]: detail },
    ...(held === null ? {} : { heldReasons: { [key]: held } }),
    pendingPRs: [],
    backlog: [],
  } as any;
}

describe('Issue #2189 — afx status takes the held-mail remedy from the hold\'s reason', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadState.mockReturnValue({
      architect: null,
      architects: [],
      builders: [
        {
          id: 'bugfix-9',
          name: 'bugfix-9',
          type: 'bugfix',
          status: 'implementing',
          phase: 'impl',
          worktree: '/fake/workspace/.builders/bugfix-9',
          branch: 'builder/bugfix-9',
          spawnedByArchitect: 'main',
        },
      ],
      utils: [],
      annotations: [],
    });
  });

  it('a stopped builder: held until it is resumed, with its resume command; no interrupt', async () => {
    mockGetOverview.mockResolvedValue(
      overviewWith({ agent: 'bugfix-9', reason: 'no-live-pty', escalated: true, session: { kind: 'builder', listed: false, resume: 'afx spawn 9 --resume' } }),
    );
    await status();

    expect(summary()).toEqual([
      "  bugfix-9: held until it is resumed: it has no running session. To deliver them: 'afx spawn 9 --resume'.",
    ]);
    expect(printed().join('\n')).not.toContain('interrupt');
    expect(printed().join('\n')).not.toContain('stuck composer');
  });

  it('a builder whose listed session is not running: stuck, with the same remedy; no interrupt', async () => {
    mockGetOverview.mockResolvedValue(
      overviewWith({ agent: 'bugfix-9', reason: 'no-live-pty', escalated: true, session: { kind: 'builder', listed: true, resume: 'afx spawn 9 --resume' } }),
    );
    await status();

    expect(summary()).toEqual([
      '  bugfix-9: stuck: Tower lists a session for it, but that session is not running: it ended without being stopped, ' +
        "and there is no session to interrupt. Remedy: 'afx spawn 9 --resume' starts it again and the held messages deliver.",
    ]);
    expect(printed().join('\n')).not.toContain('afx interrupt');
  });

  it('a recipient that is not a builder: nothing delivers until it runs again, afx inbox; no resume, no interrupt', async () => {
    mockGetOverview.mockResolvedValue(
      overviewWith({ agent: 'shell-3', reason: 'no-live-pty', escalated: true, session: { kind: 'shell', listed: true, resume: null } }),
    );
    await status();

    expect(summary()).toEqual([
      "  shell-3: held: it has no running session, so nothing delivers them until it runs again. 'afx inbox' lists them, to read or dismiss.",
    ]);
    expect(printed().join('\n')).not.toContain('interrupt');
    expect(printed().join('\n')).not.toContain('afx spawn');
  });

  it('a stuck input box keeps today\'s line', async () => {
    mockGetOverview.mockResolvedValue(overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true }, 'no-region-end'));
    await status();

    expect(summary()).toEqual([
      '  Messages have been held past their escalation age — a stuck composer may be starving delivery.',
      "  Look at that agent's terminal first. Only if it shows its normal input box, clear it: afx interrupt <id>   ·   Inspect: afx inbox",
    ]);
  });

  it('no input box found for a while: says so and what to do; no interrupt (#2214)', async () => {
    mockGetOverview.mockResolvedValue(
      overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true, noInputBox: true }, 'no-composer-marker'),
    );
    await status();

    expect(summary()).toEqual([`  bugfix-9: ${NO_INPUT_BOX_WORDS}. 'afx inbox' lists them.`]);
    expect(printed().join('\n')).not.toContain('interrupt');
  });

  it('no input box found for a while, on a session process older than #2234: its own words (#1897)', async () => {
    mockGetOverview.mockResolvedValue(
      overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true, noInputBox: true, predatesOutputFix: true }, 'no-composer-marker'),
    );
    await status();

    expect(summary()).toEqual([`  bugfix-9: ${OLD_SESSION_PROCESS_WORDS}. 'afx inbox' lists them.`]);
    expect(printed().join('\n')).not.toContain('interrupt');
  });

  it('a dialog only a person answers keeps what #2146 gives it, with no interrupt', async () => {
    mockGetOverview.mockResolvedValue(overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true }, 'dialog:account'));
    await status();

    expect(summary()).toEqual([
      '  Messages have been held past their escalation age; some wait at a screen only a person answers (the ↳ lines above).',
      "  A person answers it in that agent's terminal; send it no keys.   ·   Inspect: afx inbox",
    ]);
  });

  it('a stopped builder beside a stuck composer: each gets its own remedy', async () => {
    const overview = overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true });
    overview.heldCount = 2;
    overview.heldReasons['bugfix-8'] = {
      agent: 'bugfix-8',
      reason: 'no-live-pty',
      escalated: true,
      session: { kind: 'builder', listed: false, resume: 'afx spawn 8 --resume' },
    };
    mockGetOverview.mockResolvedValue(overview);
    await status();

    expect(summary()).toEqual([
      "  bugfix-8: held until it is resumed: it has no running session. To deliver them: 'afx spawn 8 --resume'.",
      '  Messages have been held past their escalation age — a stuck composer may be starving delivery.',
      "  Look at that agent's terminal first. Only if it shows its normal input box, clear it: afx interrupt <id>   ·   Inspect: afx inbox",
    ]);
  });

  const COMPOSER = [
    '  Messages have been held past their escalation age — a stuck composer may be starving delivery.',
    "  Look at that agent's terminal first. Only if it shows its normal input box, clear it: afx interrupt <id>   ·   Inspect: afx inbox",
  ];
  const AT_SCREEN = [
    '  Messages have been held past their escalation age; some wait at a screen only a person answers (the ↳ lines above).',
    "  A person answers it in that agent's terminal; send it no keys.   ·   Inspect: afx inbox",
  ];

  it('a stuck composer beside an escalated dialog: each gets its own remedy, the interrupt for the composer only (CMAP)', async () => {
    const overview = overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true }, 'no-region-end');
    overview.heldCount = 2;
    overview.heldReasons['bugfix-8'] = { agent: 'bugfix-8', reason: 'busy', escalated: true };
    overview.heldDetails['bugfix-8'] = 'dialog:account';
    mockGetOverview.mockResolvedValue(overview);
    await status();

    expect(summary()).toEqual([...AT_SCREEN, ...COMPOSER]);
  });

  it('a stuck composer beside a dialog not yet escalated: the composer keeps its line (CMAP)', async () => {
    const overview = overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true }, 'no-region-end');
    overview.heldCount = 2;
    overview.heldReasons['bugfix-8'] = { agent: 'bugfix-8', reason: 'busy', escalated: false };
    overview.heldDetails['bugfix-8'] = 'dialog:account';
    mockGetOverview.mockResolvedValue(overview);
    await status();

    expect(summary()).toEqual(COMPOSER);
  });

  it('a no-live-pty hold served without its session facts fails loudly, never offering the interrupt (CMAP)', async () => {
    mockGetOverview.mockResolvedValue(overviewWith({ agent: 'bugfix-9', reason: 'no-live-pty', escalated: true }));
    await expect(status()).rejects.toThrow('Tower served a no-live-pty hold for bugfix-9 without its session facts');
  });

  it('a builder held no-profile: the notice\'s words and their two fixes, afx inbox; no interrupt (architect ruling)', async () => {
    mockGetOverview.mockResolvedValue(overviewWith({ agent: 'bugfix-9', reason: 'no-profile', escalated: true, agentKind: 'builder' }));
    await status();

    expect(summary()).toEqual([
      '  bugfix-9: Tower has no screen profile for the app in that terminal, so its screen is never read and the held ' +
        'messages will never deliver on their own: either it is started through a wrapper script, and naming the ' +
        'harness it starts in shell.builderHarness (.codev/config.json) delivers the held messages on the next pass ' +
        "with no restart, or it runs a harness Tower has no screen profile for (only claude, codex and agy), which no setting changes. 'afx inbox' lists them.",
    ]);
  });

  it('a recipient of no configured kind held no-profile: why it never delivers, afx inbox; no setting, no interrupt', async () => {
    mockGetOverview.mockResolvedValue(overviewWith({ agent: 'shell-3', reason: 'no-profile', escalated: true, agentKind: null }));
    await status();

    expect(summary()).toEqual([
      "  shell-3: Tower has no screen profile for the app in that terminal, so its screen is never read and the held messages will never deliver on their own. 'afx inbox' lists them.",
    ]);
  });

  it('a no-profile builder beside a stuck composer: each gets its own remedy', async () => {
    const overview = overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true }, 'no-region-end');
    overview.heldCount = 2;
    overview.heldReasons['main'] = { agent: 'main', reason: 'no-profile', escalated: true, agentKind: 'architect' };
    mockGetOverview.mockResolvedValue(overview);
    await status();

    const lines = summary();
    expect(lines[0]).toContain('  main: Tower has no screen profile for the app in that terminal');
    expect(lines[0]).toContain('shell.architectHarness');
    expect(lines.slice(1)).toEqual(COMPOSER);
  });

  it('a no-profile hold served without its agent kind fails loudly, never offering the interrupt', async () => {
    mockGetOverview.mockResolvedValue(overviewWith({ agent: 'bugfix-9', reason: 'no-profile', escalated: true }));
    await expect(status()).rejects.toThrow('Tower served a no-profile hold for bugfix-9 without its agent kind');
  });

  it('a no-session hold not yet escalated gets no line', async () => {
    const overview = overviewWith({ agent: 'bugfix-9', reason: 'busy', escalated: true }, 'dialog:account');
    overview.heldReasons['bugfix-8'] = {
      agent: 'bugfix-8',
      reason: 'no-live-pty',
      escalated: false,
      session: { kind: 'builder', listed: false, resume: 'afx spawn 8 --resume' },
    };
    mockGetOverview.mockResolvedValue(overview);
    await status();

    expect(summary().join('\n')).not.toContain('bugfix-8');
  });

  it('a Tower older than #2189 serves no reasons: an escalation is read as before', async () => {
    mockGetOverview.mockResolvedValue(overviewWith(null));
    await status();

    expect(summary()).toEqual([
      '  Messages have been held past their escalation age — a stuck composer may be starving delivery.',
      "  Look at that agent's terminal first. Only if it shows its normal input box, clear it: afx interrupt <id>   ·   Inspect: afx inbox",
    ]);
  });
});
