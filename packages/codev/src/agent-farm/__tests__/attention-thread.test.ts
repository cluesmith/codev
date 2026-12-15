/**
 * Spec 2209 — the questions and answers on Attention items: the table's reads and writes
 * (`db/attention-thread.ts`), and how they are laid over a parsed file and put into a message
 * (`servers/decisions/thread.ts`). The routes over them are `decisions-ask.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import {
  askedBefore,
  isRequestDone,
  newRequestId,
  openRequestCounts,
  readRequests,
  readThreads,
  recordAnswer,
  recordQuestion,
  recordRequest,
  recordRequestDone,
  recordRequestReply,
  recordRequestTracked,
  waitsOnOwner,
  type NewQuestion,
  type NewRequest,
} from '../db/attention-thread.js';
import { dismiss, enqueue, getById, markDelivered, setHeldVerdict } from '../db/mailbox.js';
import { messageLimitError } from '../utils/message-format.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { isEmptyText, MAX_THREAD_TEXT_LENGTH, nobodyToAsk, questionMessage, questionRecipient, recordedEntries, recordedRequests, trackedDoneNotice, trackNotice, withThreads, type ThreadReader } from '../servers/decisions/thread.js';

const WS = '/w/one';
const AT = Date.UTC(2026, 11, 11, 2, 5, 30);

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
});

afterEach(() => {
  db.close();
});

/** Save the question's message as Tower does, so the thread can say what became of it. */
function saveMessage(to: string, workspacePath = WS) {
  return (_number: number, id: string): void => {
    enqueue(db, { id, workspacePath, toAgent: to, body: 'b', formattedMessage: 'f', fromAgent: 'decisions-tab', fromWorkspace: workspacePath }, AT);
  };
}

let press = 0;
function ask(question: Partial<NewQuestion> = {}, at = AT) {
  const full: NewQuestion = { workspacePath: WS, itemId: 'main-1', to: 'main', text: 'Why?', requestId: `press-${++press}`, ...question };
  return recordQuestion(db, full, saveMessage(full.to, full.workspacePath), at);
}

const answer = (number: number, text: string, from = 'main', itemId = 'main-1') =>
  recordAnswer(db, { workspacePath: WS, itemId, number, from, text }, AT + 60_000);

const entries = (itemId = 'main-1', workspacePath = WS) =>
  (readThreads(db, workspacePath, [itemId]).get(itemId) ?? []).map((e) => [e.number, e.kind, e.agent, e.text]);

const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('recording a question', () => {
  it("counts each item's questions from 1, in each workspace", () => {
    expect(ask()).toMatchObject({ recorded: true, number: 1 });
    expect(ask({ text: 'And when?' })).toMatchObject({ recorded: true, number: 2 });
    expect(ask({ itemId: 'main-2' })).toMatchObject({ recorded: true, number: 1 });
    expect(ask({ workspacePath: '/w/two' })).toMatchObject({ recorded: true, number: 1 });
    expect(entries()).toEqual([[1, 'question', 'main', 'Why?'], [2, 'question', 'main', 'And when?']]);
  });

  it('saves the message under the id it is recorded with', () => {
    const asked = ask();
    if (!asked.recorded) throw new Error('not recorded');
    expect(getById(db, asked.messageId)).toMatchObject({ to_agent: 'main', status: 'held' });
    expect(readThreads(db, WS, ['main-1']).get('main-1')![0]).toMatchObject({ message_id: asked.messageId, at: AT });
  });

  it('keeps neither when the message cannot be saved', () => {
    const question = { workspacePath: WS, itemId: 'main-1', to: 'main', text: 'Why?', requestId: 'p' };
    expect(() => recordQuestion(db, question, (number, id) => {
      saveMessage('main')(number, id);
      throw new Error('disk full');
    }, AT)).toThrow('disk full');
    expect(count('attention_thread')).toBe(0);
    expect(count('mailbox')).toBe(0);
  });

  it('records a press once, however often it is sent', () => {
    const question = { requestId: 'one-press' };
    expect(ask(question)).toMatchObject({ recorded: true });
    expect(ask(question)).toEqual({ recorded: false, before: 'same' });
    expect(count('attention_thread')).toBe(1);
    expect(count('mailbox')).toBe(1);
  });

  it('two presses with the same words are two questions', () => {
    ask();
    expect(ask()).toMatchObject({ recorded: true, number: 2 });
  });

  it("tells a press reused for another item or another text, and one of another workspace's", () => {
    ask({ requestId: 'p' });
    const before = (itemId: string, text: string, workspacePath = WS) => askedBefore(db, { workspacePath, itemId, text, requestId: 'p' });
    expect(before('main-1', 'Why?')).toBe('same');
    expect(before('main-2', 'Why?')).toBe('different');
    expect(before('main-1', 'Why not?')).toBe('different');
    expect(before('main-1', 'Why?', '/w/two')).toBe('no');
    expect(ask({ requestId: 'p', itemId: 'main-2' })).toEqual({ recorded: false, before: 'different' });
  });
});

describe('recording an answer', () => {
  it('puts each answer after its own question, oldest first', () => {
    ask();
    ask({ text: 'And when?' });
    expect(answer(2, 'Tomorrow.')).toBe('recorded');
    expect(answer(1, 'Because.')).toBe('recorded');
    expect(answer(1, 'Also this.', 'ops')).toBe('recorded');
    expect(entries()).toEqual([
      [1, 'question', 'main', 'Why?'], [1, 'answer', 'main', 'Because.'], [1, 'answer', 'ops', 'Also this.'],
      [2, 'question', 'main', 'And when?'], [2, 'answer', 'main', 'Tomorrow.'],
    ]);
  });

  it('adds the same answer from the same architect once', () => {
    ask();
    expect(answer(1, 'Because.')).toBe('recorded');
    expect(answer(1, 'Because.')).toBe('already');
    expect(answer(1, 'Because.', 'ops')).toBe('recorded');
    expect(entries()).toHaveLength(3);
  });

  it('refuses a question the item does not have', () => {
    expect(answer(1, 'Because.')).toBe('question-unknown');
    ask();
    expect(answer(2, 'Because.')).toBe('question-unknown');
    expect(answer(1, 'Because.', 'main', 'main-2')).toBe('question-unknown');
    expect(entries()).toHaveLength(1);
  });
});

describe('a later answer to the same question supersedes the earlier ones (Issue #2248)', () => {
  const read = (rows = readThreads(db, WS, ['main-1']).get('main-1') ?? []) => recordedEntries(db, rows);
  /** Each entry as [number, kind, words, superseded], `superseded` only where it is set. */
  const marks = (rows?: Parameters<typeof read>[0]) =>
    read(rows).map((e) => [e.number, e.kind, e.markdown, ...('superseded' in e ? [e.superseded] : [])]);

  it('one answer is the answer, with no mark', () => {
    ask();
    answer(1, 'Because.');
    expect(marks()).toEqual([[1, 'asked', 'Why?'], [1, 'answer', 'Because.']]);
  });

  it('of two, the first is superseded and the second is the answer', () => {
    ask();
    answer(1, 'It costs $40.');
    answer(1, 'It costs $400.');
    expect(marks()).toEqual([[1, 'asked', 'Why?'], [1, 'answer', 'It costs $40.', true], [1, 'answer', 'It costs $400.']]);
    expect(read()[0]).toMatchObject({ kind: 'asked', answered: true });
  });

  it('of three, the first two are superseded', () => {
    ask();
    answer(1, 'One.');
    answer(1, 'Two.');
    answer(1, 'Three.');
    expect(marks()).toEqual([[1, 'asked', 'Why?'], [1, 'answer', 'One.', true], [1, 'answer', 'Two.', true], [1, 'answer', 'Three.']]);
  });

  it('two questions each keep their own answer: an answer to one never supersedes the other', () => {
    ask();
    ask({ text: 'And when?' });
    answer(1, 'Because.');
    answer(2, 'Tomorrow.');
    expect(marks()).toEqual([[1, 'asked', 'Why?'], [1, 'answer', 'Because.'], [2, 'asked', 'And when?'], [2, 'answer', 'Tomorrow.']]);
    answer(2, 'Today.');
    answer(1, 'Because it is late.');
    expect(marks()).toEqual([
      [1, 'asked', 'Why?'], [1, 'answer', 'Because.', true], [1, 'answer', 'Because it is late.'],
      [2, 'asked', 'And when?'], [2, 'answer', 'Tomorrow.', true], [2, 'answer', 'Today.'],
    ]);
  });

  it('who answered does not matter: the latest answer is the answer', () => {
    ask();
    answer(1, 'Because.', 'main');
    answer(1, 'Not quite: because of the test.', 'ops');
    expect(read().filter((e) => e.kind === 'answer').map((e) => [e.kind === 'answer' && e.name, 'superseded' in e])).toEqual([['main', true], ['ops', false]]);
  });

  it('the latest is the last recorded, in whatever order the rows come', () => {
    ask();
    answer(1, 'First.');
    answer(1, 'Second.');
    const rows = readThreads(db, WS, ['main-1']).get('main-1')!;
    expect(marks([...rows].reverse())).toEqual([[1, 'answer', 'Second.'], [1, 'answer', 'First.', true], [1, 'asked', 'Why?']]);
  });

  it('nothing is removed: every answer is still stored and read', () => {
    ask();
    answer(1, 'One.');
    answer(1, 'Two.');
    expect(entries()).toEqual([[1, 'question', 'main', 'Why?'], [1, 'answer', 'main', 'One.'], [1, 'answer', 'main', 'Two.']]);
    expect(read()).toHaveLength(3);
  });
});

it('questions, answers and held messages survive a restart: they are in the database file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attention-thread-'));
  try {
    db.close();
    db = new Database(join(dir, 'global.db'));
    db.exec(GLOBAL_SCHEMA);
    const asked = ask();
    if (!asked.recorded) throw new Error('not recorded');
    answer(1, 'Because.');

    db.close();
    db = new Database(join(dir, 'global.db'));
    expect(entries()).toEqual([[1, 'question', 'main', 'Why?'], [1, 'answer', 'main', 'Because.']]);
    expect(getById(db, asked.messageId)).toMatchObject({ status: 'held' });
    expect(ask({ text: 'And when?' })).toMatchObject({ number: 2 });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    db = new Database(':memory:');
  }
});

describe('questionRecipient', () => {
  it.each([
    ['main-12', ['main', 'ops'], 'main'],
    ['ops-3', ['main', 'ops'], 'ops'],
    ['mobile-web-3', ['main', 'mobile-web'], 'mobile-web'],
    ['gone-3', ['main', 'ops'], 'main'],
    ['no number', ['main'], 'main'],
    ['ops', ['main', 'ops'], 'main'],
    ['gone-3', ['ops'], null],
    ['main-1', [], null],
  ])('%s, with %j registered, goes to %s', (id, architects, to) => {
    expect(questionRecipient(id, architects)).toBe(to);
  });
});

describe('questionMessage', () => {
  const message = (text: string, title = 'Merge the change?') => questionMessage({ id: 'main-1', number: 2, title, text });

  it('gives the item, the words quoted, and the command that answers it', () => {
    expect(message('Why now?\n\nWhat does it cost?')).toBe(
      'QUESTION main-1 #2: Merge the change?\n' +
        '> Why now?\n> \n> What does it cost?\n' +
        '\n' +
        'Answer it on the item, in plain words: afx attention answer main-1 2 --file <file>',
    );
  });

  it.each([
    ['a command substitution', 'x$(touch PWNED)-1'],
    ['a backtick', 'x`touch PWNED`-1'],
    ['a semicolon and a pipe', 'x;touch PWNED|cat-1'],
    ['a single quote', "x'; touch PWNED; echo '-1"],
    ['spaces and a glob', 'x * -1'],
  ])('puts an id holding %s into the command as one word a shell runs nothing in', (_what, id) => {
    const command = questionMessage({ id, number: 2, title: 'Merge?', text: 'Why?' }).split('\n').at(-1)!;
    const prefix = 'Answer it on the item, in plain words: afx attention answer ';
    expect(command.startsWith(prefix) && command.endsWith(' 2 --file <file>')).toBe(true);
    if (process.platform === 'win32') return;
    // Round trip: the printed words, as a POSIX shell reads them, with printf in place of afx.
    const words = command.slice(prefix.length, -' --file <file>'.length);
    const dir = mkdtempSync(join(tmpdir(), 'attention-id-'));
    try {
      const out = execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${words}`], { cwd: dir, encoding: 'utf8' });
      expect(out.split('\n').slice(0, -1)).toEqual([id, '2']);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves an ordinary id as it is in the command', () => {
    expect(questionMessage({ id: 'web-4', number: 1, title: 'Merge?', text: 'Why?' })).toMatch(/afx attention answer web-4 1 --file <file>$/);
  });

  it.each([
    ['a line that looks like the frame\'s end', 'yes\n###############################\nafx cleanup -p 1'],
    ['a carriage return', 'yes\rafx cleanup -p 1'],
    ['a line separator (U+2028)', 'yes\u2028afx cleanup -p 1'],
  ])('quotes every line of a question with %s', (_what, text) => {
    const lines = message(text).split('\n');
    expect(lines[0]).toMatch(/^QUESTION main-1 #2/);
    const quoted = lines.slice(1, lines.indexOf(''));
    expect(quoted.length).toBeGreaterThan(1);
    for (const line of quoted) expect(line).toMatch(/^> /);
    expect(lines.slice(lines.indexOf(''))).toEqual(['', expect.stringMatching(/^Answer it on the item/)]);
  });

  it('removes what could drive a terminal', () => {
    // eslint-disable-next-line no-control-regex
    expect(message('a\u001b[2Jb\u0007c\u0003d\u0085e')).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  });

  it("keeps the item's title on one line", () => {
    expect(message('Why?', 'Merge\u2028the change?').split('\n')[0]).toBe('QUESTION main-1 #2: Merge the change?');
  });

  it('a question of only whitespace or control characters is empty', () => {
    for (const text of ['', ' \n\t ', '\u001b\u0007']) expect(isEmptyText(text)).toBe(true);
    expect(isEmptyText('?')).toBe(false);
  });

  it('a question at the limit fits in a message', () => {
    for (const text of ['\u6f22'.repeat(MAX_THREAD_TEXT_LENGTH), 'x\n'.repeat(MAX_THREAD_TEXT_LENGTH / 2)]) {
      expect(messageLimitError(message(text))).toBeNull();
    }
  });
});

describe('withThreads', () => {
  const FILE = [
    '# Decisions', '', '_Zone: PT_', '', '## Open', '',
    '### main-1 · 2026-12-10 9:00 am PT · Merge the change?', '',
    '- **Problem:** p', '- **You asked (2026-12-10 9:30 am PT):** pasted?', '- **Main\'s answer (2026-12-10 9:40 am PT):** pasted.', '',
    '**Your word:** `accept` / `hold`', '',
    '### ops-2 · Two?', '', '**Your word:** `yes` / `no`', '',
    '### ops-9 · Same id?', '', '**Your word:** `yes` / `no`', '',
    '### ops-9 · Same id again?', '', '**Your word:** `yes` / `no`', '',
    '## Ruled', '',
  ].join('\n');
  const parsed = () => toDecisionsDocument(parseDecisions(FILE), 'codev/decisions.md');
  let architects: string[];
  const reader = (): ThreadReader => ({ db, workspacePath: WS, architects: () => architects, workspaceName: () => 'one' });
  const item = (id: string) => withThreads(parsed(), reader()).items.find((i) => i.id === id)!;

  beforeEach(() => {
    architects = ['main', 'ops'];
  });

  it("adds each item's recorded questions and answers after the file's own", () => {
    ask();
    answer(1, 'Because.');
    ask({ itemId: 'ops-2', to: 'ops', text: 'Which two?' });
    expect(item('main-1').qa).toEqual([
      { kind: 'asked', time: '2026-12-10 9:30 am PT', instant: '2026-12-10T17:30:00.000Z', markdown: 'pasted?', answered: true },
      { kind: 'answer', name: 'Main', time: '2026-12-10 9:40 am PT', instant: '2026-12-10T17:40:00.000Z', markdown: 'pasted.' },
      { kind: 'asked', number: 1, time: '2026-12-11 02:05 UTC', instant: '2026-12-11T02:05:30.000Z', markdown: 'Why?', to: 'main', answered: true, delivery: 'held' },
      { kind: 'answer', number: 1, name: 'main', time: '2026-12-11 02:06 UTC', instant: '2026-12-11T02:06:30.000Z', markdown: 'Because.' },
    ]);
    expect(item('ops-2').qa).toEqual([expect.objectContaining({ kind: 'asked', number: 1, to: 'ops', markdown: 'Which two?', answered: false })]);
  });

  it("marks only a recorded answer a later one replaces, never the file's own (Issue #2248)", () => {
    ask();
    answer(1, 'Because.');
    answer(1, 'Because, corrected.');
    expect(item('main-1').qa.map((e) => [e.kind, e.markdown, 'superseded' in e])).toEqual([
      ['asked', 'pasted?', false], ['answer', 'pasted.', false],
      ['asked', 'Why?', false], ['answer', 'Because.', true], ['answer', 'Because, corrected.', false],
    ]);
  });

  it('says why nobody can be asked: neither the architect the id names nor the hub is one here', () => {
    expect(nobodyToAsk('web-4')).toBe('Neither web, whose item this is, nor main is an architect in this workspace');
    expect(nobodyToAsk('main-4')).toBe('main is not an architect in this workspace');
    expect(nobodyToAsk('urgent')).toBe('main is not an architect in this workspace');
  });

  it('says who each item may ask: its own architect, the hub, or nobody', () => {
    const recipients = () => withThreads(parsed(), reader()).items.map((i) => [i.id, i.questionTo]);
    // Two items of one id have no place of their own to show a question.
    expect(recipients()).toEqual([['main-1', 'main'], ['ops-2', 'ops'], ['ops-9', null], ['ops-9', null]]);
    architects = ['main'];
    expect(recipients()[1]).toEqual(['ops-2', 'main']);
    architects = [];
    expect(recipients()[0]).toEqual(['main-1', null]);
  });

  it('leaves the parsed document and each fingerprint as they were', () => {
    ask();
    const document = parsed();
    const before = structuredClone(document);
    const overlaid = withThreads(document, reader());
    expect(document).toEqual(before);
    expect(overlaid.items.map((i) => i.fingerprint)).toEqual(document.items.map((i) => i.fingerprint));
    // Parsed the same without a question: a ruling is checked against the file alone.
    expect(overlaid.items[0].bodyMarkdown).toBe(document.items[0].bodyMarkdown);
  });

  it('its version changes with the file, with a question, an answer and a delivery, and with nothing else', () => {
    const version = () => withThreads(parsed(), reader()).version;
    const seen = [version()];
    const changed = (): void => {
      expect(seen).not.toContain(version());
      seen.push(version());
    };
    expect(version()).toBe(seen[0]);
    const asked = ask();
    if (!asked.recorded) throw new Error('not recorded');
    changed();
    markDelivered(db, asked.messageId, AT);
    changed();
    answer(1, 'Because.');
    changed();
    architects = ['main'];
    changed();
    // A question on an item that is not open shows nowhere.
    ask({ itemId: 'main-77' });
    expect(version()).toBe(seen.at(-1));
    expect(withThreads({ ...parsed(), version: 'another file' }, reader()).version).not.toBe(version());
  });

  /** A request to `main` in this workspace (Spec 2269), its first message saved as Tower saves it. */
  function request(text: string, workspacePath = WS): string {
    const made = recordRequest(db, { workspacePath, to: 'main', text, requestId: `press-${++press}` }, (_id, messageId) => saveMessage('main', workspacePath)(1, messageId), { now: AT });
    if (!made.recorded) throw new Error('not recorded');
    return made.id;
  }

  it('carries the open requests; its version changes with a request, an answer, a reply and a Done, and not with another workspace (Spec 2269)', () => {
    const overlaid = () => withThreads(parsed(), reader());
    expect(overlaid().requests).toEqual({ to: 'main', workspaceName: 'one', open: [], tracked: [] });
    let last = overlaid().version;
    const moved = (): void => {
      const version = overlaid().version;
      expect(version).not.toBe(last);
      last = version;
    };
    const id = request('Can you look at the flaky test?');
    moved();
    expect(overlaid().requests!.open).toEqual([expect.objectContaining({ id, waitingOn: 'architect' })]);
    expect(recordAnswer(db, { workspacePath: WS, itemId: id, number: 1, from: 'main', text: 'Looking.' }, AT + 60_000)).toBe('recorded');
    moved();
    expect(overlaid().requests!.open[0].waitingOn).toBe('owner');
    expect(recordRequestReply(db, { workspacePath: WS, itemId: id, to: 'main', text: 'And the other one?', requestId: 'reply' }, saveMessage('main'), AT + 120_000))
      .toMatchObject({ recorded: true, number: 2 });
    moved();
    expect(overlaid().requests!.open[0].waitingOn).toBe('architect');
    expect(recordRequestDone(db, WS, id).outcome).toBe('recorded');
    moved();
    expect(overlaid().requests!.open).toEqual([]);
    request('Not this workspace', '/w/two');
    expect(overlaid().version).toBe(last);
  });

  it("gives an item whose id begins request. no one to ask and no recorded thread, not even its namesake request's (Spec 2269)", () => {
    const id = request('Can you look at the flaky test?');
    const file = FILE.replace('## Ruled', `### ${id} · Kept for requests\n\n**Your word:** \`yes\` / \`no\`\n\n## Ruled`);
    const overlaid = withThreads(toDecisionsDocument(parseDecisions(file), 'codev/decisions.md'), reader());
    expect(overlaid.items.map((i) => [i.id, i.questionTo, i.qa.length])).toEqual([
      ['main-1', 'main', 2], ['ops-2', 'ops', 0], ['ops-9', null, 0], ['ops-9', null, 0], [id, null, 0],
    ]);
    expect(overlaid.requests!.open.map((r) => [r.id, r.qa.length])).toEqual([[id, 1]]);
  });

  describe("what it says of a question's message", () => {
    const state = () => {
      const entry = item('main-1').qa.at(-1)!;
      return entry.kind === 'asked' ? [entry.delivery, entry.deliveryReason] : null;
    };
    let id: string;

    beforeEach(() => {
      const asked = ask();
      if (!asked.recorded) throw new Error('not recorded');
      id = asked.messageId;
    });

    it('held, with no reason until the inbox has tried it', () => {
      expect(state()).toEqual(['held', undefined]);
    });

    it('held, with why, in words', () => {
      setHeldVerdict(db, id, 'no-live-pty', null, AT);
      expect(state()).toEqual(['held', 'main is not running']);
      setHeldVerdict(db, id, 'busy', 'user-text', AT);
      expect(state()).toEqual(['held', 'busy:user-text']);
    });

    it('delivered, and still so once the inbox has forgotten it', () => {
      markDelivered(db, id, AT);
      expect(state()).toEqual(['delivered', undefined]);
      db.prepare('DELETE FROM mailbox').run();
      expect(state()).toEqual(['delivered', undefined]);
    });

    it('dismissed', () => {
      dismiss(db, id, AT);
      expect(state()).toEqual(['dismissed', undefined]);
    });
  });
});

// --- Requests (Spec 2269) ---

/** Ids drawn in order, as `recordRequest`'s `newId` would draw them at random. */
function drawing(...ids: string[]): () => string {
  return () => {
    const id = ids.shift();
    if (id === undefined) throw new Error('drew more ids than the test gave');
    return id;
  };
}

let requestPress = 0;
function send(request: Partial<NewRequest> = {}, options: { at?: number; newId?: () => string } = {}) {
  const full: NewRequest = { workspacePath: WS, to: 'main', text: 'Can you look at the flaky test?', requestId: `send-${++requestPress}`, ...request };
  const saved: string[] = [];
  const result = recordRequest(db, full, (_id, messageId) => {
    saveMessage(full.to, full.workspacePath)(1, messageId);
    saved.push(messageId);
  }, { now: options.at ?? AT, newId: options.newId });
  return { result, saved };
}

function sent(request: Partial<NewRequest> = {}, options: { at?: number; newId?: () => string } = {}): string {
  const { result } = send(request, options);
  if (!result.recorded) throw new Error('not recorded');
  return result.id;
}

function reply(id: string, text: string, requestId = `reply-${++requestPress}`, at = AT + 120_000) {
  return recordRequestReply(db, { workspacePath: WS, itemId: id, to: 'main', text, requestId }, saveMessage('main'), at);
}

describe('recording a new request (Spec 2269)', () => {
  it('makes a request id, records the words as question 1 to main, and saves its message with it', () => {
    const { result, saved } = send({ requestId: 'p' }, { newId: drawing('request.3f9a2c1b') });
    expect(result).toEqual({ recorded: true, id: 'request.3f9a2c1b', number: 1, messageId: saved[0] });
    expect(entries('request.3f9a2c1b')).toEqual([[1, 'question', 'main', 'Can you look at the flaky test?']]);
    expect(getById(db, saved[0])).toMatchObject({ to_agent: 'main', status: 'held' });
  });

  it('draws ids of the form request. and 8 lowercase hex characters', () => {
    for (let i = 0; i < 20; i++) expect(newRequestId()).toMatch(/^request\.[0-9a-f]{8}$/);
    expect(sent()).toMatch(/^request\.[0-9a-f]{8}$/);
  });

  it("draws again while the id is any thread's, or an ended or tracked request's, in the workspace", () => {
    sent({}, { newId: drawing('request.00000001') });
    db.prepare('INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES (?, ?, ?)').run(WS, 'request.00000002', AT);
    db.prepare('INSERT INTO attention_request_tracked (workspace_path, item_id, answers, at) VALUES (?, ?, ?, ?)').run(WS, 'request.00000003', 0, AT);
    const id = sent({}, { newId: drawing('request.00000001', 'request.00000002', 'request.00000003', 'request.00000004') });
    expect(id).toBe('request.00000004');
    expect(entries('request.00000001')).toHaveLength(1);
  });

  it("does not draw again for another workspace's id", () => {
    sent({ workspacePath: '/w/two' }, { newId: drawing('request.00000001') });
    expect(sent({}, { newId: drawing('request.00000001') })).toBe('request.00000001');
  });

  it('fails loudly, recording nothing, when no unused id is drawn', () => {
    sent({}, { newId: drawing('request.00000001') });
    expect(() => send({}, { newId: () => 'request.00000001' })).toThrow(/No unused request id/);
    expect(() => send({}, { newId: () => 'main-1' })).toThrow(/must begin request\./);
    expect(count('attention_thread')).toBe(1);
    expect(count('mailbox')).toBe(1);
  });

  it('keeps neither when the message cannot be saved', () => {
    expect(() => recordRequest(db, { workspacePath: WS, to: 'main', text: 'x', requestId: 'p' }, () => {
      throw new Error('disk full');
    })).toThrow('disk full');
    expect(count('attention_thread')).toBe(0);
  });

  it('answers a repeated press with the same id, recording and saving nothing, even after Done', () => {
    const id = sent({ requestId: 'one-press' });
    expect(send({ requestId: 'one-press' }).result).toEqual({ recorded: false, before: 'same', id });
    recordRequestDone(db, WS, id, AT);
    expect(send({ requestId: 'one-press' }).result).toEqual({ recorded: false, before: 'same', id });
    expect(count('attention_thread')).toBe(1);
    expect(count('mailbox')).toBe(1);
  });

  it('answers a repeated press made through a second connection to the same database the same way', () => {
    const dir = mkdtempSync(join(tmpdir(), 'attention-request-'));
    const other = () => new Database(join(dir, 'global.db'));
    try {
      db.close();
      db = other();
      db.exec(GLOBAL_SCHEMA);
      const second = other();
      try {
        const first = recordRequest(db, { workspacePath: WS, to: 'main', text: 'Same?', requestId: 'p' }, () => {});
        const again = recordRequest(second, { workspacePath: WS, to: 'main', text: 'Same?', requestId: 'p' }, () => {
          throw new Error('a repeated press must save nothing');
        });
        if (!first.recorded) throw new Error('not recorded');
        expect(again).toEqual({ recorded: false, before: 'same', id: first.id });
      } finally {
        second.close();
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
      db = new Database(':memory:');
    }
  });

  it("refuses a press id used for other words, an item's question, or a reply", () => {
    const id = sent({ requestId: 'p' });
    expect(send({ requestId: 'p', text: 'Other words' }).result).toEqual({ recorded: false, before: 'different' });
    ask({ requestId: 'asked' });
    expect(send({ requestId: 'asked', text: 'Why?' }).result).toEqual({ recorded: false, before: 'different' });
    reply(id, 'More.', 'replied');
    expect(send({ requestId: 'replied', text: 'More.' }).result).toEqual({ recorded: false, before: 'different' });
  });
});

describe("recording the owner's reply on a request (Spec 2269)", () => {
  it('takes the next number, also while the latest question is unanswered', () => {
    const id = sent();
    expect(reply(id, 'Also the other one.')).toMatchObject({ recorded: true, number: 2 });
    expect(recordAnswer(db, { workspacePath: WS, itemId: id, number: 1, from: 'main', text: 'Looking.' }, AT)).toBe('recorded');
    expect(reply(id, 'Thanks.')).toMatchObject({ recorded: true, number: 3 });
    expect(entries(id)).toEqual([
      [1, 'question', 'main', 'Can you look at the flaky test?'], [1, 'answer', 'main', 'Looking.'],
      [2, 'question', 'main', 'Also the other one.'],
      [3, 'question', 'main', 'Thanks.'],
    ]);
  });

  it('refuses a request with no thread, and an id that is not a request', () => {
    expect(reply('request.00000009', 'Hello?')).toEqual({ recorded: false, refused: 'request-unknown' });
    ask();
    expect(reply('main-1', 'Into an item?')).toEqual({ recorded: false, refused: 'request-unknown' });
    expect(entries('main-1')).toHaveLength(1);
  });

  it('refuses a done request and saves nothing, but answers a repeated press after Done as the first', () => {
    const id = sent();
    expect(reply(id, 'More.', 'press-a')).toMatchObject({ recorded: true, number: 2 });
    recordRequestDone(db, WS, id, AT);
    expect(reply(id, 'More.', 'press-a')).toEqual({ recorded: false, before: 'same' });
    expect(reply(id, 'Even more.')).toEqual({ recorded: false, refused: 'request-done' });
    expect(entries(id)).toHaveLength(2);
    expect(count('mailbox')).toBe(2);
  });
});

describe('ending a request (Spec 2269)', () => {
  it('records Done once, and refuses an unknown request or an id that is not one', () => {
    const id = sent();
    expect(recordRequestDone(db, WS, id, AT)).toEqual({ outcome: 'recorded', owed: true });
    expect(recordRequestDone(db, WS, id, AT + 1)).toEqual({ outcome: 'already', owed: false });
    expect(recordRequestDone(db, WS, 'request.00000009', AT)).toEqual({ outcome: 'request-unknown', owed: false });
    ask();
    expect(recordRequestDone(db, WS, 'main-1', AT)).toEqual({ outcome: 'request-unknown', owed: false });
    expect(db.prepare('SELECT workspace_path, item_id, at FROM attention_request_done').all()).toEqual([{ workspace_path: WS, item_id: id, at: AT }]);
    expect(isRequestDone(db, WS, id)).toBe(true);
    expect(isRequestDone(db, '/w/two', id)).toBe(false);
  });

  it("is owed when Done comes before main's answer, and not when the answer comes first", () => {
    const before = sent();
    expect(recordRequestDone(db, WS, before, AT).owed).toBe(true);
    expect(recordAnswer(db, { workspacePath: WS, itemId: before, number: 1, from: 'main', text: 'Late.' }, AT)).toBe('request-done');

    const after = sent();
    expect(recordAnswer(db, { workspacePath: WS, itemId: after, number: 1, from: 'main', text: 'Done it.' }, AT)).toBe('recorded');
    expect(recordRequestDone(db, WS, after, AT).owed).toBe(false);
  });

  it('is owed when the latest reply has no answer, though an earlier question has one', () => {
    const id = sent();
    recordAnswer(db, { workspacePath: WS, itemId: id, number: 1, from: 'main', text: 'Which one?' }, AT);
    reply(id, 'The nightly one.');
    expect(recordRequestDone(db, WS, id, AT).owed).toBe(true);
  });

  it('an answer to a done request records nothing; one to an unknown request is refused as such', () => {
    const id = sent();
    recordRequestDone(db, WS, id, AT);
    expect(recordAnswer(db, { workspacePath: WS, itemId: id, number: 1, from: 'main', text: 'Here.' }, AT)).toBe('request-done');
    expect(recordAnswer(db, { workspacePath: WS, itemId: 'request.00000009', number: 1, from: 'main', text: 'Here.' }, AT)).toBe('request-unknown');
    expect(entries(id)).toHaveLength(1);
  });
});

describe("reading a workspace's requests (Spec 2269)", () => {
  it('lists open requests oldest first, each in thread order, and ended ones only when asked', () => {
    const later = sent({ text: 'Second' }, { at: AT + 10, newId: drawing('request.00000001') });
    const first = sent({ text: 'First' }, { at: AT, newId: drawing('request.ffffffff') });
    recordAnswer(db, { workspacePath: WS, itemId: first, number: 1, from: 'main', text: 'Yes.' }, AT + 20);
    reply(first, 'And?');
    const ended = sent({ text: 'Third' }, { at: AT + 30 });
    recordRequestDone(db, WS, ended, AT + 40);
    sent({ workspacePath: '/w/two' });
    ask();

    const open = readRequests(db, WS);
    expect(open.map((r) => r.id)).toEqual([first, later]);
    expect(open[0].rows.map((r) => [r.number, r.kind, r.text])).toEqual([[1, 'question', 'First'], [1, 'answer', 'Yes.'], [2, 'question', 'And?']]);
    expect(open.every((r) => !r.done)).toBe(true);
    const all = readRequests(db, WS, { includeDone: true });
    expect(all.map((r) => [r.id, r.done])).toEqual([[first, false], [later, false], [ended, true]]);
  });

  it("counts the open requests by whose turn it is: waiting on the owner once the latest question has an answer, else responding", () => {
    const answered = sent();
    recordAnswer(db, { workspacePath: WS, itemId: answered, number: 1, from: 'main', text: 'Done.' }, AT);
    const replied = sent();
    recordAnswer(db, { workspacePath: WS, itemId: replied, number: 1, from: 'main', text: 'Which?' }, AT);
    reply(replied, 'This one.');
    sent();
    const ended = sent();
    recordAnswer(db, { workspacePath: WS, itemId: ended, number: 1, from: 'main', text: 'Done.' }, AT);
    recordRequestDone(db, WS, ended, AT);

    expect(readRequests(db, WS).map((request) => waitsOnOwner(db, request))).toEqual([true, false, false]);
    expect(openRequestCounts(db, WS)).toEqual({ waiting: 1, responding: 2 });
    expect(openRequestCounts(db, '/w/two')).toEqual({ waiting: 0, responding: 0 });
  });

  it('a request whose latest message was dismissed waits on the owner, to ask again or end it; one held or delivered does not (Issue #2295)', () => {
    const id = sent();
    const messageOf = (number: number) => readThreads(db, WS, [id]).get(id)!.find((row) => row.kind === 'question' && row.number === number)!.message_id!;
    const reader: ThreadReader = { db, workspacePath: WS, architects: () => ['main'], workspaceName: () => 'one' };
    const turn = () => ({ counts: openRequestCounts(db, WS), waitingOn: recordedRequests(reader).open[0].waitingOn });
    const responding = { counts: { waiting: 0, responding: 1 }, waitingOn: 'architect' };
    const waiting = { counts: { waiting: 1, responding: 0 }, waitingOn: 'owner' };

    // Held at the inbox: on its way.
    expect(getById(db, messageOf(1))!.status).toBe('held');
    expect(turn()).toEqual(responding);
    dismiss(db, messageOf(1), AT);
    expect(turn()).toEqual(waiting);
    // The owner asks again: the architect's turn, until this one is dismissed too.
    reply(id, 'Once more.');
    expect(turn()).toEqual(responding);
    markDelivered(db, messageOf(2), AT);
    expect(turn()).toEqual(responding);
    reply(id, 'And this.');
    dismiss(db, messageOf(3), AT);
    expect(turn()).toEqual(waiting);
  });
});

// --- Tracking (Spec 2299) ---

/** The first words given to each saved line, in order: one entry per line saved. */
let lines: string[] = [];
beforeEach(() => {
  lines = [];
});

const track = (id: string, answers?: number, at = AT, on = db) =>
  recordRequestTracked(on, { workspacePath: WS, id, ...(answers === undefined ? {} : { answers }) }, (firstWords) => lines.push(firstWords), at);

const answerIt = (id: string, text: string, number = 1, from = 'main') =>
  recordAnswer(db, { workspacePath: WS, itemId: id, number, from, text }, AT);

const trackRows = () => db.prepare('SELECT item_id, answers, at FROM attention_request_tracked ORDER BY item_id, answers').all();

/** Each open request as `[id, setAside, trackedAt]`. */
const standing = (workspacePath = WS) => readRequests(db, workspacePath).map((r) => [r.id, r.setAside, r.trackedAt]);

describe('tracking a request (Spec 2299)', () => {
  it('records how many answers the press covers, saves one line with the first words, and sets the request aside', () => {
    const id = sent({ text: 'Look into it\nand tell me' });
    answerIt(id, 'Started.');
    reply(id, 'Good.');

    expect(track(id, 1, AT + 5)).toBe('recorded');

    expect(trackRows()).toEqual([{ item_id: id, answers: 1, at: AT + 5 }]);
    expect(lines).toEqual(['Look into it\nand tell me']);
    expect(standing()).toEqual([[id, true, AT + 5]]);
  });

  it('can be pressed before any answer, and covers none', () => {
    const id = sent();
    expect(track(id, 0)).toBe('recorded');
    expect(standing()).toEqual([[id, true, AT]]);
    answerIt(id, 'Here it is.');
    expect(standing()).toEqual([[id, false, AT]]);
  });

  it('covers every recorded answer when the press does not say how many', () => {
    const id = sent();
    answerIt(id, 'One.');
    answerIt(id, 'Two.');
    expect(track(id)).toBe('recorded');
    expect(trackRows()).toEqual([{ item_id: id, answers: 2, at: AT }]);
    expect(standing()).toEqual([[id, true, AT]]);
  });

  it('keeps in the open list, marked, a request whose newest answer the press did not cover', () => {
    const id = sent();
    answerIt(id, 'Shown.');
    answerIt(id, 'Came before the press did.', 1, 'ops');
    expect(track(id, 1)).toBe('recorded');
    expect(standing()).toEqual([[id, false, AT]]);
    expect(lines).toHaveLength(1);
  });

  it("stays set aside through the owner's reply and the same answer given again", () => {
    const id = sent();
    answerIt(id, 'Started.');
    track(id, 1);
    expect(reply(id, 'And the other one?')).toMatchObject({ recorded: true, number: 2 });
    expect(answerIt(id, 'Started.')).toBe('already');
    expect(standing()).toEqual([[id, true, AT]]);
  });

  it.each([
    ['an answer to the latest question', (id: string) => answerIt(id, 'Both.', 2)],
    ['one that supersedes an earlier answer', (id: string) => answerIt(id, 'Finished.')],
    ["another architect's", (id: string) => answerIt(id, 'Started.', 1, 'ops')],
  ])('comes back, keeping its mark, on a new answer: %s', (_which, answered) => {
    const id = sent();
    answerIt(id, 'Started.');
    reply(id, 'And the other one?');
    track(id, 1);
    expect(answered(id)).toBe('recorded');
    expect(standing()).toEqual([[id, false, AT]]);
  });

  it('is set aside again by Track again, with another line, and says when it was last tracked', () => {
    const id = sent();
    answerIt(id, 'Started.');
    track(id, 1, AT);
    answerIt(id, 'Finished.');
    expect(track(id, 2, AT + 9)).toBe('recorded');
    expect(standing()).toEqual([[id, true, AT + 9]]);
    expect(trackRows()).toEqual([{ item_id: id, answers: 1, at: AT }, { item_id: id, answers: 2, at: AT + 9 }]);
    expect(lines).toHaveLength(2);
  });

  it('records and saves nothing for a repeated press, or a stale one that covers fewer answers', () => {
    const id = sent();
    answerIt(id, 'Started.');
    answerIt(id, 'Finished.');
    track(id, 2, AT);
    for (const answers of [2, 1, 0, undefined]) expect(track(id, answers, AT + 9), String(answers)).toBe('already');
    expect(trackRows()).toEqual([{ item_id: id, answers: 2, at: AT }]);
    expect(lines).toHaveLength(1);
  });

  it('records one row and saves one line for the same press through two connections to one database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'attention-track-'));
    const open = () => new Database(join(dir, 'global.db'));
    try {
      db.close();
      db = open();
      db.exec(GLOBAL_SCHEMA);
      const second = open();
      try {
        const id = sent();
        second.pragma('busy_timeout = 0');
        // While the first press is being saved the second cannot begin: it waits, or fails, whole.
        const first = recordRequestTracked(db, { workspacePath: WS, id, answers: 0 }, () => {
          expect(() => track(id, 0, AT, second)).toThrow(/locked/);
          lines.push('first');
        }, AT);
        expect(first).toBe('recorded');
        expect(track(id, 0, AT + 1, second)).toBe('already');
        expect(trackRows()).toEqual([{ item_id: id, answers: 0, at: AT }]);
        expect(lines).toEqual(['first']);
      } finally {
        second.close();
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
      db = new Database(':memory:');
    }
  });

  it('refuses an unknown request, an item, an ended request and more answers than are recorded, recording nothing', () => {
    ask();
    const id = sent();
    answerIt(id, 'Started.');
    sent({ workspacePath: '/w/two' }, { newId: drawing('request.00000002') });
    expect(track('request.00000009')).toBe('request-unknown');
    expect(track('request.00000002')).toBe('request-unknown');
    expect(track('main-1')).toBe('request-unknown');
    expect(track(id, 2)).toBe('answers-unknown');
    recordRequestDone(db, WS, id, AT);
    expect(track(id, 1)).toBe('request-done');
    expect(trackRows()).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('keeps no row when the line cannot be saved', () => {
    const id = sent();
    expect(() => recordRequestTracked(db, { workspacePath: WS, id }, () => {
      throw new Error('disk full');
    })).toThrow('disk full');
    expect(trackRows()).toEqual([]);
    expect(standing()).toEqual([[id, false, null]]);
  });
});

describe('ending a request that was tracked (Spec 2299)', () => {
  const end = (id: string) => recordRequestDone(db, WS, id, AT + 20, (firstWords) => lines.push(`ended: ${firstWords}`));

  it('saves one line, set aside or back in the open list, and none when it is pressed again', () => {
    const aside = sent({ text: 'Aside' });
    const back = sent({ text: 'Back' });
    for (const id of [aside, back]) track(id, 0);
    answerIt(back, 'News.');
    lines = [];

    expect(end(aside)).toEqual({ outcome: 'recorded', owed: true });
    expect(end(back)).toEqual({ outcome: 'recorded', owed: false });
    expect(end(aside)).toEqual({ outcome: 'already', owed: false });

    expect(lines).toEqual(['ended: Aside', 'ended: Back']);
    expect(standing()).toEqual([]);
    expect(readRequests(db, WS, { includeDone: true }).map((r) => [r.id, r.done, r.setAside, r.trackedAt]))
      .toEqual([[aside, true, false, AT], [back, true, false, AT]]);
  });

  it('saves none for a request never tracked, or one tracked only in another workspace', () => {
    const id = sent({}, { newId: drawing('request.00000001') });
    sent({ workspacePath: '/w/two' }, { newId: drawing('request.00000001') });
    recordRequestTracked(db, { workspacePath: '/w/two', id }, () => {}, AT);
    expect(end(id)).toEqual({ outcome: 'recorded', owed: true });
    expect(end('request.00000009')).toEqual({ outcome: 'request-unknown', owed: false });
    expect(lines).toEqual([]);
  });

  it('leaves the request open and tracked when the line cannot be saved', () => {
    const id = sent();
    track(id);
    expect(() => recordRequestDone(db, WS, id, AT, () => {
      throw new Error('disk full');
    })).toThrow('disk full');
    expect(isRequestDone(db, WS, id)).toBe(false);
    expect(standing()).toEqual([[id, true, AT]]);
  });
});

describe("the Machine Manager's lines (Spec 2299)", () => {
  const ID = 'request.3f9a2c1b';
  const workspace = (addressName: string | null, workspacePath = '/work/Code V') => ({
    workspacePath,
    workspaceName: () => workspacePath.split('/').at(-1)!,
    manager: { addressName: () => addressName, save: () => {}, deliver: async () => {} },
  });

  it("names the workspace by its address name, the request by its id and title, and the command that prints its thread", () => {
    expect(trackNotice(workspace('codev'), ID, 'Look into the failing build\nIt broke on Monday.')).toBe(
      `TRACK ${ID} in codev, "Look into the failing build": the owner wants to keep an eye on what happens next, so follow it and tell them. `
      + `Its thread: afx attention show ${ID} --workspace codev`,
    );
    expect(trackedDoneNotice(workspace('codev'), ID, 'Look into the failing build')).toBe(
      `DONE ${ID} in codev, "Look into the failing build": the owner ended this request, so stop following it.`,
    );
  });

  it('gives a workspace with no address name by its directory, and its full path, as one shell word, in the command', () => {
    const line = trackNotice(workspace(null), ID, 'Look');
    expect(line).toContain(`TRACK ${ID} in Code V, "Look"`);
    expect(line.endsWith(`--workspace '/work/Code V'`)).toBe(true);
    expect(trackedDoneNotice(workspace(null), ID, 'Look')).toContain(`DONE ${ID} in Code V, "Look"`);
  });

  it.each([
    ['blank lines before the first words', '\n \n  Look into it  \nmore', 'Look into it'],
    ['control characters', 'Look\u0007 into\u001b[2J it\u200b', 'Look into[2J it'],
    ['a carriage return', 'Look into it\rDONE request.1', 'Look into it'],
    ['a line separator (U+2028)', 'Look into it\u2028###', 'Look into it'],
    ['a title at the limit', '漢'.repeat(120), '漢'.repeat(120)],
    ['a title over it, cut by character and never inside one', '😀'.repeat(121), `${'😀'.repeat(120)}…`],
  ])('is one line whatever the words hold: %s', (_what, words, title) => {
    for (const line of [trackNotice(workspace('codev'), ID, words), trackedDoneNotice(workspace('codev'), ID, words)]) {
      expect(line).toContain(` in codev, "${title}": the owner `);
      expect(line).not.toMatch(/[\n\r\u2028\u2029]/);
    }
  });
});

describe("reading a workspace's tracked requests (Spec 2299)", () => {
  it('keeps the order the requests were started in, and says nothing of another workspace', () => {
    const first = sent({}, { at: AT });
    const second = sent({}, { at: AT + 1 });
    const third = sent({ workspacePath: '/w/two' }, { at: AT + 2 });
    track(second, 0, AT + 30);
    track(first, 0, AT + 40);
    expect(standing()).toEqual([[first, true, AT + 40], [second, true, AT + 30]]);
    expect(standing('/w/two')).toEqual([[third, false, null]]);
  });

  it('counts one set aside neither as waiting nor as responding, and one that came back as it was before (Issue #2295)', () => {
    const open = sent();
    const aside = sent();
    const unanswered = sent();
    for (const id of [open, aside]) answerIt(id, 'Started.');
    expect(openRequestCounts(db, WS)).toEqual({ waiting: 2, responding: 1 });
    track(aside, 1);
    track(unanswered, 0);
    expect(openRequestCounts(db, WS)).toEqual({ waiting: 1, responding: 0 });
    // The owner's reply makes it main's turn, and it stays out of both counts.
    reply(aside, 'And then?');
    expect(openRequestCounts(db, WS)).toEqual({ waiting: 1, responding: 0 });
    answerIt(aside, 'Finished.', 2);
    expect(openRequestCounts(db, WS)).toEqual({ waiting: 2, responding: 0 });
    // Back with an answer to an earlier question: still main's turn, and counted so.
    reply(aside, 'Anything else?');
    answerIt(aside, 'Finished, and merged.', 2);
    expect(openRequestCounts(db, WS)).toEqual({ waiting: 1, responding: 1 });
  });

  it('leaves one set aside where it is when the message of its reply is dismissed: only an answer brings it back', () => {
    const id = sent();
    answerIt(id, 'Started.');
    track(id, 1);
    reply(id, 'And then?');
    const reader: ThreadReader = { db, workspacePath: WS, architects: () => ['main'], workspaceName: () => 'one' };
    dismiss(db, readThreads(db, WS, [id]).get(id)!.find((row) => row.number === 2)!.message_id!, AT);
    expect(openRequestCounts(db, WS)).toEqual({ waiting: 0, responding: 0 });
    expect(recordedRequests(reader)).toMatchObject({ open: [], tracked: [{ id, qa: [{}, {}, { kind: 'asked', number: 2, delivery: 'dismissed' }] }] });
  });
});
