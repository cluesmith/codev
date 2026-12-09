/**
 * The local machine reads as the peer read tests use them (Spec 2125 section 6): two workspaces,
 * `/w/a` and `/w/b`, with a sentinel in every field that section 6 leaves out of a read, so a test
 * can look for `SENTINEL` in any answer. And section 6's key sets, written out from the spec.
 */

import { expect } from 'vitest';
import type { MachineAgentsReport, MachineDecisionsReport, MachineStatus, PeerReadName, ServedAgentState } from '@cluesmith/codev-types';

export const SENTINEL = 'SENTINEL';
export const s = (field: string) => `${SENTINEL}-${field}`;
export const cp = (codePoint: number) => String.fromCodePoint(codePoint);
export const RLO = cp(0x202e);
export const ZWSP = cp(0x200b);
export const SINCE = '2026-12-09T09:00:00.000Z';

// ---------------------------------------------------------------------------
// The local reads, a sentinel in every field section 6 leaves out
// ---------------------------------------------------------------------------

export function machineStatus(): MachineStatus {
  return {
    load: { one: 1.5, five: 1, fifteen: 0.5 },
    loadReason: s('loadReason'),
    cpus: 8,
    memory: {
      total: 16_000_000_000,
      available: 8_000_000_000,
      availableBasis: s('availableBasis'),
      availableReason: s('availableReason'),
      free: 4_000_000_000,
      fleetRss: 2_000_000_000,
      byWorkspace: [
        { workspace: '/w/b', rss: 1 },
        { workspace: '/w/a', rss: 2 },
      ],
      reason: s('memoryReason'),
    },
    volumes: [{ device: s('device'), path: '/', free: 1, total: 2, reason: s('volumeReason'), agentFarm: true, workspaces: ['/w/b', '/w/a'] }],
    workspaces: [
      {
        path: '/w/b',
        name: 'b',
        running: true,
        agents: [
          { kind: 'shell', id: s('shellId'), name: s('shellName'), spawnedByArchitect: null },
          { kind: 'builder', id: 'builder-b', name: 'builder-b', spawnedByArchitect: 'main' },
          { kind: 'builder', id: 'builder-a', name: 'builder-a', spawnedByArchitect: null },
          { kind: 'architect', id: 'zed', name: 'zed', spawnedByArchitect: null },
          { kind: 'architect', id: 'main', name: 'main', spawnedByArchitect: null },
        ],
        repository: 'https://github.com/example/b',
        repositoryReason: s('repositoryReason'),
        decisionsFile: true,
        openDecisions: 2,
        decisionsReason: s('decisionsReason'),
      },
      {
        path: '/w/a',
        name: 'a',
        running: false,
        agents: [],
        repository: null,
        repositoryReason: s('repositoryReasonA'),
        decisionsFile: null,
        openDecisions: null,
        decisionsReason: s('decisionsReasonA'),
      },
    ],
    codevVersion: '4.0.0',
    harnesses: [
      {
        name: 'claude',
        installed: true,
        signedIn: true,
        plan: s('plan'),
        reason: s('harnessReason'),
        checkedAt: '2026-12-09T10:00:00.000Z',
        error: s('harnessError'),
      },
    ],
    machineManager: {
      state: 'running',
      harness: s('managerHarness'),
      reason: s('managerReason'),
      firstRunScreen: s('firstRunScreen'),
      signInNotChecked: s('signInNotChecked'),
      readinessKnown: true,
      address: s('managerAddress') as 'manager',
      since: SINCE,
      terminalId: s('managerTerminalId'),
    },
  };
}

export function servedState(field: string, overrides: Partial<ServedAgentState> = {}): ServedAgentState {
  return {
    state: 'needs-input',
    since: SINCE,
    source: 'harness',
    alive: true,
    activity: 'needs-input',
    activityAt: s(`${field}-activityAt`),
    backgroundWork: false,
    needsInput: { kind: 'permission', tool: s(`${field}-needsInputTool`), summary: s(`${field}-needsInputSummary`) },
    ...overrides,
  };
}

export function builderRow(id: string, overrides: Partial<MachineAgentsReport['workspaces'][number]['builders'][number]> = {}) {
  return {
    id,
    tabId: s(`${id}-tabId`),
    issueId: '42',
    issueTitle: s(`${id}-issueTitle`),
    protocol: 'spir',
    phase: 'implement',
    protocolPhase: 'implement:reads_receiver',
    planPhases: [{ id: s(`${id}-planPhaseId`), title: s(`${id}-planPhaseTitle`), status: s(`${id}-planPhaseStatus`) }],
    progress: 40,
    blockedGate: 'plan-approval',
    blockedSince: SINCE,
    spawnedByArchitect: 'main',
    worktreePath: s(`${id}-worktreePath`),
    pr: { number: 7, merged: false, draft: true },
    agentState: servedState(id),
    lastDataAt: s(`${id}-lastDataAt`),
    ...overrides,
  };
}

export function agentsReport(): MachineAgentsReport {
  return {
    generatedAt: SINCE,
    ide: { available: true, reason: s('ideReason') },
    workspaces: [
      {
        path: '/w/b',
        name: 'b',
        running: true,
        lastUsed: s('lastUsed'),
        error: s('workspaceError'),
        architects: [
          { name: 'zed', tabId: s('zed-tabId'), agentState: servedState('zed'), lastDataAt: s('zed-lastDataAt') },
          { name: 'main', tabId: s('main-tabId'), agentState: null, lastDataAt: s('main-lastDataAt') },
        ],
        builders: [builderRow('builder-b'), builderRow('builder-a', { pr: null, agentState: null, blockedGate: null, blockedSince: null })],
      },
      { path: '/w/a', name: 'a', running: false, lastUsed: null, error: null, architects: [], builders: [] },
    ],
  };
}

export function decisionItem(id: string, question: string, currentRuling: string, instant: string | null) {
  return {
    id,
    stamp: { raw: s(`${id}-stampRaw`), instant },
    question,
    bodyMarkdown: s(`${id}-bodyMarkdown`),
    options: [{ word: s(`${id}-optionWord`), description: s(`${id}-optionDescription`), recommended: true }],
    currentRuling,
    qa: [
      { kind: 'asked' as const, time: s(`${id}-qaTime`), markdown: s(`${id}-qaAsked`), answered: true },
      { kind: 'answer' as const, name: s(`${id}-qaName`), time: s(`${id}-qaAnswerTime`), markdown: s(`${id}-qaAnswer`) },
    ],
    fingerprint: s(`${id}-fingerprint`),
    problems: [],
    writable: true,
  };
}

export function decisionsReport(): MachineDecisionsReport {
  return {
    generatedAt: SINCE,
    workspaces: [
      {
        path: '/w/b',
        name: 'b',
        hasFile: true,
        filePath: s('filePath'),
        // The ruled section, which the local read already leaves out, is planted too.
        open: {
          path: s('documentPath'),
          version: s('documentVersion'),
          items: [decisionItem('z-1', 'Ship it?', '', '2026-12-01T10:00:00.000Z'), decisionItem('a-2', 'Merge it?', 'yes', null)],
          problems: [],
          ruledMarkdown: s('ruledMarkdown'),
        } as MachineDecisionsReport['workspaces'][number]['open'],
        reason: s('decisionsWorkspaceReason'),
      },
      { path: '/w/a', name: 'a', hasFile: false, filePath: null, open: null, reason: s('noFileReason') },
    ],
  };
}

/** Read sources for a receiver that is never asked a read in its test: any read fails it loudly. */
export const NO_READS = {
  machine: () => Promise.reject(new Error('no read in this test')),
  agents: () => Promise.reject(new Error('no read in this test')),
  decisions: () => Promise.reject(new Error('no read in this test')),
  workspaceNamed: () => {
    throw new Error('no read in this test');
  },
};

// ---------------------------------------------------------------------------
// Section 6's keys, written out from the spec
// ---------------------------------------------------------------------------

/** A key set: an object's keys with what each holds, a list of one entry's, or a leaf (null). */
export type Keys = null | Keys[] | { [key: string]: Keys };

export const SECTION_6_KEYS: Record<PeerReadName, Keys> = {
  machine: {
    codevVersion: null,
    load: { one: null, five: null, fifteen: null },
    cpus: null,
    memory: { total: null, available: null, fleetRss: null, byWorkspace: [{ workspace: null, rss: null }] },
    volumes: [{ path: null, free: null, total: null, agentFarm: null, workspaces: null }],
    workspaces: [
      {
        path: null,
        name: null,
        running: null,
        repository: null,
        decisionsFile: null,
        openDecisions: null,
        agents: [{ kind: null, id: null, name: null, spawnedByArchitect: null }],
      },
    ],
    harnesses: [{ name: null, installed: null, signedIn: null, checkedAt: null }],
    machineManager: { state: null, since: null },
  },
  agents: {
    generatedAt: null,
    workspaces: [
      {
        path: null,
        name: null,
        running: null,
        unreadable: null,
        architects: [{ name: null, agentState: { state: null, since: null } }],
        builders: [
          {
            id: null,
            issueId: null,
            protocol: null,
            phase: null,
            protocolPhase: null,
            progress: null,
            blockedGate: null,
            blockedSince: null,
            spawnedByArchitect: null,
            pr: { number: null, merged: null },
            agentState: { state: null, since: null },
          },
        ],
      },
    ],
  },
  decisions: {
    generatedAt: null,
    workspaces: [{ path: null, name: null, hasFile: null, items: [{ id: null, question: null, currentRuling: null, askedAt: null }] }],
  },
};

/** Every object in `value` has exactly the keys `keys` gives it; a null value fits any key set. */
export function expectKeys(keys: Keys, value: unknown, at: string): void {
  if (keys === null || value === null) return;
  if (Array.isArray(keys)) {
    expect(Array.isArray(value), at).toBe(true);
    (value as unknown[]).forEach((entry, index) => expectKeys(keys[0], entry, `${at}[${index}]`));
    return;
  }
  expect(typeof value, at).toBe('object');
  expect(Object.keys(value as object).sort(), at).toEqual(Object.keys(keys).sort());
  for (const [key, inner] of Object.entries(keys)) expectKeys(inner, (value as Record<string, unknown>)[key], `${at}.${key}`);
}

/** Does every list and nullable object in `keys` hold at least one entry, and one present value, in `value`? */
export function covers(keys: Keys, value: unknown): boolean {
  if (keys === null) return true;
  if (value === null || value === undefined) return false;
  if (Array.isArray(keys)) return (value as unknown[]).some((entry) => covers(keys[0], entry));
  return Object.entries(keys).every(([key, inner]) => covers(inner, (value as Record<string, unknown>)[key]));
}
