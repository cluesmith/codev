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
 *   its path, never its value.
 */

import { describe, expect, it } from 'vitest';
import { PEER_READ_RULES, type PeerReadName, type PeerReadRule } from '@cluesmith/codev-types';
import {
  ReadOutOfBound,
  buildRead,
  fitsReadString,
  projectAgents,
  projectDecisions,
  projectMachine,
  validateReadPage,
  type PeerReadSources,
} from '../peer/reads.js';

import {
  RLO,
  SECTION_6_KEYS,
  SENTINEL,
  SINCE,
  ZWSP,
  agentsReport,
  builderRow,
  covers,
  cp,
  decisionsReport,
  expectKeys,
  machineStatus,
  servedState,
  type Keys,
} from './helpers/peer-read-fixtures.js';

// ---------------------------------------------------------------------------
// Section 6's keys, written out from the spec
// ---------------------------------------------------------------------------

/** The key set a rule describes, its optional fields (the pages' markers) left out. */
function keysOfRule(rule: PeerReadRule): Keys {
  if (rule.kind === 'object') {
    return Object.fromEntries(Object.entries(rule.fields).flatMap(([key, field]) => (field.optional ? [] : [[key, keysOfRule(field)]])));
  }
  if (rule.kind === 'list') return rule.of.kind === 'object' ? [keysOfRule(rule.of)] : null;
  return null;
}

describe('the allowlist and the projections have exactly section 6 keys', () => {
  it('holds the codev-types allowlist to section 6, with continued and restarted as the only optional fields', () => {
    for (const read of ['machine', 'agents', 'decisions'] as const) expect(keysOfRule(PEER_READ_RULES[read]), read).toEqual(SECTION_6_KEYS[read]);
    expect(Object.keys(PEER_READ_RULES.agents.fields.workspaces.of.fields).filter((key) => key === 'continued')).toEqual(['continued']);
    expect(PEER_READ_RULES.decisions.fields.workspaces.of.fields.continued).toMatchObject({ optional: true });
    expect(PEER_READ_RULES.decisions.fields.workspaces.of.fields.restarted).toMatchObject({ optional: true });
  });

  it('answers each read with exactly those keys, every list and object of them present at least once', () => {
    const results = {
      machine: projectMachine(machineStatus()),
      agents: projectAgents(agentsReport()),
      decisions: projectDecisions(decisionsReport()),
    };
    for (const read of ['machine', 'agents', 'decisions'] as const) {
      const result = results[read] as unknown as Record<string, unknown>;
      expect(Object.keys(result).sort()).toEqual(['read', 'unlisted', read].sort());
      expect(result.read).toBe(read);
      expect(result.unlisted).toBe(0);
      expectKeys(SECTION_6_KEYS[read], result[read], read);
      expect(covers(SECTION_6_KEYS[read], result[read]), `${read} covers every key`).toBe(true);
    }
  });

  it('carries no field section 6 leaves out: a sentinel in each appears in no answer', () => {
    const answers = [projectMachine(machineStatus()), projectAgents(agentsReport()), projectDecisions(decisionsReport())];
    for (const answer of answers) expect(JSON.stringify(answer)).not.toContain(SENTINEL);
    // The test is not vacuous: each local read holds sentinels, and the answers hold their values.
    for (const local of [machineStatus(), agentsReport(), decisionsReport()]) expect(JSON.stringify(local)).toContain(SENTINEL);
    expect(answers[1]).toMatchObject({ agents: { workspaces: [{ path: '/w/a', unreadable: false }, { path: '/w/b', unreadable: true }] } });
  });

  it('leaves shells out of the machine read, and the served state but its state and since', () => {
    const machine = projectMachine(machineStatus()) as Extract<ReturnType<typeof projectMachine>, { read: 'machine' }>;
    const agents = machine.machine.workspaces.find((w) => w.path === '/w/b')!.agents;
    expect(agents.map((a) => a.kind)).toEqual(['architect', 'architect', 'builder', 'builder']);
    const read = projectAgents(agentsReport()) as Extract<ReturnType<typeof projectAgents>, { read: 'agents' }>;
    const b = read.agents.workspaces.find((w) => w.path === '/w/b')!;
    expect(b.architects.find((a) => a.name === 'zed')!.agentState).toEqual({ state: 'needs-input', since: SINCE });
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
          { id: 'z-1', question: 'Ship it?', currentRuling: '', askedAt: '2026-12-01T10:00:00.000Z' },
          { id: 'a-2', question: 'Merge it?', currentRuling: 'yes', askedAt: null },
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
      decisions: async () => (asked.push('decisions'), decisionsReport()),
      workspaceNamed: () => null,
    };
    expect((await buildRead(sources, 'decisions', '/w/b')).read).toBe('decisions');
    expect(asked).toEqual(['decisions']);
  });
});

// ---------------------------------------------------------------------------
// The asking Tower's check
// ---------------------------------------------------------------------------

describe("the asker's check of a page", () => {
  function objectOf<Read extends PeerReadName>(read: Read): Record<string, unknown> {
    const projected = { machine: projectMachine(machineStatus()), agents: projectAgents(agentsReport()), decisions: projectDecisions(decisionsReport()) }[read];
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
