/**
 * Spec 2209 — `afx attention answer` and `afx attention show`: who may answer, what is sent to
 * Tower, what each of Tower's refusals prints, and how a thread reads in a terminal. Spec 2269 —
 * both on a request's id, and `afx attention requests`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DecisionQaEntry, DecisionRequest, DecisionThread } from '@cluesmith/codev-types';

const sender = vi.hoisted(() => ({ from: 'architect:main', workspace: '/w/one' as string | undefined, root: '/w/one' as string | null }));
vi.mock('../commands/send.js', () => ({
  detectSender: () => ({ from: sender.from, workspace: sender.workspace }),
  detectWorkspaceRoot: () => sender.root,
}));

const client = vi.hoisted(() => ({ probeHealth: vi.fn(), answerDecision: vi.fn(), getDecisionThread: vi.fn(), getDecisionRequests: vi.fn(), getAttentionHistory: vi.fn() }));
vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  getTowerClient: () => client,
}));

const { answeredMessage, attentionAnswer, attentionRequests, attentionShow, renderRequests, renderThread } = await import('../commands/attention.js');

let dir: string;
let printed: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attention-cli-'));
  Object.assign(sender, { from: 'architect:main', workspace: '/w/one', root: '/w/one' });
  client.probeHealth.mockReset().mockResolvedValue({ state: 'running' });
  client.answerDecision.mockReset().mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, document: { items: [] } } });
  client.getDecisionThread.mockReset();
  client.getDecisionRequests.mockReset();
  // Spec 2303: nothing logged here; what `show` prints of a closed item is spec-2303-history-command's.
  client.getAttentionHistory.mockReset().mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, entries: [], more: false } });
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => { printed.push(args.join(' ')); });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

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
});
