/**
 * The local machine reads as the peer read tests use them (Spec 2125 section 6): two workspaces,
 * `/w/a` and `/w/b`, with a sentinel in every field that section 6 leaves out of a read, so a test
 * can look for `SENTINEL` in any answer. And section 6's key sets, written out from the spec.
 */

import { expect } from 'vitest';
import type {
  MachineAgentsReport,
  MachineDecisionsReport,
  MachineHarnessQuota,
  MachineStatus,
  PeerReadName,
  ServedAgentState,
} from '@cluesmith/codev-types';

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
    phase: 'reads_receiver',
    protocolPhase: 'implement',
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

/** An item with no `kind` (an older Tower's shape, read as `decision`), whose recommended word is `ship`; its body has no Impact. */
export function decisionItem(id: string, question: string, currentRuling: string, instant: string | null, bodyMarkdown = s(`${id}-bodyMarkdown`)) {
  return {
    id,
    stamp: { raw: s(`${id}-stampRaw`), instant },
    question,
    bodyMarkdown,
    options: [
      { word: 'ship', description: s(`${id}-optionDescription`), recommended: true },
      { word: s(`${id}-optionWord`), description: s(`${id}-optionDescription2`), recommended: false },
    ],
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
          // Issue #2435: z-1's Impact is read, its Context is not; a-2 has no Impact.
          items: [
            decisionItem('z-1', 'Ship it?', '', '2026-12-01T10:00:00.000Z', `- **Impact:** it **ships** tonight.\n- **Context:** ${s('z-1-context')}`),
            decisionItem('a-2', 'Merge it?', 'yes', null),
          ],
          problems: [],
          ruledMarkdown: s('ruledMarkdown'),
        } as MachineDecisionsReport['workspaces'][number]['open'],
        reason: s('decisionsWorkspaceReason'),
      },
      { path: '/w/a', name: 'a', hasFile: false, filePath: null, open: null, reason: s('noFileReason') },
    ],
  };
}

/**
 * Issue #2452: Tower's quota readings, made up, a sentinel in every field the quota read leaves out
 * (an account's label and plan, a harness's reason and Gemini's signedInAt). Account keys are made up
 * too: 16 hex digits naming no account. Claude's current account is listed second, so a test sees the
 * projection put it first.
 */
export const QUOTA_AS_OF = '2026-12-09T08:50:00.000Z';
export const QUOTA_KEY_A = '0123456789abcdef';
export const QUOTA_KEY_B = 'fedcba9876543210';
export function quotaReadings(): MachineHarnessQuota[] {
  const windows = [
    { label: '5-hour', usedPercent: 42, resetsAt: '2026-12-09T12:00:00.000Z' },
    { label: 'weekly', usedPercent: 17.25, resetsAt: null },
    { label: 'weekly · Opus', usedPercent: null, resetsAt: null },
  ];
  return [
    {
      harness: 'claude',
      state: 'read',
      reason: null,
      nextTryAt: null,
      accounts: [
        { label: s('claudeLabelOther'), current: false, accountKey: QUOTA_KEY_B, plan: s('plan'), asOf: '2026-12-08T08:00:00.000Z', groups: [{ name: null, windows: windows.slice(0, 1) }] },
        { label: s('claudeLabel'), current: true, accountKey: QUOTA_KEY_A, plan: s('plan'), asOf: QUOTA_AS_OF, groups: [{ name: null, windows }] },
      ],
    },
    {
      harness: 'codex',
      state: 'refused',
      reason: s('codexReason'),
      nextTryAt: '2026-12-09T10:00:00.000Z',
      accounts: [{ label: s('codexLabel'), current: true, accountKey: QUOTA_KEY_B, plan: s('plan'), asOf: QUOTA_AS_OF, groups: [{ name: null, windows: windows.slice(0, 2) }] }],
    },
    {
      harness: 'gemini',
      state: 'stale',
      reason: s('geminiReason'),
      nextTryAt: null,
      signedInAt: s('signedInAt'),
      accounts: [
        {
          label: null,
          current: true,
          accountKey: null,
          plan: null,
          asOf: QUOTA_AS_OF,
          groups: [
            { name: 'Gemini Models', windows: windows.slice(0, 2) },
            { name: 'Other models', windows: [] },
          ],
        },
      ],
    },
    { harness: 'opencode', state: 'unavailable', reason: s('opencodeReason'), nextTryAt: null, accounts: [] },
  ];
}

/** Read sources for a receiver that is never asked a read in its test: any read fails it loudly. */
export const NO_READS = {
  machine: () => Promise.reject(new Error('no read in this test')),
  agents: () => Promise.reject(new Error('no read in this test')),
  decisions: () => Promise.reject(new Error('no read in this test')),
  quota: () => Promise.reject(new Error('no read in this test')),
  workspaceNamed: () => {
    throw new Error('no read in this test');
  },
};

// ---------------------------------------------------------------------------
// Section 6's keys, written out from the spec
// ---------------------------------------------------------------------------

/**
 * A key set: an object's keys with what each holds, a list of one entry's, or a leaf (null). A key
 * ending in `?` may be absent (Issue #2191: `needsInput`, which a Tower older than it never sends).
 */
export type Keys = null | Keys[] | { [key: string]: Keys };

/** Issue #2191: what a needs-input agent waits on, by identifiers only. */
const NEEDS_INPUT_KEYS: Keys = { kind: null, screen: null };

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
        architects: [{ name: null, agentState: { state: null, since: null, 'needsInput?': NEEDS_INPUT_KEYS } }],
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
            agentState: { state: null, since: null, 'needsInput?': NEEDS_INPUT_KEYS },
          },
        ],
      },
    ],
  },
  decisions: {
    generatedAt: null,
    workspaces: [
      {
        path: null,
        name: null,
        hasFile: null,
        // Issue #2435: optional, absent from a Tower older than it.
        items: [{ id: null, question: null, currentRuling: null, askedAt: null, 'kind?': null, 'recommended?': null, 'impact?': null }],
      },
    ],
  },
  // Issue #2452: never an account's label or plan, never a harness's reason.
  quota: {
    generatedAt: null,
    harnesses: [
      {
        harness: null,
        state: null,
        nextTryAt: null,
        accounts: [{ accountKey: null, current: null, asOf: null, groups: [{ name: null, windows: [{ label: null, usedPercent: null, resetsAt: null }] }] }],
      },
    ],
  },
};

/** A key's name, without the `?` that marks it optional. */
const keyName = (key: string) => key.replace(/\?$/, '');

/**
 * Every object in `value` has exactly the keys `keys` gives it, an optional one (`?`) present or
 * not; a null value fits any key set.
 */
export function expectKeys(keys: Keys, value: unknown, at: string): void {
  if (keys === null || value === null) return;
  if (Array.isArray(keys)) {
    expect(Array.isArray(value), at).toBe(true);
    (value as unknown[]).forEach((entry, index) => expectKeys(keys[0], entry, `${at}[${index}]`));
    return;
  }
  expect(typeof value, at).toBe('object');
  const object = value as Record<string, unknown>;
  const expected = Object.keys(keys).filter((key) => !key.endsWith('?') || object[keyName(key)] !== undefined).map(keyName);
  expect(Object.keys(object).sort(), at).toEqual(expected.sort());
  for (const [key, inner] of Object.entries(keys)) {
    if (object[keyName(key)] !== undefined) expectKeys(inner, object[keyName(key)], `${at}.${keyName(key)}`);
  }
}

/** Does every list, nullable object and optional key in `keys` hold at least one entry, and one present value, in `value`? */
export function covers(keys: Keys, value: unknown): boolean {
  if (keys === null) return true;
  if (value === null || value === undefined) return false;
  if (Array.isArray(keys)) return (value as unknown[]).some((entry) => covers(keys[0], entry));
  return Object.entries(keys).every(([key, inner]) => covers(inner, (value as Record<string, unknown>)[keyName(key)]));
}

// ---------------------------------------------------------------------------
// Reads past one answer (Spec 2125 section 6, "Pages")
// ---------------------------------------------------------------------------

/** A workspace path of about `length` bytes, ordered by `index`. */
export function longPath(index: number, length = 120): string {
  const head = `/w/${String(index).padStart(4, '0')}-`;
  return head + 'p'.repeat(Math.max(0, length - head.length));
}

/**
 * An agents read past one answer: `count` workspaces under long paths, each with two architects and
 * `builders` builders; `bigOne`, when given, adds one workspace whose builders alone pass the cap.
 */
export function largeAgentsReport(count: number, builders = 3, bigOne = false): MachineAgentsReport {
  const workspace = (path: string, name: string, builderCount: number) => ({
    path,
    name,
    running: true,
    lastUsed: null,
    error: null,
    architects: [
      { name: `arch-${name}`, tabId: s('tabId'), agentState: servedState(name), lastDataAt: null },
      { name: 'main', tabId: s('tabId'), agentState: null, lastDataAt: null },
    ],
    builders: Array.from({ length: builderCount }, (_, k) => builderRow(`builder-${name}-${String(k).padStart(4, '0')}`)),
  });
  const workspaces = Array.from({ length: count }, (_, i) => workspace(longPath(i), `w${i}`, builders));
  if (bigOne) workspaces.push(workspace('/w/big', 'big', 300));
  return { generatedAt: SINCE, ide: { available: true, reason: null }, workspaces };
}

/**
 * A machine read past one answer: `count` workspaces under long paths, each with an architect and
 * builders, its memory and its place on one of two volumes; and a memory entry for a workspace
 * that is not listed, which the read leaves out. The middle workspace has 800 builders,
 * more than one answer holds, so it is split.
 */
export function largeMachineStatus(count: number): MachineStatus {
  const status = machineStatus();
  const paths = Array.from({ length: count }, (_, i) => longPath(i));
  const middle = Math.floor(count / 2);
  status.workspaces = paths.map((path, i) => ({
    path,
    name: `w${i}`,
    running: i % 2 === 0,
    agents: [
      { kind: 'architect' as const, id: 'architect', name: 'main', spawnedByArchitect: null },
      ...Array.from({ length: i === middle ? 800 : 4 }, (_, k) => ({
        kind: 'builder' as const,
        id: `builder-w${i}-${String(k).padStart(3, '0')}`,
        name: `builder-w${i}-${String(k).padStart(3, '0')}`,
        spawnedByArchitect: 'main',
      })),
    ],
    repository: `https://github.com/example/w${i}`,
    repositoryReason: null,
    decisionsFile: true,
    openDecisions: i,
    decisionsReason: null,
  }));
  status.memory.byWorkspace = [...paths.map((workspace, i) => ({ workspace, rss: 1_000 + i })), { workspace: '/w/0003-unlisted', rss: 7 }];
  status.volumes = [
    { ...status.volumes[0], workspaces: paths.filter((_, i) => i % 2 === 0) },
    { device: s('device2'), path: '/data', free: 3, total: 4, reason: null, agentFarm: false, workspaces: paths.filter((_, i) => i % 2 === 1) },
  ];
  return status;
}

/** A decisions item with a question and a ruling near their 1 000 code points, and an Impact at its bound of 500 (Issue #2435). */
export function longDecisionItem(index: number, version = 'v1') {
  const impact = `- **Impact:** ${'é'.repeat(500)}\n- **Context:** ${s('context')}`;
  return decisionItem(`d-${String(index).padStart(4, '0')}`, `${version} question ${index} ${'q'.repeat(950)}`, `${'r'.repeat(900)}`, '2026-12-01T10:00:00.000Z', impact);
}

/** A decisions read whose one workspace `/w/b` has `items` long items (file version `version`), beside `/w/a` with none. */
export function largeDecisionsReport(items: number, version = 'v1'): MachineDecisionsReport {
  const report = decisionsReport();
  const open = report.workspaces[0].open as NonNullable<MachineDecisionsReport['workspaces'][number]['open']>;
  report.workspaces[0].open = { ...open, version: `sha-${version}`, items: Array.from({ length: items }, (_, i) => longDecisionItem(i, version)) };
  return report;
}
