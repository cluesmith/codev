/**
 * Spec 2045 Phase 5 (R8b): default expansion, and the remembered expansion with junk, unknown keys
 * and non-boolean values falling back to the default.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  SITE_EXPANSION_STORAGE_KEY,
  createExpansionMemory,
  isRememberedRowKey,
  parseRememberedExpansion,
  siteExpandedKeys,
} from '../../src/site/siteExpansion.js';
import type { ExpansionStorage } from '../../src/site/siteExpansion.js';
import { buildSiteTree, siteRowKey } from '../../src/site/siteTree.js';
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
  return buildSiteTree({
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

const ws = (name: string) => siteRowKey.workspace(`/Users/dev/${name}`);

describe('default expansion', () => {
  it('opens workspaces with an open decision, an agent asking or an agent working; others closed', () => {
    const open = siteExpandedKeys(sampleTree(), new Map());
    expect(open.has(ws('working'))).toBe(true);
    expect(open.has(ws('asking'))).toBe(true);
    expect(open.has(ws('decided'))).toBe(true);
    expect(open.has(ws('quiet'))).toBe(false);
  });

  it('opens architect rows, and leaves folds and the stopped group closed', () => {
    const open = siteExpandedKeys(sampleTree(), new Map());
    expect(open.has(siteRowKey.architect('/Users/dev/quiet', 'main'))).toBe(true);
    expect(open.has(siteRowKey.finished('/Users/dev/quiet', 'main'))).toBe(false);
    expect(open.has(siteRowKey.stoppedGroup)).toBe(false);
  });
});

describe('remembered expansion', () => {
  it('wins over the default, either way', () => {
    const remembered = new Map([
      [ws('working'), false],
      [ws('quiet'), true],
      [siteRowKey.finished('/Users/dev/quiet', 'main'), true],
      [siteRowKey.stoppedGroup, true],
      [siteRowKey.architect('/Users/dev/quiet', 'main'), false],
    ]);
    const open = siteExpandedKeys(sampleTree(), remembered);
    expect(open.has(ws('working'))).toBe(false);
    expect(open.has(ws('quiet'))).toBe(true);
    expect(open.has(siteRowKey.finished('/Users/dev/quiet', 'main'))).toBe(true);
    expect(open.has(siteRowKey.stoppedGroup)).toBe(true);
    expect(open.has(siteRowKey.architect('/Users/dev/quiet', 'main'))).toBe(false);
  });

  it('adds the rows a filter opens without changing what is remembered', () => {
    const remembered = new Map([[ws('quiet'), false]]);
    const open = siteExpandedKeys(sampleTree(), remembered, new Set([ws('quiet')]));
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
      [siteRowKey.stoppedGroup]: false,
      [siteRowKey.architect('/p', null)]: false,
      [siteRowKey.finished('/p', 'main')]: true,
      [ws('b')]: 'yes',
      [ws('c')]: 1,
      [ws('d')]: null,
      'ws:not-json': true,
      'ws:["/a","extra"]': true,
      'ws:[""]': true,
      'arch:["/p"]': true,
      [siteRowKey.builder('/p', 'b-1')]: true,
      'decision:["/p","main-1",0]': true,
      'mystery': true,
    }));
    expect([...parsed.entries()]).toEqual([
      [ws('a'), true],
      [siteRowKey.stoppedGroup, false],
      [siteRowKey.architect('/p', null), false],
      [siteRowKey.finished('/p', 'main'), true],
    ]);
  });

  it('knows the remembered row kinds and only those', () => {
    expect(isRememberedRowKey(ws('x'))).toBe(true);
    expect(isRememberedRowKey(siteRowKey.architect('/x', 'main'))).toBe(true);
    expect(isRememberedRowKey(siteRowKey.finished('/x', null))).toBe(true);
    expect(isRememberedRowKey(siteRowKey.stoppedGroup)).toBe(true);
    expect(isRememberedRowKey(siteRowKey.builder('/x', 'b'))).toBe(false);
    expect(isRememberedRowKey(siteRowKey.stoppedWorkspace('/x'))).toBe(false);
  });
});

describe('expansion memory', () => {
  it('reads the stored value once, writes each change through, and tells its listeners', () => {
    const storage = memoryStorage({ [SITE_EXPANSION_STORAGE_KEY]: JSON.stringify({ [ws('a')]: true, junk: 1 }) });
    const memory = createExpansionMemory(storage);
    expect([...memory.get()]).toEqual([[ws('a'), true]]);

    const listener = vi.fn();
    memory.subscribe(listener);
    memory.set(ws('b'), false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.data.get(SITE_EXPANSION_STORAGE_KEY)!)).toEqual({ [ws('a')]: true, [ws('b')]: false });

    memory.set(ws('b'), false);
    expect(listener).toHaveBeenCalledTimes(1);

    // A second page reads what the first wrote.
    expect([...createExpansionMemory(storage).get()]).toEqual([[ws('a'), true], [ws('b'), false]]);
  });

  it('refuses a key of no remembered row kind', () => {
    const memory = createExpansionMemory(memoryStorage());
    expect(() => memory.set(siteRowKey.builder('/x', 'b'), true)).toThrow(/Not a remembered Site row/);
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
