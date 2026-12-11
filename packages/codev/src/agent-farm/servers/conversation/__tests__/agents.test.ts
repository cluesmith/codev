/**
 * Spec 2136, phase 3: the agent behind a dashboard terminal (R2.1, R3.1), over a stubbed terminal
 * table: which terminals are agents', the harness by the mailbox's identification (remembered for
 * `AGENT_MEMO_MS`), the store key, and the launch session (read only when asked for).
 */

import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceTerminals } from '../../tower-types.js';
import { AGENT_MEMO_MS, ConversationAgentDirectory, type AgentDirectoryDeps } from '../agents.js';

const WS = '/work/project';

interface FakeSession { command: string; launchArgs: string[]; cwd: string }

let now: number;
let files: Map<string, string | Error>;
let harness: Map<string, string | null>;
let deps: AgentDirectoryDeps<FakeSession>;
let entry: WorkspaceTerminals;

beforeEach(() => {
  now = 1_000;
  files = new Map();
  harness = new Map([['t-main', 'claude'], ['t-builder', 'claude'], ['t-shell', null]]);
  entry = {
    architects: new Map([['main', 't-main']]),
    builders: new Map([['SPIR-9', 't-builder']]),
    shells: new Map([['shell-1', 't-shell']]),
    fileTabs: new Map(),
  };
  const sessions: Record<string, FakeSession> = {
    't-main': { command: 'claude', launchArgs: [], cwd: WS },
    't-builder': { command: '', launchArgs: [], cwd: `${WS}/.builders/spir-9` },
    't-shell': { command: 'bash', launchArgs: [], cwd: WS },
  };
  deps = {
    entryOf: workspacePath => (workspacePath === WS ? entry : undefined),
    workspaces: () => [WS],
    sessionOf: terminalId => sessions[terminalId],
    harnessOf: vi.fn((session: FakeSession) => harness.get(Object.keys(sessions).find(id => sessions[id] === session)!) ?? null),
    architectSessionId: vi.fn(() => 'arch-session-1'),
    readFile: vi.fn((path: string) => {
      const held = files.get(path);
      if (held === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (held instanceof Error) throw held;
      return held;
    }),
    normalizeWorkspace: path => `${path}/`,
    now: () => now,
  };
});

function agentOf(directory: ConversationAgentDirectory<FakeSession>, terminalId: string) {
  const lookup = directory.lookup(WS, terminalId);
  if (!lookup.found || lookup.agent === null) throw new Error(`no agent for ${terminalId}`);
  return lookup.agent;
}

describe('ConversationAgentDirectory', () => {
  it('names an architect and a builder, keyed as the agent-state store keys them', () => {
    const directory = new ConversationAgentDirectory(deps);
    expect(agentOf(directory, 't-main')).toMatchObject({
      kind: 'architect', id: 'main', terminalId: 't-main', harness: 'claude', cwd: WS,
      stateKey: { workspacePath: `${WS}/`, agentId: 'main' },
    });
    expect(agentOf(directory, 't-builder')).toMatchObject({
      kind: 'builder', id: 'SPIR-9', harness: 'claude', stateKey: { workspacePath: `${WS}/`, agentId: 'spir-9' },
    });
  });

  it('finds an agent by the agent-state store\'s key (the live card, Spec 2136 R6.3)', () => {
    const directory = new ConversationAgentDirectory(deps);
    expect(directory.findByStateKey(`${WS}/`, 'main')).toMatchObject({ kind: 'architect', id: 'main', terminalId: 't-main' });
    expect(directory.findByStateKey(`${WS}/`, 'spir-9')).toMatchObject({ kind: 'builder', id: 'SPIR-9', terminalId: 't-builder' });
    expect(directory.findByStateKey(`${WS}/`, 'shell-1')).toBeNull();
    expect(directory.findByStateKey(`${WS}/`, 'nobody')).toBeNull();
    expect(directory.findByStateKey('/work/other/', 'main')).toBeNull();
  });

  it('finds a shell as no agent\'s, and nothing for another workspace or an unknown terminal', () => {
    const directory = new ConversationAgentDirectory(deps);
    expect(directory.lookup(WS, 't-shell')).toEqual({ found: true, agent: null });
    expect(directory.lookup('/work/other', 't-main')).toEqual({ found: false });
    expect(directory.lookup(WS, 't-unknown')).toEqual({ found: false });
  });

  it('finds the agent behind a terminal by its id alone, in whichever workspace holds it (Spec 2141, detail 6)', () => {
    const other: WorkspaceTerminals = {
      architects: new Map(),
      builders: new Map([['AIR-3', 't-codex']]),
      shells: new Map(),
      fileTabs: new Map(),
    };
    const sessions = { 't-codex': { command: 'codex', launchArgs: [], cwd: '/work/other/.builders/air-3' } };
    const base = { ...deps };
    harness.set('t-codex', 'codex');
    const directory = new ConversationAgentDirectory<FakeSession>({
      ...base,
      entryOf: workspacePath => (workspacePath === '/work/other' ? other : base.entryOf(workspacePath)),
      workspaces: () => [WS, '/work/other'],
      sessionOf: terminalId => (terminalId === 't-codex' ? sessions['t-codex'] : base.sessionOf(terminalId)),
      harnessOf: session => (session === sessions['t-codex'] ? 'codex' : base.harnessOf(session, { kind: 'architect', scope: WS, name: '' })),
    });
    expect(directory.agentOfTerminal('t-main')).toMatchObject({ kind: 'architect', id: 'main', harness: 'claude' });
    expect(directory.agentOfTerminal('t-builder')).toMatchObject({ kind: 'builder', id: 'SPIR-9', harness: 'claude' });
    expect(directory.agentOfTerminal('t-codex')).toMatchObject({ kind: 'builder', id: 'AIR-3', harness: 'codex' });
    expect(directory.agentOfTerminal('t-shell')).toBeNull();
    expect(directory.agentOfTerminal('t-unknown')).toBeNull();
    entry.architects.set('gone', 't-gone');
    expect(directory.agentOfTerminal('t-gone')).toBeNull();
  });

  it('finds nothing for a registered terminal whose session is gone', () => {
    entry.architects.set('gone', 't-gone');
    entry.shells.set('gone-shell', 't-gone-shell');
    const directory = new ConversationAgentDirectory(deps);
    expect(directory.lookup(WS, 't-gone')).toEqual({ found: false });
    expect(directory.lookup(WS, 't-gone-shell')).toEqual({ found: false });
  });

  it('asks whose harness it is by the agent\'s name, which its launch record is kept under (Spec 2178)', () => {
    const directory = new ConversationAgentDirectory(deps);
    agentOf(directory, 't-main');
    agentOf(directory, 't-builder');
    expect(vi.mocked(deps.harnessOf).mock.calls.map(([, agent]) => agent)).toEqual([
      { kind: 'architect', scope: WS, name: 'main' },
      { kind: 'builder', scope: WS, name: 'SPIR-9' },
    ]);
  });

  it('remembers the harness for AGENT_MEMO_MS, then asks again', () => {
    const directory = new ConversationAgentDirectory(deps);
    agentOf(directory, 't-main');
    agentOf(directory, 't-main');
    expect(deps.harnessOf).toHaveBeenCalledTimes(1);
    harness.set('t-main', 'codex');
    now += AGENT_MEMO_MS - 1;
    expect(agentOf(directory, 't-main').harness).toBe('claude');
    now += 2;
    expect(agentOf(directory, 't-main').harness).toBe('codex');
    expect(deps.harnessOf).toHaveBeenCalledTimes(2);
  });

  it('drops what it remembered of a terminal that has gone, once that has expired', () => {
    const directory = new ConversationAgentDirectory(deps);
    agentOf(directory, 't-main');
    agentOf(directory, 't-builder');
    expect(directory.rememberedCount()).toBe(2);
    // The builder's terminal goes; another builder's arrives.
    const sessionOf = deps.sessionOf;
    deps.sessionOf = terminalId => (terminalId === 't-builder-2' ? { command: '', launchArgs: [], cwd: `${WS}/.builders/spir-10` } : sessionOf(terminalId));
    entry.builders = new Map([['SPIR-10', 't-builder-2']]);
    now += AGENT_MEMO_MS;
    agentOf(directory, 't-main');
    agentOf(directory, 't-builder-2');
    expect(directory.rememberedCount()).toBe(2);
  });

  it('reads the launch session only when asked, from the architect\'s row', () => {
    const directory = new ConversationAgentDirectory(deps);
    const agent = agentOf(directory, 't-main');
    expect(deps.architectSessionId).not.toHaveBeenCalled();
    expect(agent.launchSessionId()).toBe('arch-session-1');
    expect(agentOf(directory, 't-main').launchSessionId()).toBe('arch-session-1');
    expect(deps.architectSessionId).toHaveBeenCalledTimes(1);
    expect(deps.architectSessionId).toHaveBeenCalledWith(WS, 'main');
  });

  it('reads a builder\'s launch session from .builder-session-id by the launch loop\'s rule', () => {
    const file = join(`${WS}/.builders/spir-9`, '.builder-session-id');
    const directory = new ConversationAgentDirectory(deps);
    expect(agentOf(directory, 't-builder').launchSessionId()).toBeNull();

    files.set(file, '  0a1b2c3d-2136-4e5f-a6b7-c8d9e0f1a2b3\n');
    now += AGENT_MEMO_MS + 1;
    expect(agentOf(directory, 't-builder').launchSessionId()).toBe('0a1b2c3d-2136-4e5f-a6b7-c8d9e0f1a2b3');

    files.set(file, '../../escape');
    now += AGENT_MEMO_MS + 1;
    expect(agentOf(directory, 't-builder').launchSessionId()).toBeNull();
  });

  it('throws when the session file exists but cannot be read: never read as no session', () => {
    files.set(join(`${WS}/.builders/spir-9`, '.builder-session-id'), Object.assign(new Error('denied'), { code: 'EACCES' }));
    const directory = new ConversationAgentDirectory(deps);
    const agent = agentOf(directory, 't-builder');
    expect(() => agent.launchSessionId()).toThrow('denied');
  });

  describe('servedHarness: what /api/state serves for each agent (R2.1, R2.4)', () => {
    it('serves the harness of an agent, null for a shell, another workspace\'s terminal or a gone session', () => {
      const directory = new ConversationAgentDirectory(deps);
      const log = vi.fn();
      expect(directory.servedHarness(WS, 't-main', log)).toBe('claude');
      expect(directory.servedHarness(WS, 't-builder', log)).toBe('claude');
      harness.set('t-main', 'codex');
      now += AGENT_MEMO_MS + 1;
      expect(directory.servedHarness(WS, 't-main', log)).toBe('codex');
      expect(directory.servedHarness(WS, 't-shell', log)).toBeNull();
      expect(directory.servedHarness('/work/other', 't-main', log)).toBeNull();
      expect(directory.servedHarness(WS, 't-unknown', log)).toBeNull();
      expect(log).not.toHaveBeenCalled();
    });

    it('an identification that throws is null with one warning per terminal, until it succeeds again', () => {
      const directory = new ConversationAgentDirectory(deps);
      const log = vi.fn();
      vi.mocked(deps.harnessOf).mockImplementation(() => {
        throw new Error('config unreadable');
      });
      expect(directory.servedHarness(WS, 't-main', log)).toBeNull();
      expect(directory.servedHarness(WS, 't-main', log)).toBeNull();
      expect(directory.servedHarness(WS, 't-builder', log)).toBeNull();
      expect(log.mock.calls).toEqual([
        ['WARN', 'conversation: the harness of terminal t-main could not be identified: config unreadable'],
        ['WARN', 'conversation: the harness of terminal t-builder could not be identified: config unreadable'],
      ]);

      // Identified again: served, and a later failure is warned about again.
      vi.mocked(deps.harnessOf).mockImplementation(() => 'claude');
      expect(directory.servedHarness(WS, 't-main', log)).toBe('claude');
      vi.mocked(deps.harnessOf).mockImplementation(() => {
        throw new Error('config unreadable again');
      });
      now += AGENT_MEMO_MS + 1;
      expect(directory.servedHarness(WS, 't-main', log)).toBeNull();
      expect(log).toHaveBeenCalledTimes(3);
      expect(log.mock.calls[2]).toEqual(['WARN', 'conversation: the harness of terminal t-main could not be identified: config unreadable again']);
    });
  });
});
