/**
 * Issue #2274: where the processes holding a session stand: outside every agent Tower launched
 * (Claude Code's background daemon), an agent's own, or not placed. The architect launch copies a
 * session only the first holds; another agent's holder still means a fresh conversation (#1224).
 */
import { describe, expect, it, vi } from 'vitest';
import { placeSessionHolders, reconcileArchitectSessionHolder, type ProcessEntry } from '../servers/architect-session-holder.js';

const S = 'aaaaaaaa-2274-4000-8000-000000000001';
const none = { pids: new Set<number>() };

describe('placeSessionHolders', () => {
  it('is free when no process names the session', () => {
    expect(placeSessionHolders({ sessionId: S, entries: [{ pid: 10, ppid: 1, cmdline: 'claude --resume other' }], agents: none, windows: false })).toBe('free');
  });

  it('is outside when the holder\'s parents end at init without passing an agent', () => {
    const entries: ProcessEntry[] = [
      { pid: 10, ppid: 1, cmdline: 'claude daemon' },
      { pid: 11, ppid: 10, cmdline: `claude --resume ${S} --fork-session` },
    ];
    expect(placeSessionHolders({ sessionId: S, entries, agents: none, windows: false })).toBe('outside');
  });

  it('is agent when one holder is an agent\'s, whatever the others are', () => {
    const entries: ProcessEntry[] = [
      { pid: 10, ppid: 1, cmdline: `claude --resume ${S}` },
      { pid: 20, ppid: 1, cmdline: 'node shellper-main.js' },
      { pid: 21, ppid: 20, cmdline: `claude --session-id ${S}` },
    ];
    expect(placeSessionHolders({ sessionId: S, entries, agents: { pids: new Set([20]) }, windows: false })).toBe('agent');
  });

  it('knows an architect\'s shellper by its config without its row (a superseded one)', () => {
    const shellper = { pid: 20, ppid: 1, program: 'node', cmdline: `node /x/shellper-main.js {"cwd":"/ws","env":{"CODEV_ARCHITECT_NAME":"second"},"args":["--resume","other"]}` };
    const entries: ProcessEntry[] = [shellper, { pid: 21, ppid: 20, cmdline: `claude --resume ${S}` }];
    expect(placeSessionHolders({ sessionId: S, entries, agents: none, windows: false })).toBe('agent');
    // A plain shell terminal's shellper is no agent's: a claude run by hand there is outside.
    const shell = { ...shellper, cmdline: 'node /x/shellper-main.js {"cwd":"/ws","env":{},"args":[]}' };
    expect(placeSessionHolders({ sessionId: S, entries: [shell, entries[1]], agents: none, windows: false })).toBe('outside');
  });

  it('leaves out the asking architect\'s own terminal and what runs below it', () => {
    const entries: ProcessEntry[] = [
      { pid: 30, ppid: 1, cmdline: `node shellper-main.js {"args":["--resume","${S}"]}` },
      { pid: 31, ppid: 30, cmdline: `claude --resume ${S}` },
    ];
    expect(placeSessionHolders({ sessionId: S, entries, agents: { pids: new Set([30]), own: new Set([30]) }, windows: false })).toBe('free');
  });

  it('POSIX: a parent not listed (gone between the reads), or no parent given, cannot be placed', () => {
    expect(placeSessionHolders({ sessionId: S, entries: [{ pid: 11, ppid: 10, cmdline: `claude --resume ${S}` }], agents: none, windows: false })).toBe('unknown');
    expect(placeSessionHolders({ sessionId: S, entries: [{ pid: 11, cmdline: `claude --resume ${S}` }], agents: none, windows: false })).toBe('unknown');
  });

  it('a chain of parents that never ends cannot be placed', () => {
    const entries: ProcessEntry[] = [
      { pid: 11, ppid: 12, cmdline: `claude --resume ${S}` },
      { pid: 12, ppid: 11, cmdline: 'loop' },
    ];
    expect(placeSessionHolders({ sessionId: S, entries, agents: none, windows: false })).toBe('unknown');
  });

  describe('Windows: a parent\'s pid outlives it and can be reused', () => {
    const holder = { pid: 11, ppid: 10, cmdline: `claude.exe --resume ${S}`, creationTime: 2_000 };

    it('a parent not listed has ended: the chain ends outside', () => {
      expect(placeSessionHolders({ sessionId: S, entries: [holder], agents: none, windows: true })).toBe('outside');
    });

    it('a parent created after its child is another process on a reused pid: the chain ends outside', () => {
      const reused = { pid: 10, ppid: 1, cmdline: 'shellper', creationTime: 3_000 };
      expect(placeSessionHolders({ sessionId: S, entries: [holder, reused], agents: { pids: new Set([10]) }, windows: true })).toBe('outside');
    });

    it('a parent created before its child is its parent', () => {
      const parent = { pid: 10, ppid: 1, cmdline: 'shellper', creationTime: 1_000 };
      expect(placeSessionHolders({ sessionId: S, entries: [holder, parent], agents: { pids: new Set([10]) }, windows: true })).toBe('agent');
    });

    it('without creation times it cannot tell', () => {
      const { creationTime: _dropped, ...bare } = holder;
      expect(placeSessionHolders({ sessionId: S, entries: [bare], agents: none, windows: true })).toBe('unknown');
    });
  });
});

describe('reconcileArchitectSessionHolder with the agents (an architect\'s launch)', () => {
  const identity = { workspacePath: '/ws', architectName: 'main' };
  // Creation times as the Windows census gives them (parents first), so each reads alike on every platform.

  it('places a foreign holder, and says where in its log line', async () => {
    const log = vi.fn();
    const list = () => [
      { pid: 10, ppid: 1, cmdline: 'claude daemon', creationTime: 1_000 },
      { pid: 11, ppid: 10, cmdline: `claude --resume ${S}`, creationTime: 2_000 },
    ];
    expect(await reconcileArchitectSessionHolder({ sessionId: S, identity, list, log, agents: () => none }))
      .toEqual({ foreignHolder: true, reclaimedPids: [], foreignPlace: 'outside' });
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('is held by a process outside every agent Tower launched (holder left untouched)'));
  });

  it('another agent\'s holder is agent', async () => {
    const list = () => [
      { pid: 20, ppid: 1, cmdline: 'node shellper-main.js', creationTime: 1_000 },
      { pid: 21, ppid: 20, cmdline: `claude --resume ${S}`, creationTime: 2_000 },
    ];
    expect((await reconcileArchitectSessionHolder({ sessionId: S, identity, list, agents: () => ({ pids: new Set([20]) }) })).foreignPlace).toBe('agent');
  });

  it('a terminal table that cannot be read places nothing: unknown, logged', async () => {
    const log = vi.fn();
    const list = () => [{ pid: 11, ppid: 1, cmdline: `claude --resume ${S}` }];
    const agents = () => { throw new Error('table unreadable'); };
    expect((await reconcileArchitectSessionHolder({ sessionId: S, identity, list, log, agents })).foreignPlace).toBe('unknown');
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('could not tell which agent, if any, holds it (table unreadable)'));
  });

  it('without the agents (the Machine Manager) nothing is placed, as before', async () => {
    const list = () => [{ pid: 11, ppid: 1, cmdline: `claude --resume ${S}` }];
    expect(await reconcileArchitectSessionHolder({ sessionId: S, identity, list })).toEqual({ foreignHolder: true, reclaimedPids: [] });
  });
});
