/**
 * Spec 2125 section 6: the three reads, as the receiving Tower projects them and the asking Tower
 * checks them (`peer/reads.ts`).
 *
 * - each answer has exactly section 6's keys, written out here from the spec, apart from the
 *   allowlist in codev-types, which is held to the same list;
 * - a sentinel in every field of the local reads that section 6 leaves out appears in no answer;
 * - strings are cleaned and cut, values outside their bound are dropped, long paths are counted in
 *   `unlisted`, and the entries come in section 6's order;
 * - what the projection writes, the asker's check takes, and the check names the first misfit by
 *   its path, never its value;
 * - pages: every page of a read past one answer is under the cap and the pages join to the read
 *   whole; a cursor that is forged, stale, or for another read or filter is refused, and one made
 *   before a restart still opens; a page resumes after what changed without skipping, and a
 *   decisions file edited between pages restarts its workspace; the asker's join rules;
 * - Issue #2435: a decision item's kind, recommended word and Impact line, and nothing else of its
 *   body, and both ways across Towers with and without them.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import {
  PEER_MAX_ANSWER_BYTES,
  PEER_READ_DECISION_KINDS,
  PEER_READ_MAX_CURSOR_CHARS,
  PEER_READ_RULES,
  type MachineAgentsReport,
  type MachineDecisionsReport,
  type PeerDecisionFollowup,
  type PeerReadName,
  type PeerReadPage,
  type PeerReadResult,
  type PeerReadRule,
  type ServedAgentState,
} from '@cluesmith/codev-types';
import { DIALOGS, FIRST_RUN_SCREENS, NO_INPUT_BOX_SCREEN, dialogGateDetail, firstRunGateDetail, isRecognisedScreen } from '@cluesmith/codev-sdk/hold-verdict';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import {
  READ_CURSOR_TTL_MS,
  ReadOutOfBound,
  ReadUnpageable,
  buildProjection,
  buildRead,
  fitsReadString,
  joinReadPages,
  openCursor,
  pageRead,
  projectAgents,
  projectDecisions,
  projectMachine,
  projectQuota,
  validateReadPage,
  type ReadProjection,
  type PeerReadSources,
} from '../peer/reads.js';
import { renderMachineAgents, renderMachineDecisions } from '../commands/machine-render.js';
import { readJson } from '../commands/machine.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { plainText } from '../servers/decisions/impact.js';
import { recommends } from '../../../../workspace-views/src/components/decisions/kinds.js';
import { readCursorKey } from '../peer/store.js';

import {
  RLO,
  SECTION_6_KEYS,
  SENTINEL,
  SINCE,
  ZWSP,
  agentsReport,
  attentionLogByWorkspace,
  attentionLogRecord,
  attentionLogSource,
  builderRow,
  covers,
  cp,
  decisionItem,
  decisionsReport,
  expectKeys,
  largeAgentsReport,
  largeDecisionsReport,
  largeMachineStatus,
  longDecisionItem,
  machineStatus,
  quotaReadings,
  s,
  servedState,
  stuckByWorkspace,
  stuckItem,
  stuckSource,
  type Keys,
} from './helpers/peer-read-fixtures.js';

// ---------------------------------------------------------------------------
// Section 6's keys, written out from the spec
// ---------------------------------------------------------------------------

/** When the quota read the sources below answer was asked (Issue #2452). */
const GENERATED_AT_FOR_QUOTA = '2026-12-09T09:00:00.000Z';

/** The pages' markers, written only where they apply. */
const PAGING_MARKS = new Set(['continued', 'restarted']);

/** The key set a rule describes: the pages' markers left out, any other optional field marked `?`. */
function keysOfRule(rule: PeerReadRule): Keys {
  if (rule.kind === 'object') {
    return Object.fromEntries(
      Object.entries(rule.fields).flatMap(([key, field]) =>
        PAGING_MARKS.has(key) ? [] : [[field.optional ? `${key}?` : key, keysOfRule(field)]],
      ),
    );
  }
  if (rule.kind === 'list') return rule.of.kind === 'object' ? [keysOfRule(rule.of)] : null;
  return null;
}

describe('the allowlist and the projections have exactly section 6 keys', () => {
  it('holds the codev-types allowlist to section 6: continued and restarted mark pages, and needsInput is optional', () => {
    for (const read of ['machine', 'agents', 'decisions', 'quota'] as const) expect(keysOfRule(PEER_READ_RULES[read]), read).toEqual(SECTION_6_KEYS[read]);
    // Issue #2191: a Tower older than it sends no needsInput, and its read still checks.
    const agentState = PEER_READ_RULES.agents.fields.workspaces.of.fields.builders.of.fields.agentState;
    expect(agentState.fields.needsInput).toMatchObject({ optional: true });
    expect(PEER_READ_RULES.agents.fields.workspaces.of.fields.architects.of.fields.agentState).toBe(agentState);
    expect(Object.keys(PEER_READ_RULES.agents.fields.workspaces.of.fields).filter((key) => key === 'continued')).toEqual(['continued']);
    expect(PEER_READ_RULES.decisions.fields.workspaces.of.fields.continued).toMatchObject({ optional: true });
    expect(PEER_READ_RULES.decisions.fields.workspaces.of.fields.restarted).toMatchObject({ optional: true });
  });

  it('answers each read with exactly those keys, every list and object of them present at least once', () => {
    const results = {
      machine: projectMachine(machineStatus()),
      agents: projectAgents(agentsReport(), null, stuckByWorkspace()),
      decisions: projectDecisions(decisionsReport(), null, attentionLogByWorkspace(), new Map([
        ['/w/a', []],
        ['/w/b', [{
          id: 'followup.00000001', architect: 'review', title: 'Migration check', owes: 'Send a result',
          dueAt: SINCE, openedAt: SINCE, latestNewsAt: SINCE,
        }]],
      ])),
      quota: projectQuota(SINCE, quotaReadings()),
    };
    for (const read of ['machine', 'agents', 'decisions', 'quota'] as const) {
      const result = results[read] as unknown as Record<string, unknown>;
      expect(Object.keys(result).sort()).toEqual(['read', 'unlisted', read].sort());
      expect(result.read).toBe(read);
      expect(result.unlisted).toBe(0);
      expectKeys(SECTION_6_KEYS[read], result[read], read);
      expect(covers(SECTION_6_KEYS[read], result[read]), `${read} covers every key`).toBe(true);
    }
  });

  it('carries no field section 6 leaves out: a sentinel in each appears in no answer', () => {
    const answers = [
      projectMachine(machineStatus()),
      projectAgents(agentsReport(), null, stuckByWorkspace()),
      projectDecisions(decisionsReport(), null, attentionLogByWorkspace()),
      projectQuota(SINCE, quotaReadings()),
    ];
    for (const answer of answers) expect(JSON.stringify(answer)).not.toContain(SENTINEL);
    // The test is not vacuous: each local read holds sentinels, and the answers hold their values.
    for (const local of [machineStatus(), agentsReport(), decisionsReport(), quotaReadings()]) expect(JSON.stringify(local)).toContain(SENTINEL);
    expect(answers[1]).toMatchObject({ agents: { workspaces: [{ path: '/w/a', unreadable: false }, { path: '/w/b', unreadable: true }] } });
  });

  it('leaves shells out of the machine read, and of the served state all but its state, since and what it waits on by kind', () => {
    const machine = projectMachine(machineStatus()) as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    const agents = machine.machine.workspaces.find((w) => w.path === '/w/b')!.agents;
    expect(agents.map((a) => a.kind)).toEqual(['architect', 'architect', 'builder', 'builder']);
    const read = projectAgents(agentsReport()) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    const b = read.agents.workspaces.find((w) => w.path === '/w/b')!;
    // The served tool and summary are not carried: a permission prompt reads as its kind alone.
    expect(b.architects.find((a) => a.name === 'zed')!.agentState).toEqual({
      state: 'needs-input',
      since: SINCE,
      needsInput: { kind: 'permission', screen: null },
    });
    expect(b.builders.find((x) => x.id === 'builder-b')!.pr).toEqual({ number: 7, merged: false });
  });

  it('takes an item\'s askedAt from its stamp\'s instant, and items null where the file is absent', () => {
    const read = projectDecisions(decisionsReport()) as Extract<ReturnType<typeof projectDecisions>, { read: 'decisions' }>;
    expect(read.decisions.workspaces).toEqual([
      { path: '/w/a', name: 'a', hasFile: false, items: null },
      {
        path: '/w/b',
        name: 'b',
        hasFile: true,
        items: [
          { id: 'z-1', question: 'Ship it?', currentRuling: '', askedAt: '2026-12-01T10:00:00.000Z', kind: 'decision', recommended: 'ship', impact: 'it ships tonight.' },
          { id: 'a-2', question: 'Merge it?', currentRuling: 'yes', askedAt: null, kind: 'decision', recommended: 'ship', impact: null },
        ],
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Cleaning and bounds
// ---------------------------------------------------------------------------

describe('cleaning and bounds, by field rule', () => {
  it('removes the excluded code points from a workspace name and a question', () => {
    const report = decisionsReport();
    report.workspaces[0].name = `b${RLO}x${ZWSP}`;
    report.workspaces[0].open!.items[0].question = `Ship${RLO} it?${cp(0x0a)}`;
    const read = projectDecisions(report) as Extract<ReturnType<typeof projectDecisions>, { read: 'decisions' }>;
    const b = read.decisions.workspaces.find((w) => w.path === '/w/b')!;
    expect(b.name).toBe('bx');
    expect(b.items![0].question).toBe('Ship it?');
  });

  it('cuts a question of 1 200 code points to 1 000, the last of them "…", and a ruling the same way', () => {
    const report = decisionsReport();
    report.workspaces[0].open!.items[0].question = cp(0x1f600).repeat(1_200);
    report.workspaces[0].open!.items[0].currentRuling = 'r'.repeat(1_001);
    const read = projectDecisions(report) as Extract<ReturnType<typeof projectDecisions>, { read: 'decisions' }>;
    const item = read.decisions.workspaces.find((w) => w.path === '/w/b')!.items![0];
    expect(Array.from(item.question)).toHaveLength(1_000);
    expect(item.question.endsWith('…')).toBe(true);
    expect(item.question.startsWith(cp(0x1f600).repeat(999))).toBe(true);
    expect(Array.from(item.currentRuling)).toHaveLength(1_000);
    expect(item.currentRuling).toBe(`${'r'.repeat(999)}…`);
  });

  it('leaves out a workspace or volume whose path is over 1 024 bytes, and counts it in unlisted', () => {
    const long = `/w/${'é'.repeat(511)}`; // 3 + 1 022 bytes
    expect(Buffer.byteLength(long)).toBe(1_025);
    const status = machineStatus();
    status.workspaces.push({ ...status.workspaces[1], path: long, name: 'long' });
    status.volumes.push({ ...status.volumes[0], path: long });
    const machine = projectMachine(status);
    expect(machine.unlisted).toBe(2);
    expect(JSON.stringify(machine)).not.toContain('éé');

    const agents = agentsReport();
    agents.workspaces.push({ ...agents.workspaces[1], path: long });
    expect(projectAgents(agents).unlisted).toBe(1);
    const decisions = decisionsReport();
    decisions.workspaces.push({ ...decisions.workspaces[1], path: long });
    expect(projectDecisions(decisions).unlisted).toBe(1);

    const atBound = `/w/${'é'.repeat(510)}x`; // 1 024 bytes: listed
    expect(Buffer.byteLength(atBound)).toBe(1_024);
    const listed = agentsReport();
    listed.workspaces.push({ ...listed.workspaces[1], path: atBound });
    expect(projectAgents(listed).unlisted).toBe(0);
  });

  it('lists at most 16 volumes, counting the rest in unlisted', () => {
    const status = machineStatus();
    status.volumes = Array.from({ length: 18 }, (_, i) => ({ ...status.volumes[0], path: `/v${i}` }));
    const machine = projectMachine(status) as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    expect(machine.machine.volumes).toHaveLength(16);
    expect(machine.unlisted).toBe(2);
  });

  it('drops a value outside its bound: a nullable one becomes null, else its entry is left out', () => {
    const status = machineStatus();
    status.workspaces[0].repository = `https://example.com/${'r'.repeat(2_048)}`;
    status.load = { one: -1, five: 1, fifteen: 1 };
    status.harnesses[0].checkedAt = 'yesterday';
    const machine = projectMachine(status) as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    expect(machine.machine.workspaces.find((w) => w.path === '/w/b')!.repository).toBeNull();
    expect(machine.machine.load).toBeNull();
    expect(machine.machine.harnesses[0].checkedAt).toBeNull();

    const report = agentsReport();
    const builders = report.workspaces[0].builders;
    builders.push(builderRow('builder-c', { progress: 101 }));
    builders.push(builderRow('builder-d', { phase: 'p'.repeat(257) }));
    builders.push(builderRow('builder-e', { agentState: servedState('e', { since: 'not a time' }) }));
    builders.push(builderRow('builder-f', { issueId: '' }));
    const read = projectAgents(report) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    const kept = read.agents.workspaces.find((w) => w.path === '/w/b')!.builders;
    expect(kept.map((b) => b.id)).toEqual(['builder-a', 'builder-b', 'builder-d', 'builder-e', 'builder-f']);
    expect(kept.find((b) => b.id === 'builder-d')!.phase).toBeNull();
    expect(kept.find((b) => b.id === 'builder-e')!.agentState).toBeNull();
    // An empty issue id is outside the bound of a name, and the field is nullable.
    expect(kept.find((b) => b.id === 'builder-f')!.issueId).toBeNull();
    // A builder left out of a workspace is not a workspace left out.
    expect(read.unlisted).toBe(0);
  });

  it('lists a builder porch does not drive, its protocol and phases null, never leaves it out', () => {
    // The overview reports a soft-mode builder (a task-* or worktree-* worktree, or one whose
    // status.yaml is not written yet) with the empty string for all three.
    const report = agentsReport();
    report.workspaces[0].builders.push(builderRow('task-tidy', { issueId: null, protocol: '', phase: '', protocolPhase: '' }));
    const read = projectAgents(report) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    const soft = read.agents.workspaces.find((w) => w.path === '/w/b')!.builders.find((b) => b.id === 'task-tidy');
    expect(soft).toMatchObject({ id: 'task-tidy', issueId: null, protocol: null, phase: null, protocolPhase: null });
    // The asking Tower takes it as sent.
    const sent = JSON.parse(JSON.stringify(read.agents));
    expect(validateReadPage('agents', sent)).toEqual({ ok: true, object: sent });
  });

  it('writes a time with a zone as its UTC instant', () => {
    const status = machineStatus();
    status.harnesses[0].checkedAt = '2026-12-09T12:00:00+02:00';
    status.machineManager.since = '2026-12-09T12:00Z';
    const machine = projectMachine(status) as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    expect(machine.machine.harnesses[0].checkedAt).toBe('2026-12-09T10:00:00.000Z');
    expect(machine.machine.machineManager.since).toBe('2026-12-09T12:00:00.000Z');
  });

  it('fails the read rather than send a machine-wide value outside its bound, naming the field and not its value', () => {
    const status = machineStatus();
    status.codevVersion = 'v'.repeat(65);
    expect(() => projectMachine(status)).toThrow(new ReadOutOfBound('machine.codevVersion'));
    const manager = machineStatus();
    manager.machineManager.since = '2026-02-30T00:00:00.000Z';
    expect(() => projectMachine(manager)).toThrow(new ReadOutOfBound('machine.machineManager.since'));
    const report = agentsReport();
    report.generatedAt = 'now';
    expect(() => projectAgents(report)).toThrow(new ReadOutOfBound('agents.generatedAt'));
    expect(new ReadOutOfBound('agents.generatedAt').message).not.toContain('now');
  });

  it('refuses a time that does not exist rather than move it: never 30 February, never 24:00', () => {
    for (const time of ['2026-02-30T00:00:00Z', '2026-02-29T00:00:00Z', '2026-04-31T10:00:00.000Z', '2026-12-09T24:00:00Z', '2026-12-09T23:60:00Z', '2026-13-01T00:00:00Z', '2026-00-10T00:00:00Z']) {
      expect(fitsReadString('instant', time), time).toBe(false);
    }
    for (const time of ['2024-02-29T00:00:00Z', '2026-12-31T23:59:59.999Z', '2000-02-29T12:00:00Z']) expect(fitsReadString('instant', time), time).toBe(true);
    // At the receiving Tower, a nullable time that does not exist is null, zoned or not, never another date.
    const status = machineStatus();
    status.harnesses[0].checkedAt = '2026-02-30T12:00:00+02:00';
    const machine = projectMachine(status) as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    expect(machine.machine.harnesses[0].checkedAt).toBeNull();
    // At the asking Tower, the page is refused at that field.
    const object = JSON.parse(JSON.stringify(projectMachine(machineStatus()))).machine;
    object.harnesses[0].checkedAt = '2026-02-30T00:00:00Z';
    expect(validateReadPage('machine', object)).toEqual({ ok: false, field: 'machine.harnesses[0].checkedAt' });
  });
});

// ---------------------------------------------------------------------------
// Order, and a read narrowed to one workspace
// ---------------------------------------------------------------------------

describe("section 6's order", () => {
  it('orders workspaces by path in byte order, architects main first, builders by id, items in file order', () => {
    const paths = ['/w/é', '/w/b', '/w/Z', '/w/a'];
    const report = agentsReport();
    report.workspaces = paths.map((path, i) => ({ ...report.workspaces[i % 2], path }));
    report.workspaces[0].architects = [
      { name: 'zed', tabId: 't', agentState: null, lastDataAt: null },
      { name: 'Ana', tabId: 't', agentState: null, lastDataAt: null },
      { name: 'main', tabId: 't', agentState: null, lastDataAt: null },
    ];
    report.workspaces[0].builders = [builderRow('spir-9'), builderRow('bugfix-2'), builderRow('spir-10')];
    const read = projectAgents(report) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    // Byte order, not locale order: upper case before lower, "é" after "z".
    expect(read.agents.workspaces.map((w) => w.path)).toEqual(['/w/Z', '/w/a', '/w/b', '/w/é']);
    const first = read.agents.workspaces.find((w) => w.path === '/w/é')!;
    expect(first.architects.map((a) => a.name)).toEqual(['main', 'Ana', 'zed']);
    expect(first.builders.map((b) => b.id)).toEqual(['bugfix-2', 'spir-10', 'spir-9']);

    const machine = projectMachine(machineStatus()) as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    expect(machine.machine.workspaces.map((w) => w.path)).toEqual(['/w/a', '/w/b']);
    expect(machine.machine.workspaces[1].agents.map((a) => a.id)).toEqual(['main', 'zed', 'builder-a', 'builder-b']);
    expect(machine.machine.memory.byWorkspace!.map((w) => w.workspace)).toEqual(['/w/a', '/w/b']);
    expect(machine.machine.volumes[0].workspaces).toEqual(['/w/a', '/w/b']);

    const decisions = projectDecisions(decisionsReport()) as Extract<ReturnType<typeof projectDecisions>, { read: 'decisions' }>;
    expect(decisions.decisions.workspaces[1].items!.map((item) => item.id)).toEqual(['z-1', 'a-2']);
  });

  it('narrows to one workspace: its per-workspace lists hold only it, the machine-wide fields are whole', () => {
    const machine = projectMachine(machineStatus(), '/w/a') as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    expect(machine.machine.workspaces.map((w) => w.path)).toEqual(['/w/a']);
    expect(machine.machine.memory.byWorkspace).toEqual([{ workspace: '/w/a', rss: 2 }]);
    expect(machine.machine.volumes).toEqual([{ path: '/', free: 1, total: 2, agentFarm: true, workspaces: ['/w/a'] }]);
    expect(machine.machine).toMatchObject({ codevVersion: '4.0.0', cpus: 8, machineManager: { state: 'running' } });
    expect(machine.unlisted).toBe(0);
    expect((projectAgents(agentsReport(), '/w/b') as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>).agents.workspaces.map((w) => w.path)).toEqual(['/w/b']);
    expect((projectDecisions(decisionsReport(), '/w/a') as Extract<ReturnType<typeof projectDecisions>, { read: 'decisions' }>).decisions.workspaces).toEqual([
      { path: '/w/a', name: 'a', hasFile: false, items: null },
    ]);
  });

  it('builds a read from its own source only', async () => {
    const asked: string[] = [];
    const sources: PeerReadSources = {
      machine: async () => (asked.push('machine'), machineStatus()),
      agents: async () => (asked.push('agents'), agentsReport()),
      stuck: async (paths) => (asked.push('stuck'), stuckSource(paths)),
      decisions: async () => (asked.push('decisions'), decisionsReport()),
      quota: async () => (asked.push('quota'), { generatedAt: GENERATED_AT_FOR_QUOTA, quota: quotaReadings() }),
      attentionLog: (paths, since) => (asked.push('attentionLog'), attentionLogSource(paths, since)),
      workspaceNamed: () => null,
    };
    expect((await buildRead(sources, 'decisions', '/w/b')).read).toBe('decisions');
    // Issue #2449: and Tower's Attention log, which the decisions read alone takes.
    expect(asked).toEqual(['decisions', 'attentionLog']);
  });
});

// ---------------------------------------------------------------------------
// Issue #2191: what a needs-input agent waits on crosses by identifiers only
// ---------------------------------------------------------------------------

describe('Issue #2191: what a needs-input agent waits on crosses as identifiers, never as screen text', () => {
  const ACCOUNT_WORDS = 'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal';

  /** The agents read of one workspace whose one builder is served `needsInput`. */
  function readOf(needsInput: NonNullable<ServedAgentState['needsInput']>) {
    const report = agentsReport();
    report.workspaces = [{ ...report.workspaces[0], builders: [builderRow('builder-x', { agentState: servedState('x', { needsInput }) })] }];
    const read = projectAgents(report) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    return { needsInput: read.agents.workspaces[0].builders[0].agentState!.needsInput, json: JSON.stringify(read) };
  }

  it("carries a recognised dialog by its id, and none of the words Tower serves for it", () => {
    const { needsInput, json } = readOf({ kind: 'dialog', summary: ACCOUNT_WORDS, screen: 'dialog:account' });
    expect(needsInput).toEqual({ kind: 'dialog', screen: 'dialog:account' });
    expect(json).not.toContain('which account');
    expect(readOf({ kind: 'dialog', summary: 'waiting for you to sign in', screen: 'sign-in' }).needsInput).toEqual({ kind: 'dialog', screen: 'sign-in' });
  });

  it('carries no screen id outside the fixed set Tower knows: screen text, an unknown id, none at all', () => {
    for (const screen of ['Exit Claude Code', 'dialog:unknown', SENTINEL, undefined]) {
      const { needsInput, json } = readOf({ kind: 'dialog', summary: s('dialog-summary'), ...(screen === undefined ? {} : { screen }) });
      expect(needsInput).toEqual({ kind: 'dialog', screen: null });
      expect(json).not.toContain(SENTINEL);
    }
  });

  it("never carries a reported permission's tool or summary, which quote a command or a path", () => {
    const { needsInput, json } = readOf({ kind: 'permission', tool: s('tool'), summary: `rm -rf /home/${s('summary')}`, screen: 'dialog:account' });
    expect(needsInput).toEqual({ kind: 'permission', screen: null });
    expect(json).not.toContain(SENTINEL);
    expect(json).not.toContain('rm -rf');
  });

  it('carries nothing of it for an agent that is not at needs-input', () => {
    const report = agentsReport();
    const working = servedState('w', { state: 'working', needsInput: { kind: 'dialog', summary: s('stale'), screen: 'dialog:account' } });
    report.workspaces = [{ ...report.workspaces[0], builders: [builderRow('builder-w', { agentState: working })] }];
    const read = projectAgents(report) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    expect(read.agents.workspaces[0].builders[0].agentState).toEqual({ state: 'working', since: SINCE });
  });

  it('Issue #2336: an agent with only a background task running is idle on another machine and in `afx machine`', () => {
    const report = agentsReport();
    const idle = servedState('w', { state: 'idle', backgroundWork: true, needsInput: undefined });
    report.workspaces = [{ ...report.workspaces[0], builders: [builderRow('builder-w', { agentState: idle })] }];
    const read = projectAgents(report) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    // The state alone: the detail is not in what one machine tells another.
    expect(read.agents.workspaces[0].builders[0].agentState).toEqual({ state: 'idle', since: SINCE });
    const lines = renderMachineAgents(read.agents);
    expect(lines.slice(lines.indexOf('    builders:'))[1]).toMatch(/^ {6}builder-w: .*\bidle\b/);
    expect(lines.join('\n')).not.toContain('working');
  });

  it('bounds a screen id as an identifier: lowercase words joined by : or -, at most 64 bytes', () => {
    // Every id Tower can send, from the fixed set itself (CMAP): one that did not fit would make the
    // asking Tower refuse the whole agents page.
    const ids = [...FIRST_RUN_SCREENS.map(firstRunGateDetail), ...DIALOGS.map(dialogGateDetail)];
    expect(ids.length).toBeGreaterThanOrEqual(6);
    for (const id of ids) {
      expect(isRecognisedScreen(id), id).toBe(true);
      expect(fitsReadString('screen', id), id).toBe(true);
    }
    // Issue #2214: sent too, though it names no recognised screen.
    expect(isRecognisedScreen(NO_INPUT_BOX_SCREEN)).toBe(false);
    expect(fitsReadString('screen', NO_INPUT_BOX_SCREEN)).toBe(true);
    for (const text of ['', 'waiting at a dialog', 'Exit', 'dialog:', ':account', 'a'.repeat(65), `dialog${ZWSP}`]) {
      expect(fitsReadString('screen', text), JSON.stringify(text)).toBe(false);
    }
  });

  it("the asker refuses screen text where an id belongs, drops any text field beside the ids, and takes an older Tower's read without them", () => {
    const page = (needsInput: unknown) => {
      const report = agentsReport();
      report.workspaces = [{ ...report.workspaces[0], builders: [builderRow('builder-x', { agentState: servedState('x') })] }];
      const object = JSON.parse(JSON.stringify((projectAgents(report) as { agents: unknown }).agents));
      const agentState = object.workspaces[0].builders[0].agentState;
      if (needsInput === undefined) delete agentState.needsInput;
      else agentState.needsInput = needsInput;
      return object;
    };
    const field = 'agents.workspaces[0].builders[0].agentState.needsInput';
    expect(validateReadPage('agents', page({ kind: 'dialog', screen: 'waiting at a Claude Code dialog' }))).toEqual({ ok: false, field: `${field}.screen` });
    expect(validateReadPage('agents', page({ kind: 'screen-text', screen: null }))).toEqual({ ok: false, field: `${field}.kind` });
    const smuggled = validateReadPage('agents', page({ kind: 'dialog', screen: 'dialog:account', summary: s('smuggled'), words: s('words') }));
    expect(smuggled.ok).toBe(true);
    expect(JSON.stringify(smuggled)).not.toContain(SENTINEL);
    const older = validateReadPage('agents', page(undefined));
    expect(older.ok && older.object.workspaces[0].builders[0].agentState).toEqual({ state: 'needs-input', since: SINCE });
  });
});

// ---------------------------------------------------------------------------
// Issue #2435: an item's kind, recommended word and Impact line
// ---------------------------------------------------------------------------

describe("Issue #2435: a decision item's kind, recommended word and Impact line cross, and nothing else of its body", () => {
  const FILE = [
    '# Decisions',
    '',
    '## Open',
    '',
    '### main-1 · 2026-12-01 01:00 UTC · Ship the cache?',
    '',
    '- **Impact:** the **page** loads in [half the time](https://example.com/MARKERLINKADDRESS), with `cache=*on*`.',
    '  It stays on for _every_ workspace.',
    '- **Context:** MARKERCONTEXT',
    '- **Recommendation (hub):** `yes`, MARKERRECOMMENDATION',
    '- **Links:** [MARKERLINKS](https://example.com/MARKERLINKSADDRESS)',
    '- **You asked (2026-12-01 02:00 UTC):** MARKERASKED',
    "- **Hub's answer (2026-12-01 03:00 UTC):** MARKERANSWER",
    '',
    '**Your word:** `yes` = ship it / `no` = wait',
    '',
    '### main-2 · 2026-12-01 01:00 UTC · The cache halved page time',
    '',
    '**Kind:** information',
    '',
    '- **Impact:** pages load in half the time.',
    '',
    '**Your word:** `seen` = noted',
    '',
    '### main-3 · 2026-12-01 01:00 UTC · Sign in to the forge',
    '',
    '**Kind:** task',
    '',
    '- **Context:** no Impact on this one.',
    '',
    '**Your word:** `done` = signed in / `cannot` = say why',
    '',
    '### main-4 · 2026-12-01 01:00 UTC · The nightly backup fails',
    '',
    '**Kind:** operational',
    '',
    `- **Impact:** ${cp(0x1f600).repeat(600)}`,
    '',
    '**Your word:** `retry` = run it again / `skip` = wait for tomorrow',
    '',
  ].join('\n');
  const MARKERS = ['MARKERLINKADDRESS', 'MARKERCONTEXT', 'MARKERRECOMMENDATION', 'MARKERLINKS', 'MARKERASKED', 'MARKERANSWER'];

  /** The local decisions read of one workspace `/w/b` whose file is `text`, as the real parser gives it. */
  function reportOf(text: string): MachineDecisionsReport {
    const { ruledMarkdown: _ruled, requests: _requests, stuck: _stuck, ...open } = toDecisionsDocument(parseDecisions(text), 'decisions.md');
    return { generatedAt: SINCE, workspaces: [{ path: '/w/b', name: 'b', hasFile: true, filePath: 'decisions.md', open, reason: null }] };
  }
  const itemsOf = (result: PeerReadResult) => (result as Extract<PeerReadResult, { read: 'decisions' }>).decisions.workspaces[0].items!;
  /** The one page of the read, as the receiving Tower answers it. */
  const pageJsonOf = (result: PeerReadResult) =>
    pageRead({ result, fileVersions: new Map() }, { workspace: null, position: null, key: randomBytes(32), now: Date.UTC(2026, 11, 9), asker: 'tower-x' }).json;

  it('carries each item\'s kind, its recommended word on a decision or operational item alone, and its Impact as plain text, or null', () => {
    const [ship, seen, task, backup] = itemsOf(projectDecisions(reportOf(FILE)));
    expect(ship).toMatchObject({
      kind: 'decision',
      recommended: 'yes',
      impact: 'the page loads in half the time, with cache=*on*. It stays on for every workspace.',
    });
    // An information item's or a task's words are not a choice: no recommended word, as the tab shows none.
    expect(seen).toMatchObject({ kind: 'information', recommended: null, impact: 'pages load in half the time.' });
    expect(task).toMatchObject({ kind: 'task', recommended: null, impact: null });
    expect(backup).toMatchObject({ kind: 'operational', recommended: 'retry' });
  });

  it('gives a recommended word on exactly the kinds the Decisions tab badges one on', () => {
    const report = decisionsReport();
    report.workspaces = [report.workspaces[0]];
    report.workspaces[0].open!.items = PEER_READ_DECISION_KINDS.map((kind) => ({ ...decisionItem(`k-${kind}`, kind, '', null), kind }));
    const items = itemsOf(projectDecisions(report));
    expect(items.map((item) => item.kind)).toEqual(PEER_READ_DECISION_KINDS);
    for (const item of items) expect(item.recommended, item.kind).toBe(recommends(item.kind!) ? 'ship' : null);
  });

  it('cuts an Impact past 500 code points to 500, the last "…", never inside a code point', () => {
    const impact = itemsOf(projectDecisions(reportOf(FILE)))[3].impact!;
    expect(Array.from(impact)).toHaveLength(500);
    expect(impact).toBe(`${cp(0x1f600).repeat(499)}…`);
    expect(validateReadPage('decisions', JSON.parse(pageJsonOf(projectDecisions(reportOf(FILE)))).decisions).ok).toBe(true);
  });

  it('writes markdown as plain text: emphasis and backticks removed, a link\'s words kept and its address dropped', () => {
    expect(plainText('**bold**, __bold__, *it*, _it_, ~~gone~~ and `a*b*c`')).toBe('bold, bold, it, it, gone and a*b*c');
    expect(plainText('see [the `x` flag](https://example.com/a "title") and ![a chart](chart.png) and [ref words][ref]')).toBe(
      'see the x flag and a chart and ref words',
    );
    expect(plainText('snake_case_name, 2 * 3 * 4, \\*not bold\\*, <https://example.com/x>')).toBe('snake_case_name, 2 * 3 * 4, *not bold*, https://example.com/x');
  });

  it('carries nothing of Context, the recommendation, Links or the answers: a marker in each is absent from the page', () => {
    const report = reportOf(FILE);
    // Not vacuous: the local read holds every marker.
    for (const marker of MARKERS) expect(JSON.stringify(report), marker).toContain(marker);
    const page = pageJsonOf(projectDecisions(report));
    for (const marker of MARKERS) expect(page, marker).not.toContain(marker);
  });

  it('ends the Impact at a nested block: a list item, a quote, a second Impact or a reference definition under it never crosses', () => {
    const body = (lines: string[]) =>
      ['# Decisions', '', '## Open', '', '### main-1 · 2026-12-01 01:00 UTC · Ship?', '', ...lines, '', '**Your word:** `yes` = ship / `no` = wait', ''].join('\n');
    const nested = [
      ['  - **Context:** MARKERNESTED'],
      ['  * MARKERSTAR'],
      ['  1. MARKERORDERED'],
      ['  2) MARKERORDERED'],
      ['  > MARKERQUOTE'],
      ['  - **Impact:** MARKERSECOND'],
      ['  - **You asked (2026-12-01 02:00 UTC):** MARKERASKED'],
      ['  [ref]: https://example.com/MARKERREFDEF'],
      ['    ```', '    MARKERFENCE', '    ```'],
    ];
    for (const lines of nested) {
      const report = reportOf(body(['- **Impact:** it ships.', '  It stays on.', ...lines, '  MARKERAFTER']));
      expect(JSON.stringify(report), lines[0]).toMatch(/MARKER/);
      const [item] = itemsOf(projectDecisions(report));
      expect(item.impact, lines[0]).toBe('it ships. It stays on.');
      expect(pageJsonOf(projectDecisions(report)), lines[0]).not.toMatch(/MARKER/);
    }
    // An item whose bullets are all indented: the Impact's siblings are not its continuation.
    const indented = reportOf(body(['  - **Impact:** it ships.', '  - **Context:** MARKERSIBLING', '  - **Links:** [x](https://example.com/MARKERLINK)']));
    expect(itemsOf(projectDecisions(indented))[0].impact).toBe('it ships.');
    expect(pageJsonOf(projectDecisions(indented))).not.toMatch(/MARKER/);
  });

  it("drops a link's whole address: balanced parentheses, an <…> destination, and a title", () => {
    expect(plainText('[words](https://example.com/(private)SECRET) after')).toBe('words after');
    expect(plainText('[words](<https://example.com/a b)SECRET>) after')).toBe('words after');
    expect(plainText('[words](https://example.com/SECRET "a (title") after')).toBe('words after');
    expect(plainText("[words](https://example.com/SECRET 'title') and [more](https://example.com/SECRET (title)) after")).toBe('words and more after');
    expect(plainText('![chart](chart.png?SECRET=(1)) and [empty]() after')).toBe('chart and empty after');
    // Brackets or an image inside a link's words.
    expect(plainText('[see [RFC] note](https://example.com/SECRET) and [![alt](img.png)](https://example.com/SECRET) after')).toBe('see RFC note and alt after');
    expect(plainText('[it works!](https://example.com/SECRET) after')).toBe('it works! after');
    // A `(` that opens no link is the author's text.
    expect(plainText('a [note] (see below) after')).toBe('a note (see below) after');
  });

  it('lets no control character or escape sequence of an Impact or recommended word reach the page or the terminal', () => {
    const ESC = cp(0x1b);
    const CSI = cp(0x9b);
    const OSC = `${ESC}]0;title${cp(0x07)}`;
    const text = FILE.replace('the **page** loads', `the ${ESC}[31mpage${ESC}[0m ${CSI}2J${OSC}${RLO}loads`).replace('`yes` = ship it', `\`y${ESC}[1mes\` = ship it`);
    const result = projectDecisions(reportOf(text));
    const [item] = itemsOf(result);
    const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
    // ESC, CSI, BEL and the override are gone; what is left of each sequence is printable.
    expect(item.impact).toMatch(/^the .*page.*loads in half the time/);
    expect(item.impact).not.toMatch(CONTROLS);
    expect(item.recommended).toBe('y[1mes');
    const page = pageJsonOf(result);
    // Every code point the read excludes: C0 (ESC, BEL), DEL and C1 (CSI), the bidi controls.
    expect(page).not.toMatch(CONTROLS);
    expect(page).not.toMatch(/\\u00[01][0-9a-f]|\\u007f|\\u00[89][0-9a-f]/i);
    const checked = validateReadPage('decisions', JSON.parse(page).decisions);
    expect(checked.ok).toBe(true);
    const lines = renderMachineDecisions((checked as Extract<typeof checked, { ok: true }>).object);
    expect(lines).toContain('      recommended: y[1mes');
    for (const line of lines) expect(line).not.toMatch(CONTROLS);
    // A Tower that sends one anyway has its page refused whole, the field named.
    const forged = JSON.parse(page).decisions;
    forged.workspaces[0].items[0].impact = `the ${ESC}[31mpage`;
    expect(validateReadPage('decisions', forged)).toEqual({ ok: false, field: 'decisions.workspaces[0].items[0].impact' });
    forged.workspaces[0].items[0].impact = null;
    forged.workspaces[0].items[0].recommended = `y${CSI}es`;
    expect(validateReadPage('decisions', forged)).toEqual({ ok: false, field: 'decisions.workspaces[0].items[0].recommended' });
  });

  it('gives null, not an empty word, for a recommended option with nothing left once cleaned', () => {
    const text = FILE.replace('`yes` = ship it', `\`${ZWSP}${RLO}\` = ship it`);
    const [item] = itemsOf(projectDecisions(reportOf(text)));
    expect(item.recommended).toBeNull();
    const forged = JSON.parse(pageJsonOf(projectDecisions(reportOf(FILE)))).decisions;
    forged.workspaces[0].items[0].recommended = '';
    const checked = validateReadPage('decisions', forged);
    expect(checked.ok).toBe(true);
    expect(renderMachineDecisions((checked as Extract<typeof checked, { ok: true }>).object).filter((line) => line.includes('recommended:'))).toEqual(['      recommended: retry']);
  });

  /** The rules of a Tower older than #2435: the item's fields without the three. */
  function olderRules(rules: typeof PEER_READ_RULES) {
    const copy = structuredClone(rules) as unknown as typeof PEER_READ_RULES;
    const fields = copy.decisions.fields.workspaces.of.fields.items.of.fields as Record<string, unknown>;
    for (const field of ['kind', 'recommended', 'impact']) delete fields[field];
    return copy;
  }

  it('a Tower older than #2435 takes a page with the three fields, and drops them: it never refuses the read', async () => {
    vi.resetModules();
    vi.doMock('@cluesmith/codev-types', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@cluesmith/codev-types')>();
      return { ...actual, PEER_READ_RULES: olderRules(actual.PEER_READ_RULES) };
    });
    try {
      const older = await import('../peer/reads.js');
      const object = JSON.parse(pageJsonOf(projectDecisions(reportOf(FILE)))).decisions;
      expect(object.workspaces[0].items[0]).toMatchObject({ kind: 'decision', recommended: 'yes' });
      const checked = older.validateReadPage('decisions', object);
      expect(checked.ok).toBe(true);
      const items = (checked as { object: { workspaces: Array<{ items: object[] }> } }).object.workspaces[0].items;
      expect(items.map((item) => Object.keys(item).sort())).toEqual(items.map(() => ['askedAt', 'currentRuling', 'id', 'question']));
    } finally {
      vi.doUnmock('@cluesmith/codev-types');
      vi.resetModules();
    }
  });

  it("a Tower with #2435 takes an older Tower's page without them, and prints and gives --json without them", () => {
    const object = JSON.parse(pageJsonOf(projectDecisions(reportOf(FILE)))).decisions;
    for (const item of object.workspaces[0].items) for (const field of ['kind', 'recommended', 'impact']) delete item[field];
    const checked = validateReadPage('decisions', object);
    expect(checked.ok).toBe(true);
    const decisions = (checked as Extract<typeof checked, { ok: true }>).object;
    expect(decisions.workspaces[0].items![0]).toEqual({ id: 'main-1', question: 'Ship the cache?', currentRuling: '', askedAt: '2026-12-01T01:00:00.000Z' });
    const lines = renderMachineDecisions(decisions);
    expect(lines.slice(0, 4)).toEqual(['Attention', '  b: /w/b (4 waiting)', '    main-1: Ship the cache?', expect.stringMatching(/^ {6}waiting for your word, asked /)]);
    expect(lines.filter((line) => /recommended|impact/.test(line))).toEqual([]);
    const json = readJson({ read: 'decisions', unlisted: 0, decisions } as Parameters<typeof readJson>[0]);
    expect(JSON.stringify(json)).not.toMatch(/"(kind|recommended|impact)"/);
  });

  it('every item of a long file carries an Impact at its bound, and the pages stay under the cap', () => {
    const projection = { result: projectDecisions(largeDecisionsReport(120), '/w/b'), fileVersions: new Map([['/w/b', 'sha-v1']]) };
    const items = itemsOf(projection.result);
    expect(items.every((item) => Array.from(item.impact!).length === 500 && !item.impact!.endsWith('…'))).toBe(true);
    let position = null;
    let pages = 0;
    for (;;) {
      const { page, json } = pageRead(projection, { workspace: 'b', position, key: Buffer.alloc(32, 1), now: Date.UTC(2026, 11, 9), asker: 'tower-x' });
      pages++;
      expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
      if (page.next === null) break;
      const opened = openCursor(page.next, { read: 'decisions', workspace: 'b', key: Buffer.alloc(32, 1), now: Date.UTC(2026, 11, 9), asker: 'tower-x' });
      if (!opened.ok) throw new Error(opened.detail);
      position = opened.position;
    }
    expect(pages).toBeGreaterThan(2);
  });
});

// ---------------------------------------------------------------------------
// The asking Tower's check
// ---------------------------------------------------------------------------

describe("the asker's check of a page", () => {
  function objectOf<Read extends PeerReadName>(read: Read): Record<string, unknown> {
    const projected = { machine: projectMachine(machineStatus()), agents: projectAgents(agentsReport()), decisions: projectDecisions(decisionsReport()), quota: projectQuota(GENERATED_AT_FOR_QUOTA, quotaReadings()) }[read];
    return JSON.parse(JSON.stringify((projected as unknown as Record<string, unknown>)[read])) as Record<string, unknown>;
  }

  it('takes whatever the projection writes', () => {
    for (const read of ['machine', 'agents', 'decisions'] as const) {
      const object = objectOf(read);
      expect(validateReadPage(read, object)).toEqual({ ok: true, object });
    }
  });

  it('drops a field it does not know, and takes continued and restarted as booleans', () => {
    const object = objectOf('decisions') as { workspaces: Array<Record<string, unknown>> };
    const withMore = { ...object, later: 'x', workspaces: [{ ...object.workspaces[0], continued: true, restarted: false, colour: 'red' }] };
    const checked = validateReadPage('decisions', withMore);
    expect(checked).toEqual({ ok: true, object: { ...object, workspaces: [{ ...object.workspaces[0], continued: true, restarted: false }] } });
    expect(validateReadPage('decisions', { ...object, workspaces: [{ ...object.workspaces[0], continued: 'yes' }] })).toEqual({
      ok: false,
      field: 'decisions.workspaces[0].continued',
    });
  });

  it('refuses the whole object at the first misfit, named by its path and never its value', () => {
    const agents = objectOf('agents') as { workspaces: Array<{ builders: Array<Record<string, unknown>>; name: string }> };
    const misfits: Array<[unknown, string]> = [];
    const progress = structuredClone(agents);
    progress.workspaces[1].builders[0].progress = 101;
    misfits.push([progress, 'agents.workspaces[1].builders[0].progress']);
    const named = structuredClone(agents);
    named.workspaces[0].name = `a${RLO}SECRET`;
    misfits.push([named, 'agents.workspaces[0].name']);
    const missing = structuredClone(agents);
    delete missing.workspaces[1].builders[1].issueId;
    misfits.push([missing, 'agents.workspaces[1].builders[1].issueId']);
    const nulled = structuredClone(agents);
    nulled.workspaces[1].builders[0].id = null;
    misfits.push([nulled, 'agents.workspaces[1].builders[0].id']);
    const enumMisfit = structuredClone(agents);
    (enumMisfit.workspaces[1].builders[1].agentState as { state: string }).state = 'sleeping';
    misfits.push([enumMisfit, 'agents.workspaces[1].builders[1].agentState.state']);
    for (const [object, field] of misfits) {
      const checked = validateReadPage('agents', object);
      expect(checked).toEqual({ ok: false, field });
      expect(JSON.stringify(checked)).not.toContain('SECRET');
    }

    const machine = objectOf('machine') as { volumes: unknown[] };
    machine.volumes = Array.from({ length: 17 }, () => machine.volumes[0]);
    expect(validateReadPage('machine', machine)).toEqual({ ok: false, field: 'machine.volumes' });
    expect(validateReadPage('machine', [])).toEqual({ ok: false, field: 'machine' });
  });
});

describe("Spec 2458: a builder's estimate crosses in steps of ten, or as null", () => {
  type AgentsRead = Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
  const builderIn = (read: AgentsRead, id: string) => read.agents.workspaces.find((w) => w.path === '/w/b')!.builders.find((b) => b.id === id)!;
  const agentsWith = (...rows: ReturnType<typeof builderRow>[]) => {
    const report = agentsReport();
    report.workspaces[0].builders.push(...rows);
    return projectAgents(report) as AgentsRead;
  };
  const sentObject = (read: AgentsRead) => JSON.parse(JSON.stringify(read.agents)) as { workspaces: Array<{ builders: Array<Record<string, unknown>> }> };

  it('carries the figure beside the computed progress, and null when the builder has said none', () => {
    const read = agentsWith(builderRow('builder-set', { estimate: 70, progress: 25 }), builderRow('builder-unset', { estimate: null }));
    expect(builderIn(read, 'builder-set')).toMatchObject({ estimate: 70, progress: 25 });
    expect(builderIn(read, 'builder-unset').estimate).toBeNull();
    const sent = sentObject(read);
    expect(validateReadPage('agents', sent)).toEqual({ ok: true, object: sent });
  });

  it('the answering Tower sends null for a figure that is not one of the eleven: 45 and 110 alike', () => {
    const read = agentsWith(builderRow('builder-45', { estimate: 45 }), builderRow('builder-110', { estimate: 110 }), builderRow('builder-neg', { estimate: -10 }));
    for (const id of ['builder-45', 'builder-110', 'builder-neg']) {
      // The builder stays listed: the field is nullable, so only it is dropped.
      expect(builderIn(read, id).estimate, id).toBeNull();
    }
    expect(read.unlisted).toBe(0);
  });

  it('the asking Tower refuses a page carrying 45 or 110, naming the field', () => {
    const read = agentsWith(builderRow('builder-x', { estimate: 40 }));
    const sent = sentObject(read);
    const at = sent.workspaces[1].builders.findIndex((b) => b.id === 'builder-x');
    expect(at).toBeGreaterThanOrEqual(0);
    for (const misfit of [45, 110, 5, 40.5, '40']) {
      const object = structuredClone(sent);
      object.workspaces[1].builders[at].estimate = misfit;
      expect(validateReadPage('agents', object), String(misfit)).toEqual({ ok: false, field: `agents.workspaces[1].builders[${at}].estimate` });
    }
    for (const fits of [0, 10, 100, null]) {
      const object = structuredClone(sent);
      object.workspaces[1].builders[at].estimate = fits;
      expect(validateReadPage('agents', object).ok, String(fits)).toBe(true);
    }
  });

  it("takes an older Tower's page with no estimate at all", () => {
    const sent = sentObject(agentsWith());
    for (const workspace of sent.workspaces) for (const builder of workspace.builders) delete builder.estimate;
    expect(validateReadPage('agents', sent)).toEqual({ ok: true, object: sent });
  });

  it('the step belongs to the estimate alone: progress and counts still take 45', () => {
    const read = agentsWith(builderRow('builder-p', { progress: 45, pr: { number: 45, merged: false, draft: null } }));
    expect(builderIn(read, 'builder-p')).toMatchObject({ progress: 45, pr: { number: 45, merged: false } });
    const sent = sentObject(read);
    expect(validateReadPage('agents', sent)).toEqual({ ok: true, object: sent });
    const builderRules = PEER_READ_RULES.agents.fields.workspaces.of.fields.builders.of.fields;
    expect(builderRules.estimate).toMatchObject({ kind: 'integer', max: 100, step: 10, nullable: true, optional: true });
    expect(builderRules.progress).not.toHaveProperty('step');
    expect(builderRules.pr.fields.number).not.toHaveProperty('step');
  });
});

describe("Spec 2492: a builder's timing facts cross as instants or null", () => {
  type AgentsRead = Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
  const FIELDS = ['estimateAt', 'estimateChangedAt', 'phaseSince'] as const;
  const sentWith = (...rows: ReturnType<typeof builderRow>[]) => {
    const report = agentsReport();
    report.workspaces[0].builders.push(...rows);
    const read = projectAgents(report) as AgentsRead;
    return { read, sent: JSON.parse(JSON.stringify(read.agents)) as { workspaces: Array<{ path: string; builders: Array<Record<string, unknown>> }> } };
  };
  const timed = { estimateAt: '2026-12-19T10:00:00.000Z', estimateChangedAt: '2026-12-19T09:00:00.000Z', phaseSince: '2026-12-19T08:00:00.000Z' };

  it('the projection carries them from the local row, and null where the row has none', () => {
    const { read, sent } = sentWith(builderRow('builder-timed', timed), builderRow('builder-untimed'));
    const builders = read.agents.workspaces.find((w) => w.path === '/w/b')!.builders;
    expect(builders.find((b) => b.id === 'builder-timed')).toMatchObject(timed);
    expect(builders.find((b) => b.id === 'builder-untimed')).toMatchObject({ estimateAt: null, estimateChangedAt: null, phaseSince: null });
    expect(validateReadPage('agents', sent)).toEqual({ ok: true, object: sent });
  });

  it.each(FIELDS)('the asking Tower takes %s absent, null or an instant, and refuses a number or a non-instant', (field) => {
    const { sent } = sentWith(builderRow('builder-timed', timed));
    const w = sent.workspaces.findIndex((ws) => ws.path === '/w/b');
    const at = sent.workspaces[w].builders.findIndex((b) => b.id === 'builder-timed');
    const withField = (value: unknown) => {
      const object = structuredClone(sent);
      if (value === undefined) delete object.workspaces[w].builders[at][field];
      else object.workspaces[w].builders[at][field] = value;
      return validateReadPage('agents', object);
    };
    for (const fits of [undefined, null, '2026-12-19T10:00:00.000Z']) expect(withField(fits).ok, String(fits)).toBe(true);
    for (const misfit of [1766138400000, 'yesterday', '2026-12-19T11:00:00+01:00']) {
      expect(withField(misfit), String(misfit)).toEqual({ ok: false, field: `agents.workspaces[${w}].builders[${at}].${field}` });
    }
  });
});

// ---------------------------------------------------------------------------
// Pages (section 6, "Pages")
// ---------------------------------------------------------------------------

describe('pages', () => {
  const KEY = randomBytes(32);
  /** The asking Tower every page in this block is made for. */
  const ASKER = 'tower-mbp';
  const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);

  const sourcesOf = (reports: { machine?: () => ReturnType<typeof machineStatus>; agents?: () => MachineAgentsReport; decisions?: () => MachineDecisionsReport }): PeerReadSources => ({
    machine: async () => (reports.machine ?? machineStatus)(),
    agents: async () => (reports.agents ?? agentsReport)(),
    stuck: stuckSource,
    decisions: async () => (reports.decisions ?? decisionsReport)(),
    quota: async () => ({ generatedAt: GENERATED_AT_FOR_QUOTA, quota: quotaReadings() }),
    attentionLog: attentionLogSource,
    workspaceNamed: (name) => (name === 'b' ? '/w/b' : null),
  });

  const objectOf = (result: PeerReadResult | PeerReadPage): Record<string, unknown> & { workspaces: Array<Record<string, unknown> & { path: string }> } =>
    (result as unknown as Record<string, never>)[result.read];

  /**
   * Every page of a read, as the receiving Tower answers one query after another: each page made from
   * `projectionAt(its index)`, each cursor opened as the next query's would be.
   */
  function pagesOf(projectionAt: (index: number) => ReadProjection, workspace: string | null = null): Array<{ page: PeerReadPage; bytes: number }> {
    const pages: Array<{ page: PeerReadPage; bytes: number }> = [];
    let cursor: string | null = null;
    for (let index = 0; index < 60; index++) {
      const projection = projectionAt(index);
      let position = null;
      if (cursor !== null) {
        const opened = openCursor(cursor, { read: projection.result.read, workspace, key: KEY, now: NOW, asker: ASKER });
        if (!opened.ok) throw new Error(opened.detail);
        position = opened.position;
      }
      const { page, json } = pageRead(projection, { workspace, position, key: KEY, now: NOW, asker: ASKER });
      expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(page)));
      pages.push({ page, bytes: Buffer.byteLength(json, 'utf8') });
      cursor = page.next;
      if (cursor === null) return pages;
    }
    throw new Error('more than 60 pages');
  }

  /** The pages as the asking Tower takes them: each object checked by the read's rules, then joined. */
  function joined(read: PeerReadName, pages: Array<{ page: PeerReadPage }>): PeerReadResult {
    return joinReadPages(
      read,
      pages.map(({ page }) => {
        const checked = validateReadPage(read, JSON.parse(JSON.stringify(objectOf(page))));
        if (!checked.ok) throw new Error(`a page does not fit at ${checked.field}`);
        return { read, unlisted: page.unlisted, [read]: checked.object } as unknown as PeerReadResult;
      }),
    );
  }

  const LARGE = sourcesOf({ machine: () => largeMachineStatus(150), agents: () => largeAgentsReport(100, 3, true), decisions: () => largeDecisionsReport(120) });

  it('pages active follow-up metadata after items and resumes by id if a follow-up ended, without restarting items', async () => {
    const at = new Date(NOW).toISOString();
    const followups = Array.from({ length: 130 }, (_, index): PeerDecisionFollowup => ({
      id: `followup.${index.toString(16).padStart(8, '0')}`, architect: 'review',
      title: '📌'.repeat(200), owes: '📝'.repeat(500), dueAt: at, openedAt: at, latestNewsAt: null,
    }));
    const report = largeDecisionsReport(40);
    report.workspaces[0].followups = [{
      ...followups[0], endedAt: null, posts: [{ kind: 'news', markdown: 'THREAD_ONLY_2462', at }],
    }];
    const projectionOf = (entries: readonly PeerDecisionFollowup[], current = report) => buildProjection({
      ...sourcesOf({ decisions: () => current }),
      followups: (paths) => new Map(paths.map((path) => [path, path === '/w/b' ? entries : []])),
    }, 'decisions', null);
    const projection = await projectionOf([...followups].reverse());
    const pages = pagesOf(() => projection);
    expect(pages.length).toBeGreaterThan(3);
    expect(pages.every(({ bytes }) => bytes <= PEER_MAX_ANSWER_BYTES)).toBe(true);
    expect(joined('decisions', pages)).toEqual(projection.result);
    expect(JSON.stringify(pages)).not.toContain('THREAD_ONLY_2462');
    const sent = pages.find(({ page }) => page.next !== null && (objectOf(page).workspaces.find((ws) => ws.path === '/w/b')?.followups as unknown[] | undefined)?.length);
    expect(sent).toBeDefined();
    const cursor = openCursor(sent!.page.next!, { read: 'decisions', workspace: null, key: KEY, now: NOW, asker: ASKER });
    expect(cursor).toMatchObject({ ok: true, position: { inner: { kind: 'followup' } } });
    if (!cursor.ok) throw new Error(cursor.detail);
    const last = (objectOf(sent!.page).workspaces.find((ws) => ws.path === '/w/b')!.followups as PeerDecisionFollowup[]).at(-1)!;
    const changed = await projectionOf(followups.filter(({ id }) => id !== last.id), largeDecisionsReport(40, 'edited'));
    const { page } = pageRead(changed, { workspace: null, position: cursor.position, key: KEY, now: NOW, asker: ASKER });
    const resumed = objectOf(page).workspaces.find((ws) => ws.path === '/w/b')!;
    expect(resumed.items).toEqual([]);
    expect(resumed.continued).toBe(true);
    expect(resumed.restarted).toBeUndefined();
    const first = (resumed.followups as PeerDecisionFollowup[])[0];
    expect(first).toEqual(followups[followups.indexOf(followups.find(({ id }) => id === last.id)!) + 1]);
  });

  for (const read of ['machine', 'agents', 'decisions'] as const) {
    it(`the ${read} read past one answer arrives in pages under the cap, which join to the read whole`, async () => {
      const projection = await buildProjection(LARGE, read, null);
      const pages = pagesOf(() => projection);
      expect(pages.length).toBeGreaterThan(1);
      for (const [index, { page, bytes }] of pages.entries()) {
        expect(bytes, `page ${index}`).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
        if (index < pages.length - 1) {
          // Full: the next entry did not fit.
          expect(bytes, `page ${index}`).toBeGreaterThan(PEER_MAX_ANSWER_BYTES - 4096);
          expect(page.next).toMatch(new RegExp(`^[A-Za-z0-9_-]{1,${PEER_READ_MAX_CURSOR_CHARS}}$`));
        } else {
          expect(page.next).toBeNull();
        }
      }
      expect(joined(read, pages)).toEqual(projection.result);
      // A workspace split across pages is marked continued on the page that goes on with it.
      const marked = pages.flatMap(({ page }) => objectOf(page).workspaces.filter((w) => w.continued === true));
      expect(marked.length).toBeGreaterThan(0);
    });
  }

  it("the machine read's machine-wide fields are on every page, its per-workspace lists only that page's", async () => {
    const projection = await buildProjection(LARGE, 'machine', null);
    const whole = objectOf(projection.result) as ReturnType<typeof objectOf> & { memory: { byWorkspace: Array<{ workspace: string }> }; volumes: Array<{ workspaces: string[] }> };
    const pages = pagesOf(() => projection);
    const memory: string[] = [];
    const onVolumes: string[] = [];
    for (const { page } of pages) {
      const object = objectOf(page) as typeof whole;
      for (const field of ['codevVersion', 'load', 'cpus', 'harnesses', 'machineManager'] as const) expect(object[field]).toEqual(whole[field]);
      expect({ ...object.memory, byWorkspace: null }).toEqual({ ...whole.memory, byWorkspace: null });
      expect(object.volumes.map((v) => ({ ...v, workspaces: [] }))).toEqual(whole.volumes.map((v) => ({ ...v, workspaces: [] })));
      // Every path in a per-workspace list of this page is one of this page's workspaces.
      const here = new Set(object.workspaces.map((w) => w.path));
      for (const volume of object.volumes) for (const path of volume.workspaces) expect(here.has(path), path).toBe(true);
      for (const entry of object.memory.byWorkspace) expect(here.has(entry.workspace), entry.workspace).toBe(true);
      memory.push(...object.memory.byWorkspace.map((m) => m.workspace));
      onVolumes.push(...object.volumes.flatMap((v) => v.workspaces));
    }
    // Each per-workspace entry is sent once; the memory of a workspace the read does not list is not in it.
    expect(new Set(memory).size).toBe(memory.length);
    expect(memory.sort()).toEqual(whole.memory.byWorkspace.map((m) => m.workspace).sort());
    expect(whole.memory.byWorkspace.map((m) => m.workspace)).not.toContain('/w/0003-unlisted');
    expect(onVolumes.sort()).toEqual(whole.volumes.flatMap((v) => v.workspaces).sort());
  });

  it("leaves out per-workspace entries naming a workspace the machine read does not list, however many (they never pile onto one page)", async () => {
    const status = largeMachineStatus(20);
    // 3 000 workspaces with shellpers that the read does not list (a temp directory, a bound), each
    // on a volume too: some 400 KB of entries, were they sent.
    const notListed = Array.from({ length: 3_000 }, (_, i) => `/w/not-listed-${String(i).padStart(4, '0')}-${'n'.repeat(90)}`);
    status.memory.byWorkspace = [...status.memory.byWorkspace!, ...notListed.map((workspace) => ({ workspace, rss: 1 }))];
    status.volumes[1].workspaces = [...status.volumes[1].workspaces, ...notListed];
    const projection = await buildProjection(sourcesOf({ machine: () => status }), 'machine', null);
    const whole = (projection.result as Extract<PeerReadResult, { read: 'machine' }>).machine;
    const listed = whole.workspaces.map((w) => w.path);
    expect(listed).toHaveLength(20);
    expect(whole.memory.byWorkspace!.map((m) => m.workspace).sort()).toEqual([...listed].sort());
    expect(whole.volumes.flatMap((v) => v.workspaces).sort()).toEqual([...listed].sort());
    expect(projection.result.unlisted).toBe(0);

    const pages = pagesOf(() => projection);
    for (const { bytes } of pages) expect(bytes).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
    expect(joined('machine', pages)).toEqual(projection.result);
  });

  it('refuses to page a machine read whose per-workspace entries name a workspace it does not list', async () => {
    const projection = await buildProjection(sourcesOf({ machine: () => largeMachineStatus(3) }), 'machine', null);
    const machine = (projection.result as Extract<PeerReadResult, { read: 'machine' }>).machine;
    machine.memory.byWorkspace!.push({ workspace: '/w/elsewhere', rss: 1 });
    expect(() => pageRead(projection, { workspace: null, position: null, key: KEY, now: NOW, asker: ASKER })).toThrow('names a workspace the read does not list');
  });

  it('one workspace whose decisions alone pass the cap arrives in consecutive pages of whole items, marked continued', async () => {
    const projection = await buildProjection(LARGE, 'decisions', '/w/b');
    const pages = pagesOf(() => projection, 'b');
    expect(pages.length).toBeGreaterThan(2);
    const items: string[] = [];
    for (const [index, { page, bytes }] of pages.entries()) {
      expect(bytes).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
      const [workspace] = objectOf(page).workspaces as Array<{ path: string; items: Array<{ id: string }>; continued?: boolean }>;
      expect(workspace.path).toBe('/w/b');
      expect(workspace.continued).toBe(index === 0 ? undefined : true);
      items.push(...workspace.items.map((item) => item.id));
    }
    expect(items).toEqual(Array.from({ length: 120 }, (_, i) => longDecisionItem(i).id));
    expect(joined('decisions', pages)).toEqual(projection.result);
  });

  it("a decisions file edited between pages restarts that workspace, marked restarted, and the join is the new file's", async () => {
    const before = await buildProjection(LARGE, 'decisions', '/w/b');
    const after = await buildProjection(sourcesOf({ decisions: () => largeDecisionsReport(40, 'v2') }), 'decisions', '/w/b');
    const pages = pagesOf((index) => (index === 0 ? before : after), 'b');
    const [restarted] = objectOf(pages[1].page).workspaces as unknown as Array<{ items: Array<{ question: string }>; restarted?: boolean; continued?: boolean }>;
    expect(restarted.restarted).toBe(true);
    expect(restarted.continued).toBeUndefined();
    expect(restarted.items[0].question).toMatch(/^v2 question 0 /);
    expect(joined('decisions', pages)).toEqual(after.result);
  });

  describe('the cursor', () => {
    const firstCursor = async (read: PeerReadName = 'agents', workspace: string | null = null): Promise<string> => {
      const projection = await buildProjection(LARGE, read, workspace === null ? null : '/w/b');
      const { page } = pageRead(projection, { workspace, position: null, key: KEY, now: NOW, asker: ASKER });
      expect(page.next).not.toBeNull();
      return page.next as string;
    };
    const open = (cursor: string, query: Partial<Parameters<typeof openCursor>[1]> = {}) =>
      openCursor(cursor, { read: 'agents', workspace: null, key: KEY, now: NOW, asker: ASKER, ...query });

    it('opens the cursor it made, for the same read and filter, within 10 minutes', async () => {
      const cursor = await firstCursor();
      expect(open(cursor)).toMatchObject({ ok: true });
      expect(open(cursor, { now: NOW + READ_CURSOR_TTL_MS })).toMatchObject({ ok: true });
    });

    it('refuses a forged cursor: a changed byte, a tag under another key, text that is not a cursor', async () => {
      const cursor = await firstCursor();
      const bytes = Buffer.from(cursor, 'base64url');
      const notMadeHere = { ok: false, detail: 'The page cursor is not one this Tower made: ask for the read again' };
      for (const at of [0, 10, bytes.length - 1]) {
        const changed = Buffer.from(bytes);
        changed[at] ^= 0x01;
        expect(open(changed.toString('base64url')), `byte ${at}`).toEqual(notMadeHere);
      }
      expect(open(cursor, { key: randomBytes(32) })).toEqual(notMadeHere);
      for (const text of ['AAAA', bytes.subarray(0, 10).toString('base64url'), `${cursor}A`]) expect(open(text), text).toEqual(notMadeHere);
    });

    it('refuses a cursor from any Tower but the one it was made for', async () => {
      const cursor = await firstCursor();
      expect(open(cursor, { asker: ASKER })).toMatchObject({ ok: true });
      expect(open(cursor, { asker: 'tower-studio' })).toEqual({ ok: false, detail: 'The page cursor is not one this Tower made: ask for the read again' });
      expect(open(cursor, { asker: '' })).toMatchObject({ ok: false });
    });

    it('refuses a stale cursor, made more than 10 minutes before by the clock', async () => {
      const cursor = await firstCursor();
      const stale = { ok: false, detail: 'The page cursor is more than 10 minutes old: ask for the read again' };
      expect(open(cursor, { now: NOW + READ_CURSOR_TTL_MS + 1000 })).toEqual(stale);
      expect(open(cursor, { now: NOW - READ_CURSOR_TTL_MS - 1000 })).toEqual(stale);
    });

    it('refuses a cursor made for another read or another workspace filter', async () => {
      const other = { ok: false, detail: 'The page cursor was made for another read or another workspace: ask for the read again' };
      const cursor = await firstCursor();
      expect(open(cursor, { read: 'machine' })).toEqual(other);
      expect(open(cursor, { workspace: 'b' })).toEqual(other);
      const narrowed = await firstCursor('decisions', 'b');
      expect(open(narrowed, { read: 'decisions', workspace: 'b' })).toMatchObject({ ok: true });
      expect(open(narrowed, { read: 'decisions', workspace: null })).toEqual(other);
      expect(open(narrowed, { read: 'decisions', workspace: 'c' })).toEqual(other);
    });

    it('the longest cursor encodes within 512 base64url characters', () => {
      const path = `/${'x'.repeat(1023)}`;
      const id = (k: number) => `b${String(k).padStart(4, '0')}${'y'.repeat(251)}`;
      const report = largeAgentsReport(0);
      report.workspaces = [{ path, name: 'w', running: true, lastUsed: null, error: null, architects: [], builders: Array.from({ length: 300 }, (_, k) => builderRow(id(k))) }];
      const agents = projectAgents(report);
      expect(objectOf(agents).workspaces[0].path).toBe(path);
      const { page } = pageRead({ result: agents, fileVersions: new Map() }, { workspace: 'a'.repeat(256), position: null, key: KEY, now: NOW, asker: ASKER });
      const cursor = page.next as string;
      console.log(`longest cursor: ${cursor.length} characters`);
      expect(cursor.length).toBeLessThanOrEqual(PEER_READ_MAX_CURSOR_CHARS);
      expect(open(cursor, { workspace: 'a'.repeat(256) })).toMatchObject({ ok: true, position: { inner: { kind: 'builder' } } });

      const decisions = largeDecisionsReport(120);
      decisions.workspaces[0].path = path;
      const projection = { result: projectDecisions(decisions), fileVersions: new Map([[path, 'sha-v1']]) };
      const item = pageRead(projection, { workspace: null, position: null, key: KEY, now: NOW, asker: ASKER }).page.next as string;
      expect(item.length).toBeLessThanOrEqual(PEER_READ_MAX_CURSOR_CHARS);
      expect(open(item, { read: 'decisions' })).toMatchObject({ ok: true, position: { inner: { kind: 'item' } } });
    });

    describe('the key, kept in global.db', () => {
      let dir: string | null = null;
      afterEach(() => {
        if (dir !== null) rmSync(dir, { recursive: true, force: true });
        dir = null;
      });

      it('opens a cursor made before a restart; two first uses agree; the switch stays off', async () => {
        dir = mkdtempSync(join(tmpdir(), 'peer-read-key-'));
        const file = join(dir, 'global.db');
        const first = new Database(file);
        first.exec(GLOBAL_SCHEMA);
        const second = new Database(file);
        const key = readCursorKey(first);
        expect(key).toHaveLength(32);
        expect(readCursorKey(second)).toEqual(key);
        expect(first.prepare('SELECT remote_messaging FROM peer_settings').get()).toEqual({ remote_messaging: 0 });
        const projection = await buildProjection(LARGE, 'agents', null);
        const cursor = pageRead(projection, { workspace: null, position: null, key, now: NOW, asker: ASKER }).page.next as string;
        first.close();
        second.close();

        const reopened = new Database(file);
        expect(open(cursor, { key: readCursorKey(reopened) })).toMatchObject({ ok: true });
        reopened.close();
      });

      it('refuses loudly a kept key of another length', () => {
        const db = new Database(':memory:');
        db.exec(GLOBAL_SCHEMA);
        db.prepare('INSERT INTO peer_settings (id, read_cursor_key) VALUES (1, ?)').run(Buffer.from([1, 2, 3]));
        expect(() => readCursorKey(db)).toThrow('peer store: the read cursor key is not 32 bytes');
        db.close();
      });
    });
  });

  describe('resuming after the Tower changed', () => {
    /** An agents read of workspaces with no agents, so every page ends after a whole workspace. */
    function emptyWorkspaces(paths: string[]): ReadProjection {
      const report = largeAgentsReport(0);
      report.workspaces = paths.map((path, i) => ({ path, name: `w${i}`, running: true, lastUsed: null, error: null, architects: [], builders: [] }));
      return { result: projectAgents(report), fileVersions: new Map() };
    }
    const pathsOf = (result: PeerReadResult | PeerReadPage) => objectOf(result).workspaces.map((w) => w.path);

    it('a workspace removed between pages: the next page starts after it, and none is skipped or doubled', () => {
      const paths = Array.from({ length: 1000 }, (_, i) => `/w/${String(i).padStart(4, '0')}-${'p'.repeat(40)}`);
      const before = emptyWorkspaces(paths);
      const firstPage = pagesOf(() => before)[0].page;
      const named = pathsOf(firstPage).at(-1) as string;
      const after = emptyWorkspaces(paths.filter((p) => p !== named));
      const pages = pagesOf((index) => (index === 0 ? before : after));
      expect(pathsOf(pages[1].page)[0]).toBe(paths[paths.indexOf(named) + 1]);
      const all = pathsOf(joined('agents', pages));
      expect(new Set(all).size).toBe(all.length);
      expect(all).toEqual(paths);
    });

    it('a long path removed between pages resumes at its prefix: those sharing it are sent again, joined once', () => {
      const paths = Array.from({ length: 1000 }, (_, i) => `/w/${'x'.repeat(100)}-${String(i).padStart(4, '0')}`);
      const before = emptyWorkspaces(paths);
      const firstPage = pagesOf(() => before)[0].page;
      const named = pathsOf(firstPage).at(-1) as string;
      const after = emptyWorkspaces(paths.filter((p) => p !== named));
      const pages = pagesOf((index) => (index === 0 ? before : after));
      // Every path shares its first 96 bytes, so the page after the gone one starts at the first of them.
      expect(pathsOf(pages[1].page)[0]).toBe(paths[0]);
      const all = pathsOf(joined('agents', pages));
      expect(new Set(all).size).toBe(all.length);
      expect(all).toEqual(paths);
    });

    it('a builder removed between pages: its workspace continues after its place, none skipped or doubled', async () => {
      const report = () => largeAgentsReport(0, 0, true);
      const before = await buildProjection(sourcesOf({ agents: report }), 'agents', null);
      const sent = objectOf(pagesOf(() => before)[0].page).workspaces[0] as unknown as { builders: Array<{ id: string }> };
      const named = sent.builders.at(-1)!.id;
      const without = report();
      without.workspaces[0].builders = without.workspaces[0].builders.filter((b) => b.id !== named);
      const after = await buildProjection(sourcesOf({ agents: () => without }), 'agents', null);
      const pages = pagesOf((index) => (index === 0 ? before : after));
      const second = objectOf(pages[1].page).workspaces[0] as unknown as { continued?: boolean; architects: unknown[]; builders: Array<{ id: string }> };
      expect(second).toMatchObject({ continued: true, architects: [] });
      const ids = (objectOf(before.result).workspaces[0] as unknown as { builders: Array<{ id: string }> }).builders.map((b) => b.id);
      expect(second.builders[0].id).toBe(ids[ids.indexOf(named) + 1]);
      const joinedIds = (objectOf(joined('agents', pages)).workspaces[0] as unknown as { builders: Array<{ id: string }> }).builders.map((b) => b.id);
      expect(joinedIds).toEqual(ids);
    });
  });

  it('refuses loudly an entry that cannot fit one answer: a page always makes progress', () => {
    const report = largeAgentsReport(0);
    report.workspaces = [{ path: '/w/a', name: 'a', running: true, lastUsed: null, error: null, architects: [], builders: [builderRow('b')] }];
    const agents = projectAgents(report);
    (objectOf(agents).workspaces[0] as unknown as { builders: Array<{ issueId: string }> }).builders[0].issueId = 'x'.repeat(PEER_MAX_ANSWER_BYTES);
    expect(() => pageRead({ result: agents, fileVersions: new Map() }, { workspace: null, position: null, key: KEY, now: NOW, asker: ASKER })).toThrow(ReadUnpageable);
  });
});

describe("the asker's join of pages", () => {
  const agentsPage = (workspaces: Array<Record<string, unknown>>, generatedAt = SINCE): PeerReadResult =>
    ({ read: 'agents', unlisted: 0, agents: { generatedAt, workspaces } }) as unknown as PeerReadResult;
  const workspace = (path: string, extra: Record<string, unknown> = {}) => ({ path, name: path.slice(3), running: true, unreadable: false, architects: [], builders: [], ...extra });
  const builder = (id: string, progress = 0) => ({ ...(objectOfAgents().workspaces[1].builders[0] as object), id, progress });
  function objectOfAgents() {
    return (projectAgents(agentsReport()) as Extract<PeerReadResult, { read: 'agents' }>).agents;
  }

  it('appends a continued workspace, a repeated entry replacing the earlier, and keeps no mark', () => {
    const joinedRead = joinReadPages('agents', [
      agentsPage([workspace('/w/a', { architects: [{ name: 'main', agentState: null }], builders: [builder('b1'), builder('b2')] })]),
      agentsPage([workspace('/w/a', { continued: true, builders: [builder('b2', 50), builder('b3')] }), workspace('/w/b')]),
    ]) as Extract<PeerReadResult, { read: 'agents' }>;
    expect(joinedRead.agents.workspaces.map((w) => w.path)).toEqual(['/w/a', '/w/b']);
    expect(joinedRead.agents.workspaces[0].builders.map((b) => [b.id, b.progress])).toEqual([
      ['b1', 0],
      ['b2', 50],
      ['b3', 0],
    ]);
    expect(joinedRead.agents.workspaces[0].architects.map((a) => a.name)).toEqual(['main']);
    expect(JSON.stringify(joinedRead)).not.toMatch(/continued|restarted/);
  });

  it('replaces a workspace marked restarted, and one sent again with no mark, never doubling it', () => {
    const items = (...ids: string[]) => ids.map((id) => ({ id, question: id, currentRuling: '', askedAt: null }));
    const decisions = (workspaces: Array<Record<string, unknown>>) => ({ read: 'decisions', unlisted: 0, decisions: { generatedAt: SINCE, workspaces } }) as unknown as PeerReadResult;
    const at = (path: string, more: Record<string, unknown>) => ({ path, name: path.slice(3), hasFile: true, ...more });
    const joinedRead = joinReadPages('decisions', [
      decisions([at('/w/a', { items: items('a1') }), at('/w/b', { items: items('b1', 'b2') })]),
      decisions([at('/w/b', { restarted: true, items: items('n1') })]),
      decisions([at('/w/b', { continued: true, items: items('n2') }), at('/w/c', { items: null })]),
      decisions([at('/w/a', { items: items('a1', 'a2') })]),
    ]) as Extract<PeerReadResult, { read: 'decisions' }>;
    expect(joinedRead.decisions.workspaces.map((w) => [w.path, w.items?.map((item) => item.id) ?? null])).toEqual([
      ['/w/a', ['a1', 'a2']],
      ['/w/b', ['n1', 'n2']],
      ['/w/c', null],
    ]);
  });

  it("takes the machine-wide values from the first page and joins the machine read's per-workspace lists", () => {
    const whole = projectMachine(largeMachineStatus(4)) as Extract<PeerReadResult, { read: 'machine' }>;
    const [w0, w1, w2, w3] = whole.machine.workspaces;
    const page = (workspaces: typeof whole.machine.workspaces, memory: string[], load: number | null): PeerReadResult =>
      ({
        read: 'machine',
        unlisted: 0,
        machine: {
          ...whole.machine,
          load: load === null ? whole.machine.load : { one: load, five: load, fifteen: load },
          workspaces,
          memory: { ...whole.machine.memory, byWorkspace: whole.machine.memory.byWorkspace!.filter((m) => memory.includes(m.workspace)) },
          volumes: whole.machine.volumes.map((v) => ({ ...v, workspaces: v.workspaces.filter((p) => workspaces.some((w) => w.path === p)) })),
        },
      }) as unknown as PeerReadResult;
    const joinedRead = joinReadPages('machine', [
      page([w0, { ...w1, agents: w1.agents.slice(0, 2) }], [w0.path, w1.path], null),
      page([{ ...w1, agents: w1.agents.slice(1), continued: true }, w2, w3], [w2.path, w3.path], 9),
    ]);
    expect(joinedRead).toEqual(whole);
  });

  it('refuses to join no page, or a page of another read', () => {
    expect(() => joinReadPages('agents', [])).toThrow('no page to join');
    expect(() => joinReadPages('agents', [projectMachine(machineStatus())])).toThrow('cannot join the agents read');
  });
});
