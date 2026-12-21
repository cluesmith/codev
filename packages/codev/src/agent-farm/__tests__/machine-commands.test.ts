/**
 * Spec 2125 section 7: `afx machine`, `afx machine agents` and `afx machine decisions`, locally and
 * with `--tower`, through the real peer route, the real SDK client and the real renderers. The
 * other Tower is a stand-in for the sender (`cloud().read`), which answers with the projection this
 * Tower's own reads are made from, so local and remote can be compared field for field; the asking
 * Tower's checks of a real answer are `peer-sender.test.ts`'s, and two real Towers are the e2e's.
 *
 * - The JSON shapes: bare local `afx machine --json` is today's report; local `--workspace` is the
 *   narrowed machine read; `agents` and `decisions` are one object locally and remotely, apart from
 *   `remote` and, in the decisions, this Tower's own codes and requests (Spec 2296).
 * - One renderer for `afx machine` and `afx machine --tower` (a spy on `renderMachineStatus`), and
 *   fields a read leaves out are not printed.
 * - Exit codes: a refusal and an incomplete read exit non-zero.
 * - Commander: the parent keeps its action beside its two subcommands.
 * - Issue #2452: `afx machine quota`, text and `--json` for each reader state, locally and with
 *   `--tower`, never a label, plan or reason; it takes no `--workspace`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import type { MachineDecisionsReport, MachineHarnessQuota, PeerDecisionsRead, PeerReadName, PeerReadResponse, PeerReadResult } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import {
  buildRead,
  projectAgents as projectAgentsRead,
  projectDecisions as projectDecisionsRead,
  projectMachine as projectMachineRead,
  projectQuota,
  type PeerReadSources,
} from '../peer/reads.js';
import type { PeerReadAskResult } from '../peer/sender.js';
import { createPeerRouteHandler, type PeerRouteDeps } from '../servers/peer-routes.js';
import { resolvePeerSettings } from '../../lib/config.js';
import {
  QUOTA_AS_OF,
  QUOTA_KEY_A,
  SENTINEL,
  agentsReport,
  attentionLogByWorkspace,
  attentionLogSource,
  decisionsReport,
  machineStatus as machineStatusFixture,
  quotaReadings,
  stuckByWorkspace,
  stuckSource,
} from './helpers/peer-read-fixtures.js';

const port = vi.hoisted(() => ({ value: 0 }));

// The command asks the Tower on its port; here, the test's server, by address.
vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const { TowerClient: Client } = await import('@cluesmith/codev-sdk/tower-client');
  return {
    ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
    getTowerClient: () => new Client({ host: '127.0.0.1', port: port.value }),
  };
});

// The renderer, spied on, so a test can see which one printed what.
vi.mock('../commands/machine-render.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../commands/machine-render.js')>();
  return { ...actual, renderMachineStatus: vi.fn(actual.renderMachineStatus) };
});

// The commands, passed through, so commander's parsing can be seen.
vi.mock('../commands/machine.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../commands/machine.js')>();
  return {
    ...actual,
    machineStatus: vi.fn(actual.machineStatus),
    machineAgents: vi.fn(actual.machineAgents),
    machineDecisions: vi.fn(actual.machineDecisions),
    machineQuota: vi.fn(actual.machineQuota),
  };
});

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn(), header: vi.fn(), kv: vi.fn(), blank: vi.fn(), debug: vi.fn() },
  fatal: vi.fn((message: string) => {
    throw new Error(`FATAL: ${message}`);
  }),
}));

import { renderMachineStatus } from '../commands/machine-render.js';
import { machineAgents, machineDecisions, machineQuota, machineStatus } from '../commands/machine.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { runAgentFarm } from '../cli.js';
import { logger } from '../utils/logger.js';

/** The projections, each typed as its own read. */
const projectMachine = (...args: Parameters<typeof projectMachineRead>) => projectMachineRead(...args) as Extract<PeerReadResult, { read: 'machine' }>;
const projectAgents = (...args: Parameters<typeof projectAgentsRead>) => projectAgentsRead(...args) as Extract<PeerReadResult, { read: 'agents' }>;
const projectDecisions = (...args: Parameters<typeof projectDecisionsRead>) => projectDecisionsRead(...args) as Extract<PeerReadResult, { read: 'decisions' }>;

const DEVVM = '01JDEVVM0000000000000000AA';
const READ_AT = Date.UTC(2026, 11, 9, 12, 0, 0);
const GENERATED_AT = '2026-12-09T09:00:00.000Z';

/** What this Tower's quota readers hold (Issue #2452); a test may replace it. */
let readings: () => MachineHarnessQuota[] = quotaReadings;

/** This Tower's reads: the fixtures, with the workspaces `a` and `b`. */
const sources: PeerReadSources = {
  machine: async () => machineStatusFixture(),
  agents: async () => agentsReport(),
  stuck: stuckSource,
  decisions: async () => decisionsReport(),
  quota: async () => ({ generatedAt: GENERATED_AT, quota: readings() }),
  attentionLog: attentionLogSource,
  workspaceNamed: (name) => (name === 'a' ? '/w/a' : name === 'b' ? '/w/b' : null),
};

/** This Tower's own decisions report: the fixtures', with the requests Tower lays over it. */
function ownDecisions(): MachineDecisionsReport {
  const report = decisionsReport();
  return { ...report, workspaces: report.workspaces.map((w) => ({ ...w, requests: { to: 'main', workspaceName: w.name, open: [] } })) };
}

/** The decisions read as this Tower's own `--json` prints it (Spec 2296): with each item's code, and the requests. */
const asOwn = (read: PeerDecisionsRead) => ({
  ...read,
  workspaces: read.workspaces.map((w) => ({
    ...w,
    items: w.items?.map((item) => ({ ...item, code: attentionItemCode(w.path, item.id) })) ?? null,
    requests: [],
    // Issue #2437: a read file's problems, none in the fixture.
    ...(w.items === null ? {} : { problems: [] }),
  })),
});

interface Stand {
  /** What the other Tower's read comes to; by default, its answer from the same projection, one page. */
  read: (tower: string, read: PeerReadName, workspace?: string) => Promise<PeerReadAskResult>;
  /** Answer `/api/peer/read` as a Tower without the route does. */
  olderTower: boolean;
  asked: Array<{ tower: string; read: PeerReadName; workspace: string | undefined }>;
}

let stand: Stand;
let server: http.Server;
let db: Database.Database;
let printed: string[];
let errors: string[];

async function answeredFrom(tower: string, read: PeerReadName, workspace?: string): Promise<PeerReadAskResult> {
  const path = workspace === undefined ? null : sources.workspaceNamed(workspace);
  return { outcome: 'answered', peer: { towerId: DEVVM, name: tower }, result: await buildRead(sources, read, path), pageTimes: [READ_AT], incomplete: null };
}

beforeEach(async () => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  stand = {
    read: answeredFrom,
    olderTower: false,
    asked: [],
  };
  const deps: PeerRouteDeps = {
    db: () => db,
    now: () => READ_AT,
    world: () => ({ registered: [], running: [], architectsOf: () => [] }),
    ownTower: () => ({ name: 'mbp', towerId: '01JMBP000000000000000000AA' }),
    settings: () => resolvePeerSettings({}),
    reads: sources,
    cloud: () => ({
      scopeToRegistration: () => {},
      registration: () => null,
      refreshListing: async () => {
        throw new Error('no listing in this test');
      },
      relay: () => ({ state: 'available', why: null }),
      reportSwitch: () => 'reporting',
      tunnelUp: () => true,
      wakeOutbox: () => {},
      show: async () => {
        throw new Error('no show in this test');
      },
      read: async (tower, read, workspace) => {
        stand.asked.push({ tower, read, workspace });
        return stand.read(tower, read, workspace);
      },
      outbox: () => ({ inFlightFor: () => null, pausedBecause: () => null }),
    }),
    log: () => {},
  };
  const handler = createPeerRouteHandler(deps);
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/machine') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(machineStatusFixture()));
      return;
    }
    if (stand.olderTower && url.pathname === '/api/peer/read') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND', message: `No peer route ${url.pathname}` }));
      return;
    }
    // Spec 2296: what `afx machine attention` adds on this Tower.
    if (url.pathname === '/api/machine/decisions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ownDecisions()));
      return;
    }
    void handler(req, res, url);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port.value = (server.address() as AddressInfo).port;
  printed = [];
  errors = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    printed.push(String(line));
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
  vi.mocked(renderMachineStatus).mockClear();
});

afterEach(async () => {
  readings = quotaReadings;
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  process.exitCode = undefined;
});

/** What one command printed as JSON. */
async function json(run: () => Promise<number>): Promise<Record<string, unknown>> {
  printed.length = 0;
  expect(await run()).toBe(0);
  expect(printed).toHaveLength(1);
  return JSON.parse(printed[0]) as Record<string, unknown>;
}

const REMOTE = { tower: 'devvm', readAt: new Date(READ_AT).toISOString(), pages: 1, complete: true };

/**
 * The agents read as `--json` prints it (Issue #2191): each `needsInput` with the words this reader
 * writes for it. The fixture's agents wait only at permission prompts.
 */
function asPrinted(agents: Extract<PeerReadResult, { read: 'agents' }>['agents']) {
  const printedRead = structuredClone(agents) as unknown as { workspaces: Array<{ architects: Array<{ agentState: any }>; builders: Array<{ agentState: any }> }> };
  for (const w of printedRead.workspaces) {
    for (const agent of [...w.architects, ...w.builders]) {
      if (agent.agentState?.needsInput === undefined) continue;
      expect(agent.agentState.needsInput.kind).toBe('permission');
      agent.agentState.needsInput.words = 'at a permission prompt';
    }
  }
  return printedRead;
}

describe('the JSON shapes (Spec 2125 section 7)', () => {
  it("bare local afx machine --json prints today's report, unchanged", async () => {
    expect(await json(() => machineStatus({ json: true }))).toEqual(machineStatusFixture());
    expect(stand.asked).toEqual([]);
  });

  it('local afx machine --workspace <name> --json prints the narrowed machine read, in the remote shape, without remote', async () => {
    const narrowed = await json(() => machineStatus({ json: true, workspace: 'a' }));
    expect(narrowed).toEqual(projectMachine(machineStatusFixture(), '/w/a').machine);
    expect(JSON.stringify(narrowed)).not.toContain(SENTINEL);
    expect(stand.asked).toEqual([]);
  });

  it('afx machine --tower <tower> --json prints the machine read and remote', async () => {
    const remote = await json(() => machineStatus({ json: true, tower: 'devvm' }));
    expect(remote).toEqual({ ...projectMachine(machineStatusFixture()).machine, remote: REMOTE });
    expect(stand.asked).toEqual([{ tower: 'devvm', read: 'machine', workspace: undefined }]);
  });

  it('afx machine agents and decisions --json print one object locally and remotely, apart from remote', async () => {
    for (const [read, run] of [
      ['agents', machineAgents],
      ['decisions', machineDecisions],
    ] as const) {
      const local = await json(() => run({ json: true }));
      const remote = await json(() => run({ json: true, tower: 'devvm' }));
      expect(remote.remote, read).toEqual(REMOTE);
      const { remote: _remote, ...rest } = remote;
      // Another Tower's decisions read has neither this Tower's codes nor its requests (Spec 2296), nor its files' problems (Issue #2437).
      expect(read === 'decisions' ? asOwn(rest as unknown as PeerDecisionsRead) : rest, read).toEqual(local);
      expect(Object.keys(local).sort(), read).toEqual(['generatedAt', 'workspaces']);
      expect(JSON.stringify(local), read).not.toContain(SENTINEL);
    }
    // Issue #2449: with each agent's Stuck item, each item's first-seen time and each workspace's own words.
    expect(await json(() => machineAgents({ json: true }))).toEqual(asPrinted(projectAgents(agentsReport(), null, stuckByWorkspace()).agents));
    expect(await json(() => machineDecisions({ json: true }))).toEqual(asOwn(projectDecisions(decisionsReport(), null, attentionLogByWorkspace()).decisions));
    const { remote: _remote, ...fromDevvm } = await json(() => machineDecisions({ json: true, tower: 'devvm' }));
    expect(fromDevvm).toEqual(projectDecisions(decisionsReport(), null, attentionLogByWorkspace()).decisions);
  });

  it('--workspace narrows agents and decisions locally, and is passed to the other Tower with --tower', async () => {
    const local = await json(() => machineAgents({ json: true, workspace: 'b' }));
    expect((local.workspaces as Array<{ path: string }>).map((w) => w.path)).toEqual(['/w/b']);
    const remote = await json(() => machineDecisions({ json: true, tower: 'devvm', workspace: 'b' }));
    expect((remote.workspaces as Array<{ path: string }>).map((w) => w.path)).toEqual(['/w/b']);
    expect(stand.asked).toEqual([{ tower: 'devvm', read: 'decisions', workspace: 'b' }]);
  });

  it("this Tower's own name reads locally: no remote", async () => {
    stand.read = async () => ({ outcome: 'self' });
    const own = await json(() => machineAgents({ json: true, tower: 'mbp' }));
    expect(own).toEqual(asPrinted(projectAgents(agentsReport(), null, stuckByWorkspace()).agents));
  });

  it("Issue #2191: --json words what another Tower's agents wait on from its ids, and an id it does not know as needs a person", async () => {
    const page = projectAgents(agentsReport());
    const [, b] = page.agents.workspaces;
    b.architects[1].agentState = { state: 'needs-input', since: b.architects[1].agentState!.since, needsInput: { kind: 'dialog', screen: 'dialog:account' } };
    b.builders[0].agentState = { state: 'needs-input', since: b.architects[1].agentState.since, needsInput: { kind: 'dialog', screen: 'dialog:from-a-later-codev' } };
    stand.read = async () => ({ outcome: 'answered', peer: { towerId: DEVVM, name: 'devvm' }, result: page, pageTimes: [READ_AT], incomplete: null });

    const remote = (await json(() => machineAgents({ json: true, tower: 'devvm' }))) as any;
    const [, read] = remote.workspaces;
    expect(read.architects[1].agentState.needsInput).toEqual({
      kind: 'dialog',
      screen: 'dialog:account',
      words: 'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal',
    });
    expect(read.builders[0].agentState.needsInput).toEqual({ kind: 'dialog', screen: 'dialog:from-a-later-codev', words: 'needs a person' });
  });
});

describe('one renderer for afx machine, locally and with --tower', () => {
  it('prints the machine read with renderMachineStatus, under a line naming the Tower and when it was read', async () => {
    expect(await machineStatus({})).toBe(0);
    const local = [...printed];
    expect(renderMachineStatus).toHaveBeenCalledTimes(1);
    expect(vi.mocked(renderMachineStatus).mock.calls[0][0]).toEqual(machineStatusFixture());

    printed.length = 0;
    expect(await machineStatus({ tower: 'devvm' })).toBe(0);
    expect(renderMachineStatus).toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderMachineStatus).mock.calls[1][0]).toEqual(projectMachine(machineStatusFixture()).machine);
    expect(printed.slice(0, 2)).toEqual([`Read from devvm at ${REMOTE.readAt}`, '']);
    // The same sections in the same order; what the read leaves out is not printed.
    const heads = (lines: string[]) => lines.filter((line) => /^\S/.test(line)).map((line) => line.replace(/\s*\(.*$/, ''));
    expect(heads(printed.slice(2))).toEqual(heads(local));
    expect(local.join('\n')).toContain(SENTINEL);
    expect(printed.join('\n')).not.toContain(SENTINEL);
    expect(printed).toContain('  Memory:      7.5 GB available of 14.9 GB');
    expect(printed).toContain('Machine Manager: running');
  });

  it('prints the agents read with the builders waiting at a gate first, then the agents that need a person', async () => {
    expect(await machineAgents({})).toBe(0);
    expect(printed.slice(0, 3)).toEqual(['Waiting at a gate', expect.stringMatching(/^ {2}b: builder-b at plan-approval, since /), '']);
    // Issue #2191: worded by the reader from the kind; a permission's tool and summary never arrive.
    expect(printed.slice(3, 7)).toEqual([
      'Needs a person',
      expect.stringMatching(/^ {2}b: architect zed: at a permission prompt, since /),
      expect.stringMatching(/^ {2}b: builder builder-b: at a permission prompt, since /),
      '',
    ]);
    expect(printed).toContain('Workspaces');
    expect(printed).toContain('  b (running, its agents could not all be read): /w/b');
    expect(printed).toContain('    architects: main, zed (needs-input)');
    // Spec 2458: the builder's own estimate (30), never the computed progress (40) beside it.
    expect(printed).toContain('      builder-a: issue 42, spir implement (reads_receiver), 30%');
    expect(printed.join('\n')).not.toContain('40%');
    expect(printed).toContain('  a (stopped): /w/a');
    expect(printed.join('\n')).not.toContain(SENTINEL);
  });

  it("prints the decisions read: each item's question, and the word or that it waits", async () => {
    expect(await machineDecisions({ tower: 'devvm' })).toBe(0);
    expect(printed).toEqual([
      `Read from devvm at ${REMOTE.readAt}`,
      '',
      'Attention',
      '  a: /w/a (no Decisions file)',
      // Spec 2209: the one count, what waits on the owner; the ruled a-2 is listed, not counted. Spec 2496: z-1,
      // on ice in the fixture's record, is not counted either, and is listed after the others under "On ice".
      '  b: /w/b (nothing waiting)',
      '    a-2: Merge it?',
      // Tower has no record of a-2: no first-seen time.
      '      your word: yes',
      // Issue #2435: the recommended word.
      '      recommended: ship',
      '    On ice',
      '      z-1: Ship it?',
      // Issue #2449: when Tower first saw it, from its own record.
      expect.stringMatching(/^ {8}on ice since .* ago, until you say, asked .*, first seen .* ago$/),
      // Issue #2435: the recommended word, and the Impact line as plain text.
      '        recommended: ship',
      '        impact: it ships tonight.',
      // Issue #2449: the owner's recent answers in their own words, newest first; a word alone and one too old are not there.
      expect.stringMatching(/^ {4}your words on r-1: Release it\? \(ship\), .* ago$/),
      '      After the docs land.',
      expect.stringMatching(/^ {4}your words on r-2, .* ago$/),
      // A read carries no line feed: each line break is one space.
      '      Neither: ask me Monday. And tell main.',
      expect.stringMatching(/^ {4}your words on r-4: Backticked \(hold\), .* ago$/),
      '      Until Friday.',
    ]);
  });

  it('counts what waits the same locally as from another Tower (Spec 2209), z-1 on ice in neither (Spec 2496)', async () => {
    expect(await machineDecisions({})).toBe(0);
    expect(printed).toContain('  b: /w/b (nothing waiting)');
    // This Tower's own read names each item with its code.
    expect(printed).toContainEqual(expect.stringMatching(/^ {6}\[\S+\] z-1: Ship it\?$/));
    printed.length = 0;
    expect(await machineDecisions({ tower: 'devvm' })).toBe(0);
    expect(printed).toContain('  b: /w/b (nothing waiting)');
    expect(printed).toContain('      z-1: Ship it?');
  });
});

describe('exit codes and refusals', () => {
  it('a refusal exits non-zero with its words and the other Tower’s own', async () => {
    stand.read = async () => ({
      outcome: 'refused',
      by: 'peer',
      reason: 'no-grant',
      message: 'Refused by devvm: mbp may not make the agents read there (it needs the read capability). On devvm: afx peer grant mbp --read',
      retryAfterSec: null,
      peer: { towerId: DEVVM, name: 'devvm' },
      detail: "Codev Cloud does not name mbp as the account's coordinator",
    });
    await expect(machineAgents({ tower: 'devvm' })).rejects.toThrow(
      'Refused by devvm: mbp may not make the agents read there (it needs the read capability). On devvm: afx peer grant mbp --read\n' +
        "devvm said: Codev Cloud does not name mbp as the account's coordinator",
    );
    expect(printed).toEqual([]);
  });

  it('an incomplete read prints what it has, says why and how many pages arrived on stderr, and exits 1', async () => {
    const why = 'Refused by devvm: rate limited; ask again in 40 seconds.';
    stand.read = async (tower, read, workspace) => ({
      ...((await answeredFrom(tower, read, workspace)) as Extract<PeerReadAskResult, { outcome: 'answered' }>),
      pageTimes: [READ_AT, READ_AT + 1_000],
      incomplete: { reason: 'rate-limited', message: why },
    });
    expect(await machineDecisions({ tower: 'devvm', json: true })).toBe(1);
    const out = JSON.parse(printed[0]) as PeerReadResponse & { remote: { complete: boolean } };
    expect(out.remote).toEqual({ ...REMOTE, pages: 2, complete: false });
    expect(Object.keys(out)).toEqual(['generatedAt', 'workspaces', 'remote']);
    expect(errors).toEqual([`The read is incomplete: only 2 pages arrived. ${why}`]);

    printed.length = 0;
    errors.length = 0;
    expect(await machineDecisions({ tower: 'devvm' })).toBe(1);
    expect(printed[0]).toBe(`Read from devvm at ${REMOTE.readAt}`);
    expect(printed).toContain('    a-2: Merge it?');
    expect(errors).toEqual([`The read is incomplete: only 2 pages arrived. ${why}`]);
  });

  it("names each page's time beside the Tower when the pages were read more than a minute apart", async () => {
    const answered = (times: number[]) => async (tower: string, read: PeerReadName, workspace?: string) => ({
      ...((await answeredFrom(tower, read, workspace)) as Extract<PeerReadAskResult, { outcome: 'answered' }>),
      pageTimes: times,
    });
    const iso = (at: number) => new Date(at).toISOString();
    stand.read = answered([READ_AT, READ_AT + 30_000, READ_AT + 60_000]);
    expect(await machineAgents({ tower: 'devvm' })).toBe(0);
    expect(printed[0]).toBe(`Read from devvm at ${REMOTE.readAt}`);

    printed.length = 0;
    stand.read = answered([READ_AT, READ_AT + 61_000]);
    expect(await machineAgents({ tower: 'devvm' })).toBe(0);
    expect(printed[0]).toBe(`Read from devvm at ${REMOTE.readAt} (pages at ${iso(READ_AT)}, ${iso(READ_AT + 61_000)})`);
    // The page times are for a person: --json keeps section 7's remote.
    expect((await json(() => machineAgents({ tower: 'devvm', json: true }))).remote).toEqual({ ...REMOTE, pages: 2 });
  });

  it('a workspace name nothing answers to here is refused with the route’s own code', async () => {
    await expect(machineAgents({ workspace: 'nowhere' })).rejects.toThrow('No workspace here answers to nowhere.');
  });

  it('a Tower without the read route is older: restart it', async () => {
    stand.olderTower = true;
    await expect(machineDecisions({})).rejects.toThrow('this Tower is older: its Codev has no /api/peer/read. Update it, then restart Tower');
  });
});

describe('commander: the parent keeps its action beside its subcommands', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('__exit__');
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.mocked(machineStatus).mockClear();
    vi.mocked(machineAgents).mockClear();
    vi.mocked(machineDecisions).mockClear();
  });

  const none = { json: undefined, port: undefined };

  it('afx machine, and afx machine --tower x', async () => {
    vi.mocked(machineStatus).mockResolvedValueOnce(0);
    await runAgentFarm(['machine']);
    expect(machineStatus).toHaveBeenLastCalledWith(none);
    vi.mocked(machineStatus).mockResolvedValueOnce(0);
    await runAgentFarm(['machine', '--tower', 'x']);
    expect(machineStatus).toHaveBeenLastCalledWith({ ...none, tower: 'x' });
    expect(machineAgents).not.toHaveBeenCalled();
  });

  it('afx machine agents, with its options after or before the subcommand', async () => {
    vi.mocked(machineAgents).mockResolvedValue(0);
    await runAgentFarm(['machine', 'agents']);
    expect(machineAgents).toHaveBeenLastCalledWith(none);
    await runAgentFarm(['machine', 'agents', '--tower', 'x', '--json', '-p', '4200']);
    expect(machineAgents).toHaveBeenLastCalledWith({ tower: 'x', json: true, port: 4200 });
    await runAgentFarm(['machine', '--tower', 'x', 'agents']);
    expect(machineAgents).toHaveBeenLastCalledWith({ ...none, tower: 'x' });
    expect(machineStatus).not.toHaveBeenCalled();
  });

  it('afx machine decisions --workspace w', async () => {
    vi.mocked(machineDecisions).mockResolvedValueOnce(0);
    await runAgentFarm(['machine', 'decisions', '--workspace', 'w']);
    expect(machineDecisions).toHaveBeenLastCalledWith({ ...none, workspace: 'w' });
  });

  it("an exit code is the command's, and a failure exits 1 with its words", async () => {
    vi.mocked(machineAgents).mockResolvedValueOnce(1);
    await runAgentFarm(['machine', 'agents']);
    expect(process.exitCode).toBe(1);
    vi.mocked(machineDecisions).mockRejectedValueOnce(new Error('Refused by devvm: it could not read the query.'));
    await expect(runAgentFarm(['machine', 'decisions', '--tower', 'devvm'])).rejects.toThrow('__exit__');
    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.error).toHaveBeenCalledWith('Refused by devvm: it could not read the query.');
  });

  it('a word that is not a subcommand is refused, not read as afx machine', async () => {
    await expect(runAgentFarm(['machine', 'agent'])).rejects.toThrow('__exit__');
    expect(machineStatus).not.toHaveBeenCalled();
    expect(machineAgents).not.toHaveBeenCalled();
  });
});

describe('Issue #2452: afx machine quota', () => {
  const STATES: Array<[MachineHarnessQuota['state'], string]> = [
    ['read', 'read'],
    ['reading', 'reading: no reading has finished yet'],
    ['stale', 'stale: the sign-in has lapsed; the last reading is kept'],
    ['refused', 'refused: the provider would not answer'],
    ['changed', "changed: the provider's answer is of a shape Codev cannot read"],
    ['signed-out', 'signed out'],
    ['unavailable', 'unavailable: there is no account quota to read'],
    ['unreadable', 'unreadable: Tower could not read it'],
    ['off', "off: the Tower's quota reading is turned off (tower.quotaCalls)"],
  ];

  it('prints each harness, its accounts current first by key, and each window', async () => {
    expect(await machineQuota({})).toBe(0);
    // When each was read is relative to now: kept apart, and checked to be said.
    expect(printed.filter((line) => line.includes(', read ')).every((line) => /, read .+ ago$/.test(line))).toBe(true);
    expect(printed.map((line) => line.replace(/, read .+ ago$/, ', read <age>'))).toEqual([
      'Quota',
      '  claude    read',
      `    account ${QUOTA_KEY_A} (current), read <age>`,
      '      5-hour: 42% used, resets 2026-12-09T12:00:00.000Z',
      '      weekly: 17.3% used',
      '      weekly · Opus: no window open',
      '    account fedcba9876543210, read <age>',
      '      5-hour: 42% used, resets 2026-12-09T12:00:00.000Z',
      '  codex     refused: the provider would not answer; next try at 2026-12-09T10:00:00.000Z',
      '    account fedcba9876543210 (current), read <age>',
      '      5-hour: 42% used, resets 2026-12-09T12:00:00.000Z',
      '      weekly: 17.3% used',
      '  gemini    stale: the sign-in has lapsed; the last reading is kept',
      '    account (no key: the provider names none) (current), read <age>',
      '      Gemini Models',
      '        5-hour: 42% used, resets 2026-12-09T12:00:00.000Z',
      '        weekly: 17.3% used',
      '      Other models',
      '        no windows',
      '  opencode  unavailable: there is no account quota to read',
    ]);
    expect(printed.join('\n')).not.toContain(SENTINEL);
  });

  it('words every reader state, text and --json alike, with no reason', async () => {
    for (const [state, words] of STATES) {
      readings = () => [{ harness: 'claude', state, reason: `${SENTINEL}-reason`, nextTryAt: null, accounts: [] }];
      printed.length = 0;
      expect(await machineQuota({})).toBe(0);
      expect(printed, state).toEqual(['Quota', `  claude    ${words}`]);
      const out = await json(() => machineQuota({ json: true }));
      expect(out, state).toEqual({ generatedAt: GENERATED_AT, harnesses: [{ harness: 'claude', state, nextTryAt: null, accounts: [] }] });
    }
  });

  it('a read with no harnesses says so', async () => {
    readings = () => [];
    expect(await machineQuota({})).toBe(0);
    expect(printed).toEqual(['Quota', '  no harnesses']);
  });

  it('--json is the read, locally and from another Tower, which adds remote', async () => {
    const local = await json(() => machineQuota({ json: true }));
    expect(local).toEqual(JSON.parse(JSON.stringify(projectQuota(GENERATED_AT, quotaReadings()).quota)));
    expect(JSON.stringify(local)).not.toContain(SENTINEL);
    const remote = await json(() => machineQuota({ tower: 'devvm', json: true }));
    expect(remote).toEqual({ ...local, remote: REMOTE });
    expect(stand.asked).toEqual([{ tower: 'devvm', read: 'quota', workspace: undefined }]);
    printed.length = 0;
    expect(await machineQuota({ tower: 'devvm' })).toBe(0);
    expect(printed.slice(0, 3)).toEqual([`Read from devvm at ${REMOTE.readAt}`, '', 'Quota']);
  });

  it("a refusal exits non-zero with the sending Tower's words", async () => {
    const words =
      "devvm does not know the quota read: its Codev is older than this Tower's. " +
      'Upgrade Codev on devvm and restart its Tower, then ask again: afx machine quota --tower devvm';
    stand.read = async () => ({ outcome: 'refused', by: 'peer', reason: 'malformed', message: words, retryAfterSec: null, peer: { towerId: DEVVM, name: 'devvm' }, detail: null });
    await expect(machineQuota({ tower: 'devvm' })).rejects.toThrow(words);
    expect(printed).toEqual([]);
  });

  it('says how many entries a bound left out', async () => {
    readings = () => [{ harness: 'claude', state: 'read', reason: null, nextTryAt: null, accounts: [
      { label: null, current: true, accountKey: QUOTA_KEY_A, plan: null, asOf: QUOTA_AS_OF, groups: [{ name: null, windows: [{ label: 'x'.repeat(49), usedPercent: 1, resetsAt: null }] }] },
    ] }];
    expect(await machineQuota({})).toBe(0);
    expect(printed.at(-1)).toBe('1 harnesses, accounts, groups or windows not listed: a value of theirs does not fit what a read may carry.');
  });

  it('the route refuses a workspace on the quota read, and the command takes none', async () => {
    const { TowerClient: Client } = await import('@cluesmith/codev-sdk/tower-client');
    const asked = await new Client({ host: '127.0.0.1', port: port.value }).getPeerRead({ read: 'quota', workspace: 'a' });
    expect(asked).toMatchObject({ ok: false, status: 400, error: "The quota read is the machine's: it takes no 'workspace'. (INVALID_PARAMS)" });

    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('__exit__');
    }) as never);
    vi.mocked(machineQuota).mockClear();
    await expect(runAgentFarm(['machine', '--workspace', 'a', 'quota'])).rejects.toThrow('__exit__');
    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.error).toHaveBeenCalledWith("afx machine quota is the machine's: it takes no --workspace");
    expect(machineQuota).not.toHaveBeenCalled();

    vi.mocked(machineQuota).mockResolvedValueOnce(0);
    await runAgentFarm(['machine', 'quota', '--tower', 'x', '--json', '-p', '4200']);
    expect(machineQuota).toHaveBeenLastCalledWith({ tower: 'x', json: true, port: 4200 });
  });
});
