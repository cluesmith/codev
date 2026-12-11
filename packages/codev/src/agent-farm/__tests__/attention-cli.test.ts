/**
 * Spec 2209 — `afx attention answer` and `afx attention show`: who may answer, what is sent to
 * Tower, what each of Tower's refusals prints, and how a thread reads in a terminal.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DecisionThread } from '@cluesmith/codev-types';

const sender = vi.hoisted(() => ({ from: 'architect:main', workspace: '/w/one' as string | undefined, root: '/w/one' as string | null }));
vi.mock('../commands/send.js', () => ({
  detectSender: () => ({ from: sender.from, workspace: sender.workspace }),
  detectWorkspaceRoot: () => sender.root,
}));

const client = vi.hoisted(() => ({ probeHealth: vi.fn(), answerDecision: vi.fn(), getDecisionThread: vi.fn() }));
vi.mock('../lib/tower-client.js', () => ({ getTowerClient: () => client }));

const { attentionAnswer, attentionShow, renderThread } = await import('../commands/attention.js');

let dir: string;
let printed: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attention-cli-'));
  Object.assign(sender, { from: 'architect:main', workspace: '/w/one', root: '/w/one' });
  client.probeHealth.mockReset().mockResolvedValue({ state: 'running' });
  client.answerDecision.mockReset().mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, document: {} } });
  client.getDecisionThread.mockReset();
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
      { kind: 'answer', number: 1, name: 'main', time: '2026-12-11 02:06 UTC', markdown: 'Because.' },
      { kind: 'asked', number: 2, time: '2026-12-11 02:07 UTC', markdown: 'a', to: 'main', answered: false, delivery: 'delivered' },
      { kind: 'asked', number: 3, time: '2026-12-11 02:08 UTC', markdown: 'b', to: 'main', answered: false, delivery: 'held', deliveryReason: 'busy:user-text' },
      { kind: 'asked', number: 4, time: '2026-12-11 02:09 UTC', markdown: 'c', to: 'ops', answered: false, delivery: 'held' },
      { kind: 'asked', number: 5, time: '2026-12-11 02:10 UTC', markdown: 'd', to: 'ops', answered: false, delivery: 'dismissed' },
    ],
  };

  it("prints each question and answer in order, and what is still waiting", async () => {
    client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, thread: THREAD } });
    await attentionShow({ id: 'main-1' });
    expect(client.getDecisionThread.mock.calls).toEqual([['/w/one', 'main-1']]);
    expect(printed).toEqual([
      'main-1 (open)',
      '', 'Question, 6:07 am:', '  pasted?',
      '', "Main's answer, 6:09 am:", '  pasted.',
      '', 'Question 1 to main, 2026-12-11 02:05 UTC:', '  Why?', '', '  And when?',
      '', "main's answer to question 1, 2026-12-11 02:06 UTC:", '  Because.',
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
