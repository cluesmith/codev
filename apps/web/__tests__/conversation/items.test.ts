/**
 * Spec 2136, phase 5: the conversation's item model (R5.1). Fixture entries are invented.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { countConversationItems, type ConversationBlock, type ConversationEntry } from '@cluesmith/codev-types';
import {
  EntryLog,
  TIME_LINE_GAP_MS,
  buildConversation,
  hiddenRunText,
  layoutConversation,
  primaryArgument,
  showGroupOf,
  type ConversationItem,
  type ConversationRow,
  type HiddenRunRow,
  type ToolItem,
} from '../../src/conversation/model/items';
import { SHOW_GROUPS, SHOW_NONE, type ShowGroup } from '../../src/conversation/model/alsoShow';
import {
  SHOW_ALL,
  advance,
  architectFrame,
  assistant,
  builderFrame,
  everyKindSession,
  image,
  pasted,
  prompt,
  queue,
  resetFixtures,
  system,
  taskNotificationText,
  text,
  thinking,
  toolResult,
  toolUse,
  unknown,
  user,
  withheld,
} from './fixtures';

beforeEach(() => resetFixtures());

function items(entries: readonly ConversationEntry[]): ConversationItem[] {
  return buildConversation(entries).items;
}

function byKind<K extends ConversationItem['kind']>(list: ConversationItem[], kind: K): Array<Extract<ConversationItem, { kind: K }>> {
  return list.filter((item): item is Extract<ConversationItem, { kind: K }> => item.kind === kind);
}

describe('every item kind of R5.1', () => {
  it('draws each kind from a session that holds them all', () => {
    const list = items(everyKindSession());
    expect(list.map(item => item.kind)).toEqual([
      'prompt',
      'thought',
      'text',
      'tool', // Read
      'tool', // Edit
      'tool', // Bash, failed
      'message', // a builder's message
      'message', // a task notification
      'sent-message',
      'subagent',
      'question',
      'plan',
      'slash',
      'compacted',
      'interrupted',
      'interrupted',
      'api-error',
      'terminal-only',
      'terminal-only',
      'queued',
    ]);
  });

  it('gives the person prompt its text and origin', () => {
    const [item] = items([prompt('Hello there')]);
    expect(item).toMatchObject({ kind: 'prompt', origin: 'human', queued: false, parts: [{ type: 'text', text: 'Hello there' }] });
  });

  it('reads "Thought for N s" from thinkingDurationMs, joined with the message\'s thinking blocks', () => {
    const list = items([
      assistant('m1', [thinking]),
      assistant('m1', [thinking], { thinkingDurationMs: 3100 }),
      assistant('m1', [text('Done.')]),
    ]);
    expect(list.map(item => item.kind)).toEqual(['thought', 'text']);
    expect(list[0]).toMatchObject({ kind: 'thought', durationMs: 3100, id: 'msg:m1:thought' });
  });

  it('joins one assistant message written as several entries into one text item', () => {
    const list = items([
      assistant('m1', [text('First paragraph.')]),
      assistant('m1', [text('Second paragraph.')]),
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'text', id: 'msg:m1:text', text: 'First paragraph.\n\nSecond paragraph.' });
  });

  it('attaches a tool result to its call by tool_use_id, and marks an error', () => {
    const list = items(everyKindSession());
    const tools = list.filter((item): item is ToolItem => 'toolUseId' in item);
    const bash = tools.find(tool => tool.toolUseId === 't3');
    expect(bash?.result).toEqual({ isError: true, content: [{ type: 'text', text: 'FAIL 1 test' }] });
    const read = tools.find(tool => tool.toolUseId === 't1');
    expect(read?.result?.isError).toBe(false);
  });

  it('shows a call without its result as still running', () => {
    const [call] = items([assistant('m1', [toolUse('t1', 'Bash', { command: 'sleep 9' })])]);
    expect(call).toMatchObject({ kind: 'tool', result: null });
  });

  it('draws a sub-agent (Task or Agent) as its own kind', () => {
    const list = items([
      assistant('m1', [toolUse('a1', 'Task', { description: 'one' })]),
      assistant('m2', [toolUse('a2', 'Agent', { description: 'two' })]),
    ]);
    expect(list.map(item => item.kind)).toEqual(['subagent', 'subagent']);
  });

  it('pairs a slash command with its output, typed as user or system entries', () => {
    const list = items([
      user([text('<command-name>/model</command-name>\n<command-args>opus</command-args>')], { origin: { kind: 'human' } }),
      user([text('<local-command-stdout>Set model to opus</local-command-stdout>')]),
      system('local_command', { content: '<command-name>/cost</command-name>\n<command-message>cost</command-message>\n<command-args></command-args>' }),
      system('local_command', { content: '<local-command-stderr>Not available</local-command-stderr>' }),
    ]);
    expect(list).toEqual([
      expect.objectContaining({ kind: 'slash', command: { name: '/model', args: 'opus' }, output: { text: 'Set model to opus', stream: 'stdout', cut: null, withheld: false } }),
      expect.objectContaining({ kind: 'slash', command: { name: '/cost', args: '' }, output: { text: 'Not available', stream: 'stderr', cut: null, withheld: false } }),
    ]);
  });

  it('keeps a slash command output alone when its command is not held, with its cut and withholding', () => {
    const list = items([
      system('local_command', { content: '<local-command-stdout>partial</local-command-stdout>', cut: 2048 }),
      system('local_command', { withheld: 'system-reminder' }),
    ]);
    expect(list).toEqual([
      expect.objectContaining({ kind: 'slash', command: null, output: { text: 'partial', stream: 'stdout', cut: 2048, withheld: false } }),
      expect.objectContaining({ kind: 'slash', command: null, output: { text: '', stream: null, cut: null, withheld: true } }),
    ]);
  });

  it('joins an output to the latest command still without one', () => {
    const list = items([
      user([text('<command-name>/first</command-name>')]),
      user([text('<command-name>/second</command-name>')]),
      user([text('<local-command-stdout>for the second</local-command-stdout>')]),
    ]);
    const slashes = byKind(list, 'slash');
    expect(slashes.map(slash => [slash.command?.name, slash.output?.text ?? null])).toEqual([
      ['/first', null],
      ['/second', 'for the second'],
    ]);
  });

  it('draws a compaction\'s boundary and summary as one "Compacted" holding the summary', () => {
    const list = items([
      system('compact_boundary'),
      user([text('Summary of the earlier work.')], { isCompactSummary: true }),
    ]);
    expect(list).toEqual([expect.objectContaining({ kind: 'compacted', summary: { text: 'Summary of the earlier work.', withheld: false } })]);
    const alone = items([user([withheld], { isCompactSummary: true })]);
    expect(alone).toEqual([expect.objectContaining({ kind: 'compacted', summary: { text: '', withheld: true } })]);
    expect(items([system('compact_boundary')])).toEqual([expect.objectContaining({ kind: 'compacted', summary: null })]);
  });

  it('tells the two interrupt markers apart', () => {
    const list = byKind(items([
      user([text('[Request interrupted by user]')]),
      user([text('[Request interrupted by user for tool use]')]),
    ]), 'interrupted');
    expect(list.map(item => item.forToolUse)).toEqual([false, true]);
  });

  it("draws another harness's interrupt marker (a system entry, Spec 2410) as the plain interrupt", () => {
    expect(items([system('interrupted')])).toEqual([expect.objectContaining({ kind: 'interrupted', forToolUse: false })]);
  });

  it('marks an API error', () => {
    expect(items([assistant('m1', [text('API Error: 500')], { isApiErrorMessage: true })])).toEqual([
      expect.objectContaining({ kind: 'api-error', text: 'API Error: 500' }),
    ]);
  });

  it('draws a block it cannot show as "Shown only in the terminal", one per block', () => {
    const list = items([assistant('m1', [unknown, image, withheld])]);
    expect(list.map(item => (item.kind === 'terminal-only' ? item.block : item.kind))).toEqual(['unknown', 'image', 'withheld']);
  });

  it('draws nothing for turn_duration, nor for a user entry of tool results only', () => {
    expect(items([system('turn_duration', { durationMs: 5 }), user([toolResult('x', 'orphan')])])).toEqual([]);
  });

  it('keeps an image and an unknown block inside the person\'s prompt', () => {
    const [item] = items([user([text('Look at this'), image, unknown], { origin: { kind: 'human' } })]);
    expect(item).toMatchObject({ kind: 'prompt', parts: [{ type: 'text', text: 'Look at this' }, { type: 'image', number: 1 }, { type: 'unknown' }] });
  });

  it('a prompt\'s text loses the placeholders at its start, as many as it has images; any other stays text (Spec 2337 R6.4)', () => {
    const parts = (value: string, images: number) => {
      const [item] = items([user([text(value), ...Array.from({ length: images }, () => image)], { origin: { kind: 'human' } })]);
      return item.kind === 'prompt' ? item.parts : [];
    };
    expect(parts('[Image #3] [Image #4] marker-c words', 2)).toEqual([
      { type: 'text', text: 'marker-c words' }, { type: 'image', number: 1 }, { type: 'image', number: 2 },
    ]);
    // Of images alone: no text part.
    expect(parts('[Image #7]', 1)).toEqual([{ type: 'image', number: 1 }]);
    // More placeholders than images, one in the middle, one with no image at all: text.
    expect(parts('[Image #3] [Image #1] is the old one', 1)[0]).toEqual({ type: 'text', text: '[Image #1] is the old one' });
    expect(parts('[Image #3] beside [Image #4]', 2)[0]).toEqual({ type: 'text', text: 'beside [Image #4]' });
    expect(parts('[Image #1] typed by hand', 0)).toEqual([{ type: 'text', text: '[Image #1] typed by hand' }]);
  });

  it('a prompt\'s documents (Issue #2460): the "Attached: <path>" lines Tower wrote at its end leave its text', () => {
    const paper = '/state/paste-images/paste-0f8fad5b-d9cb-469f-a165-70867728950e-paper.pdf';
    const [item] = items([user([text(`read this\nAttached: ${paper}`)], { origin: { kind: 'human' } })]);
    expect(item).toMatchObject({ kind: 'prompt', parts: [{ type: 'text', text: 'read this' }], documents: [paper] });
    const [alone] = items([user([text(`Attached: ${paper}`)], { origin: { kind: 'human' } })]);
    expect(alone).toMatchObject({ kind: 'prompt', parts: [], documents: [paper] });
    // A path not named as Tower names an upload, or a line before the end, stays text.
    const [typed] = items([user([text('Attached: /etc/passwd')], { origin: { kind: 'human' } })]);
    expect(typed).toMatchObject({ parts: [{ type: 'text', text: 'Attached: /etc/passwd' }] });
    expect(typed).not.toHaveProperty('documents');
    const [middle] = items([user([text(`Attached: ${paper}\nthen words`)], { origin: { kind: 'human' } })]);
    expect(middle).not.toHaveProperty('documents');
  });
});

describe('one entry with several blocks', () => {
  it('gives several items, none lost', () => {
    const list = items([
      assistant('m1', [thinking, text('Reading two files.'), toolUse('a', 'Read', { file_path: '/a' }), toolUse('b', 'Read', { file_path: '/b' })]),
    ]);
    expect(list.map(item => item.id)).toEqual(['msg:m1:thought', 'msg:m1:text', 'tool:a', 'tool:b']);
  });

  it('gives an entry without a message id one item per block', () => {
    const list = items([assistant(undefined, [text('a'), text('b'), thinking], { thinkingDurationMs: 1000 })]);
    expect(list.map(item => item.kind)).toEqual(['thought', 'text', 'text', 'thought']);
    expect(new Set(list.map(item => item.id)).size).toBe(4);
  });

  it('attaches a result carried by a slash command\'s output entry too', () => {
    const list = items([
      assistant('m1', [toolUse('t1', 'Bash', { command: 'ls' })]),
      user([text('<local-command-stdout>done</local-command-stdout>'), toolResult('t1', 'a.txt')]),
    ]);
    expect(list.map(item => item.kind)).toEqual(['tool', 'slash']);
    expect((list[0] as ToolItem).result?.content).toEqual([{ type: 'text', text: 'a.txt' }]);
  });

  it('keeps the person\'s text and the tool results of a mixed user entry apart', () => {
    const list = items([
      assistant('m1', [toolUse('t1', 'Bash', { command: 'ls' })]),
      user([toolResult('t1', 'a.txt'), text('and now this')], { origin: { kind: 'human' } }),
    ]);
    expect(list.map(item => item.kind)).toEqual(['tool', 'prompt']);
    expect((list[0] as ToolItem).result?.content).toEqual([{ type: 'text', text: 'a.txt' }]);
  });
});

describe('entries arriving twice', () => {
  it('gives each item once when the initial window and a reconnect both carry an entry', () => {
    const session = everyKindSession();
    const log = new EntryLog();
    log.append(session.slice(0, 12));
    expect(log.append(session.slice(8))).toBe(session.length - 12);
    expect(items(log.entries)).toEqual(items(session));
  });

  it('ignores a "Show earlier" page that overlaps what is held, and attaches a result to a call paged in later', () => {
    const session = everyKindSession();
    const log = new EntryLog();
    log.append(session.slice(4));
    // The window began at t1's result: the call is not held, so neither is drawn.
    expect(items(log.entries).some(item => 'toolUseId' in item && item.toolUseId === 't1')).toBe(false);
    expect(log.prepend(session.slice(0, 6))).toBe(4);
    const read = items(log.entries).find((item): item is ToolItem => 'toolUseId' in item && item.toolUseId === 't1');
    expect(read?.result?.content).toEqual([{ type: 'text', text: '#!/bin/sh\necho build' }]);
    expect(log.entries).toEqual(session);
  });

  it('drops a repeated entry within one batch, and holds nothing after clear', () => {
    const entry = prompt('once');
    const log = new EntryLog();
    expect(log.append([entry, entry])).toBe(1);
    log.clear();
    expect(log.entries).toEqual([]);
    expect(log.append([entry])).toBe(1);
  });

  it('gives a new entries array after a change, and the same one when nothing was new', () => {
    const log = new EntryLog();
    const entry = prompt('x');
    log.append([entry]);
    const first = log.entries;
    log.append([entry]);
    expect(log.entries).toBe(first);
    log.append([prompt('y')]);
    expect(log.entries).not.toBe(first);
  });
});

describe('item ids', () => {
  it('are the same in every rebuild', () => {
    const session = everyKindSession();
    expect(items(session).map(item => item.id)).toEqual(items([...session]).map(item => item.id));
  });

  it('are derived from the source', () => {
    const ids = items(everyKindSession()).map(item => item.id);
    expect(ids).toContain('entry:u1');
    expect(ids).toContain('msg:m1:thought');
    expect(ids).toContain('msg:m1:text');
    expect(ids).toContain('tool:t1');
    expect(ids).toContain('slash:u20');
    expect(ids).toContain('compact:u22');
    expect(ids).toContain('block:u28:0');
    expect(ids).toContain('queued:u30');
  });

  it('keep a call written twice apart from the first', () => {
    const list = items([
      assistant('m1', [toolUse('t1', 'Bash', { command: 'ls' })]),
      assistant('m1', [toolUse('t1', 'Bash', { command: 'ls' })]),
      user([toolResult('t1', 'ok')]),
    ]);
    expect(list.map(item => item.id)).toEqual(['tool:t1', 'block:u2:0']);
  });

  it('are unique over every fixture', () => {
    const ids = items(everyKindSession()).map(item => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('queued lines (R8.10; SC1.15, model half)', () => {
  it('adds a line at the end of the conversation on enqueue, and keeps it there', () => {
    const list = items([prompt('first'), queue('enqueue', 'later please'), assistant('m1', [text('working')])]);
    expect(list.map(item => item.kind)).toEqual(['prompt', 'text', 'queued']);
    expect(list[2]).toMatchObject({ content: 'later please', parts: [{ type: 'text', text: 'later please' }], message: false });
  });

  it('takes the oldest line on dequeue', () => {
    const list = items([queue('enqueue', 'one'), queue('enqueue', 'two'), queue('dequeue')]);
    expect(byKind(list, 'queued').map(line => line.content)).toEqual(['two']);
  });

  it('takes the line with its text on remove; it is drawn once, as the prompt taken in', () => {
    const list = items([
      queue('enqueue', 'one'),
      queue('enqueue', 'two'),
      queue('remove', 'two'),
      user([text('two')], { origin: { kind: 'human' }, queued: true }),
    ]);
    expect(list.map(item => (item.kind === 'queued' ? `queued:${item.content}` : item.kind))).toEqual(['prompt', 'queued:one']);
    expect(list[0]).toMatchObject({ kind: 'prompt', queued: true, parts: [{ type: 'text', text: 'two' }] });
  });

  it('draws a line once when the stream reconnects between its enqueue and the prompt taken in', () => {
    const before = [prompt('go'), queue('enqueue', 'also this')];
    const after = [queue('remove', 'also this'), user([text('also this')], { origin: { kind: 'human' }, queued: true })];
    const log = new EntryLog();
    log.append(before);
    expect(byKind(items(log.entries), 'queued')).toHaveLength(1);
    // The reconnect resumes from the cursor and re-sends the enqueue: it is already held.
    log.append([...before.slice(1), ...after]);
    const list = items(log.entries);
    expect(byKind(list, 'queued')).toEqual([]);
    expect(list.filter(item => item.kind === 'prompt' && item.parts.some(part => part.type === 'text' && part.text === 'also this'))).toHaveLength(1);
  });

  it('takes every line on popAll and says they went back to the terminal\'s input box', () => {
    const model = buildConversation([queue('enqueue', 'one'), queue('enqueue', 'two'), queue('popAll')]);
    expect(byKind(model.items, 'queued')).toEqual([]);
    expect(model.returnedToTerminal).toEqual({ lines: 2, timestamp: expect.any(String) });
  });

  it('says nothing on a popAll that took nothing, and forgets the note at the next prompt or line', () => {
    expect(buildConversation([queue('popAll')]).returnedToTerminal).toBeNull();
    expect(buildConversation([queue('enqueue', 'x'), queue('popAll'), prompt('x, edited')]).returnedToTerminal).toBeNull();
    expect(buildConversation([queue('enqueue', 'x'), queue('popAll'), queue('enqueue', 'y')]).returnedToTerminal).toBeNull();
  });

  it('draws a queued message as a message', () => {
    const list = items([queue('enqueue', builderFrame('builder-y', 'architect', 'Queued while you worked'))]);
    expect(list[0]).toMatchObject({ kind: 'queued', message: true });
    expect(showGroupOf(list[0])).toBe('messages');
  });

  it('ignores a dequeue or remove of a line it never held', () => {
    expect(items([queue('dequeue'), queue('remove', 'gone')])).toEqual([]);
  });
});

describe('messages among the items (R5.2, R5.8)', () => {
  it('draws a message Tower typed (origin human, pasted) as a message, not as the person\'s prompt', () => {
    const [item] = items([user([text(pasted(architectFrame('builder-1', 'Start phase 3.', 'main')))], { origin: { kind: 'human' } })]);
    expect(item.kind).toBe('message');
  });

  it('draws a message Tower typed short and unpasted as a message too', () => {
    const [item] = items([prompt(builderFrame('builder-2', 'architect', 'Done.'))]);
    expect(item.kind).toBe('message');
  });

  it('keeps the person\'s own text with a message in one prompt item', () => {
    const [item] = items([prompt(`See this:\n${builderFrame('builder-2', 'architect', 'Done.')}`)]);
    expect(item).toMatchObject({ kind: 'prompt', parts: [{ type: 'text', text: 'See this:' }, { type: 'message' }] });
  });

  it('draws a prompt of any other origin as injected, never as the person\'s', () => {
    const [notification, other] = items([
      user([text(taskNotificationText('Tests passed'))], { origin: { kind: 'task-notification' } }),
      user([text('Something a hook added')], { origin: { kind: 'hook' } }),
    ]);
    expect(notification.kind).toBe('message');
    expect(other).toMatchObject({ kind: 'message', origin: 'hook', parts: [{ type: 'message', message: { source: 'injected', origin: 'hook', text: 'Something a hook added' } }] });
  });

  it('treats a prompt with no origin as the person\'s (records from before origins)', () => {
    expect(items([user([text('typed')])])[0].kind).toBe('prompt');
  });
});

describe('the item count agrees with ConversationItemCounter', () => {
  it('over the every-kind session and each of its prefixes and suffixes', () => {
    const session = everyKindSession();
    for (let cut = 0; cut <= session.length; cut++) {
      expect(items(session.slice(0, cut))).toHaveLength(countConversationItems(session.slice(0, cut)));
      expect(items(session.slice(cut))).toHaveLength(countConversationItems(session.slice(cut)));
    }
  });

  it('over every fixture in this file', () => {
    const runs: ConversationEntry[][] = [
      [assistant('m1', [thinking]), assistant('m1', [thinking], { thinkingDurationMs: 3100 }), assistant('m1', [text('Done.')])],
      [assistant(undefined, [text('a'), text('b'), thinking], { thinkingDurationMs: 1000 })],
      [assistant('m1', [unknown, image, withheld])],
      [system('local_command', { content: '<local-command-stdout>partial</local-command-stdout>' }), system('local_command', { withheld: 'system-reminder' })],
      [user([text('<command-name>/first</command-name>')]), user([text('<command-name>/second</command-name>')]), user([text('<local-command-stdout>x</local-command-stdout>')])],
      [queue('enqueue', 'one'), queue('enqueue', 'two'), queue('remove', 'two'), user([text('two')], { queued: true })],
      [queue('enqueue', 'one'), queue('enqueue', 'two'), queue('popAll'), queue('dequeue')],
      [assistant('m1', [toolUse('t1', 'Bash', { command: 'ls' })]), assistant('m1', [toolUse('t1', 'Bash', { command: 'ls' })])],
      [user([]), user([toolResult('t9', 'x'), text('and')])],
      [system('interrupted'), system('compact_boundary'), system('interrupted')],
    ];
    for (const run of runs) expect(items(run)).toHaveLength(countConversationItems(run));
  });

  it('over random runs of every entry shape', () => {
    // A small seeded generator, so a failure reproduces.
    let seed = 2136;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % n;
    };
    const blocks = (): ConversationBlock[] => {
      const pool: Array<() => ConversationBlock> = [
        () => text(`t${random(5)}`),
        () => thinking,
        () => image,
        () => unknown,
        () => withheld,
        () => toolUse(`t${random(6)}`, ['Bash', 'Read', 'Task', 'AskUserQuestion'][random(4)], { command: 'afx send architect "x"' }),
      ];
      return Array.from({ length: 1 + random(3) }, () => pool[random(pool.length)]());
    };
    const makers: Array<() => ConversationEntry> = [
      () => assistant(random(4) === 0 ? undefined : `m${random(4)}`, blocks(), random(3) === 0 ? { thinkingDurationMs: 100 * random(50) } : {}),
      () => assistant(`m${random(4)}`, [text('API Error')], { isApiErrorMessage: true }),
      () => prompt(`p${random(9)}`),
      () => user([toolResult(`t${random(6)}`, 'r', random(2) === 0)]),
      () => user([toolResult(`t${random(6)}`, 'r'), text('mixed')]),
      () => user([]),
      () => user([text(builderFrame('builder-z', 'architect', 'hi'))], { origin: { kind: 'human' } }),
      () => user([text('[Request interrupted by user]')]),
      () => user([text('<command-name>/x</command-name>')]),
      () => user([text('<local-command-stdout>o</local-command-stdout>')]),
      () => system('local_command', { content: '<command-name>/y</command-name>' }),
      () => system('local_command', { content: 'plain output' }),
      () => system('compact_boundary'),
      () => user([text('summary')], { isCompactSummary: true }),
      () => system('turn_duration', { durationMs: 1 }),
      () => system('interrupted'),
      () => queue('enqueue', `q${random(3)}`),
      () => queue('dequeue'),
      () => queue('remove', `q${random(3)}`),
      () => queue('popAll'),
      () => user([text(`q${random(3)}`)], { queued: true, origin: { kind: random(2) === 0 ? 'human' : 'task-notification' } }),
    ];
    for (let run = 0; run < 300; run++) {
      const entries = Array.from({ length: random(40) }, () => makers[random(makers.length)]());
      const list = items(entries);
      expect(list).toHaveLength(countConversationItems(entries));
      expect(new Set(list.map(item => item.id)).size).toBe(list.length);
    }
  });
});

const NONE_OPENED: ReadonlySet<string> = new Set();
const ALL = { alsoShow: SHOW_ALL, opened: NONE_OPENED, newSession: null };
const DEFAULTS = { alsoShow: SHOW_NONE, opened: NONE_OPENED, newSession: null };

/** A row as a word: an item's kind, or "hidden N" for a hidden run. */
const rowWord = (row: ConversationRow) => (row.kind === 'hidden' ? `hidden ${row.itemIds.length}` : row.kind);

/** A tool call's use and result. */
function call(id: string, name: string, input: unknown): ConversationEntry[] {
  return [assistant(`m-${id}`, [toolUse(id, name, input)]), user([toolResult(id, 'ok')])];
}

describe('rows: time lines and the session divider', () => {
  it('draws a time line between two items more than ten minutes apart, and not at ten exactly', () => {
    const first = prompt('one');
    advance(TIME_LINE_GAP_MS - 1000);
    const second = prompt('two');
    advance(TIME_LINE_GAP_MS);
    const third = prompt('three');
    const { rows } = layoutConversation(items([first, second, third]), ALL);
    expect(rows.map(row => row.kind)).toEqual(['prompt', 'prompt', 'time', 'prompt']);
    expect(rows[2]).toMatchObject({ id: `time:entry:${third.uuid}`, timestamp: third.timestamp, gapMs: TIME_LINE_GAP_MS + 1000 });
  });

  it('starts with a divider when the session replaced another', () => {
    const { rows } = layoutConversation(items([prompt('hi')]), { ...ALL, newSession: 'session-2' });
    expect(rows[0]).toEqual({ kind: 'session', id: 'session:session-2', sessionId: 'session-2' });
  });
});

describe('"Also show" and the hidden runs (Issue #2258)', () => {
  /** Every kind, and a queued line that is only another agent's message. */
  const session = () => [...everyKindSession(), queue('enqueue', builderFrame('builder-q', 'architect', 'Queued for you'))];
  const ALWAYS = ['prompt', 'text', 'question', 'plan', 'slash', 'interrupted', 'api-error', 'terminal-only', 'queued'];
  const GROUP_KINDS: Record<ShowGroup, string[]> = {
    tools: ['tool', 'subagent'],
    thinking: ['thought'],
    messages: ['message', 'sent-message', 'queued message'],
    compaction: ['compacted'],
  };
  const kindOf = (item: ConversationItem) => (item.kind === 'queued' && item.message ? 'queued message' : item.kind);

  it('draws the kinds always shown and those of each box ticked, in every combination, and stands for every other item', () => {
    const list = items(session());
    for (let mask = 0; mask < 16; mask += 1) {
      const alsoShow = Object.fromEntries(SHOW_GROUPS.map((group, bit) => [group, (mask & (1 << bit)) !== 0])) as Record<ShowGroup, boolean>;
      const { rows, hidden } = layoutConversation(list, { alsoShow, opened: NONE_OPENED, newSession: null });
      const drawn = rows.flatMap(row => (row.kind === 'hidden' || row.kind === 'time' || row.kind === 'session' ? [] : [row]));
      const expected = [...ALWAYS, ...SHOW_GROUPS.flatMap(group => (alsoShow[group] ? GROUP_KINDS[group] : []))];
      expect(new Set(drawn.map(kindOf)), JSON.stringify(alsoShow)).toEqual(new Set(expected));
      const hiddenIds = rows.flatMap(row => (row.kind === 'hidden' ? row.itemIds : []));
      expect(hiddenIds).toHaveLength(hidden);
      expect([...drawn.map(item => item.id), ...hiddenIds].sort()).toEqual(list.map(item => item.id).sort());
    }
  });

  it('puts tool calls, thinking, messages between agents and compaction notes under a box, and nothing else', () => {
    const list = items(session());
    expect(Object.fromEntries(list.map(item => [kindOf(item), showGroupOf(item)]))).toEqual({
      prompt: null,
      thought: 'thinking',
      text: null,
      tool: 'tools',
      message: 'messages',
      'sent-message': 'messages',
      subagent: 'tools',
      question: null,
      plan: null,
      // The person's own command at the terminal, and their own queued line: always drawn.
      slash: null,
      compacted: 'compaction',
      interrupted: null,
      'api-error': null,
      'terminal-only': null,
      queued: null,
      'queued message': 'messages',
    });
  });

  it('with the defaults, leaves one line where each hidden run was, with its count', () => {
    const list = items(everyKindSession());
    const { rows } = layoutConversation(list, DEFAULTS);
    expect(rows.map(rowWord)).toEqual([
      'prompt', 'hidden 1', 'text', 'hidden 7', 'question', 'plan', 'slash', 'hidden 1',
      'interrupted', 'interrupted', 'api-error', 'terminal-only', 'terminal-only', 'queued',
    ]);
    const run = rows[3] as HiddenRunRow;
    const steps = list.slice(3, 10);
    expect(run).toEqual({ kind: 'hidden', id: `hidden:${steps[0].id}`, uuid: steps[0].uuid, itemIds: steps.map(item => item.id) });
    expect(hiddenRunText(run.itemIds.length)).toBe('7 steps hidden');
    expect(hiddenRunText(1)).toBe('1 step hidden');
  });

  it('hides messages alone with only Messages between agents unticked, each run counted where it was', () => {
    const list = items([
      prompt(builderFrame('b1', 'architect', 'one')),
      prompt('mine'),
      prompt(builderFrame('b2', 'architect', 'two')),
      prompt(builderFrame('b3', 'architect', 'three')),
      queue('enqueue', builderFrame('b4', 'architect', 'queued')),
    ]);
    const { rows, hidden } = layoutConversation(list, { ...ALL, alsoShow: { ...SHOW_ALL, messages: false } });
    expect(hidden).toBe(4);
    expect(rows.map(rowWord)).toEqual(['hidden 1', 'prompt', 'hidden 3']);
  });

  it('draws a run opened in place, the items its line counted; items joining it later are a run of their own', () => {
    const ask = [prompt('Fix it')];
    const read = call('a', 'Read', { file_path: '/repo/a.ts' });
    const edit = call('b', 'Edit', { file_path: '/repo/a.ts' });
    const reply = [assistant('r1', [text('Done.')])];
    const bash = call('c', 'Bash', { command: 'npm test' });
    const before = items([...ask, ...read, ...edit, ...reply]);
    const run = layoutConversation(before, DEFAULTS).rows.find((row): row is HiddenRunRow => row.kind === 'hidden')!;
    expect(run.itemIds).toEqual(['tool:a', 'tool:b']);
    const opened = new Set(run.itemIds);
    expect(layoutConversation(before, { ...DEFAULTS, opened }).rows.map(rowWord)).toEqual(['prompt', 'tool', 'tool', 'text']);
    // A run after the reply is another run, still hidden.
    const after = items([...ask, ...read, ...edit, ...reply, ...bash]);
    expect(layoutConversation(after, { ...DEFAULTS, opened }).rows.map(rowWord)).toEqual(['prompt', 'tool', 'tool', 'text', 'hidden 1']);
    // Grown at its end (the agent still working) and joined at its start ("Show earlier"): the opened
    // items stay drawn, and what joined is one line of its own, so a page of earlier calls never
    // floods in unasked.
    const grown = items([...read, ...edit, ...bash]);
    expect(layoutConversation(grown, { ...DEFAULTS, opened }).rows.map(rowWord)).toEqual(['tool', 'tool', 'hidden 1']);
    const joined = items([...call('x', 'Grep', { pattern: 'a' }), ...call('y', 'Grep', { pattern: 'b' }), ...read, ...edit]);
    expect(layoutConversation(joined, { ...DEFAULTS, opened }).rows.map(rowWord)).toEqual(['hidden 2', 'tool', 'tool']);
    expect(layoutConversation(grown, DEFAULTS).rows.map(rowWord)).toEqual(['hidden 3']);
  });

  it('measures a time line between the items still drawn', () => {
    const first = prompt('one');
    advance(6 * 60 * 1000);
    const message = prompt(builderFrame('builder-q', 'architect', 'ping'));
    advance(6 * 60 * 1000);
    const last = prompt('two');
    const list = items([first, message, last]);
    expect(layoutConversation(list, ALL).rows.some(row => row.kind === 'time')).toBe(false);
    expect(layoutConversation(list, DEFAULTS).rows.map(row => row.kind)).toEqual(['prompt', 'hidden', 'time', 'prompt']);
  });

  it('counts the agent\'s own afx send, a message received and a queued message as messages, and nothing else', () => {
    const list = items(session());
    expect(list.filter(item => showGroupOf(item) === 'messages').map(kindOf)).toEqual(['message', 'message', 'sent-message', 'queued message']);
  });
});

describe('a tool call\'s primary argument (the reporter\'s rule)', () => {
  it('takes the first of command, file path, path, URL, pattern, query, description, prompt', () => {
    expect(primaryArgument('Bash', { command: 'ls', description: 'list' })).toBe('ls');
    expect(primaryArgument('Read', { file_path: '/a', limit: 3 })).toBe('/a');
    expect(primaryArgument('NotebookEdit', { notebook_path: '/n.ipynb' })).toBe('/n.ipynb');
    expect(primaryArgument('Glob', { pattern: '*.ts', path: '/src' })).toBe('/src');
    expect(primaryArgument('WebFetch', { url: 'https://example.com', prompt: 'p' })).toBe('https://example.com');
    expect(primaryArgument('Grep', { pattern: 'TODO' })).toBe('TODO');
    expect(primaryArgument('WebSearch', { query: 'q' })).toBe('q');
    expect(primaryArgument('Task', { description: 'd', prompt: 'p' })).toBe('d');
    expect(primaryArgument('Mystery', { prompt: 'p' })).toBe('p');
  });

  it('takes AskUserQuestion\'s first question, and nothing from an empty or odd input', () => {
    expect(primaryArgument('AskUserQuestion', { questions: [{ question: 'Which?' }, { question: 'And?' }] })).toBe('Which?');
    expect(primaryArgument('AskUserQuestion', { questions: [] })).toBe('');
    expect(primaryArgument('Bash', null)).toBe('');
    expect(primaryArgument('Bash', { command: '' })).toBe('');
  });
});
