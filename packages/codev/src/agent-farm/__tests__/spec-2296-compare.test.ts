/**
 * Spec 2296: what changed on a workspace's Attention list, one comparison at a time. Pure: a list as the
 * page is served it goes in, with the rows the last comparison kept, and the changes come out. Each row of
 * the spec's table of changes for items, requests and the Decisions file is here.
 */

import { describe, expect, it } from 'vitest';
import type { DecisionItem, DecisionQaEntry, DecisionRequest, StuckTerminal } from '@cluesmith/codev-types';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { compareAttention, compareStuck, entryTracked, entryWaits, type AttentionChange, type SeenEntry } from '../servers/attention/compare.js';
import { fileReadDigest, itemEntries, requestEntries, type AttentionFile, type AttentionSnapshot } from '../servers/attention/snapshot.js';

const NONE: AttentionFile = { state: 'read', items: { entries: [], open: 0, waiting: 0 } };

const block = (id: string, { title = `Ship ${id}?`, body = '- **Context:** it is ready.', word = '', options = '`yes` / `no`' } = {}): string =>
  `### ${id} · 2026-12-14 9:45 am PT · ${title}\n\n${body}\n\n**Your word:** ${options}\n${word === '' ? '' : `\n${word}\n`}`;

/** The items of a Decisions file holding `blocks`, as the page is served them. */
const items = (...blocks: string[]): DecisionItem[] =>
  toDecisionsDocument(parseDecisions(`# Decisions\n\n_Zone: PT_\n\n## Open\n\n${blocks.join('\n')}\n\n## Ruled\n`), 'd.md').items;

const fileOf = (list: DecisionItem[]): AttentionFile => ({
  state: 'read',
  items: { entries: itemEntries(list), open: list.length, waiting: list.filter((i) => i.currentRuling === '').length },
});
const file = (...blocks: string[]): AttentionFile => fileOf(items(...blocks));

const asked = (number: number, markdown = 'why?', answered = false): DecisionQaEntry =>
  ({ kind: 'asked', number, time: 't', markdown, to: 'main', answered });
const answer = (number: number, name = 'main', markdown = 'because'): DecisionQaEntry =>
  ({ kind: 'answer', number, time: 't', name, markdown });
const request = (id: string, qa: DecisionQaEntry[], waitingOn: DecisionRequest['waitingOn'] = 'architect'): DecisionRequest => ({ id, qa, waitingOn });
const requestsOf = (...list: DecisionRequest[]): AttentionSnapshot['requests'] => withTracked(list, []);
/** Spec 2299: the requests in the person's open list, and those set aside in Tracking, which no count reads. */
const withTracked = (open: DecisionRequest[], tracked: DecisionRequest[]): AttentionSnapshot['requests'] =>
  ({ entries: requestEntries({ open, tracked }), open: open.length, waiting: open.filter((r) => r.waitingOn === 'owner').length });
/** A request whose Track was last pressed at `ms`. */
const trackedAt = (one: DecisionRequest, ms: number): DecisionRequest => ({ ...one, trackedAt: new Date(ms).toISOString() });

/** One workspace, compared again and again; each call gives the changes of that comparison. */
function list() {
  let seen: SeenEntry[] = [];
  const compare = (now: Partial<AttentionSnapshot>): AttentionChange[] => {
    const found = compareAttention(seen, { file: NONE, requests: requestsOf(), ...now });
    const key = (row: SeenEntry) => `${row.kind}\0${row.item_id}`;
    const gone = new Set([...found.remove, ...found.put].map(key));
    seen = [...seen.filter((row) => !gone.has(key(row))), ...found.put];
    return found.changes;
  };
  return { compare, rows: () => seen };
}
/** A workspace whose list was compared before, holding this much. */
function listWith(now: Partial<AttentionSnapshot> = {}) {
  const one = list();
  one.compare(now);
  return one;
}
const brief = (changes: AttentionChange[]) => changes.map((c) => [c.itemId, c.what, ...(c.detail === null ? [] : [c.detail])]);

describe('Spec 2296 — the changes of an item', () => {
  it('filed: with its title and what it asks for', () => {
    const one = listWith();
    expect(one.compare({ file: file(block('main-1', { body: '**Kind:** task\n\n- **Context:** c.', title: 'Run the import' })) })).toEqual([
      { kind: 'item', itemId: 'main-1', itemKind: 'task', what: 'filed', detail: null, title: 'Run the import' },
    ]);
  });

  it.each([
    ['its title', { title: 'Ship it on Friday?' }],
    ['its body', { body: '- **Context:** it is not ready.' }],
    ['its options', { options: '`yes` / `later`' }],
    ['its kind', { body: '**Kind:** information\n\n- **Context:** it is ready.' }],
  ])('edited: %s', (_what, change) => {
    const one = listWith({ file: file(block('main-1')) });
    expect(brief(one.compare({ file: file(block('main-1', change)) }))).toEqual([['main-1', 'edited']]);
    expect(one.compare({ file: file(block('main-1', change)) })).toEqual([]);
  });

  it('a question asked, and a question answered, with who answered; both between two comparisons, in the order they happened', () => {
    const [item] = items(block('main-1'));
    const with_ = (...qa: DecisionQaEntry[]) => ({ file: fileOf([{ ...item, qa }]) });
    const one = listWith(with_());
    expect(brief(one.compare(with_(asked(1))))).toEqual([['main-1', 'asked']]);
    expect(brief(one.compare(with_(asked(1, 'why?', true), answer(1, 'review'))))).toEqual([['main-1', 'answered', 'review']]);
    // Asked again, and answered at once.
    expect(brief(one.compare(with_(asked(1, 'why?', true), answer(1, 'review'), asked(2, 'and?', true), answer(2)))))
      .toEqual([['main-1', 'asked'], ['main-1', 'answered', 'main']]);
  });

  it("a question's answer, then another question: told in that order", () => {
    const [item] = items(block('main-1'));
    const with_ = (...qa: DecisionQaEntry[]) => ({ file: fileOf([{ ...item, qa }]) });
    const one = listWith(with_(asked(1)));
    expect(brief(one.compare(with_(asked(1, 'why?', true), answer(1), asked(2, 'and?'))))).toEqual([['main-1', 'answered', 'main'], ['main-1', 'asked']]);
  });

  it('a question and an answer written in the file are told as that, and a reworded one as edited', () => {
    const body = (qa: string) => `- **Context:** it is ready.\n${qa}`;
    const one = listWith({ file: file(block('main-1')) });
    expect(brief(one.compare({ file: file(block('main-1', { body: body('- **You asked (2026-12-14 10:00 am PT):** why?') })) }))).toEqual([['main-1', 'asked']]);
    expect(brief(one.compare({ file: file(block('main-1', { body: body('- **You asked (2026-12-14 10:00 am PT):** why now?') })) }))).toEqual([['main-1', 'edited']]);
  });

  it('a message that becomes delivered is no change', () => {
    const [item] = items(block('main-1'));
    const entry = asked(1) as Extract<DecisionQaEntry, { kind: 'asked' }>;
    const one = listWith({ file: fileOf([{ ...item, qa: [{ ...entry, delivery: 'held', deliveryReason: 'busy' }] }]) });
    expect(one.compare({ file: fileOf([{ ...item, qa: [{ ...entry, delivery: 'delivered' }] }]) })).toEqual([]);
  });

  // Issue #2448: a ruling in the owner's own words, alone or beside a listed word, is `worded`.
  it.each([
    ['as the page writes it', 'yes', 'ruled', 'yes'],
    ['typed by hand in backticks', '`yes`', 'ruled', 'yes'],
    ['typed by hand in backticks, with a comment', '`yes`\n\nbut on Friday', 'worded', 'yes'],
    ['typed by hand as a sentence', 'Yes, after the demo.', 'worded', 'Yes, after the demo.'],
    ['a comment alone, as the page writes it', 'Why not on Friday?', 'worded', 'Why not on Friday?'],
  ])('ruled: %s, with the word', (_how, word, what, told) => {
    const one = listWith({ file: file(block('main-1')) });
    expect(brief(one.compare({ file: file(block('main-1', { word })) }))).toEqual([['main-1', what, told]]);
  });

  it('a word changed is ruled again; a word removed is edited', () => {
    const one = listWith({ file: file(block('main-1', { word: 'yes' })) });
    expect(brief(one.compare({ file: file(block('main-1', { word: 'no' })) }))).toEqual([['main-1', 'ruled', 'no']]);
    expect(brief(one.compare({ file: file(block('main-1')) }))).toEqual([['main-1', 'edited']]);
  });

  it('filed and ruled between two comparisons: both, in order', () => {
    expect(brief(listWith().compare({ file: file(block('main-1', { word: 'yes' })) }))).toEqual([['main-1', 'filed'], ['main-1', 'ruled', 'yes']]);
  });

  it('closed: with the title it had, though it is gone', () => {
    const one = listWith({ file: file(block('main-1', { title: 'Which cover?' }), block('main-2')) });
    expect(one.compare({ file: file(block('main-2')) })).toEqual([
      { kind: 'item', itemId: 'main-1', itemKind: 'decision', what: 'closed', detail: null, title: 'Which cover?' },
    ]);
  });

  it('two changes to one item, and one change each to two items', () => {
    const one = listWith({ file: file(block('main-1'), block('main-2')) });
    expect(brief(one.compare({ file: file(block('main-1', { title: 'Ship it now?', word: 'yes' }), block('main-3')) }))).toEqual([
      ['main-1', 'edited'], ['main-1', 'ruled', 'yes'], ['main-3', 'filed'], ['main-2', 'closed'],
    ]);
  });

  it('moved within the file, or with the blank lines between items changed: nothing', () => {
    const one = listWith({ file: file(block('main-1'), block('main-2')) });
    expect(one.compare({ file: file(block('main-2'), '\n\n', block('main-1')) })).toEqual([]);
  });

  it('two items under one id are compared as one', () => {
    const one = listWith({ file: file(block('main-1')) });
    expect(brief(one.compare({ file: file(block('main-1'), block('main-1', { title: 'Another?' })) }))).toEqual([['main-1', 'edited']]);
    expect(brief(one.compare({ file: file(block('main-1'), block('main-1', { title: 'Another?', word: 'no' })) }))).toEqual([['main-1', 'ruled', 'no']]);
    expect(brief(one.compare({ file: file(block('main-1')) }))).toEqual([['main-1', 'edited']]);
    expect(one.rows().filter((row) => row.kind === 'item')).toHaveLength(1);
  });

  it("keeps none of an item's words but its title, and shows a title on one line without control characters", () => {
    const one = listWith({ file: file(block('main-1', { body: '- **Context:** the secret plan.', word: 'SECRETWORD' })) });
    expect(JSON.stringify(one.rows())).not.toMatch(/secret plan|SECRETWORD/);
    const [long] = itemEntries([{ ...items(block('main-1'))[0], question: `a\u001b[2J ${'b'.repeat(200)}` }]);
    expect(long.title).toHaveLength(120);
    expect(long.title).toMatch(/^a\[2J b+…$/);
  });
});

describe('Spec 2296 — the changes of a request', () => {
  it('sent, with the first line of its words as its title', () => {
    expect(listWith().compare({ requests: requestsOf(request('request.0000000a', [asked(1, '\n  Look into the nightly failure\nIt began Monday.')])) })).toEqual([
      { kind: 'request', itemId: 'request.0000000a', itemKind: null, what: 'sent', detail: null, title: 'Look into the nightly failure' },
    ]);
  });

  it('answered, with who answered; the person replied; ended, with the title it had', () => {
    const id = 'request.0000000a';
    const one = listWith({ requests: requestsOf(request(id, [asked(1)])) });
    expect(brief(one.compare({ requests: requestsOf(request(id, [asked(1, 'why?', true), answer(1)], 'owner')) }))).toEqual([[id, 'answered', 'main']]);
    expect(brief(one.compare({ requests: requestsOf(request(id, [asked(1, 'why?', true), answer(1), asked(2, 'thanks, and?')])) }))).toEqual([[id, 'replied']]);
    expect(one.compare({ requests: requestsOf() })).toEqual([{ kind: 'request', itemId: id, itemKind: null, what: 'ended', detail: null, title: 'why?' }]);
  });

  it('sent, answered and replied to between two comparisons: all three, in order', () => {
    const id = 'request.0000000a';
    expect(brief(listWith().compare({ requests: requestsOf(request(id, [asked(1, 'why?', true), answer(1), asked(2)])) })))
      .toEqual([[id, 'sent'], [id, 'answered', 'main'], [id, 'replied']]);
  });

  it('an item in the file under a request\'s id is told apart from the request', () => {
    const id = 'request.0000000a';
    const one = listWith({ file: file(block(id)), requests: requestsOf(request(id, [asked(1)])) });
    expect(one.compare({ requests: requestsOf(request(id, [asked(1)])) }).map((c) => [c.kind, c.what])).toEqual([['item', 'closed']]);
  });
});

describe('Spec 2296 — a tracked request (Spec 2299)', () => {
  const id = 'request.0000000a';
  const T = Date.UTC(2026, 11, 14, 9);
  const answered = request(id, [asked(1, 'why?', true), answer(1)], 'owner');
  const state = (one: ReturnType<typeof list>) => one.rows().find((row) => row.item_id === id)!.state;

  it('tracked, never told as ended; replied to and answered while tracked; tracked again; ended, no longer tracked', () => {
    const one = listWith({ requests: requestsOf(answered) });
    // Track takes it out of the open list into Tracking: that is told as tracked, never as ended.
    expect(one.compare({ requests: withTracked([], [trackedAt(answered, T)]) })).toEqual([
      { kind: 'request', itemId: id, itemKind: null, what: 'tracked', detail: null, title: 'why?' },
    ]);
    expect([entryTracked(state(one)), entryWaits(state(one))]).toEqual([true, false]);
    const replied = request(id, [asked(1, 'why?', true), answer(1), asked(2, 'and?')]);
    expect(brief(one.compare({ requests: withTracked([], [trackedAt(replied, T)]) }))).toEqual([[id, 'replied']]);
    // An answer brings it back to the open list, still tracked.
    const again = request(id, [asked(1, 'why?', true), answer(1), asked(2, 'and?', true), answer(2, 'main', 'done')], 'owner');
    expect(brief(one.compare({ requests: withTracked([trackedAt(again, T)], []) }))).toEqual([[id, 'answered', 'main']]);
    expect([entryTracked(state(one)), entryWaits(state(one))]).toEqual([true, true]);
    expect(brief(one.compare({ requests: withTracked([], [trackedAt(again, T + 60_000)]) }))).toEqual([[id, 'tracked']]);
    expect(one.compare({ requests: withTracked([], []) })).toEqual([
      { kind: 'request', itemId: id, itemKind: null, what: 'ended', detail: 'tracked', title: 'why?' },
    ]);
  });

  it('a tracked time that is not one fails the comparison, rather than read as changed on every tick', () => {
    const broken = { ...answered, trackedAt: 'not a time' };
    expect(() => requestEntries({ open: [], tracked: [broken] })).toThrow(`request ${id} was tracked at a time that is not one: not a time`);
    expect(requestEntries({ open: [], tracked: [trackedAt(answered, T)] })[0].state).toMatchObject({ tracked: T });
  });

  it('tracked and answered between two comparisons: in the order they happened', () => {
    const waiting = request(id, [asked(1)]);
    // Set aside now: Track was pressed after the answer.
    expect(brief(listWith({ requests: requestsOf(waiting) }).compare({ requests: withTracked([], [trackedAt(answered, T)]) })))
      .toEqual([[id, 'answered', 'main'], [id, 'tracked']]);
    // Back in the open list: the answer came after.
    const after = request(id, [asked(1, 'why?', true), answer(1), asked(2, 'and?', true), answer(2)], 'owner');
    expect(brief(listWith({ requests: requestsOf(answered) }).compare({ requests: withTracked([trackedAt(after, T)], []) })))
      .toEqual([[id, 'tracked'], [id, 'replied'], [id, 'answered', 'main']]);
  });

  it('sent and tracked between two comparisons: both; one never tracked ends with nothing said of tracking', () => {
    const one = listWith();
    expect(brief(one.compare({ requests: withTracked([], [trackedAt(request(id, [asked(1)]), T)]) }))).toEqual([[id, 'sent'], [id, 'tracked']]);
    const other = listWith({ requests: requestsOf(answered) });
    expect(brief(other.compare({ requests: requestsOf() }))).toEqual([[id, 'ended']]);
  });
});

describe("Spec 2296 — a workspace's Decisions file", () => {
  it('that cannot be read is told once, with the reason, and its items are not taken as closed', () => {
    const one = listWith({ file: file(block('main-1')) });
    expect(one.compare({ file: { state: 'unreadable', reason: 'd.md could not be read: EACCES' } })).toEqual([
      { kind: 'workspace', itemId: '', itemKind: null, what: 'unreadable', detail: 'd.md could not be read: EACCES', title: '' },
    ]);
    expect(one.compare({ file: { state: 'unreadable', reason: 'another reason' } })).toEqual([]);
    // Readable again: that, and what differs from the last readable read.
    expect(brief(one.compare({ file: file(block('main-1'), block('main-2')) }))).toEqual([['', 'readable'], ['main-2', 'filed']]);
  });

  it('requests go on being compared while it cannot be read, and while it is still changing', () => {
    const one = listWith({ file: file(block('main-1')) });
    for (const state of [{ state: 'unsettled' }, { state: 'unreadable', reason: 'r' }] as const) {
      one.compare({ file: state });
      const id = `request.0000000${state.state === 'unsettled' ? 'a' : 'b'}`;
      expect(brief(one.compare({ file: state, requests: requestsOf(request(id, [asked(1)])) })).filter(([item]) => item === id)).toEqual([[id, 'sent']]);
      one.compare({ file: state });
    }
  });

  it('that was deleted closes its items', () => {
    expect(brief(listWith({ file: file(block('main-1')) }).compare({ file: NONE }))).toEqual([['main-1', 'closed']]);
  });

  it('still changing: its items wait', () => {
    const one = listWith({ file: file(block('main-1')) });
    expect(one.compare({ file: { state: 'unsettled' } })).toEqual([]);
    expect(one.rows().filter((row) => row.kind === 'item')).toHaveLength(1);
  });

  it('is the same in two reads by its items\' text, whatever day a time-only stamp was read on', () => {
    const read = (text: string) => {
      const { ruledMarkdown: _ruled, ...open } = toDecisionsDocument(parseDecisions(text), 'd.md');
      return { hasFile: true, filePath: 'd.md', open, reason: null };
    };
    const text = `_Zone: PT_\n\n## Open\n\n### main-1 · 6:30 pm · Ship?\n\nBody\n\n**Your word:** \`yes\`\n`;
    const today = read(text);
    const tomorrow = { ...today, open: { ...today.open, items: today.open.items.map((i) => ({ ...i, stamp: { raw: '6:30 pm', instant: '2031-01-01T00:00:00.000Z', timeOnly: true as const } })) } };
    expect(fileReadDigest(tomorrow)).toBe(fileReadDigest(today));
    expect(compareAttention(listWith({ file: fileOf(today.open.items) }).rows(), { file: fileOf(tomorrow.open.items), requests: requestsOf() }).changes).toEqual([]);
    expect(fileReadDigest(read(text.replace('Ship?', 'Ship it?')))).not.toBe(fileReadDigest(today));
    const none = { hasFile: false, filePath: 'd.md', open: null, reason: null };
    const unreadable = { hasFile: true, filePath: 'd.md', open: null, reason: 'x' };
    const empty = read('## Open\n');
    expect(new Set([today, none, unreadable, empty].map(fileReadDigest)).size).toBe(4);
    expect(fileReadDigest({ ...unreadable, reason: 'y' })).toBe(fileReadDigest(unreadable));
  });
});

describe('Spec 2296 — the first comparison of a workspace', () => {
  const first = (open: number, waiting: number) => ['', 'first', JSON.stringify({ open, waiting })];

  it('tells one line with its counts, then each change', () => {
    const one = list();
    const requests = requestsOf(request('request.0000000a', [asked(1, 'why?', true), answer(1)], 'owner'), request('request.0000000b', [asked(1)]));
    expect(brief(one.compare({ file: file(block('main-1'), block('main-2', { word: 'yes' })), requests }))).toEqual([first(4, 2)]);
    expect(brief(one.compare({ file: file(block('main-1')), requests }))).toEqual([['main-2', 'closed']]);
  });

  it('with nothing open tells nothing, and what is filed next is told', () => {
    const one = list();
    expect(one.compare({})).toEqual([]);
    expect(brief(one.compare({ file: file(block('main-1')) }))).toEqual([['main-1', 'filed']]);
  });

  it('waits for the file to settle, so its line counts everything', () => {
    const one = list();
    const requests = requestsOf(request('request.0000000a', [asked(1)]));
    expect(one.compare({ file: { state: 'unsettled' }, requests })).toEqual([]);
    expect(one.rows()).toEqual([]);
    expect(brief(one.compare({ file: file(block('main-1')), requests }))).toEqual([first(2, 1)]);
  });

  it('with a file that cannot be read says so, and counts its items once it can', () => {
    const one = list();
    const requests = requestsOf(request('request.0000000a', [asked(1)]));
    expect(brief(one.compare({ file: { state: 'unreadable', reason: 'why' }, requests }))).toEqual([['', 'unreadable', 'why'], first(1, 0)]);
    expect(brief(one.compare({ file: file(block('main-1'), block('main-2')), requests }))).toEqual([['', 'readable'], first(2, 2)]);
    expect(brief(one.compare({ file: file(block('main-1')), requests }))).toEqual([['main-2', 'closed']]);
  });
});

/** Spec 2294's record of a stuck terminal, `since` in epoch ms. */
const stuckOne = (agent: string, since: number, over: Partial<StuckTerminal> = {}): StuckTerminal => ({
  id: `stuck.builder.${agent}`,
  kind: 'builder',
  agent,
  cause: 'screen',
  since: new Date(since).toISOString(),
  why: 'At a dialog that needs a person\'s choice.',
  action: 'Open it and choose.',
  heldMessages: 0,
  tabId: agent,
  terminalId: `t-${agent}`,
  harness: 'claude',
  ...over,
});
const MINUTE = 60_000;
const T0 = Date.parse('2026-12-14T14:02:00Z');

/** One workspace's Stuck items, compared again and again; each call gives the changes of that comparison. */
function stuckList(seen: SeenEntry[] = []) {
  let rows = seen;
  return (...now: StuckTerminal[]): AttentionChange[] => {
    const found = compareStuck(rows, now);
    const key = (row: SeenEntry) => `${row.kind}\0${row.item_id}`;
    const gone = new Set([...found.remove, ...found.put].map(key));
    rows = [...rows.filter((row) => !gone.has(key(row))), ...found.put];
    return found.changes;
  };
}

describe('Spec 2296 — a Stuck item (Spec 2294)', () => {
  it('appeared, with its cause in #2294\'s words, and its start; then nothing while it stays; then cleared', () => {
    const compare = stuckList();
    expect(compare(stuckOne('spir-44', T0))).toEqual([{
      kind: 'stuck', itemId: 'stuck.builder.spir-44', itemKind: null, what: 'appeared',
      detail: JSON.stringify({ since: T0, why: 'At a dialog that needs a person\'s choice.' }), title: 'builder spir-44',
    }]);
    expect(compare(stuckOne('spir-44', T0))).toEqual([]);
    expect(brief(compare())).toEqual([['stuck.builder.spir-44', 'cleared', JSON.stringify({ since: T0 })]]);
    expect(compare()).toEqual([]);
  });

  it('cleared and back between two reads: told by its newer start, as appeared', () => {
    const compare = stuckList();
    compare(stuckOne('spir-44', T0));
    expect(brief(compare(stuckOne('spir-44', T0 + 5 * MINUTE)))).toEqual([
      ['stuck.builder.spir-44', 'appeared', JSON.stringify({ since: T0 + 5 * MINUTE, why: 'At a dialog that needs a person\'s choice.' })],
    ]);
  });

  it('another cause with a later start: told as appeared, the plan\'s reading of a newer start', () => {
    const compare = stuckList();
    compare(stuckOne('spir-44', T0, { cause: 'asks', why: 'It asks to run a command.' }));
    expect(brief(compare(stuckOne('spir-44', T0 + MINUTE)))).toEqual([
      ['stuck.builder.spir-44', 'appeared', JSON.stringify({ since: T0 + MINUTE, why: 'At a dialog that needs a person\'s choice.' })],
    ]);
  });

  it.each([
    ['the same start', 0],
    ['an earlier start', -10 * MINUTE],
  ])('another cause with %s: told once, with the new cause', (_what, moved) => {
    const compare = stuckList();
    compare(stuckOne('spir-44', T0, { cause: 'messages-held', why: 'Its messages have waited a while.' }));
    expect(brief(compare(stuckOne('spir-44', T0 + moved)))).toEqual([
      ['stuck.builder.spir-44', 'cause', JSON.stringify({ since: T0 + moved, why: 'At a dialog that needs a person\'s choice.' })],
    ]);
    expect(compare(stuckOne('spir-44', T0 + moved))).toEqual([]);
  });

  it('first compared in a workspace already known: each told by itself, never counted in a first line', () => {
    const items = listWith({ file: file(block('main-1')) });
    expect(items.rows().some((row) => row.kind === 'workspace')).toBe(true);
    const compare = stuckList(items.rows());
    expect(brief(compare(stuckOne('spir-44', T0), stuckOne('spir-45', T0)))).toEqual([
      ['stuck.builder.spir-44', 'appeared', expect.any(String)],
      ['stuck.builder.spir-45', 'appeared', expect.any(String)],
    ]);
  });

  it('leaves the rows of items and requests alone, and the Machine Manager\'s own is never one', () => {
    const items = listWith({ file: file(block('main-1')) });
    const found = compareStuck(items.rows(), [{ ...stuckOne('manager', T0), id: 'stuck.manager', kind: 'machine-manager' }]);
    expect(found).toEqual({ changes: [], put: [], remove: [] });
  });

  it('a start that is not a time is a fault, not an item', () => {
    expect(() => compareStuck([], [stuckOne('spir-44', T0, { since: 'soon' })])).toThrow(/start that is not a time/);
  });
});
