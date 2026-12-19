/**
 * Spec 2296: `afx machine attention` on this Tower, with the owner's requests and the code that names each
 * item in a message to the Machine Manager. The read is the real projection and the renderer the real one;
 * the Tower client is a stand-in. With `--tower` nothing is added: `machine-commands.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecisionRequest, MachineDecisionsReport } from '@cluesmith/codev-types';
import { buildRead, type PeerReadSources } from '../peer/reads.js';
import { NO_READS, decisionsReport } from './helpers/peer-read-fixtures.js';

const tower = vi.hoisted(() => ({ getPeerRead: vi.fn(), getMachineDecisions: vi.fn() }));
vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  getTowerClient: () => tower,
}));

const { machineDecisions } = await import('../commands/machine.js');
const { attentionItemCode } = await import('../utils/attention-item-code.js');

const TIME = 'Mon 14 Dec, 10:00 am';
const asked = (markdown: string, to?: string) => ({ kind: 'asked' as const, time: TIME, markdown, answered: false, ...(to === undefined ? {} : { to }) });
const REQUESTS: DecisionRequest[] = [
  { id: 'request.a1', waitingOn: 'owner', qa: [asked('\nLook into the nightly failure\nIt failed twice.', 'main'), { kind: 'answer', name: 'main', time: TIME, markdown: 'A full disk.' }] },
  { id: 'request.b2', waitingOn: 'architect', qa: [asked('Tidy the labels', 'main')] },
];

let report: MachineDecisionsReport;
let printed: string[];

/** The read's sources over `read`, with an empty Attention log: no first-seen times and no own words (Issue #2449), so the lines here are what Spec 2296 prints. */
const sourcesOver = (read: () => MachineDecisionsReport): PeerReadSources => ({
  ...NO_READS,
  decisions: async () => read(),
  attentionLog: (paths) => paths.map(() => ({ firstSeen: new Map(), pageRulings: [] })),
});

beforeEach(() => {
  vi.clearAllMocks();
  report = decisionsReport();
  report.workspaces.forEach((w, i) => {
    w.requests = { to: 'main', workspaceName: w.name, open: i === 0 ? REQUESTS : [] };
  });
  const sources = sourcesOver(decisionsReport);
  tower.getPeerRead.mockImplementation(async ({ read, workspace }: { read: 'decisions'; workspace?: string }) => ({
    ok: true,
    result: await buildRead(sources, read, workspace === undefined ? null : `/w/${workspace}`),
  }));
  tower.getMachineDecisions.mockImplementation(async () => ({ ok: true, report }));
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void printed.push(String(line)));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const code = (id: string, workspace = '/w/b'): string => attentionItemCode(workspace, id);

describe('Spec 2296 — afx machine attention on this Tower', () => {
  it('prints codes and requests beside the items, and counts both', async () => {
    expect(await machineDecisions({})).toBe(0);
    expect(printed).toEqual([
      'Attention',
      '  a: /w/a (no Decisions file)',
      '  b: /w/b (2 waiting)',
      `    [${code('z-1')}] z-1: Ship it?`,
      expect.stringMatching(/^ {6}waiting for your word, asked /),
      // Issue #2435: on this Tower too, from the same projection.
      '      recommended: ship',
      '      impact: it ships tonight.',
      `    [${code('a-2')}] a-2: Merge it?`,
      '      your word: yes',
      '      recommended: ship',
      `    [${code('request.a1')}] your request: Look into the nightly failure`,
      '      answered by main, waiting for your word',
      `    [${code('request.b2')}] your request: Tidy the labels`,
      "      waiting for main's answer",
    ]);
  });

  it('--json has them as extra keys, and --workspace narrows both', async () => {
    expect(await machineDecisions({ json: true, workspace: 'b' })).toBe(0);
    const { workspaces } = JSON.parse(printed.join('\n')) as { workspaces: Array<Record<string, any>> };
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0].items.map((item: any) => [item.id, item.code])).toEqual([['z-1', code('z-1')], ['a-2', code('a-2')]]);
    expect(workspaces[0].requests).toEqual(REQUESTS.map((request) => ({ ...request, code: code(request.id), setAside: false })));
  });

  it('a tracked request is marked so; one set aside in Tracking waits on nobody and is not counted (Spec 2299)', async () => {
    const trackedAt = '2026-12-14T18:00:00.000Z';
    report.workspaces[0].requests = {
      to: 'main', workspaceName: 'b', open: [{ ...REQUESTS[1], trackedAt }], tracked: [{ ...REQUESTS[0], trackedAt }],
    };
    await machineDecisions({ workspace: 'b' });
    expect(printed[1]).toBe('  b: /w/b (1 waiting)');
    expect(printed.slice(-4)).toEqual([
      `    [${code('request.b2')}] your request (tracked): Tidy the labels`,
      "      waiting for main's answer",
      `    [${code('request.a1')}] your request (tracked): Look into the nightly failure`,
      '      set aside until it is answered again',
    ]);
    printed = [];
    await machineDecisions({ json: true, workspace: 'b' });
    const { workspaces } = JSON.parse(printed.join('\n')) as { workspaces: Array<Record<string, any>> };
    expect(workspaces[0].requests.map((request: any) => [request.id, request.setAside, request.trackedAt])).toEqual([
      ['request.b2', false, trackedAt],
      ['request.a1', true, trackedAt],
    ]);
  });

  it('a stuck terminal (Spec 2294) with its code, how long, and why; --json has `stuck` with codes', async () => {
    const since = new Date(Date.now() - 12 * 60_000).toISOString();
    const stuck = {
      id: 'stuck.builder.spir-44', kind: 'builder' as const, agent: 'spir-44', cause: 'screen', since,
      why: "At a dialog that needs a person's choice.", action: 'Open it and choose.', heldMessages: 0, tabId: 'spir-44', terminalId: 't-1', harness: 'claude',
    };
    report.workspaces[0].stuck = [stuck];
    await machineDecisions({ workspace: 'b' });
    expect(printed[1]).toBe('  b: /w/b (2 waiting)');
    expect(printed.slice(-2)).toEqual([
      expect.stringMatching(new RegExp(`^    \\[${code('stuck.builder.spir-44')}\\] builder spir-44 became stuck 12m ago$`)),
      "      At a dialog that needs a person's choice.",
    ]);
    printed = [];
    await machineDecisions({ json: true, workspace: 'b' });
    const { workspaces } = JSON.parse(printed.join('\n')) as { workspaces: Array<Record<string, any>> };
    expect(workspaces[0].stuck).toEqual([{ ...stuck, code: code('stuck.builder.spir-44') }]);
  });

  it('a workspace with requests and no Decisions file shows them, and counts what waits', async () => {
    report.workspaces[1].requests!.open = [REQUESTS[0]];
    await machineDecisions({ workspace: 'a' });
    expect(printed).toEqual([
      'Attention',
      '  a: /w/a (no Decisions file, 1 waiting)',
      `    [${code('request.a1', '/w/a')}] your request: Look into the nightly failure`,
      '      answered by main, waiting for your word',
    ]);
  });

  it('a workspace that stopped between the two reads says its requests are missing; --json has null', async () => {
    report.workspaces = [report.workspaces[0]];
    await machineDecisions({});
    expect(printed.slice(0, 3)).toEqual(['Attention', '  a: /w/a (no Decisions file)', '    its requests could not be read: it stopped meanwhile']);
    printed.length = 0;
    await machineDecisions({ json: true });
    expect((JSON.parse(printed.join('\n')) as any).workspaces[0].requests).toBeNull();
  });

  it('requests that could not be asked for are an error, never an empty list', async () => {
    tower.getMachineDecisions.mockResolvedValueOnce({ ok: false, error: 'its requests could not be read' });
    await expect(machineDecisions({})).rejects.toThrow('Tower refused: its requests could not be read');
    tower.getMachineDecisions.mockResolvedValueOnce({ ok: false, error: 'not found', unknownRoute: true });
    await expect(machineDecisions({})).rejects.toThrow('this Tower is older');
    delete report.workspaces[0].requests;
    await expect(machineDecisions({})).rejects.toThrow('this Tower is older');
    expect(printed).toEqual([]);
  });

  it('Issue #2437: a file problem is a line under its workspace, naming the items outside ## Open; --json has them', async () => {
    report.workspaces[0].open = { ...report.workspaces[0].open!, problems: ['items-outside-open'], outsideOpen: ['main-1'] };
    await machineDecisions({ workspace: 'b' });
    expect(printed.slice(0, 3)).toEqual([
      'Attention',
      '  b: /w/b (2 waiting)',
      '    file problem: the file has 1 item outside ## Open, not shown here: main-1',
    ]);
    printed.length = 0;
    await machineDecisions({ json: true, workspace: 'b' });
    expect((JSON.parse(printed.join('\n')) as any).workspaces[0]).toMatchObject({ problems: ['items-outside-open'], outsideOpen: ['main-1'] });
    // The read between Towers carries no file problems: another Tower's shows none.
    printed.length = 0;
    await machineDecisions({ tower: 'devvm' });
    expect(printed.join('\n')).not.toContain('file problem');
  });

  it('Issue #2437: a workspace whose only item is outside ## Open is never "nothing waiting"', async () => {
    report.workspaces[0].open = { ...report.workspaces[0].open!, items: [], problems: ['items-outside-open'], outsideOpen: ['main-1'] };
    report.workspaces[0].requests!.open = [];
    // The items are the read's: b's file has none under ## Open there either.
    const read = decisionsReport();
    read.workspaces[0].open = { ...read.workspaces[0].open!, items: [] };
    const sources = sourcesOver(() => read);
    tower.getPeerRead.mockImplementation(async ({ read: name, workspace }: { read: 'decisions'; workspace?: string }) => ({
      ok: true,
      result: await buildRead(sources, name, workspace === undefined ? null : `/w/${workspace}`),
    }));
    await machineDecisions({ workspace: 'b' });
    expect(printed).toEqual([
      'Attention',
      '  b: /w/b',
      '    file problem: the file has 1 item outside ## Open, not shown here: main-1',
    ]);
  });

  it("Issue #2437: each file problem in the tab's words, as plain text", async () => {
    const { fileProblemWords } = await import('../commands/machine-render.js');
    expect(fileProblemWords('open-missing', [])).toBe('the file has no ## Open section, so there is nothing to rule on');
    expect(fileProblemWords('open-multiple', [])).toBe('the file has more than one ## Open section; every item is read-only until there is one');
    expect(fileProblemWords('ruled-multiple', [])).toBe('the file has more than one ## Ruled section; only the first is read');
    expect(fileProblemWords('items-outside-open', ['main-1', 'web-3'])).toBe('the file has 2 items outside ## Open, not shown here: main-1, web-3');
  });

  it('another Tower is asked for its read alone', async () => {
    await machineDecisions({ tower: 'devvm' });
    expect(tower.getMachineDecisions).not.toHaveBeenCalled();
    expect(printed.join('\n')).not.toContain(code('z-1'));
  });
});

it('lists only follow-up metadata on the local and --tower reads; request exposure stays as it was', async () => {
  const at = '2026-12-18T17:00:00.000Z';
  const followup = {
    id: 'followup.1a2b3c4d', architect: 'review', title: 'Migration check', owes: 'Send a result',
    openedAt: at, dueAt: null, latestNewsAt: at,
  };
  report.workspaces[0].followups = [{ ...followup, endedAt: null, posts: [{ kind: 'news', markdown: 'THREAD_ONLY_2462', at }] }];
  const sources = {
    ...sourcesOver(() => report),
    followups: (paths: readonly string[]) => new Map(paths.map((path) => [path, path === '/w/b' ? [followup] : []])),
  };
  tower.getPeerRead.mockImplementation(async () => ({ ok: true, result: await buildRead(sources, 'decisions', '/w/b') }));
  for (const towerName of [undefined, 'trial-peer']) {
    await machineDecisions({ tower: towerName, json: true });
    expect(printed.join('\n')).not.toContain('THREAD_ONLY_2462');
    const { workspaces: [workspace] } = JSON.parse(printed.join('\n'));
    expect(workspace.followups).toEqual([followup]);
    if (towerName !== undefined) expect(workspace).not.toHaveProperty('requests');
    else expect(workspace.requests[0].qa).toEqual(REQUESTS[0].qa);
    printed.length = 0;
  }
  await machineDecisions({ tower: 'trial-peer' });
  expect(printed).toContain('    review follows up: Migration check (followup.1a2b3c4d)');
});
