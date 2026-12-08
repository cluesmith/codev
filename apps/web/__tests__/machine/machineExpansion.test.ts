/**
 * Spec 2045 Phase 5 (R8b): default expansion, and the remembered expansion with junk, unknown keys
 * and non-boolean values falling back to the default.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MACHINE_EXPANSION_STORAGE_KEY,
  createExpansionMemory,
  isRememberedRowKey,
  parseRememberedExpansion,
  machineExpandedKeys,
} from '../../src/machine/machineExpansion.js';
import type { ExpansionStorage } from '../../src/machine/machineExpansion.js';
import { buildMachineTree, machineRowKey } from '../../src/machine/machineTree.js';
import { DAY, NOW, agentsReport, ago, architect, builder, served, workspace } from './fixtures.js';

function memoryStorage(initial: Record<string, string> = {}): ExpansionStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
}

const quietArchitect = () => architect('main', { agentState: served('idle', { since: ago(DAY) }) });

function sampleTree() {
  return buildMachineTree({
    agents: agentsReport([
      workspace('working', { builders: [builder('w-1')] }),
      workspace('asking', { architects: [architect('main', { agentState: served('needs-input') })] }),
      workspace('decided', { architects: [quietArchitect()] }),
      workspace('quiet', {
        architects: [quietArchitect()],
        builders: [builder('done-1', { phase: 'verified', protocolPhase: 'verified', agentState: served('idle') })],
      }),
      workspace('off', { running: false }),
    ]),
    openDecisions: new Map([['/Users/dev/decided', 1]]),
    now: NOW,
  });
}

const ws = (name: string) => machineRowKey.workspace(`/Users/dev/${name}`);

describe('default expansion', () => {
  it('opens workspaces with an open decision, an agent asking or an agent working; others closed', () => {
    const open = machineExpandedKeys(sampleTree(), new Map());
    expect(open.has(ws('working'))).toBe(true);
    expect(open.has(ws('asking'))).toBe(true);
    expect(open.has(ws('decided'))).toBe(true);
    expect(open.has(ws('quiet'))).toBe(false);
  });

  it('opens architect rows, and leaves folds and the stopped group closed', () => {
    const open = machineExpandedKeys(sampleTree(), new Map());
    expect(open.has(machineRowKey.architect('/Users/dev/quiet', 'main'))).toBe(true);
    expect(open.has(machineRowKey.finished('/Users/dev/quiet', 'main'))).toBe(false);
    expect(open.has(machineRowKey.stoppedGroup)).toBe(false);
  });
});

describe('remembered expansion', () => {
  it('wins over the default, either way', () => {
    const remembered = new Map([
      [ws('working'), false],
      [ws('quiet'), true],
      [machineRowKey.finished('/Users/dev/quiet', 'main'), true],
      [machineRowKey.stoppedGroup, true],
      [machineRowKey.architect('/Users/dev/quiet', 'main'), false],
    ]);
    const open = machineExpandedKeys(sampleTree(), remembered);
    expect(open.has(ws('working'))).toBe(false);
    expect(open.has(ws('quiet'))).toBe(true);
    expect(open.has(machineRowKey.finished('/Users/dev/quiet', 'main'))).toBe(true);
    expect(open.has(machineRowKey.stoppedGroup)).toBe(true);
    expect(open.has(machineRowKey.architect('/Users/dev/quiet', 'main'))).toBe(false);
  });

  it('adds the rows a filter opens without changing what is remembered', () => {
    const remembered = new Map([[ws('quiet'), false]]);
    const open = machineExpandedKeys(sampleTree(), remembered, new Set([ws('quiet')]));
    expect(open.has(ws('quiet'))).toBe(true);
    expect(remembered.get(ws('quiet'))).toBe(false);
  });

  it('reads well-formed entries and drops junk JSON, unknown keys and non-boolean values', () => {
    expect(parseRememberedExpansion(null).size).toBe(0);
    expect(parseRememberedExpansion('{not json').size).toBe(0);
    expect(parseRememberedExpansion('[true]').size).toBe(0);
    expect(parseRememberedExpansion('"ws"').size).toBe(0);
    expect(parseRememberedExpansion('null').size).toBe(0);
    const parsed = parseRememberedExpansion(JSON.stringify({
      [ws('a')]: true,
      [machineRowKey.stoppedGroup]: false,
      [machineRowKey.architect('/p', null)]: false,
      [machineRowKey.finished('/p', 'main')]: true,
      [ws('b')]: 'yes',
      [ws('c')]: 1,
      [ws('d')]: null,
      'ws:not-json': true,
      'ws:["/a","extra"]': true,
      'ws:[""]': true,
      'arch:["/p"]': true,
      [machineRowKey.builder('/p', 'b-1')]: true,
      'decision:["/p","main-1",0]': true,
      'mystery': true,
    }));
    expect([...parsed.entries()]).toEqual([
      [ws('a'), true],
      [machineRowKey.stoppedGroup, false],
      [machineRowKey.architect('/p', null), false],
      [machineRowKey.finished('/p', 'main'), true],
    ]);
  });

  it('knows the remembered row kinds and only those', () => {
    expect(isRememberedRowKey(ws('x'))).toBe(true);
    expect(isRememberedRowKey(machineRowKey.architect('/x', 'main'))).toBe(true);
    expect(isRememberedRowKey(machineRowKey.finished('/x', null))).toBe(true);
    expect(isRememberedRowKey(machineRowKey.stoppedGroup)).toBe(true);
    expect(isRememberedRowKey(machineRowKey.builder('/x', 'b'))).toBe(false);
    expect(isRememberedRowKey(machineRowKey.stoppedWorkspace('/x'))).toBe(false);
  });
});

describe('expansion memory', () => {
  it('reads the stored value once, writes each change through, and tells its listeners', () => {
    const storage = memoryStorage({ [MACHINE_EXPANSION_STORAGE_KEY]: JSON.stringify({ [ws('a')]: true, junk: 1 }) });
    const memory = createExpansionMemory(storage);
    expect([...memory.get()]).toEqual([[ws('a'), true]]);

    const listener = vi.fn();
    memory.subscribe(listener);
    memory.set(ws('b'), false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.data.get(MACHINE_EXPANSION_STORAGE_KEY)!)).toEqual({ [ws('a')]: true, [ws('b')]: false });

    memory.set(ws('b'), false);
    expect(listener).toHaveBeenCalledTimes(1);

    // A second page reads what the first wrote.
    expect([...createExpansionMemory(storage).get()]).toEqual([[ws('a'), true], [ws('b'), false]]);
  });

  it('refuses a key of no remembered row kind', () => {
    const memory = createExpansionMemory(memoryStorage());
    expect(() => memory.set(machineRowKey.builder('/x', 'b'), true)).toThrow(/Not a remembered Machine row/);
  });

  it('keeps choices for the page when storage refuses to read or write', () => {
    const refusing: ExpansionStorage = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('QuotaExceededError'); },
    };
    const memory = createExpansionMemory(refusing);
    expect(memory.get().size).toBe(0);
    memory.set(ws('a'), true);
    expect(memory.get().get(ws('a'))).toBe(true);
    expect(createExpansionMemory(null).get().size).toBe(0);
  });
});
