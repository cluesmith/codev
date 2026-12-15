/**
 * Spec 2303: `afx attention history`, and `afx attention show` for a closed item, against a stand-in
 * Tower: what each asks for and what it prints.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AddressBookWorkspace, AttentionHistoryEntry, DecisionThread } from '@cluesmith/codev-types';

const sender = vi.hoisted(() => ({ root: '/w/shop' as string | null }));
vi.mock('../commands/send.js', () => ({ detectSender: () => ({ from: 'architect:main' }), detectWorkspaceRoot: () => sender.root }));

const client = vi.hoisted(() => ({ probeHealth: vi.fn(), getDecisionThread: vi.fn(), getAttentionHistory: vi.fn(), getAddressBook: vi.fn() }));
vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  getTowerClient: () => client,
}));

const { attentionHistory, exportText, renderHistory } = await import('../commands/attention-history.js');
const { attentionShow } = await import('../commands/attention.js');

let printed: string[];
let written: string;
let zone: string | undefined;

beforeEach(() => {
  sender.root = '/w/shop';
  zone = process.env.TZ;
  client.probeHealth.mockReset().mockResolvedValue({ state: 'running' });
  client.getDecisionThread.mockReset();
  client.getAttentionHistory.mockReset();
  answer([]);
  // `shop` is stopped and `app` removed, so `show --workspace` reads their log; a test that wants one running says so.
  book(inBook('/w/shop', 'shop', false));
  printed = [];
  written = '';
  vi.spyOn(console, 'log').mockImplementation((...args) => { printed.push(args.join(' ')); });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { written += String(chunk); return true; });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

function inBook(workspacePath: string, addressName: string | null, running = true): AddressBookWorkspace {
  return { path: workspacePath, running, addressName, agents: [] };
}

const book = (...workspaces: AddressBookWorkspace[]) => client.getAddressBook.mockReset().mockResolvedValue({ ok: true, result: { workspaces } });

const answer = (entries: AttentionHistoryEntry[], more = false) =>
  client.getAttentionHistory.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, entries, more } });

const ITEM: AttentionHistoryEntry = {
  type: 'item', id: 'web-2', title: 'Keep the page?', kind: 'decision',
  workspace: { path: '/w/shop', name: 'shop', removedAt: null },
  outcome: 'ruled', word: 'retry', at: '2026-12-14T14:08:30.000Z', startedAt: '2026-12-14T14:02:00.000Z', endedAt: '2026-12-14T14:10:00.000Z',
  texts: [{ at: '2026-12-14T14:02:00.000Z', text: '### web-2 · Keep the page?\n\nBody.\n\n**Your word:** `retry` / `fix`' }],
  rulings: [{ at: '2026-12-14T14:08:30.000Z', route: 'tab', word: 'retry', text: 'retry\n\nbut not on Fridays', liftedAt: null }],
  closingLine: '- **web-2** · 14:10 UTC · Keep the page → `retry`',
  qa: [],
};
const REQUEST: AttentionHistoryEntry = {
  type: 'request', id: 'request.0000000a', title: 'Is a log kept?', kind: null,
  workspace: { path: '/w/app', name: 'app', removedAt: '2026-12-14T15:00:00.000Z' },
  outcome: 'workspace-removed', word: null, at: '2026-12-14T15:00:00.000Z', startedAt: '2026-12-13T09:00:00.000Z', endedAt: '2026-12-14T15:00:00.000Z',
  texts: [], rulings: [], closingLine: null, qa: [],
};

describe('afx attention history', () => {
  it('lists one line an entry, as Tower ordered them, and needs no workspace', async () => {
    sender.root = null;
    answer([REQUEST, ITEM, { ...ITEM, id: 'web-1', outcome: 'closed', word: null }, { ...REQUEST, workspace: ITEM.workspace, outcome: 'ended' }]);
    await attentionHistory({});
    expect(client.getAttentionHistory.mock.calls).toEqual([[{ limit: 50 }]]);
    expect(printed).toEqual([
      '2026-12-14 15:00 UTC · app (removed) · request.0000000a · workspace removed · Is a log kept?',
      '2026-12-14 14:08 UTC · shop · web-2 · retry · Keep the page?',
      '2026-12-14 14:08 UTC · shop · web-1 · closed · Keep the page?',
      '2026-12-14 15:00 UTC · shop · request.0000000a · ended · Is a log kept?',
    ]);
  });

  it('says when there are more, and how to have them', async () => {
    answer([ITEM], true);
    await attentionHistory({});
    expect(printed.at(-1)).toBe('These are the latest 1. For all since a day: --since <date>. For everything, as one file: --json.');
  });

  it('with nothing to list says so', async () => {
    await attentionHistory({ workspace: 'shop' });
    expect(client.getAttentionHistory.mock.calls).toEqual([[{ workspace: 'shop', limit: 50 }]]);
    expect(printed).toEqual(['Nothing yet.']);
  });

  it.each([
    ['America/Los_Angeles', '2026-12-01T08:00:00.000Z'],
    ['Asia/Tokyo', '2026-11-30T15:00:00.000Z'],
  ])('--since a day is its start in %s, with no limit', async (tz, since) => {
    process.env.TZ = tz;
    await attentionHistory({ since: '2026-12-01' });
    expect(client.getAttentionHistory.mock.calls).toEqual([[{ since }]]);
  });

  it('--since a full time is that time', async () => {
    await attentionHistory({ since: '2026-12-01T09:00:00+02:00' });
    expect(client.getAttentionHistory.mock.calls).toEqual([[{ since: '2026-12-01T07:00:00.000Z' }]]);
  });

  it.each(['yesterday', '2026-02-30', '2026-12-01T09:00:00', '1 Dec', '', '2026-13-01'])('--since %j is refused, with what it takes', async (since) => {
    await expect(attentionHistory({ since })).rejects.toThrow(`--since takes a day (2026-12-01) or a time with its zone (2026-12-01T09:00:00Z), not '${since}'.`);
    expect(client.getAttentionHistory).not.toHaveBeenCalled();
  });

  it('--json writes the file alone, with what is open, and no limit', async () => {
    const odd = { ...ITEM, texts: [{ at: ITEM.startedAt, text: 'tab\t\r\n\u001b[31m \u009b31m \u007f عربي 🧭' }] };
    answer([odd, { ...ITEM, outcome: 'open' }]);
    await attentionHistory({ json: true, workspace: '/w/shop', since: '2026-12-01T00:00:00Z' });
    expect(client.getAttentionHistory.mock.calls).toEqual([[{ workspace: '/w/shop', since: '2026-12-01T00:00:00.000Z', open: true }]]);
    expect(printed).toEqual([]);
    expect(JSON.parse(written)).toEqual({ format: 'codev-attention-history', version: 1, exportedAt: expect.stringMatching(/^\d{4}-.*Z$/), entries: [odd, { ...ITEM, outcome: 'open' }] });
    // eslint-disable-next-line no-control-regex
    expect(written).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(written).toContain('عربي 🧭');
  });

  it('an empty log is an export with no entries', () => {
    expect(JSON.parse(exportText({ format: 'codev-attention-history', version: 1, exportedAt: 'x', entries: [] })).entries).toEqual([]);
  });

  it('cannot move the cursor or add a line: control characters are dropped, a line break is a space', () => {
    const [line, ...rest] = renderHistory([{ ...ITEM, id: 'web\u001b[2J-2', title: 'A\u0007 title\nand\u009b31m more', word: 'retry\u001b[1A', workspace: { ...ITEM.workspace, name: 'sh\u001bop' } }], false);
    expect(rest).toEqual([]);
    expect(line).toBe('2026-12-14 14:08 UTC · shop · web[2J-2 · retry[1A · A title and31m more');
  });

  it('says what to do when Tower is not running, is older, refuses or does not answer', async () => {
    client.getAttentionHistory.mockResolvedValue({ kind: 'unreadable', status: 404 });
    await expect(attentionHistory({})).rejects.toThrow('The running Tower is older than this CLI: it keeps no Attention history. Restart Tower');
    client.getAttentionHistory.mockResolvedValue({ kind: 'verdict', status: 409, verdict: { ok: false, code: 'workspace-ambiguous', message: "Workspace 'shop' is ambiguous" } });
    await expect(attentionHistory({ workspace: 'shop' })).rejects.toThrow("Workspace 'shop' is ambiguous");
    client.getAttentionHistory.mockResolvedValue({ kind: 'unreachable', error: 'Request timeout' });
    await expect(attentionHistory({})).rejects.toThrow('Tower did not answer: Request timeout.');
    client.probeHealth.mockResolvedValue({ state: 'not-running' });
    await expect(attentionHistory({})).rejects.toThrow('Tower is not running.');
  });
});

describe('afx attention show, for a closed item', () => {
  const thread = (over: Partial<DecisionThread> = {}) =>
    client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 200, verdict: { ok: true, thread: { id: 'web-2', open: false, qa: [], ...over } } });
  const neverAsked = () =>
    client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 409, verdict: { ok: false, code: 'heading-missing', message: 'There is no open item web-2.' } });

  it('prints all that was kept of it, one nobody asked about included', async () => {
    neverAsked();
    answer([ITEM]);
    await attentionShow({ id: 'web-2' });
    expect(client.getAttentionHistory.mock.calls).toEqual([[{ workspace: '/w/shop', id: 'web-2' }]]);
    expect(printed).toEqual([
      'web-2 (closed)',
      'Keep the page?',
      'Kind: decision. First seen 2026-12-14 14:02 UTC. Left the open list 2026-12-14 14:10 UTC.',
      '', 'Ruling on the Attention page, 2026-12-14 14:08 UTC:', '  retry', '', '  but not on Fridays',
      '', 'Text:', '  ### web-2 · Keep the page?', '', '  Body.', '', '  **Your word:** `retry` / `fix`',
      '', 'Closing line:', '  - **web-2** · 14:10 UTC · Keep the page → `retry`',
      '', 'No questions.',
    ]);
  });

  it('prints its questions, a ruling taken out, the last of its texts, and no escape sequence', async () => {
    thread();
    answer([{
      ...ITEM, outcome: 'closed', word: null, closingLine: null,
      texts: [{ at: ITEM.startedAt, text: 'One.' }, { at: '2026-12-14T14:05:00.000Z', text: 'Two.\u001b[2J' }],
      rulings: [{ at: '2026-12-14T14:06:00.000Z', route: 'file', word: null, text: 'Why?', liftedAt: '2026-12-14T14:07:00.000Z' }],
      qa: [{ kind: 'asked', number: 1, time: '2026-12-14 14:06 UTC', markdown: 'Wh\u001b[2Jy?', to: 'main', answered: false, delivery: 'delivered' }],
    }]);
    await attentionShow({ id: 'web-2' });
    expect(printed.slice(3)).toEqual([
      '', 'Comment in the file, 2026-12-14 14:06 UTC, taken out 2026-12-14 14:07 UTC:', '  Why?',
      '', 'Text, as last changed 2026-12-14 14:05 UTC (1 earlier in afx attention history --workspace shop --json):', '  Two.[2J',
      '', 'Question 1 to main, 2026-12-14 14:06 UTC (no answer yet):', '  Wh[2Jy?',
    ]);
  });

  it('says when there was no ruling Tower saw', async () => {
    thread();
    answer([{ ...ITEM, outcome: 'closed', word: null, rulings: [] }]);
    await attentionShow({ id: 'web-2' });
    expect(printed).toContain('No ruling that Tower saw.');
  });

  it('prints each entry of an id used twice, newest first, and none of a removed workspace at this path', async () => {
    thread();
    const removed = { ...ITEM, title: 'Of the removed one', workspace: { ...ITEM.workspace, removedAt: '2026-01-01T00:00:00.000Z' } };
    answer([{ ...ITEM, title: 'Second' }, removed, { ...ITEM, title: 'First' }]);
    await attentionShow({ id: 'web-2' });
    expect(printed.filter((line) => ['Second', 'First', 'Of the removed one'].includes(line))).toEqual(['Second', 'First']);
  });

  it('asks the log nothing for an open item or a request, and prints them as before', async () => {
    thread({ open: true });
    await attentionShow({ id: 'web-2' });
    thread({ id: 'request.0000000a' });
    await attentionShow({ id: 'request.0000000a' });
    expect(client.getAttentionHistory).not.toHaveBeenCalled();
    expect(printed).toEqual(['web-2 (open)', '', 'No questions.', 'request.0000000a (done)', '', 'No questions.']);
  });

  it('with nothing logged, or an older Tower, prints what it printed before', async () => {
    thread();
    await attentionShow({ id: 'web-2' });
    client.getAttentionHistory.mockResolvedValue({ kind: 'unreadable', status: 404 });
    await attentionShow({ id: 'web-2' });
    // The log knows no workspace by this spelling of the root (one registered under a symlink's).
    client.getAttentionHistory.mockResolvedValue({
      kind: 'verdict', status: 404, verdict: { ok: false, code: 'workspace-unknown', message: 'Tower has no record of a workspace at /w/shop.' },
    });
    await attentionShow({ id: 'web-2' });
    expect(printed).toEqual(['web-2 (closed)', '', 'No questions.', 'web-2 (closed)', '', 'No questions.', 'web-2 (closed)', '', 'No questions.']);
    neverAsked();
    await expect(attentionShow({ id: 'web-2' })).rejects.toThrow('There is no open item web-2.');
  });

  it('with --workspace, one stopped or removed, reads the log alone, from any terminal: open, removed and a request too', async () => {
    sender.root = null;
    const removedAt = '2026-12-14T15:00:00.000Z';
    answer([
      { ...ITEM, outcome: 'open', word: null, endedAt: null },
      { ...ITEM, outcome: 'workspace-removed', word: null, endedAt: removedAt, workspace: { ...ITEM.workspace, removedAt } },
    ]);
    await attentionShow({ id: 'web-2', workspace: 'shop' });
    expect(client.getAttentionHistory.mock.calls).toEqual([[{ workspace: 'shop', id: 'web-2', open: true }]]);
    expect(client.getDecisionThread).not.toHaveBeenCalled();
    expect(printed.filter((line) => /^(web-2|Kind)/.test(line))).toEqual([
      'web-2 (open)', 'Kind: decision. First seen 2026-12-14 14:02 UTC. Still open.',
      'web-2 (closed)', 'Kind: decision. First seen 2026-12-14 14:02 UTC. Open until its workspace was removed 2026-12-14 15:00 UTC.',
    ]);
    printed = [];
    answer([{ ...REQUEST, qa: [{ kind: 'asked', number: 1, time: '2026-12-13 09:00 UTC', markdown: 'Is a log\u001b[2J kept?', to: 'main', answered: false }] }]);
    await attentionShow({ id: REQUEST.id, workspace: 'app' });
    expect(printed).toEqual(['request.0000000a (done)', '', 'Question 1 to main, 2026-12-13 09:00 UTC (no answer yet):', '  Is a log[2J kept?']);
  });

  it('with --workspace says when nothing is logged of the id, and that an older Tower keeps no log', async () => {
    await expect(attentionShow({ id: 'web-9', workspace: 'shop' })).rejects.toThrow('Nothing is logged of web-9 in shop.');
    client.getAttentionHistory.mockResolvedValue({ kind: 'unreadable', status: 404 });
    await expect(attentionShow({ id: 'web-9', workspace: 'shop' })).rejects.toThrow('it keeps no Attention history');
  });

  describe('with --workspace, the three cases (Specs 2299 and 2303)', () => {
    beforeEach(() => {
      sender.root = null;
      answer([ITEM]);
    });

    it('a running workspace and an item that is open: its live thread, and the log is not asked', async () => {
      book(inBook('/w/shop', 'shop'));
      thread({ open: true });
      await attentionShow({ id: 'web-2', workspace: 'shop' });
      expect(client.getDecisionThread.mock.calls).toEqual([['/w/shop', 'web-2']]);
      expect(client.getAttentionHistory).not.toHaveBeenCalled();
      expect(printed).toEqual(['web-2 (open)', '', 'No questions.']);
    });

    it('a running workspace and a closed item: all the log kept of it in that workspace, as without --workspace', async () => {
      book(inBook('/w/shop', 'shop'));
      thread();
      await attentionShow({ id: 'web-2', workspace: 'shop' });
      expect(client.getDecisionThread.mock.calls).toEqual([['/w/shop', 'web-2']]);
      expect(client.getAttentionHistory.mock.calls).toEqual([[{ workspace: '/w/shop', id: 'web-2' }]]);
      expect(printed[0]).toBe('web-2 (closed)');
      expect(printed).toContain('Ruling on the Attention page, 2026-12-14 14:08 UTC:');
    });

    it.each([['stopped', inBook('/w/shop', 'shop', false)], ['removed, so Tower lists it no more', inBook('/w/other', 'other')]])(
      'a workspace %s: the log alone, asked by the name as written', async (_what, listed) => {
        book(listed);
        await attentionShow({ id: 'web-2', workspace: 'shop' });
        expect(client.getDecisionThread).not.toHaveBeenCalled();
        expect(client.getAttentionHistory.mock.calls).toEqual([[{ workspace: 'shop', id: 'web-2', open: true }]]);
        expect(printed[0]).toBe('web-2 (closed)');
      },
    );

    it("a name Tower knows neither running nor in its log: Tower's own words", async () => {
      client.getAttentionHistory.mockResolvedValue({ kind: 'verdict', status: 404, verdict: { ok: false, code: 'workspace-unknown', message: 'Tower has no workspace named nowhere.' } });
      await expect(attentionShow({ id: 'web-2', workspace: 'nowhere' })).rejects.toThrow('Tower has no workspace named nowhere.');
      expect(client.getDecisionThread).not.toHaveBeenCalled();
    });
  });

  it('another refusal of the thread route stands', async () => {
    client.getDecisionThread.mockResolvedValue({ kind: 'verdict', status: 403, verdict: { ok: false, code: 'outside-workspace', message: 'The file is outside.' } });
    await expect(attentionShow({ id: 'web-2' })).rejects.toThrow('The file is outside.');
    expect(client.getAttentionHistory).not.toHaveBeenCalled();
  });
});
