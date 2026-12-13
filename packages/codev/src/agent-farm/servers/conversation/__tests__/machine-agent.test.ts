/**
 * Spec 2245, phase 2: the Machine Manager behind a terminal, for its conversation view, over a stubbed
 * presence, terminal table, profile resolver and record. Only the live Machine Manager's terminal is
 * found; a workspace agent's terminal, a shell on the machine, an exited Machine Manager's terminal
 * and a Tower with no Machine Manager find nothing. The harness and launch session are remembered for
 * `AGENT_MEMO_MS`, and the store key is the machine-scope one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_SCOPE_KEY } from '../../agent-state/machine-scope.js';
import { AGENT_MEMO_MS } from '../agents.js';
import { MACHINE_MANAGER_AGENT_ID, MachineManagerAgentLookup, type MachineAgentDeps } from '../machine-agent.js';

interface FakeSession { command: string; launchArgs: string[]; cwd: string }

const MM_CWD = '/home/owner/.codev/machine-manager';

let now: number;
let live: string | null;
let harness: string | null;
let recordSession: string | null | Error;
let sessions: Record<string, FakeSession>;
let deps: MachineAgentDeps<FakeSession> & { harnessOf: ReturnType<typeof vi.fn>; recordSessionId: ReturnType<typeof vi.fn> };

beforeEach(() => {
  now = 1_000;
  live = 't-mm';
  harness = 'claude';
  recordSession = 'mm-session-1';
  sessions = {
    't-mm': { command: 'claude', launchArgs: [], cwd: MM_CWD },
    // An exited Machine Manager's terminal, still in the table; a workspace architect's; a machine shell's.
    't-mm-old': { command: 'claude', launchArgs: [], cwd: MM_CWD },
    't-arch': { command: 'claude', launchArgs: [], cwd: '/work/project' },
    't-shell': { command: 'bash', launchArgs: [], cwd: '/home/owner' },
  };
  deps = {
    liveTerminalId: () => live,
    sessionOf: terminalId => sessions[terminalId],
    harnessOf: vi.fn(() => harness),
    recordSessionId: vi.fn(() => {
      if (recordSession instanceof Error) throw recordSession;
      return recordSession;
    }),
    now: () => now,
  };
});

describe('MachineManagerAgentLookup', () => {
  it('finds the live Machine Manager by its terminal, with the machine-scope store key', () => {
    const lookup = new MachineManagerAgentLookup(deps);
    const found = lookup.lookup('ignored', 't-mm');
    expect(found.found).toBe(true);
    if (!found.found || found.agent === null) throw new Error('not found');
    expect(found.agent).toMatchObject({
      kind: 'machine-manager',
      id: MACHINE_MANAGER_AGENT_ID,
      terminalId: 't-mm',
      stateKey: { workspacePath: MACHINE_SCOPE_KEY, agentId: MACHINE_SCOPE_KEY },
      harness: 'claude',
      cwd: MM_CWD,
    });
    // The scope argument is not read: the machine has one Machine Manager.
    const again = lookup.lookup('/work/project', 't-mm');
    expect(again.found && again.agent?.terminalId).toBe('t-mm');
  });

  it('finds nothing for a workspace agent, a shell, an exited Machine Manager or an unknown id', () => {
    const lookup = new MachineManagerAgentLookup(deps);
    for (const terminalId of ['t-arch', 't-shell', 't-mm-old', 't-none']) {
      expect(lookup.lookup(MACHINE_SCOPE_KEY, terminalId)).toEqual({ found: false });
      expect(lookup.agentOfTerminal(terminalId)).toBeNull();
    }
  });

  it('finds nothing while no Machine Manager is live, or when its session is gone', () => {
    const lookup = new MachineManagerAgentLookup(deps);
    live = null;
    expect(lookup.lookup(MACHINE_SCOPE_KEY, 't-mm')).toEqual({ found: false });
    expect(lookup.findByStateKey(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY)).toBeNull();
    live = 't-mm';
    delete sessions['t-mm'];
    expect(lookup.lookup(MACHINE_SCOPE_KEY, 't-mm')).toEqual({ found: false });
  });

  it('serves the harness the profile resolver names, remembered for AGENT_MEMO_MS', () => {
    const lookup = new MachineManagerAgentLookup(deps);
    harness = 'codex';
    expect(lookup.agentOfTerminal('t-mm')?.harness).toBe('codex');
    harness = 'claude';
    now += AGENT_MEMO_MS - 1;
    expect(lookup.agentOfTerminal('t-mm')?.harness).toBe('codex');
    expect(deps.harnessOf).toHaveBeenCalledTimes(1);
    now += 1;
    expect(lookup.agentOfTerminal('t-mm')?.harness).toBe('claude');
    expect(deps.harnessOf).toHaveBeenCalledTimes(2);
    expect(deps.harnessOf).toHaveBeenLastCalledWith(sessions['t-mm']);
  });

  it('asks again for a new live terminal before the memo expires', () => {
    const lookup = new MachineManagerAgentLookup(deps);
    expect(lookup.agentOfTerminal('t-mm')?.harness).toBe('claude');
    live = 't-mm-old';
    harness = 'agy';
    expect(lookup.agentOfTerminal('t-mm-old')?.harness).toBe('agy');
    expect(lookup.agentOfTerminal('t-mm')).toBeNull();
  });

  it('reads the launch session from its record only when asked, and remembers it', () => {
    const lookup = new MachineManagerAgentLookup(deps);
    const agent = lookup.agentOfTerminal('t-mm')!;
    expect(deps.recordSessionId).not.toHaveBeenCalled();
    expect(agent.launchSessionId()).toBe('mm-session-1');
    recordSession = 'mm-session-2';
    expect(lookup.agentOfTerminal('t-mm')!.launchSessionId()).toBe('mm-session-1');
    expect(deps.recordSessionId).toHaveBeenCalledTimes(1);
    now += AGENT_MEMO_MS;
    expect(lookup.agentOfTerminal('t-mm')!.launchSessionId()).toBe('mm-session-2');
  });

  it('serves no launch session when its record has none, and throws when the record cannot be read', () => {
    recordSession = null;
    expect(new MachineManagerAgentLookup(deps).agentOfTerminal('t-mm')!.launchSessionId()).toBeNull();
    recordSession = new Error('database is locked');
    expect(() => new MachineManagerAgentLookup(deps).agentOfTerminal('t-mm')!.launchSessionId()).toThrow('database is locked');
  });

  it('findByStateKey answers only for the machine-scope key', () => {
    const lookup = new MachineManagerAgentLookup(deps);
    expect(lookup.findByStateKey(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY)?.terminalId).toBe('t-mm');
    expect(lookup.findByStateKey('/work/project', MACHINE_SCOPE_KEY)).toBeNull();
    expect(lookup.findByStateKey(MACHINE_SCOPE_KEY, 'main')).toBeNull();
    expect(lookup.findByStateKey('/work/project', 'main')).toBeNull();
  });
});
