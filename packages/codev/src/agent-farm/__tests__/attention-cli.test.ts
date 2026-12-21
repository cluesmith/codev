/**
 * Spec 2209 — `afx attention answer` and `afx attention show`: who may answer, what is sent to
 * Tower, what each of Tower's refusals prints, and how a thread reads in a terminal. Spec 2269 —
 * both on a request's id, and `afx attention requests`. Spec 2299 — `track`, `tracked`, and `show` from
 * outside the workspace.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressBookWorkspace, DecisionQaEntry, DecisionRequest, DecisionThread, MachineDecisionsReport } from '@cluesmith/codev-types';
import { trackNotice } from '../servers/decisions/thread.js';
import { logger } from '../utils/logger.js';

const sender = vi.hoisted(() => ({ from: 'architect:main', workspace: '/w/one' as string | undefined, root: '/w/one' as string | null }));
vi.mock('../commands/send.js', () => ({
  detectSender: () => ({ from: sender.from, workspace: sender.workspace }),
  detectWorkspaceRoot: () => sender.root,
}));

const client = vi.hoisted(() => ({
  probeHealth: vi.fn(), answerDecision: vi.fn(), getDecisionThread: vi.fn(), getDecisionRequests: vi.fn(),
  trackDecisionRequest: vi.fn(), getMachineDecisions: vi.fn(), getAddressBook: vi.fn(), getAttentionHistory: vi.fn(),
  openDecisionFollowup: vi.fn(), endDecisionFollowup: vi.fn(),
  getDecisions: vi.fn(), iceDecisionItems: vi.fn(), uniceDecisionItems: vi.fn(),
}));
vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  getTowerClient: () => client,
}));

const {
  answeredMessage, attentionAnswer, attentionDone, attentionFollow, attentionIce, attentionRequests, attentionShow, attentionTrack, attentionTracked,
  attentionUnice, iceUntil, renderRequests, renderThread,
} = await import('../commands/attention.js');

let dir: string;
let printed: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attention-cli-'));
  Object.assign(sender, { from: 'architect:main', workspace: '/w/one', root: '/w/one' });
  client.probeHealth.mockReset().mockResolvedValue({ state: 'running' });
  client.answerDecision.mockReset().mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, document: { items: [] } } });
  client.getDecisionThread.mockReset();
  client.getDecisionRequests.mockReset();
  client.openDecisionFollowup.mockReset();
  client.endDecisionFollowup.mockReset();
  client.getDecisions.mockReset();
  client.iceDecisionItems.mockReset();
  client.uniceDecisionItems.mockReset();
  // Spec 2303: nothing logged here; what `show` prints of a closed item is spec-2303-history-command's.
  client.getAttentionHistory.mockReset().mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, entries: [], more: false } });
  client.trackDecisionRequest.mockReset();
  client.getMachineDecisions.mockReset();
  client.getAddressBook.mockReset().mockResolvedValue({ ok: true, result: { workspaces: [
    inBook('/w/one', 'one'), inBook('/w/Two', 'shop'), inBook('/a/same', null), inBook('/w/stopped', 'stopped', false),
  ] } });
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => { printed.push(args.join(' ')); });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** One workspace as Tower's address book lists it. */
function inBook(workspacePath: string, addressName: string | null, running = true): AddressBookWorkspace {
  return { path: workspacePath, running, addressName, agents: [] };
}

const refusal = (code: string, message: string) => ({ kind: 'verdict', status: 409, verdict: { ok: false, code, message } });

describe('afx attention answer', () => {
  it('sends the answer as the architect whose terminal it is, in its workspace', async () => {
    Object.assign(sender, { from: 'architect:mobile-web', workspace: '/w/two' });
    await attentionAnswer({ id: 'main-1', number: '2', answer: 'Because.' });
    expect(client.answerDecision.mock.calls).toEqual([['/w/two', { id: 'main-1', number: 2, answer: 'Because.', from: 'mobile-web' }]]);
    expect(printed.join('\n')).toContain('Answered question 2 on main-1');
  });

  describe('says when the answer replaces an earlier one (Issue #2248)', () => {
    type Answer = Extract<DecisionQaEntry, { kind: 'answer' }>;
    const reply = (name: string, markdown: string, superseded = false): Answer =>
      ({ kind: 'answer', number: 2, name, time: '2026-12-11 02:06 UTC', markdown, ...(superseded ? { superseded: true as const } : {}) });
    /** Tower's answer: the item read back after recording, with `qa` on it. */
    const answered = (qa: DecisionQaEntry[]) =>
      client.answerDecision.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, document: { items: [{ id: 'main-1', qa }] } } });
    const asked: DecisionQaEntry = { kind: 'asked', number: 2, time: '2026-12-11 02:05 UTC', markdown: 'Why?', to: 'main', answered: true };

    it("the question's first answer: as before", async () => {
      answered([asked, reply('main', 'Because.')]);
      await attentionAnswer({ id: 'main-1', number: '2', answer: 'Because.' });
      expect(printed).toEqual([expect.stringContaining('Answered question 2 on main-1; the owner sees it on the item.')]);
    });

    it('a second answer replaces the first, which now shows as superseded', async () => {
      answered([asked, reply('main', 'It costs $40.', true), reply('main', 'It costs $400.')]);
      await attentionAnswer({ id: 'main-1', number: '2', answer: 'It costs $400.' });
      expect(printed).toEqual([expect.stringContaining('Answered question 2 on main-1. It replaces the earlier answer, which now shows as superseded on the item.')]);
    });

    it('a third replaces both earlier ones; whoever gave them', () => {
      expect(answeredMessage('main-1', 2, [reply('ops', 'One.', true), reply('main', 'Two.', true), reply('main', 'Three.')], { name: 'main', text: 'Three.' }))
        .toEqual({ level: 'success', text: 'Answered question 2 on main-1. It replaces the 2 earlier answers, which now show as superseded on the item.' });
    });

    it("an answer to another question, or another item's, replaces nothing", async () => {
      client.answerDecision.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, document: { items: [
        { id: 'main-1', qa: [{ ...reply('main', 'Old.', true), number: 1 }, { ...reply('main', 'New.'), number: 1 }, reply('main', 'Because.')] },
        { id: 'main-2', qa: [reply('main', 'Other.', true), reply('main', 'Other, corrected.')] },
      ] } } });
      await attentionAnswer({ id: 'main-1', number: '2', answer: 'Because.' });
      expect(printed).toEqual([expect.stringContaining('Answered question 2 on main-1; the owner sees it on the item.')]);
    });

    it('the same answer given again after a later one: says it is still superseded, and warns', async () => {
      // Tower keeps one copy of an architect's same answer to a question, so nothing new was recorded.
      answered([asked, reply('main', 'It costs $40.', true), reply('main', 'It costs $400.')]);
      await attentionAnswer({ id: 'main-1', number: '2', answer: 'It costs $40.' });
      expect(printed).toEqual([expect.stringContaining('[warn]')]);
      expect(printed[0]).toContain('You gave this answer to question 2 on main-1 before, and a later answer replaces it, so it still shows as superseded. To give it again, change its words.');
    });
  });

  it('reads the answer from a file', async () => {
    const file = path.join(dir, 'answer.md');
    fs.writeFileSync(file, '\nBecause:\n\n- one\n- two\n\n');
    await attentionAnswer({ id: 'main-1', number: '1', file });
    expect(client.answerDecision.mock.calls[0][1].answer).toBe('Because:\n\n- one\n- two');
  });

  it.each([
    ['builder-spir-9', 'An architect answers the owner\'s questions, and this is the terminal of builder builder-spir-9. Run it from an architect\'s terminal.'],
    ['architect', 'An architect answers the owner\'s questions, and this is a plain shell. Run it from an architect\'s terminal.'],
    ['manager', 'An architect answers the owner\'s questions, and this is the Machine Manager\'s terminal. Run it from an architect\'s terminal.'],
  ])('refuses in the terminal of %s', async (from, message) => {
    sender.from = from;
    await expect(attentionAnswer({ id: 'main-1', number: '1', answer: 'x' })).rejects.toThrow(message);
    expect(client.answerDecision).not.toHaveBeenCalled();
  });

  it.each(['0', '-1', '1.5', 'one', '', '#1'])("refuses '%s' as a question's number", async (number) => {
    await expect(attentionAnswer({ id: 'main-1', number, answer: 'x' })).rejects.toThrow(
      `'${number}' is not a question's number; afx attention show main-1 lists them.`,
    );
    expect(client.answerDecision).not.toHaveBeenCalled();
  });

  it('asks for the number when an item answer leaves it out', async () => {
    await expect(attentionAnswer({ id: 'main-1', file: 'answer.md' })).rejects.toThrow("Give the question's number");
    expect(client.answerDecision).not.toHaveBeenCalled();
  });

  it('refuses no answer, and one given twice', async () => {
    const twice = 'Give the answer once: in quotes after the question\'s number, or in a file with --file <path>.';
    await expect(attentionAnswer({ id: 'main-1', number: '1' })).rejects.toThrow(twice);
    await expect(attentionAnswer({ id: 'main-1', number: '1', answer: 'x', file: 'y' })).rejects.toThrow(twice);
    expect(client.answerDecision).not.toHaveBeenCalled();
  });

  it('names a file it cannot read', async () => {
    await expect(attentionAnswer({ id: 'main-1', number: '1', file: path.join(dir, 'none.md') })).rejects.toThrow(/^Cannot read .*none\.md: ENOENT/);
    expect(client.answerDecision).not.toHaveBeenCalled();
  });

  it("gives Tower's own words when it refuses", async () => {
    client.answerDecision.mockResolvedValue(refusal('heading-missing', 'Item main-1 is closed (it is not under ## Open), so the answer was not recorded.'));
    await expect(attentionAnswer({ id: 'main-1', number: '1', answer: 'x' })).rejects.toThrow('Item main-1 is closed');
    expect(printed).toEqual([]);
  });

  it('says what to do when Tower is down, older, or answers with something else', async () => {
    const answered = () => attentionAnswer({ id: 'main-1', number: '1', answer: 'x' });
    client.probeHealth.mockResolvedValue({ state: 'not-running' });
    await expect(answered()).rejects.toThrow('Tower is not running. Start it with: afx tower start');
    expect(client.answerDecision).not.toHaveBeenCalled();

    client.probeHealth.mockResolvedValue({ state: 'running' });
    client.answerDecision.mockResolvedValue({ kind: 'unreadable', status: 404 });
    await expect(answered()).rejects.toThrow(/takes no questions on Attention items/);
    client.answerDecision.mockResolvedValue({ kind: 'unreadable', status: 500 });
    await expect(answered()).rejects.toThrow('Tower answered with an error (HTTP 500).');
    client.answerDecision.mockResolvedValue({ kind: 'unreachable', error: 'Request timeout' });
    await expect(answered()).rejects.toThrow('Tower did not answer: Request timeout.');
  });
});

describe('afx attention show', () => {
  const THREAD: DecisionThread = {
    id: 'main-1',
    open: true,
    qa: [
      { kind: 'asked', time: '6:07 am', markdown: 'pasted?', answered: true },
      { kind: 'answer', name: 'Main', time: '6:09 am', markdown: 'pasted.' },
      { kind: 'asked', number: 1, time: '2026-12-11 02:05 UTC', markdown: 'Why?\n\nAnd when?', to: 'main', answered: true, delivery: 'delivered' },
      { kind: 'answer', number: 1, name: 'main', time: '2026-12-11 02:06 UTC', markdown: 'Because.', superseded: true },
      { kind: 'answer', number: 1, name: 'ops', time: '2026-12-11 02:06 UTC', markdown: 'Because, corrected.' },
      { kind: 'asked', number: 2, time: '2026-12-11 02:07 UTC', markdown: 'a', to: 'main', answered: false, delivery: 'delivered' },
      { kind: 'asked', number: 3, time: '2026-12-11 02:08 UTC', markdown: 'b', to: 'main', answered: false, delivery: 'held', deliveryReason: 'busy:user-text' },
      { kind: 'asked', number: 4, time: '2026-12-11 02:09 UTC', markdown: 'c', to: 'ops', answered: false, delivery: 'held' },
      { kind: 'asked', number: 5, time: '2026-12-11 02:10 UTC', markdown: 'd', to: 'ops', answered: false, delivery: 'dismissed' },
    ],
  };

  it("prints each question and answer in order, what is still waiting, and which answer is superseded", async () => {
    client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, thread: THREAD } });
    await attentionShow({ id: 'main-1' });
    expect(client.getDecisionThread.mock.calls).toEqual([['/w/one', 'main-1']]);
    expect(printed).toEqual([
      'main-1 (open)',
      '', 'Question, 6:07 am:', '  pasted?',
      '', "Main's answer, 6:09 am:", '  pasted.',
      '', 'Question 1 to main, 2026-12-11 02:05 UTC:', '  Why?', '', '  And when?',
      '', "main's answer to question 1, 2026-12-11 02:06 UTC (superseded):", '  Because.',
      '', "ops's answer to question 1, 2026-12-11 02:06 UTC:", '  Because, corrected.',
      '', 'Question 2 to main, 2026-12-11 02:07 UTC (no answer yet):', '  a',
      '', 'Question 3 to main, 2026-12-11 02:08 UTC (not yet delivered: busy:user-text):', '  b',
      '', 'Question 4 to ops, 2026-12-11 02:09 UTC (not yet delivered):', '  c',
      '', 'Question 5 to ops, 2026-12-11 02:10 UTC (its message was dismissed, so nobody got it):', '  d',
    ]);
  });

  it('may be read from any terminal', async () => {
    sender.from = 'builder-spir-9';
    client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, thread: { ...THREAD, qa: [] } } });
    await attentionShow({ id: 'main-1' });
    expect(printed).toEqual(['main-1 (open)', '', 'No questions.']);
  });

  it('says an item has closed', () => {
    expect(renderThread({ ...THREAD, open: false })[0]).toBe('main-1 (closed)');
  });

  it("gives Tower's own words when it refuses, and says when there is no workspace", async () => {
    client.getDecisionThread.mockResolvedValue(refusal('heading-missing', 'There is no open item main-99, and no question was ever asked on one of that id.'));
    await expect(attentionShow({ id: 'main-99' })).rejects.toThrow('There is no open item main-99');
    sender.root = null;
    await expect(attentionShow({ id: 'main-1' })).rejects.toThrow('This directory is in no workspace.');
  });
});

describe('a request (Spec 2269)', () => {
  const ID = 'request.3f9a2c1b';
  type Answer = Extract<DecisionQaEntry, { kind: 'answer' }>;
  type Asked = Extract<DecisionQaEntry, { kind: 'asked' }>;
  const asked = (number: number, markdown: string, answered: boolean, time = `2026-12-11 02:0${number} UTC`): Asked =>
    ({ kind: 'asked', number, time, markdown, to: 'main', answered, delivery: 'delivered' });
  const reply = (number: number, markdown: string, superseded = false): Answer =>
    ({ kind: 'answer', number, name: 'main', time: '2026-12-11 02:30 UTC', markdown, ...(superseded ? { superseded: true as const } : {}) });

  describe('afx attention answer', () => {
    it("reads Tower's answer as the request's thread, and says the owner sees it there", async () => {
      client.answerDecision.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, thread: { id: ID, open: true, qa: [asked(1, 'Why did CI fail?', true), reply(1, 'A flaky test.')] } } });
      await attentionAnswer({ id: ID, number: '1', answer: 'A flaky test.' });
      expect(client.answerDecision.mock.calls).toEqual([['/w/one', { id: ID, number: 1, answer: 'A flaky test.', from: 'main' }]]);
      expect(printed).toEqual([expect.stringContaining(`Answered question 1 on ${ID}; the owner sees it in the request's thread.`)]);
    });

    it("a second answer to the same question replaces the first in the request's thread", async () => {
      client.answerDecision.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, thread: { id: ID, open: true, qa: [asked(1, 'Why?', true), reply(1, 'Flaky.', true), reply(1, 'A real failure.')] } } });
      await attentionAnswer({ id: ID, number: '1', answer: 'A real failure.' });
      expect(printed).toEqual([expect.stringContaining(`Answered question 1 on ${ID}. It replaces the earlier answer, which now shows as superseded in the request's thread.`)]);
    });

    it("gives Tower's own words when the owner has ended the request", async () => {
      const message = `The owner ended request ${ID}, so the answer was not recorded; no answer is needed.`;
      client.answerDecision.mockResolvedValue(refusal('request-done', message));
      await expect(attentionAnswer({ id: ID, number: '1', answer: 'x' })).rejects.toThrow(message);
      expect(printed).toEqual([]);
    });
  });

  describe('afx attention show', () => {
    const THREAD: DecisionThread = { id: ID, open: true, qa: [asked(1, 'Why did CI fail?', true), reply(1, 'A flaky test.')] };

    it('prints a request as an item, open or done', () => {
      expect(renderThread(THREAD)).toEqual([
        `${ID} (open)`,
        '', 'Question 1 to main, 2026-12-11 02:01 UTC:', '  Why did CI fail?',
        '', "main's answer to question 1, 2026-12-11 02:30 UTC:", '  A flaky test.',
      ]);
      expect(renderThread({ ...THREAD, open: false })[0]).toBe(`${ID} (done)`);
    });
  });

  describe('afx attention requests', () => {
    const request = (id: string, waitingOn: DecisionRequest['waitingOn'], qa: DecisionQaEntry[]): DecisionRequest => ({ id, qa, waitingOn });
    const answered = request('request.00000001', 'owner', [asked(1, 'Run the e2e suite on main.\nThen tell me.', true, '2026-12-10 09:00 UTC'), reply(1, 'It passed.')]);
    const owed = request('request.00000002', 'architect', [
      asked(1, 'Why did CI fail?', true, '2026-12-11 01:00 UTC'), reply(1, 'A flaky test. Shall I retry it?'),
      asked(2, 'Yes, retry it.\nTwice if needed.', false, '2026-12-11 01:10 UTC'),
    ]);
    const fresh = request('request.00000003', 'architect', [asked(1, 'Look at the slow page.', false, '2026-12-12 08:00 UTC')]);
    const FOOTER = 'Answer one: afx attention answer <id> <n> --file <file>. Print its thread: afx attention show <id>.';

    it('says when there are none', () => {
      expect(renderRequests({ to: 'main', workspaceName: 'one', open: [] })).toEqual(['No open requests.']);
    });

    it("lists those main is responding to first (Issue #2295: never as waiting), then those waiting on the owner, each oldest first, with the owner's latest words", () => {
      expect(renderRequests({ to: 'main', workspaceName: 'one', open: [answered, owed, fresh] })).toEqual([
        'request.00000002 · main is responding to question 2 · started 2026-12-11 01:00 UTC', '  > Yes, retry it.', '',
        'request.00000003 · main is responding to question 1 · started 2026-12-12 08:00 UTC', '  > Look at the slow page.', '',
        'request.00000001 · answered, waiting on the owner · started 2026-12-10 09:00 UTC', '  > Run the e2e suite on main.', '',
        FOOTER,
      ]);
    });

    it('says a request whose message has not reached main is not with it yet, and one nobody got, so', () => {
      const undelivered = (over: Partial<Extract<DecisionQaEntry, { kind: 'asked' }>>) => {
        const entry = asked(1, 'Look.', false, '2026-12-12 08:00 UTC');
        return renderRequests({ to: 'main', workspaceName: 'one', open: [request('request.00000005', over.delivery === 'dismissed' ? 'owner' : 'architect', [{ ...entry, ...over } as DecisionQaEntry])] })[0];
      };
      expect(undelivered({ delivery: 'held', deliveryReason: 'main is not running' })).toBe('request.00000005 · question 1 is not yet with main: main is not running · started 2026-12-12 08:00 UTC');
      expect(undelivered({ delivery: 'held' })).toBe('request.00000005 · question 1 is not yet with main · started 2026-12-12 08:00 UTC');
      expect(undelivered({ delivery: 'dismissed' })).toBe('request.00000005 · main did not get question 1 · started 2026-12-12 08:00 UTC');
    });

    it("names a request Tower sent without the owner's words as a fault, not an empty request", () => {
      expect(() => renderRequests({ to: 'main', workspaceName: 'one', open: [request('request.00000004', 'architect', [])] }))
        .toThrow("Tower sent request request.00000004 without the owner's words.");
    });

    it("reads the workspace's requests from any terminal", async () => {
      sender.from = 'builder-spir-9';
      client.getDecisionRequests.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, requests: { to: 'main', workspaceName: 'one', open: [fresh] } } });
      await attentionRequests();
      expect(client.getDecisionRequests.mock.calls).toEqual([['/w/one']]);
      expect(printed).toEqual(['request.00000003 · main is responding to question 1 · started 2026-12-12 08:00 UTC', '  > Look at the slow page.', '', FOOTER]);
    });

    it('lists those the owner tracked under "Tracking", in the same form, with when; an answer main owes is still shown (Spec 2299)', () => {
      const aside = { ...owed, trackedAt: '2026-12-14T14:02:31.000Z' };
      const back = { ...answered, trackedAt: '2026-12-13T08:00:00.000Z' };
      const asideLines = ['request.00000002 · main is responding to question 2 · started 2026-12-11 01:00 UTC · tracked 2026-12-14 14:02 UTC', '  > Yes, retry it.', ''];
      expect(renderRequests({ to: 'main', workspaceName: 'one', open: [back], tracked: [aside] })).toEqual([
        'request.00000001 · answered, waiting on the owner · started 2026-12-10 09:00 UTC · tracked 2026-12-13 08:00 UTC', '  > Run the e2e suite on main.', '',
        'Tracking', '', ...asideLines, FOOTER,
      ]);
      expect(renderRequests({ to: 'main', workspaceName: 'one', open: [], tracked: [aside] })).toEqual(['No open requests.', '', 'Tracking', '', ...asideLines, FOOTER]);
      expect(renderRequests({ to: 'main', workspaceName: 'one', open: [], tracked: [] })).toEqual(['No open requests.']);
    });

    it('is the command afx attention requests runs', async () => {
      client.getDecisionRequests.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, requests: { to: 'main', workspaceName: 'one', open: [] } } });
      const { runAgentFarm } = await import('../cli.js');
      await runAgentFarm(['attention', 'requests']);
      expect(client.getDecisionRequests.mock.calls).toEqual([['/w/one']]);
      expect(printed).toEqual(['No open requests.']);
    });

    it("gives Tower's own words when it refuses, says when Tower is older, and when there is no workspace", async () => {
      const stopped = 'one is not running, so its Attention items are not read. Start it to see them.';
      client.getDecisionRequests.mockResolvedValue(refusal('workspace-stopped', stopped));
      await expect(attentionRequests()).rejects.toThrow(stopped);
      client.getDecisionRequests.mockResolvedValue({ kind: 'unreadable', status: 404 });
      await expect(attentionRequests()).rejects.toThrow(/older than this CLI: it keeps no requests from the Attention page/);
      sender.root = null;
      await expect(attentionRequests()).rejects.toThrow('This directory is in no workspace.');
      expect(printed).toEqual([]);
    });
  });

  describe('afx attention track (Spec 2299)', () => {
    const TRACKED = `Tracked ${ID}: it is in the owner's Tracking list until an architect answers it again, and the Machine Manager follows it.`;

    it("tracks the request in this directory's workspace, covering every answer so far, from any terminal", async () => {
      sender.from = 'builder-spir-9';
      client.trackDecisionRequest.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, id: ID, requests: { to: 'main', workspaceName: 'one', open: [], tracked: [] } } });
      const { runAgentFarm } = await import('../cli.js');
      await runAgentFarm(['attention', 'track', ID]);
      expect(client.trackDecisionRequest.mock.calls).toEqual([['/w/one', { id: ID }]]);
      expect(printed).toEqual([expect.stringContaining(TRACKED)]);
    });

    it("gives Tower's own words when it refuses, says when Tower is older, and when there is no workspace", async () => {
      for (const [code, message] of [
        ['request-unknown', `There is no request ${ID} in this workspace, so nothing was tracked.`],
        ['request-done', `You ended request ${ID}, so nothing was tracked.`],
      ]) {
        client.trackDecisionRequest.mockResolvedValue(refusal(code, message));
        await expect(attentionTrack({ id: ID })).rejects.toThrow(message);
      }
      client.trackDecisionRequest.mockResolvedValue({ kind: 'unreadable', status: 404 });
      await expect(attentionTrack({ id: ID })).rejects.toThrow(/older than this CLI: it tracks no requests\. Restart Tower/);
      sender.root = null;
      await expect(attentionTrack({ id: ID })).rejects.toThrow('This directory is in no workspace.');
      expect(printed).toEqual([]);
    });
  });

  describe('afx attention tracked (Spec 2299)', () => {
    const request = (id: string, started: string, words: string, trackedAt?: string): DecisionRequest =>
      ({ id, qa: [asked(1, words, true, started), reply(1, 'Started.')], waitingOn: 'owner', ...(trackedAt === undefined ? {} : { trackedAt }) });
    const at = '2026-12-14T14:02:31.000Z';
    const workspace = (workspacePath: string, open: DecisionRequest[], tracked?: DecisionRequest[]) => ({
      path: workspacePath, name: path.basename(workspacePath), hasFile: false, filePath: null, open: null, reason: null,
      requests: { to: 'main', workspaceName: path.basename(workspacePath), open, ...(tracked === undefined ? {} : { tracked }) },
    });
    const read = (...workspaces: MachineDecisionsReport['workspaces']) =>
      client.getMachineDecisions.mockResolvedValue({ ok: true, report: { generatedAt: at, workspaces } });
    const LAST = 'Only running workspaces are read: Tracking in a stopped workspace is listed again once it runs.';
    const thread = (started: string, ...words: string[]) => [
      '', `  Question 1 to main, ${started}:`, ...words.map((line) => `    ${line}`), '', "  main's answer to question 1, 2026-12-11 02:30 UTC:", '    Started.', '',
    ];

    it("prints two workspaces' tracked requests with their threads, set aside and returned, oldest first, from no workspace at all", async () => {
      Object.assign(sender, { from: 'manager', workspace: undefined, root: null });
      read(
        workspace('/w/Two',
          [request('request.00000001', '2026-12-12 09:00 UTC', 'Speed up the page.', at), request('request.00000002', '2026-12-10 09:00 UTC', 'Not tracked.')],
          [request('request.00000003', '2026-12-11 09:00 UTC', 'Look into the failing build.\nIt broke on Monday.', at)]),
        workspace('/w/one', [], []),
        workspace('/a/same', [], [request('request.00000004', '2026-12-13 09:00 UTC', 'Tidy the docs.', at)]),
      );
      const { runAgentFarm } = await import('../cli.js');
      await runAgentFarm(['attention', 'tracked']);
      expect(printed).toEqual([
        'shop', '',
        'request.00000003 · Look into the failing build. · tracked 2026-12-14 14:02 UTC · set aside',
        ...thread('2026-12-11 09:00 UTC', 'Look into the failing build.', 'It broke on Monday.'),
        "request.00000001 · Speed up the page. · tracked 2026-12-14 14:02 UTC · answered since, back on the owner's open list",
        ...thread('2026-12-12 09:00 UTC', 'Speed up the page.'),
        '/a/same', '',
        'request.00000004 · Tidy the docs. · tracked 2026-12-14 14:02 UTC · set aside',
        ...thread('2026-12-13 09:00 UTC', 'Tidy the docs.'),
        LAST,
      ]);
    });

    it('puts two started in the same minute in the order they were started', async () => {
      const startedAt = (id: string, instant: string): DecisionRequest =>
        ({ id, qa: [{ ...asked(1, 'Tidy the docs.', true, '2026-12-11 09:00 UTC'), instant }, reply(1, 'Started.')], waitingOn: 'owner', trackedAt: at });
      read(workspace('/w/one', [startedAt('request.00000002', '2026-12-11T09:00:40.000Z')], [startedAt('request.00000001', '2026-12-11T09:00:05.000Z')]));
      await attentionTracked();
      expect(printed.filter((line) => line.startsWith('request.')).map((line) => line.slice(0, 16))).toEqual(['request.00000001', 'request.00000002']);
    });

    it('says when there are none, and that stopped workspaces are not read', async () => {
      read(workspace('/w/one', [request('request.00000002', '2026-12-10 09:00 UTC', 'Not tracked.')], []));
      await attentionTracked();
      expect(printed).toEqual(['No tracked requests or follow-ups.', LAST]);
    });

    it("says when Tower is older than tracking, and gives Tower's error otherwise", async () => {
      const older = /older than this CLI: it tracks no requests\. Restart Tower/;
      read(workspace('/w/one', []));
      await expect(attentionTracked()).rejects.toThrow(older);
      client.getMachineDecisions.mockResolvedValue({ ok: false, error: 'not found', unknownRoute: true });
      await expect(attentionTracked()).rejects.toThrow(older);
      client.getMachineDecisions.mockResolvedValue({ ok: false, error: 'Request timed out', unanswered: true });
      await expect(attentionTracked()).rejects.toThrow('Request timed out');
      expect(printed).toEqual([]);
    });
  });

  describe('afx attention show --workspace (Spec 2299)', () => {
    // A path Tower could hold on this system: on Windows one with a drive, as a typed path resolves to.
    const TWO = path.resolve('/w/Two');

    beforeEach(() => {
      Object.assign(sender, { from: 'manager', workspace: undefined, root: null });
      client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, thread: { id: ID, open: true, qa: [] } } });
      client.getAddressBook.mockResolvedValue({ ok: true, result: { workspaces: [
        inBook('/w/one', 'one'), inBook(TWO, 'shop'), inBook('/w/stopped', 'stopped', false),
      ] } });
    });

    it.each([['its name', 'shop'], ['its name in any case', 'Shop'], ['its full path', TWO], ['its path with a slash at the end', `${TWO}${path.sep}`]])(
      'reads the workspace named by %s, from outside every workspace', async (_what, named) => {
        await attentionShow({ id: ID, workspace: named });
        expect(client.getDecisionThread.mock.calls).toEqual([[TWO, ID]]);
        expect(printed[0]).toBe(`${ID} (open)`);
      },
    );

    // Spec 2303: one not running, or not listed, is read from what Tower kept of it, which knows a removed
    // one too; spec-2303-history-command prints it. Here nothing is kept, and Tower's words say so.
    it('reads a name or path that is no running workspace from its Attention history, never the live thread', async () => {
      await expect(attentionShow({ id: ID, workspace: 'two' })).rejects.toThrow(`Nothing is logged of ${ID} in two.`);
      await expect(attentionShow({ id: ID, workspace: '/w/None here' })).rejects.toThrow(`Nothing is logged of ${ID} in /w/None here.`);
      await expect(attentionShow({ id: ID, workspace: 'stopped' })).rejects.toThrow(`Nothing is logged of ${ID} in stopped.`);
      expect(client.getAttentionHistory.mock.calls.map(([query]) => query.workspace)).toEqual(['two', '/w/None here', 'stopped']);
      expect(client.getDecisionThread).not.toHaveBeenCalled();
    });

    // The Machine Manager runs the command a TRACK line ends with, as printed, in a directory in no workspace.
    it.skipIf(process.platform === 'win32').each([
      ['by its address name', 'shop', '/w/Two'],
      ['by its path, where it has no name', null, "/w/it's a shop"],
    ])('runs the command of a TRACK line as a shell reads it: the workspace %s', async (_what, addressName, workspacePath) => {
      client.getAddressBook.mockResolvedValue({ ok: true, result: { workspaces: [inBook('/w/one', 'one'), inBook(workspacePath, addressName)] } });
      const line = trackNotice({
        workspacePath, workspaceName: () => path.basename(workspacePath),
        manager: { addressName: () => addressName, save: () => {}, deliver: async () => {} },
      }, ID, 'Look into it');
      const command = line.split('Its thread: ')[1];
      const words = execFileSync('sh', ['-c', `printf '%s\\n' ${command}`], { encoding: 'utf8' }).trimEnd().split('\n');
      expect(words[0]).toBe('afx');
      const { runAgentFarm } = await import('../cli.js');
      await runAgentFarm(words.slice(1));
      expect(client.getDecisionThread.mock.calls).toEqual([[workspacePath, ID]]);
      expect(printed[0]).toBe(`${ID} (open)`);
    });
  });
});

describe('Spec 2462 architect follow-up commands', () => {
  const id = 'followup.1a2b3c4d';
  const success = { kind: 'verdict', status: 200, verdict: { ok: true, id } };

  it('opens, posts with no number and ends from an architect terminal', async () => {
    client.openDecisionFollowup.mockResolvedValue(success);
    client.endDecisionFollowup.mockResolvedValue(success);
    const file = path.join(dir, 'news.md');
    fs.writeFileSync(file, 'News from the migration.\n');
    const { runAgentFarm } = await import('../cli.js');
    await runAgentFarm(['attention', 'follow', '--title', 'Migration check', '--owes', 'An update for the owner', '--due', '2026-12-18T17:00:00Z']);
    await runAgentFarm(['attention', 'answer', id, '--file', file]);
    await runAgentFarm(['attention', 'done', id]);
    expect(printed[0]).toBe(id);
    expect(client.openDecisionFollowup).toHaveBeenCalledExactlyOnceWith('/w/one', {
      from: 'main', title: 'Migration check', owes: 'An update for the owner', due: '2026-12-18T17:00:00Z',
    });
    expect(client.answerDecision).toHaveBeenCalledExactlyOnceWith('/w/one', { id, from: 'main', answer: 'News from the migration.' });
    expect(client.endDecisionFollowup).toHaveBeenCalledExactlyOnceWith('/w/one', { id, from: 'main' });
  });

  it.each(['builder-aspir-1', 'manager', 'architect'])('refuses to open or end from %s', async (from) => {
    sender.from = from;
    await expect(attentionFollow({ title: 'A title', owes: 'Some work' })).rejects.toThrow(/architect.*terminal/);
    await expect(attentionDone({ id })).rejects.toThrow(/architect.*terminal/);
    expect(client.openDecisionFollowup).not.toHaveBeenCalled();
    expect(client.endDecisionFollowup).not.toHaveBeenCalled();
  });

  it('gives a useful refusal for positional news or a question number, and prints the ended thread', async () => {
    await expect(attentionAnswer({ id, number: '1', file: 'some.md' })).rejects.toThrow(/without a question number/);
    await expect(attentionAnswer({ id, number: 'Positional news' })).rejects.toThrow(/--file/);
    const at = '2026-12-18T17:00:00.000Z';
    client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 200, verdict: {
      ok: true, thread: { id, open: false, qa: [], followup: {
        id, title: 'Migration check', architect: 'ops', owes: 'An update', openedAt: at, dueAt: null, endedAt: at, latestNewsAt: at,
        posts: [{ kind: 'news', markdown: 'It finished.', at }],
      } },
    } });
    await attentionShow({ id });
    expect(printed.join('\n')).toContain(`${id} (ended): Migration check`);
    expect(printed.join('\n')).toContain('It finished.');
  });
});

describe('Spec 2496: afx attention ice and unice', () => {
  const FLAG = '--a-human-explicitly-approved-this';
  type OnIce = { since: string; until: string | null } | null | undefined;
  const item = (id: string, onIce: OnIce) => ({ id, currentRuling: '', qa: [], ...(onIce !== undefined && { onIce }) });
  const doc = (...items: ReturnType<typeof item>[]) => ({ kind: 'verdict', status: 200, verdict: { ok: true, document: { items } } });
  const parked = { since: '2026-12-20T09:00:00.000Z', until: null };
  let messages: string[];

  beforeEach(() => {
    messages = [];
    for (const level of ['info', 'success', 'warn'] as const) {
      vi.spyOn((logger as unknown as Record<string, (m: string) => void>), level).mockImplementation((m: string) => { messages.push(`${level}: ${m}`); });
    }
  });

  it('refuses without the flag, before reading anything', async () => {
    await expect(attentionIce({ ids: ['web-4'] })).rejects.toThrow(`Putting an item on ice is the owner's decision. Run it on their word only, with ${FLAG}.`);
    expect(client.probeHealth).not.toHaveBeenCalled();
    expect(client.iceDecisionItems).not.toHaveBeenCalled();
  });

  it('parks the items in this workspace, until the owner says, and says so', async () => {
    client.getDecisions.mockResolvedValue(doc(item('web-4', null), item('web-5', null)));
    client.iceDecisionItems.mockResolvedValue(doc(item('web-4', parked), item('web-5', parked)));
    await attentionIce({ ids: ['web-4', 'web-5'], approved: true });
    expect(client.iceDecisionItems.mock.calls).toEqual([['/w/one', { ids: ['web-4', 'web-5'] }]]);
    expect(messages).toEqual([
      'success: Put web-4 on ice, until the owner says: it no longer counts as waiting, and its architect is told.',
      'success: Put web-5 on ice, until the owner says: it no longer counts as waiting, and its architect is told.',
    ]);
  });

  it('sends --until as an instant: a day is 00:00 here, a time keeps its zone', async () => {
    client.getDecisions.mockResolvedValue(doc(item('web-4', null)));
    client.iceDecisionItems.mockResolvedValue(doc(item('web-4', { since: parked.since, until: '2099-01-02T08:00:00.000Z' })));
    await attentionIce({ ids: ['web-4'], until: '2099-01-02T09:00:00+01:00', approved: true });
    expect(client.iceDecisionItems.mock.calls[0][1]).toEqual({ ids: ['web-4'], until: '2099-01-02T08:00:00.000Z' });
    expect(messages[0]).toContain('Put web-4 on ice, until 2099-01-02 08:00 UTC');
    expect(iceUntil('2099-01-02')).toBe(new Date(2099, 0, 2).toISOString());
  });

  it('refuses a malformed --until, or one not in the future, before any call', async () => {
    await expect(attentionIce({ ids: ['web-4'], until: 'tomorrow', approved: true })).rejects.toThrow("--until takes a day (2026-12-22) or a time with its zone (2026-12-22T08:00:00Z), not 'tomorrow'.");
    await expect(attentionIce({ ids: ['web-4'], until: '2026-02-30', approved: true })).rejects.toThrow('not \'2026-02-30\'');
    await expect(attentionIce({ ids: ['web-4'], until: '2020-01-01', approved: true })).rejects.toThrow('--until 2020-01-01 is not in the future, so nothing was put on ice.');
    expect(iceUntil('2026-12-20T10:00:00Z', Date.parse('2026-12-20T09:00:00Z'))).toBe('2026-12-20T10:00:00.000Z');
    expect(() => iceUntil('2026-12-20T09:00:00Z', Date.parse('2026-12-20T09:00:00Z'))).toThrow('not in the future');
    expect(client.probeHealth).not.toHaveBeenCalled();
  });

  it('says an item already on ice is left as it is, and how to change its date', async () => {
    const dated = { since: parked.since, until: '2099-01-02T08:00:00.000Z' };
    client.getDecisions.mockResolvedValue(doc(item('web-4', dated)));
    client.iceDecisionItems.mockResolvedValue(doc(item('web-4', dated)));
    await attentionIce({ ids: ['web-4'], approved: true });
    expect(messages).toEqual([
      'warn: web-4 was already on ice, until 2099-01-02 08:00 UTC; left as it is. To change its date, bring it back (afx attention unice web-4) and put it on ice again.',
    ]);
  });

  it("gives Tower's own words when it refuses the batch", async () => {
    client.getDecisions.mockResolvedValue(doc(item('web-4', null)));
    client.iceDecisionItems.mockResolvedValue(refusal('item-unsettled', 'Item web-9 was written moments ago, so nothing was put on ice; press again in a moment.'));
    await expect(attentionIce({ ids: ['web-4', 'web-9'], approved: true })).rejects.toThrow('Item web-9 was written moments ago');
    expect(messages).toEqual([]);
  });

  it('never reports an item parked that Tower did not read back on ice', async () => {
    client.getDecisions.mockResolvedValue(doc(item('web-4', null)));
    client.iceDecisionItems.mockResolvedValue(doc(item('web-4', null)));
    await expect(attentionIce({ ids: ['web-4'], approved: true })).rejects.toThrow('Tower answered, but web-4 is not on ice in what it read back.');
  });

  it('says Tower is older, for a route it lacks and for a read without onIce', async () => {
    client.getDecisions.mockResolvedValue(doc(item('web-4', undefined)));
    await expect(attentionIce({ ids: ['web-4'], approved: true })).rejects.toThrow('The running Tower is older than this CLI: it cannot put items on ice.');
    await expect(attentionUnice({ ids: ['web-4'] })).rejects.toThrow('The running Tower is older than this CLI: it cannot put items on ice.');
    client.getDecisions.mockResolvedValue(doc(item('web-4', null)));
    client.iceDecisionItems.mockResolvedValue({ kind: 'unreadable', status: 404 });
    await expect(attentionIce({ ids: ['web-4'], approved: true })).rejects.toThrow('older than this CLI: it cannot put items on ice');
    expect(client.uniceDecisionItems).not.toHaveBeenCalled();
  });

  it('says when there is no workspace here', async () => {
    sender.root = null;
    await expect(attentionIce({ ids: ['web-4'], approved: true })).rejects.toThrow('This directory is in no workspace.');
    await expect(attentionUnice({ ids: ['web-4'] })).rejects.toThrow('This directory is in no workspace.');
  });

  it('unice brings back what was on ice, and says one not on ice changed nothing', async () => {
    client.getDecisions.mockResolvedValue(doc(item('web-4', parked), item('web-5', null)));
    client.uniceDecisionItems.mockResolvedValue(doc(item('web-4', null), item('web-5', null)));
    await attentionUnice({ ids: ['web-4', 'web-5', 'web-6'] });
    expect(client.uniceDecisionItems.mock.calls).toEqual([['/w/one', { ids: ['web-4', 'web-5', 'web-6'] }]]);
    expect(messages).toEqual([
      'success: Brought web-4 back from ice: it waits on the owner again, and its architect is told.',
      'info: web-5 was not on ice; nothing changed.',
      'info: web-6 was not on ice; nothing changed.',
    ]);
  });

  it('unice never reports back an item Tower still reads on ice', async () => {
    client.getDecisions.mockResolvedValue(doc(item('web-4', parked)));
    client.uniceDecisionItems.mockResolvedValue(doc(item('web-4', parked)));
    await expect(attentionUnice({ ids: ['web-4'] })).rejects.toThrow('Tower answered, but web-4 is still on ice in what it read back.');
  });

  it('show prints the time on ice now and each earlier one under the heading', () => {
    const thread: DecisionThread = {
      id: 'web-4', open: true, qa: [], ice: [
        { since: '2026-12-01T09:00:00.000Z', until: null, endedAt: '2026-12-02T10:30:00.000Z', endedBy: 'owner' },
        { since: '2026-12-03T09:00:00.000Z', until: '2026-12-04T00:00:00.000Z', endedAt: '2026-12-04T00:00:05.000Z', endedBy: 'date' },
        { since: '2026-12-19T09:00:00.000Z', until: '2099-01-02T08:00:00.000Z', endedAt: null, endedBy: null },
      ],
    };
    expect(renderThread(thread).slice(0, 4)).toEqual([
      'web-4 (open)',
      'Was on ice 2026-12-01 09:00 UTC – 2026-12-02 10:30 UTC (brought back by the owner)',
      'Was on ice 2026-12-03 09:00 UTC – 2026-12-04 00:00 UTC (at its date)',
      'On ice since 2026-12-19 09:00 UTC, until 2099-01-02 08:00 UTC',
    ]);
    expect(renderThread({ id: 'web-4', open: true, qa: [] })).toEqual(['web-4 (open)', '', 'No questions.']);
  });
});
