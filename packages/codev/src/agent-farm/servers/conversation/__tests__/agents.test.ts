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

  it('finds nothing for a registered terminal whose session is gone', () => {
    entry.architects.set('gone', 't-gone');
    entry.shells.set('gone-shell', 't-gone-shell');
    const directory = new ConversationAgentDirectory(deps);
    expect(directory.lookup(WS, 't-gone')).toEqual({ found: false });
    expect(directory.lookup(WS, 't-gone-shell')).toEqual({ found: false });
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
});
