/**
 * Spec 2245, phase 2: Tower's machine-scope conversation wiring (`conversation/tower.ts`).
 *
 * - An Esc or Ctrl+C to the live Machine Manager's terminal arms the machine interrupt watch, on the
 *   machine-scope store, and never the workspaces' watch; any other terminal arms the workspaces' watch.
 *   Each watch finds only its own scope's agent.
 * - The Machine Manager's live cards start with Tower's on the machine-scope store, and stop with them.
 *
 * The watch is a recording double, so this shows where an interrupt goes, not what the watch then
 * does (Spec 2141's own suite covers that).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { MACHINE_SCOPE_KEY, machineManagerAgentState } from '../../agent-state/machine-scope.js';
import { AGENT_STATE_CHANGED, agentStateStore } from '../../agent-state/store.js';
import { setMachineManagerPresence } from '../../machine-manager-presence.js';
import { normalizeWorkspacePath } from '../../../utils/workspace-path.js';
import type { InterruptTarget, InterruptWatchDeps } from '../../agent-state/interrupt-watch.js';

const { watches, sessionsById, workspaceTerminals } = vi.hoisted(() => ({
  watches: [] as Array<{ deps: InterruptWatchDeps; armed: Array<{ terminalId: string; at?: number }>; stopped: boolean }>,
  sessionsById: new Map<string, unknown>(),
  workspaceTerminals: new Map<string, unknown>(),
}));

vi.mock('../../agent-state/interrupt-watch.js', () => ({
  InterruptWatch: class {
    private readonly record: (typeof watches)[number];
    constructor(deps: InterruptWatchDeps) {
      this.record = { deps, armed: [], stopped: false };
      watches.push(this.record);
    }
    arm(terminalId: string, at?: number): void {
      this.record.armed.push({ terminalId, at });
    }
    stop(): void {
      this.record.stopped = true;
    }
  },
}));

vi.mock('../../tower-terminals.js', () => ({
  getTerminalManager: () => ({ getSession: (id: string) => sessionsById.get(id) }),
  getWorkspaceTerminals: () => workspaceTerminals,
  logTerminal: vi.fn(),
}));

const { askReported, codexReporterCase, interruptWritten, startConversationLive, stopConversationView } = await import('../tower.js');
const fs = await import('node:fs');
const os = await import('node:os');
const nodePath = await import('node:path');
const { lifecycleReporterDir } = await import('../../../utils/lifecycle-reporter.js');
const { CODEX_REPORTER_SCRIPT_NAME, CODEX_TRUST_MARK_NAME, codexDeclarationsHash, codexHookDeclarations } = await import('../../../utils/codex-lifecycle-reporter.js');

const WS = '/test/workspace';

function watchOn(store: unknown): (typeof watches)[number] | undefined {
  return watches.find(watch => watch.deps.store === store);
}

beforeEach(() => {
  watches.length = 0;
  sessionsById.clear();
  workspaceTerminals.clear();
  workspaceTerminals.set(WS, { architects: new Map([['main', 'term-arch']]), builders: new Map(), shells: new Map(), fileTabs: new Map() });
  sessionsById.set('term-arch', { id: 'term-arch', command: 'claude', launchArgs: [], cwd: WS });
  sessionsById.set('term-mm', { id: 'term-mm', command: 'claude', launchArgs: [], cwd: '/home/owner/machine-manager' });
  setMachineManagerPresence({
    terminalId: () => 'term-mm',
    state: () => ({ state: 'running', reason: null, harness: 'claude', terminalId: 'term-mm' }) as unknown as MachineManagerState,
  });
});

afterEach(() => {
  setMachineManagerPresence(null);
  stopConversationView();
});

describe('interrupt routing (Spec 2245)', () => {
  it('an interrupt to the live Machine Manager arms the machine watch, on the machine-scope store, and not the workspaces\'', () => {
    interruptWritten('term-mm', 1234);
    const machine = watchOn(machineManagerAgentState().store);
    expect(machine?.armed).toEqual([{ terminalId: 'term-mm', at: 1234 }]);
    expect(watchOn(agentStateStore)).toBeUndefined();
  });

  it('an interrupt to a workspace agent arms the workspaces\' watch, and not the machine\'s', () => {
    interruptWritten('term-arch');
    expect(watchOn(agentStateStore)?.armed).toEqual([{ terminalId: 'term-arch', at: undefined }]);
    expect(watchOn(machineManagerAgentState().store)).toBeUndefined();
  });

  it('with no Machine Manager live, its old terminal arms the workspaces\' watch, which finds no agent there', () => {
    setMachineManagerPresence(null);
    interruptWritten('term-mm');
    const workspace = watchOn(agentStateStore)!;
    expect(workspace.armed).toEqual([{ terminalId: 'term-mm', at: undefined }]);
    expect(workspace.deps.targetOf('term-mm')).toBeNull();
    expect(watchOn(machineManagerAgentState().store)).toBeUndefined();
  });

  it('each watch finds only its own scope\'s agent, under its own store key', () => {
    interruptWritten('term-mm');
    interruptWritten('term-arch');
    const machine = watchOn(machineManagerAgentState().store)!;
    const workspace = watchOn(agentStateStore)!;

    const target: InterruptTarget | null = machine.deps.targetOf('term-mm');
    expect(target).toMatchObject({ workspacePath: MACHINE_SCOPE_KEY, agentId: MACHINE_SCOPE_KEY });
    expect(target?.session).toBe(sessionsById.get('term-mm'));
    expect(machine.deps.targetOf('term-arch')).toBeNull();

    // The directory keys a workspace by its normalised path (a drive letter and backslashes on Windows).
    expect(workspace.deps.targetOf('term-arch')).toMatchObject({ workspacePath: normalizeWorkspacePath(WS), agentId: 'main' });
    expect(workspace.deps.targetOf('term-mm')).toBeNull();
  });

  it('the machine watch acts on the Machine Manager only on Claude Code', () => {
    sessionsById.set('term-mm', { id: 'term-mm', command: 'codex', launchArgs: [], cwd: '/home/owner/machine-manager' });
    interruptWritten('term-mm');
    expect(watchOn(machineManagerAgentState().store)!.deps.targetOf('term-mm')).toBeNull();
  });

  it('Tower\'s shutdown stops both watches', () => {
    interruptWritten('term-mm');
    interruptWritten('term-arch');
    stopConversationView();
    expect(watches.map(watch => watch.stopped)).toEqual([true, true]);
  });
});

describe('a Codex agent (Spec 2410, R4.7)', () => {
  const SESSION = '019b2410-0000-7000-8000-0000000000d1';
  let at = Date.now();

  beforeEach(() => {
    // A second architect, on Codex, beside the Claude Code one (the directory remembers each terminal's harness).
    workspaceTerminals.set(WS, { architects: new Map([['main', 'term-arch'], ['cx', 'term-cx']]), builders: new Map(), shells: new Map(), fileTabs: new Map() });
    sessionsById.set('term-cx', { id: 'term-cx', command: 'codex', launchArgs: [], cwd: WS });
  });

  /** Architect `name` reports a permission ask, as Claude Code's or Codex's reporter would. */
  function asks(name: string): void {
    at += 1;
    agentStateStore.apply(normalizeWorkspacePath(WS), name, {
      agent: { kind: 'architect', workspacePath: WS, name },
      sessionId: SESSION,
      event: 'needs-input',
      needsInput: { kind: 'permission', tool: 'shell' },
      at,
    });
  }

  it('its reported ask never counts for afx interrupt; Claude Code\'s does', () => {
    asks('main');
    asks('cx');
    expect(askReported('term-arch')).toBe(true);
    expect(askReported('term-cx')).toBe(false);
  });

  it('the interrupt watch finds no Codex agent to act on; it finds the Claude Code one', () => {
    interruptWritten('term-cx');
    const watch = watchOn(agentStateStore)!;
    expect(watch.deps.targetOf('term-cx')).toBeNull();
    expect(watch.deps.targetOf('term-arch')).toMatchObject({ agentId: 'main' });
  });
});

describe('a Codex agent\'s start-up case (Spec 2410, R7.6)', () => {
  let home: string;
  const markFile = () => nodePath.join(lifecycleReporterDir(), CODEX_TRUST_MARK_NAME);
  const agent = (kind: 'architect' | 'builder', harness: string | null, terminalId: string, cwd = WS) => ({
    kind, id: kind === 'architect' ? 'main' : 'spir-1', terminalId, stateKey: { workspacePath: WS, agentId: 'main' }, harness, cwd,
    launchSessionId: () => null,
  });
  const noFile = (): string => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };

  beforeEach(() => {
    home = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'reporter-case-'));
    sessionsById.set('term-cx', { id: 'term-cx', command: 'codex', launchArgs: [], cwd: WS });
  });
  afterEach(() => {
    fs.rmSync(markFile(), { force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('none for an agent on any other harness', () => {
    expect(codexReporterCase(agent('architect', 'claude', 'term-arch'), noFile, { CODEX_HOME: home })).toBeUndefined();
    expect(codexReporterCase(agent('architect', null, 'term-arch'), noFile, { CODEX_HOME: home })).toBeUndefined();
  });

  it('launched: an architect whose arguments hold the declarations, a builder whose launch script exports their hash', () => {
    sessionsById.set('term-cx', { id: 'term-cx', command: 'codex', launchArgs: ['-c', 'hooks.SessionStart=[{ hooks = [] }]', '--no-daemon'], cwd: WS });
    expect(codexReporterCase(agent('architect', 'codex', 'term-cx'), noFile, { CODEX_HOME: home })).toBe('launched');
    const read = (file: string): string => {
      if (file !== nodePath.join('/w/spir-1', '.builder-start.sh')) throw new Error(`read ${file}`);
      return "#!/bin/bash\nexport CODEV_CODEX_DECLARATIONS='abc'\ncodex '-c' 'hooks.Stop=[]'\n";
    };
    expect(codexReporterCase(agent('builder', 'codex', 'term-b', '/w/spir-1'), read, { CODEX_HOME: home })).toBe('launched');
  });

  it('launched without it: set up since when the mark for these declarations and this Codex home is there, else not set up', () => {
    const architect = agent('architect', 'codex', 'term-cx');
    const builder = agent('builder', 'codex', 'term-b', '/w/spir-1');
    expect(codexReporterCase(architect, noFile, { CODEX_HOME: home })).toBe('not-set-up');
    expect(codexReporterCase(builder, () => 'codex --model m\n', { CODEX_HOME: home })).toBe('not-set-up');
    const hash = codexDeclarationsHash(codexHookDeclarations(nodePath.join(lifecycleReporterDir(), CODEX_REPORTER_SCRIPT_NAME)));
    fs.mkdirSync(lifecycleReporterDir(), { recursive: true });
    fs.writeFileSync(markFile(), JSON.stringify({ homes: { [home]: { declarations: hash, at: 1 } } }));
    expect(codexReporterCase(architect, noFile, { CODEX_HOME: home })).toBe('set-up-since');
    expect(codexReporterCase(builder, noFile, { CODEX_HOME: home })).toBe('set-up-since');
    // Another Codex home's trust, or older declarations', is not this agent's.
    expect(codexReporterCase(architect, noFile, { CODEX_HOME: nodePath.join(home, 'other') })).toBe('not-set-up');
    fs.writeFileSync(markFile(), JSON.stringify({ homes: { [home]: { declarations: 'f'.repeat(32), at: 1 } } }));
    expect(codexReporterCase(architect, noFile, { CODEX_HOME: home })).toBe('not-set-up');
  });
});

describe('the Machine Manager\'s live cards (Spec 2245)', () => {
  it('start with Tower\'s on the machine-scope store, and stop with them', () => {
    const machineStore = machineManagerAgentState().store;
    const before = { machine: machineStore.listenerCount(AGENT_STATE_CHANGED), workspace: agentStateStore.listenerCount(AGENT_STATE_CHANGED) };
    startConversationLive(() => undefined);
    expect(machineStore.listenerCount(AGENT_STATE_CHANGED)).toBe(before.machine + 1);
    expect(agentStateStore.listenerCount(AGENT_STATE_CHANGED)).toBe(before.workspace + 1);
    // Started once, however often asked.
    startConversationLive(() => undefined);
    expect(machineStore.listenerCount(AGENT_STATE_CHANGED)).toBe(before.machine + 1);
    stopConversationView();
    expect(machineStore.listenerCount(AGENT_STATE_CHANGED)).toBe(before.machine);
    expect(agentStateStore.listenerCount(AGENT_STATE_CHANGED)).toBe(before.workspace);
  });
});
