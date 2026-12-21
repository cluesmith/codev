/**
 * Spec 2045 Phase 5 (R13a): an answer from either machine read reaches the models only when every
 * entry the models read is the contract; one bad entry makes the whole answer a malformed read.
 */
import { describe, it, expect } from 'vitest';
import { isMachineAgentsReport, isMachineDecisionsReport, isMachineStatus, isMachineUsageReport } from '../../src/machine/reportShapes.js';
import {
  agentsReport,
  architect,
  builder,
  decisionsReport,
  decisionsWorkspace,
  HOUR,
  item,
  request,
  requestsOf,
  trackedOf,
  served,
  workspace,
  stuckManager,
  stuckTerminal,
} from './fixtures.js';

const fullAgents = () => agentsReport([
  workspace('codev', {
    architects: [architect('main', { agentState: served('needs-input', { needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } }) })],
    builders: [
      builder('aspir-1', {
        planPhases: [{ id: 'phase_1', title: 'One', status: 'complete' }],
        blockedGate: 'pr',
        blockedSince: '2026-12-02T11:00:00.000Z',
        pr: { number: 1, merged: false, draft: null },
        agentState: served('blocked', { activity: 'idle' }),
      }),
      builder('aspir-2', { agentState: null, tabId: null, issueId: null, issueTitle: null, spawnedByArchitect: null }),
    ],
  }),
  workspace('off', { running: false, lastUsed: null, error: 'unreadable' }),
], { available: false, reason: 'not running' });

const fullDecisions = () => decisionsReport([
  decisionsWorkspace('codev', [
    item('main-1', {
      qa: [
        { kind: 'asked', time: '11:02', markdown: 'Why B?', answered: true },
        { kind: 'answer', name: 'main', time: '11:05', markdown: 'Cheaper.' },
        // What a Tower that takes questions (Spec 2209) adds.
        {
          kind: 'asked', number: 1, time: '2026-12-11 02:05 UTC', instant: '2026-12-11T02:05:11.000Z', markdown: 'And C?',
          to: 'main', answered: true, delivery: 'held', deliveryReason: 'main is not running',
        },
        { kind: 'answer', name: 'main', number: 1, time: '2026-12-11 02:12 UTC', instant: '2026-12-11T02:12:00.000Z', markdown: 'No.' },
      ],
      questionTo: 'main',
      kind: 'task',
    }),
    item('main-2', { stamp: null, currentRuling: 'approve', writable: false, questionTo: null, kind: 'unknown', kindWritten: 'urgent' }),
    item('main-3', {
      stamp: { raw: '9:00 PST?', instant: null, unconvertedReason: 'unknown-zone' },
      problems: ['your-word-missing'],
      writable: false,
    }),
    item('main-4', { stamp: { raw: '9:00', instant: '2026-12-02T09:00:00.000Z', timeOnly: true } }),
  ]),
  // Spec 2269: a workspace's open requests, with no Decisions file too.
  decisionsWorkspace('bare', [], { hasFile: false, open: null, requests: requestsOf('bare', [request('request.0000000a', 'Go.', HOUR), request('request.0000000b', 'Which?', HOUR, true)]) }),
  // Spec 2299: and those the owner tracks.
  decisionsWorkspace('tracks', [], { hasFile: false, open: null, requests: trackedOf('tracks', [], [request('request.0000000c', 'Follow it.', HOUR, true)]) }),
  decisionsWorkspace('bad', [], { hasFile: null, filePath: null, open: null, reason: 'invalid path', requests: requestsOf('bad', [], null), stuck: [stuckTerminal('main', HOUR), stuckTerminal('gone', HOUR, { tabId: null, terminalId: null, harness: null })] }),
], { machineManagerStuck: stuckManager(HOUR) });

/** `report` with one nested value replaced, by a path of keys and indexes. */
function withValue<T>(report: T, path: Array<string | number>, value: unknown): unknown {
  const copy = structuredClone(report) as Record<string | number, unknown>;
  let at: Record<string | number, unknown> = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  at[path[path.length - 1]] = value;
  return copy;
}

describe('the agents read', () => {
  it('accepts the contract, every nullable field included', () => {
    expect(isMachineAgentsReport(fullAgents())).toBe(true);
  });

  it("accepts Tower's own ask for an agent at a Claude Code dialog (Issue #2146)", () => {
    const ask = { kind: 'dialog', summary: 'waiting at a Claude Code dialog that asks for a choice; a person must choose in its terminal' };
    expect(isMachineAgentsReport(withValue(fullAgents(), ['workspaces', 0, 'architects', 0, 'agentState', 'needsInput'], ask))).toBe(true);
  });

  it.each([
    ['no answer', null, null],
    ['an IDE with no availability', ['ide'], null],
    ['a workspace list that is not a list', ['workspaces'], 'none'],
    ['a workspace that is null', ['workspaces', 0], null],
    ['a workspace with no running flag', ['workspaces', 0, 'running'], undefined],
    ['an architect that is null', ['workspaces', 0, 'architects', 0], null],
    ['an architect with no name', ['workspaces', 0, 'architects', 0, 'name'], 7],
    ['a served state of no known kind', ['workspaces', 0, 'architects', 0, 'agentState', 'state'], 'sleeping'],
    ['an ask of no known kind', ['workspaces', 0, 'architects', 0, 'agentState', 'needsInput'], { kind: 'shout' }],
    ['a builder that is null', ['workspaces', 0, 'builders', 0], null],
    ['a builder with no worktree', ['workspaces', 0, 'builders', 0, 'worktreePath'], null],
    ['a plan phase with no id', ['workspaces', 0, 'builders', 0, 'planPhases', 0], { status: 'complete' }],
    ['a PR with a text number', ['workspaces', 0, 'builders', 0, 'pr', 'number'], '1'],
    ['a builder state with no since', ['workspaces', 0, 'builders', 0, 'agentState', 'since'], null],
    ['an estimate in text', ['workspaces', 0, 'builders', 0, 'estimate'], '40'],
  ])('refuses %s', (_name, path, value) => {
    const body = path === null ? value : withValue(fullAgents(), path, value);
    expect(isMachineAgentsReport(body)).toBe(false);
  });

  // Spec 2458: the builder's own estimate, a number or null; absent from a Tower older than it.
  it.each([
    ['a number', 40],
    ['null', null],
    ['absent', undefined],
  ])("accepts a builder's estimate that is %s", (_name, value) => {
    const report = withValue(fullAgents(), ['workspaces', 0, 'builders', 0, 'estimate'], value) as ReturnType<typeof fullAgents>;
    if (value === undefined) delete (report.workspaces[0].builders[0] as Partial<typeof report.workspaces[0]['builders'][0]>).estimate;
    expect('estimate' in report.workspaces[0].builders[0]).toBe(value !== undefined);
    expect(isMachineAgentsReport(report)).toBe(true);
  });

  // Issue #2492: each row's live terminal and harness, a string or absent (an older Tower, or none).
  const ROWS = [['architect', 'architects'], ['builder', 'builders']] as const;
  const FIELDS = ['terminalId', 'harness'] as const;
  describe.each(ROWS)('an %s row', (_kind, list) => {
    it.each(FIELDS)('accepts %s absent (an older Tower) and as a string', (field) => {
      const row = () => fullAgents().workspaces[0][list][0] as unknown as Record<string, unknown>;
      expect(field in row()).toBe(false);
      expect(isMachineAgentsReport(fullAgents())).toBe(true);
      expect(isMachineAgentsReport(withValue(fullAgents(), ['workspaces', 0, list, 0, field], 'term-1'))).toBe(true);
    });

    it.each(FIELDS.flatMap((field) => [[field, null], [field, 7], [field, { id: 'term-1' }]] as const))(
      'refuses %s that is %j', (field, value) => {
        expect(isMachineAgentsReport(withValue(fullAgents(), ['workspaces', 0, list, 0, field], value))).toBe(false);
      });
  });

  // Spec 2492: a builder's timing facts, each absent (an older Tower), null, or a time.
  describe.each(['estimateAt', 'estimateChangedAt', 'phaseSince'] as const)("a builder's %s", (field) => {
    it('is accepted absent, null, or as a time', () => {
      const report = fullAgents();
      delete (report.workspaces[0].builders[0] as unknown as Record<string, unknown>)[field];
      expect(isMachineAgentsReport(report)).toBe(true);
      expect(isMachineAgentsReport(withValue(fullAgents(), ['workspaces', 0, 'builders', 0, field], null))).toBe(true);
      expect(isMachineAgentsReport(withValue(fullAgents(), ['workspaces', 0, 'builders', 0, field], '2026-12-19T10:00:00.000Z'))).toBe(true);
    });

    it.each([['a number', 1766138400000], ['text that is no time', 'yesterday'], ['an object', {}]])('is refused as %s', (_name, value) => {
      expect(isMachineAgentsReport(withValue(fullAgents(), ['workspaces', 0, 'builders', 0, field], value))).toBe(false);
    });
  });
});

describe('the decisions read', () => {
  it('accepts the contract, every nullable field included', () => {
    expect(isMachineDecisionsReport(fullDecisions())).toBe(true);
  });

  it('accepts a read with no requests, as an older Tower or another Tower gives it (Spec 2269)', () => {
    const report = fullDecisions();
    for (const ws of report.workspaces) delete ws.requests;
    expect(isMachineDecisionsReport(report)).toBe(true);
  });

  it('accepts a read with nothing stuck, one from a Tower that sends no stuck terminals, and a cause and kind not known here (Spec 2294)', () => {
    expect(isMachineDecisionsReport({ ...fullDecisions(), machineManagerStuck: null })).toBe(true);
    const older = fullDecisions();
    delete older.machineManagerStuck;
    for (const ws of older.workspaces) delete ws.stuck;
    expect(isMachineDecisionsReport(older)).toBe(true);
    expect(isMachineDecisionsReport(withValue(fullDecisions(), ['workspaces', 3, 'stuck', 0, 'cause'], 'out-of-paper'))).toBe(true);
    expect(isMachineDecisionsReport(withValue(fullDecisions(), ['workspaces', 3, 'stuck', 0, 'kind'], 'printer'))).toBe(true);
  });

  it('takes the file problem of items outside ## Open, with their ids as a list of text (Issue #2437)', () => {
    const report = withValue(fullDecisions(), ['workspaces', 0, 'open', 'problems'], ['items-outside-open']);
    expect(isMachineDecisionsReport(report)).toBe(true);
    expect(isMachineDecisionsReport(withValue(report, ['workspaces', 0, 'open', 'outsideOpen'], ['main-1']))).toBe(true);
    expect(isMachineDecisionsReport(withValue(report, ['workspaces', 0, 'open', 'outsideOpen'], [5]))).toBe(false);
  });

  it('takes terminalOverTunnel as true or absent, and nothing else (Issue #2403)', () => {
    expect(isMachineDecisionsReport(withValue(fullDecisions(), ['workspaces', 3, 'terminalOverTunnel'], true))).toBe(true);
    for (const value of [false, 'true', 1, null]) {
      expect(isMachineDecisionsReport(withValue(fullDecisions(), ['workspaces', 3, 'terminalOverTunnel'], value))).toBe(false);
    }
  });

  it.each([
    ['no answer', null, null],
    ['stuck terminals that are no list', ['workspaces', 3, 'stuck'], null],
    ['a stuck terminal with no id', ['workspaces', 3, 'stuck', 0, 'id'], undefined],
    ['a stuck terminal with no reason', ['workspaces', 3, 'stuck', 0, 'why'], null],
    ['a stuck terminal whose start is no time', ['workspaces', 3, 'stuck', 0, 'since'], 'a while ago'],
    ['a stuck terminal whose held messages are no number', ['workspaces', 3, 'stuck', 0, 'heldMessages'], '3'],
    ['a stuck Machine Manager with no action', ['machineManagerStuck', 'action'], undefined],
    ['a workspace that is null', ['workspaces', 0], null],
    ['an open section with no items list', ['workspaces', 0, 'open', 'items'], 'none'],
    ['an item that is null', ['workspaces', 0, 'open', 'items', 0], null],
    ['an item with no id', ['workspaces', 0, 'open', 'items', 0, 'id'], null],
    ['an item whose stamp has no raw text', ['workspaces', 0, 'open', 'items', 0, 'stamp'], { instant: null }],
    ['an option that is null', ['workspaces', 0, 'open', 'items', 0, 'options', 0], null],
    ['an item with no ruling text', ['workspaces', 0, 'open', 'items', 0, 'currentRuling'], undefined],
    ['a Q&A entry that is null', ['workspaces', 0, 'open', 'items', 0, 'qa', 0], null],
    ['a Q&A entry of no known kind', ['workspaces', 0, 'open', 'items', 0, 'qa', 0, 'kind'], 'remark'],
    ['a question with no markdown', ['workspaces', 0, 'open', 'items', 0, 'qa', 0, 'markdown'], undefined],
    ['a question with no answered flag', ['workspaces', 0, 'open', 'items', 0, 'qa', 0, 'answered'], 'yes'],
    ['an answer with no name', ['workspaces', 0, 'open', 'items', 0, 'qa', 1, 'name'], null],
    ['an answer with no time', ['workspaces', 0, 'open', 'items', 0, 'qa', 1, 'time'], 5],
    ['a question whose number is not one', ['workspaces', 0, 'open', 'items', 0, 'qa', 2, 'number'], '1'],
    ['a question whose instant is not text', ['workspaces', 0, 'open', 'items', 0, 'qa', 2, 'instant'], 5],
    ['a question whose reason is not text', ['workspaces', 0, 'open', 'items', 0, 'qa', 2, 'deliveryReason'], { code: 'busy' }],
    ['an item whose questions go to no name', ['workspaces', 0, 'open', 'items', 0, 'questionTo'], 5],
    ['an item whose kind is not text', ['workspaces', 0, 'open', 'items', 0, 'kind'], 3],
    ['an item whose written kind is not text', ['workspaces', 0, 'open', 'items', 1, 'kindWritten'], ['urgent']],
    ['an item problem of no known kind', ['workspaces', 0, 'open', 'items', 2, 'problems'], ['odd']],
    ['an unconverted stamp with no known reason', ['workspaces', 0, 'open', 'items', 2, 'stamp', 'unconvertedReason'], 'late'],
    ['a time-only flag that is not true', ['workspaces', 0, 'open', 'items', 3, 'stamp', 'timeOnly'], false],
    ['a file problem of no known kind', ['workspaces', 0, 'open', 'problems'], ['on-fire']],
    ['a workspace with no file flag', ['workspaces', 1, 'hasFile'], 'no'],
    ['requests that are null', ['workspaces', 1, 'requests'], null],
    ['tracked requests that are not a list', ['workspaces', 2, 'requests', 'tracked'], {}],
    ['a tracked request that is null', ['workspaces', 2, 'requests', 'tracked', 0], null],
    ['a tracked time that is not text', ['workspaces', 2, 'requests', 'tracked', 0, 'trackedAt'], 5],
    ['requests with no open list', ['workspaces', 1, 'requests', 'open'], undefined],
    ['requests to no name', ['workspaces', 1, 'requests', 'to'], 5],
    ['requests with no workspace name', ['workspaces', 1, 'requests', 'workspaceName'], undefined],
    ['a request with no id', ['workspaces', 1, 'requests', 'open', 0, 'id'], undefined],
    ['a request waiting on nobody known', ['workspaces', 1, 'requests', 'open', 0, 'waitingOn'], 'builder'],
    ['a request whose thread entry is of no known kind', ['workspaces', 1, 'requests', 'open', 1, 'qa', 1, 'kind'], 'remark'],
  ])('refuses %s', (_name, path, value) => {
    const body = path === null ? value : withValue(fullDecisions(), path, value);
    expect(isMachineDecisionsReport(body)).toBe(false);
  });
});

/** A machine reading as `GET /api/machine` answers, with each field the view reads. */
const fullMachine = () => ({
  generatedAt: '2026-12-02T12:00:00.000Z',
  cpus: 18,
  load: { one: 5.6, five: 5, fifteen: 4 },
  loadReason: null,
  memory: { total: 64, available: null, availableBasis: 'test', availableReason: 'unreadable', free: 2, fleetRss: null, byWorkspace: null, reason: null },
  volumes: [{ path: '/', device: null, free: 148, total: null, reason: null, agentFarm: true, workspaces: [] }],
  workspaces: [{ path: '/w/codev', name: 'codev', running: true, openDecisions: null }, { path: '/w/off', name: 'off', running: false, openDecisions: 2 }],
  codevVersion: '3.3.8',
  harnesses: [{ name: 'claude', installed: true, signedIn: null, plan: 'max', reason: null }],
  machineManager: null,
});

describe('the machine reading (GET /api/machine), as the page hands it to the view', () => {
  it('accepts the contract, every nullable field the view reads included', () => {
    expect(isMachineStatus(fullMachine())).toBe(true);
    expect(isMachineStatus({ ...fullMachine(), load: null, loadReason: 'none kept' })).toBe(true);
    // Spec 2093: a harness's plan; a Tower from before it answers without one.
    expect(isMachineStatus(withValue(fullMachine(), ['harnesses', 0, 'plan'], null))).toBe(true);
    expect(isMachineStatus(withValue(fullMachine(), ['harnesses', 0, 'plan'], undefined))).toBe(true);
    // Issue #2295: the requests' counts, or none where they could not be read; an older Tower sends neither.
    expect(isMachineStatus(withValue(fullMachine(), ['workspaces', 0, 'openRequests'], { waiting: 1, responding: 2 }))).toBe(true);
    expect(isMachineStatus(withValue(fullMachine(), ['workspaces', 0, 'openRequests'], null))).toBe(true);
  });

  it('reads nothing of the load and memory, which the Machine charts take from the usage read (Spec 2093)', () => {
    expect(isMachineStatus({ ...fullMachine(), cpus: '18', load: { five: 5 }, memory: null })).toBe(true);
  });

  it.each([
    ['no answer', null, null],
    ['a volume list that is not a list', ['volumes'], {}],
    ['a volume with no path', ['volumes', 0, 'path'], undefined],
    ['a volume whose free space is text', ['volumes', 0, 'free'], '148'],
    ['no Codev version', ['codevVersion'], undefined],
    ['a Codev commit that is null', ['codevCommit'], null],
    ['a harness that is null', ['harnesses', 0], null],
    ['a harness whose sign-in is text', ['harnesses', 0, 'signedIn'], 'yes'],
    ['a harness whose plan is a number', ['harnesses', 0, 'plan'], 5],
    ['a workspace list that is not a list', ['workspaces'], 'none'],
    ['a workspace whose open decisions are text', ['workspaces', 1, 'openDecisions'], '2'],
    ['a workspace with no open-decisions count', ['workspaces', 0, 'openDecisions'], undefined],
    ['a workspace whose requests have no responding count', ['workspaces', 0, 'openRequests'], { waiting: 1 }],
  ])('refuses %s', (_name, path, value) => {
    const body = path === null ? value : withValue(fullMachine(), path, value);
    expect(isMachineStatus(body)).toBe(false);
  });
});

/** A usage read as `GET /api/machine/usage` answers (Spec 2093), with each field the view reads. */
const fullUsage = () => ({
  generatedAt: '2026-12-05T14:20:00.000Z',
  load: {
    since: '2026-12-05T09:12:00.000Z',
    bucketMinutes: 5,
    cpus: 18,
    memoryTotal: 64,
    loadReason: null,
    buckets: [
      { at: '2026-12-05T14:10:00.000Z', loadPeak: 6.2, memoryUsedPeak: 41 },
      { at: '2026-12-05T14:15:00.000Z', loadPeak: null, memoryUsedPeak: null },
    ],
    latest: { at: '2026-12-05T14:19:00.000Z', load: 6.2, memoryUsed: null },
  },
  usage: null,
  usageReason: 'not read: under a test',
});

/** The usage itself: the quota the Harnesses block reads, and the tokens and minutes the Workspaces table reads. */
const fullQuota = () => ({
  ...fullUsage(),
  usage: {
    rows: [
      { path: '/scratch/alpha', tokens: [{ harness: 'claude', input: 1200, cachedInput: 9000, output: 300 }], minutes: 108 },
      { path: null, tokens: [], minutes: 6 },
    ],
    tokens: {
      state: 'partial',
      asOf: '2026-12-05T14:20:00.000Z',
      sources: [
        { harness: 'claude', state: 'read', reason: null },
        { harness: 'codex', state: 'unreadable', reason: "could not list Codex's session records (EACCES)" },
        { harness: 'gemini', state: 'not-recorded', reason: 'Gemini keeps no session records Codev can read' },
      ],
    },
    time: { state: 'unsaved', since: '2026-12-05T09:12:00.000Z', reason: 'the record of your input could not be saved: disk full' },
    quota: [
      {
        harness: 'claude',
        state: 'refused',
        reason: 'Claude is limiting usage reads',
        nextTryAt: '2026-12-05T15:42:00.000Z',
        accounts: [
          {
            label: 'owner@example.com',
            current: true,
            plan: 'max',
            asOf: '2026-12-05T14:00:00.000Z',
            groups: [{ name: null, windows: [{ label: '5-hour', usedPercent: null, resetsAt: null }, { label: 'weekly', usedPercent: 58, resetsAt: '2026-12-08T09:00:00.000Z' }] }],
          },
        ],
      },
      { harness: 'gemini', state: 'off', reason: 'Quota reading is turned off', nextTryAt: null, accounts: [] },
    ],
  },
  usageReason: null,
});

describe('the usage read (GET /api/machine/usage, Spec 2093)', () => {
  it('accepts the contract, every nullable field the view reads included', () => {
    expect(isMachineUsageReport(fullUsage())).toBe(true);
    expect(isMachineUsageReport(withValue(fullUsage(), ['load', 'since'], null))).toBe(true);
    expect(isMachineUsageReport(withValue(fullUsage(), ['load', 'latest'], null))).toBe(true);
    expect(isMachineUsageReport(withValue(fullUsage(), ['load', 'loadReason'], 'Windows keeps no load averages'))).toBe(true);
    expect(isMachineUsageReport(fullQuota())).toBe(true);
    expect(isMachineUsageReport(withValue(fullQuota(), ['usage', 'quota', 0, 'accounts', 0, 'label'], null))).toBe(true);
    expect(isMachineUsageReport(withValue(fullQuota(), ['usage', 'quota', 0, 'accounts', 0, 'plan'], null))).toBe(true);
    expect(isMachineUsageReport(withValue(fullQuota(), ['usage', 'time', 'since'], null))).toBe(true);
    expect(isMachineUsageReport(withValue(fullQuota(), ['usage', 'time', 'reason'], null))).toBe(true);
    // Gemini's own sign-in (R8): absent, null, or a time.
    expect(isMachineUsageReport(withValue(fullQuota(), ['usage', 'quota', 1, 'signedInAt'], null))).toBe(true);
    expect(isMachineUsageReport(withValue(fullQuota(), ['usage', 'quota', 1, 'signedInAt'], '2026-12-05T14:00:00.000Z'))).toBe(true);
  });

  it.each([
    ['no answer', null, null],
    ['no generation time', ['generatedAt'], undefined],
    ['a generation time that is not a time', ['generatedAt'], 'now'],
    ['no load', ['load'], null],
    ['a bucket width of zero', ['load', 'bucketMinutes'], 0],
    ['a CPU count that is text', ['load', 'cpus'], '18'],
    ['no memory total', ['load', 'memoryTotal'], undefined],
    ['a "since" that is not a time', ['load', 'since'], 'yesterday'],
    ['a bucket list that is not a list', ['load', 'buckets'], {}],
    ['a bucket whose time is not a time', ['load', 'buckets', 0, 'at'], 'yesterday'],
    ['a bucket whose peak is text', ['load', 'buckets', 0, 'loadPeak'], '6.2'],
    ['a bucket with no memory peak', ['load', 'buckets', 1, 'memoryUsedPeak'], undefined],
    ['a latest sample whose load is text', ['load', 'latest', 'load'], 'high'],
    ['a usage that is a list', ['usage'], []],
    ['a usage reason that is a number', ['usageReason'], 1],
  ])('refuses %s', (_name, path, value) => {
    const body = path === null ? value : withValue(fullUsage(), path, value);
    expect(isMachineUsageReport(body)).toBe(false);
  });

  it.each([
    ['a usage with no quota', ['usage', 'quota'], undefined],
    ['a quota entry of no known state', ['usage', 'quota', 0, 'state'], 'throttled'],
    ['a next try that is not a time', ['usage', 'quota', 0, 'nextTryAt'], 'soon'],
    ['an own sign-in that is not a time', ['usage', 'quota', 1, 'signedInAt'], 'a minute ago'],
    ['an account whose reading has no time', ['usage', 'quota', 0, 'accounts', 0, 'asOf'], undefined],
    ['an account with no current flag', ['usage', 'quota', 0, 'accounts', 0, 'current'], 'yes'],
    ['a window whose share is text', ['usage', 'quota', 0, 'accounts', 0, 'groups', 0, 'windows', 1, 'usedPercent'], '58'],
    ['a window whose reset is not a time', ['usage', 'quota', 0, 'accounts', 0, 'groups', 0, 'windows', 1, 'resetsAt'], 'Tuesday'],
    ['a usage with no rows', ['usage', 'rows'], undefined],
    ['a row whose minutes are text', ['usage', 'rows', 0, 'minutes'], '108'],
    ['a row whose path is a number', ['usage', 'rows', 0, 'path'], 7],
    ['a usage with no time', ['usage', 'time'], undefined],
    ['a time of no known state', ['usage', 'time', 'state'], 'partial'],
    ['a time whose "since" is not a time', ['usage', 'time', 'since'], 'this morning'],
    ['a time whose reason is a number', ['usage', 'time', 'reason'], 0],
  ])('refuses %s', (_name, path, value) => {
    expect(isMachineUsageReport(withValue(fullQuota(), path, value))).toBe(false);
  });
});
