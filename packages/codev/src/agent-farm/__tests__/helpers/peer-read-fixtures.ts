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
  StuckTerminal,
} from '@cluesmith/codev-types';
import type { AttentionLogRecord } from '../../peer/reads.js';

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
    roleId: id,
    tabId: s(`${id}-tabId`),
    issueId: '42',
    issueTitle: s(`${id}-issueTitle`),
    protocol: 'spir',
    phase: 'reads_receiver',
    protocolPhase: 'implement',
    planPhases: [{ id: s(`${id}-planPhaseId`), title: s(`${id}-planPhaseTitle`), status: s(`${id}-planPhaseStatus`) }],
    progress: 40,
    // Spec 2458: the builder's own figure, not the computed one beside it.
    estimate: 30,
    blockedGate: 'plan-approval',
    blockedSince: SINCE,
    spawnedByArchitect: 'main',
    worktreePath: s(`${id}-worktreePath`),
    pr: { number: 7, merged: false, draft: true },
    agentState: servedState(id),
    lastDataAt: s(`${id}-lastDataAt`),
    // Issue #2492: a live terminal, which no peer read carries.
    terminalId: s(`${id}-terminalId`),
    harness: s(`${id}-harness`),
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
          {
            name: 'zed', tabId: s('zed-tabId'), agentState: servedState('zed'), lastDataAt: s('zed-lastDataAt'),
            terminalId: s('zed-terminalId'), harness: s('zed-harness'),
          },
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

// ---------------------------------------------------------------------------
// Issue #2449: what Tower's own records add, a sentinel in every field the read leaves out
// ---------------------------------------------------------------------------

/** One Stuck item, as Tower lists it, with a sentinel in every field the read leaves out. */
export function stuckItem(kind: StuckTerminal['kind'], agent: string, cause: string, since = SINCE): StuckTerminal {
  return {
    id: `stuck.${kind}.${agent}`,
    kind,
    agent,
    cause,
    since,
    why: s(`${agent}-why`),
    action: s(`${agent}-action`),
    heldMessages: 3,
    tabId: s(`${agent}-stuckTabId`),
    terminalId: s(`${agent}-terminalId`),
    harness: s(`${agent}-harness`),
  };
}

/**
 * Each workspace's Stuck items: in `/w/b`, the architect `zed` asks, `builder-b` (its registry key in
 * capitals, as one can be registered) has its messages held, and a shell and a builder of another
 * workspace's name are stuck too, which no agent of the read matches. None elsewhere.
 */
export function stuckItems(workspacePath: string): StuckTerminal[] {
  if (workspacePath !== '/w/b') return [];
  return [
    stuckItem('architect', 'zed', 'asks', '2026-12-09T08:00:00.000Z'),
    stuckItem('builder', 'BUILDER-B', 'messages-held', '2026-12-09T08:30:00.000Z'),
    stuckItem('shell', s('shellName'), 'messages-held'),
    stuckItem('builder', 'builder-elsewhere', 'screen'),
  ];
}

/** The Stuck items source, as a Tower answers it: one list per workspace asked about, in order. */
export const stuckSource = async (workspacePaths: readonly string[]): Promise<StuckTerminal[][]> => workspacePaths.map(stuckItems);

/** The Stuck items of the fixtures' workspaces, by path, as the agents projection takes them. */
export function stuckByWorkspace(): Map<string, StuckTerminal[]> {
  return new Map(['/w/b', '/w/a'].map((path) => [path, stuckItems(path)]));
}

const HOUR = 60 * 60 * 1000;

/**
 * Each workspace's Attention log: in `/w/b`, z-1 first seen an hour before the read and a-2 not seen
 * at all; and five rulings the page wrote, newest first: a word with a note, a note alone under a
 * heading that is the id alone, a word alone (not own words), a note with its word written in
 * backticks, and a note older than the age a read carries. Nothing elsewhere.
 */
export function attentionLogRecord(workspacePath: string): AttentionLogRecord {
  if (workspacePath !== '/w/b') return { firstSeen: new Map(), pageRulings: [] };
  const read = Date.parse(SINCE);
  return {
    firstSeen: new Map([['z-1', read - HOUR]]),
    pageRulings: [
      { itemId: 'r-1', title: 'Release it?', word: 'ship', text: 'ship\n\nAfter the docs land.', at: read - 2 * HOUR },
      { itemId: 'r-2', title: '', word: null, text: 'Neither: ask me Monday.\nAnd tell main.', at: read - 3 * HOUR },
      { itemId: 'r-3', title: 'Word alone', word: 'ship', text: 'ship', at: read - 4 * HOUR },
      { itemId: 'r-4', title: 'Backticked', word: 'hold', text: '`hold`\n\nUntil Friday.', at: read - 5 * HOUR },
      { itemId: 'r-5', title: 'Old', word: null, text: 'Too old to read.', at: read - 8 * 24 * HOUR },
    ],
  };
}

/** The Attention log source, as a Tower answers it: one record per workspace asked about, in order, rulings since `since`. */
export const attentionLogSource = (workspacePaths: readonly string[], since: number): AttentionLogRecord[] =>
  workspacePaths.map((path) => {
    const record = attentionLogRecord(path);
    return { ...record, pageRulings: record.pageRulings.filter((ruling) => ruling.at >= since) };
  });

/** The Attention log of the fixtures' workspaces, by path, as the decisions projection takes it (no age applied). */
export function attentionLogByWorkspace(): Map<string, AttentionLogRecord> {
  return new Map(['/w/b', '/w/a'].map((path) => [path, attentionLogRecord(path)]));
}

/** Read sources for a receiver that is never asked a read in its test: any read fails it loudly. */
export const NO_READS = {
  machine: () => Promise.reject(new Error('no read in this test')),
  agents: () => Promise.reject(new Error('no read in this test')),
  stuck: () => Promise.reject(new Error('no read in this test')),
  decisions: () => Promise.reject(new Error('no read in this test')),
  quota: () => Promise.reject(new Error('no read in this test')),
  attentionLog: () => {
    throw new Error('no read in this test');
  },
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
/** Issue #2449: why and since when an agent is stuck, by identifier only. */
const STUCK_KEYS: Keys = { cause: null, since: null };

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
        // Issue #2449: `stuck` is optional, present while Tower lists the agent as stuck.
        architects: [{ name: null, agentState: { state: null, since: null, 'needsInput?': NEEDS_INPUT_KEYS }, 'stuck?': STUCK_KEYS }],
        builders: [
          {
            id: null,
            issueId: null,
            protocol: null,
            phase: null,
            protocolPhase: null,
            progress: null,
            // Spec 2458: optional, absent from a Tower older than it.
            'estimate?': null,
            // Spec 2492: optional, absent from a Tower older than it.
            'estimateAt?': null,
            'estimateChangedAt?': null,
            'phaseSince?': null,
            blockedGate: null,
            blockedSince: null,
            spawnedByArchitect: null,
            pr: { number: null, merged: null },
            agentState: { state: null, since: null, 'needsInput?': NEEDS_INPUT_KEYS },
            'stuck?': STUCK_KEYS,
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
        // Issue #2435: optional, absent from a Tower older than it; Issue #2449's `firstSeenAt` and `ownWords` too.
        items: [{ id: null, question: null, currentRuling: null, askedAt: null, 'kind?': null, 'recommended?': null, 'impact?': null, 'firstSeenAt?': null }],
        'ownWords?': [{ id: null, question: null, word: null, words: null, answeredAt: null }],
        // Spec 2462: absent on older Towers; recent Towers send [] when no follow-up is active.
        'followups?': [{ id: null, architect: null, title: null, owes: null, dueAt: null, openedAt: null, latestNewsAt: null }],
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
