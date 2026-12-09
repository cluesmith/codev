/**
 * Spec 2136, phase 1: the one item count Tower bounds windows by and the page's model agrees with
 * (`ConversationItemCounter`, in the shared types package). Fixture entries are invented.
 */

import { describe, it, expect } from 'vitest';
import {
  ConversationItemCounter,
  countConversationItems,
  type ConversationAssistantEntry,
  type ConversationBlock,
  type ConversationEntry,
} from '@cluesmith/codev-types';

let next = 0;
const base = () => ({ uuid: `u-${++next}`, timestamp: '2026-12-09T00:00:00.000Z' });

function assistant(messageId: string | undefined, ...content: ConversationBlock[]): ConversationAssistantEntry {
  return { ...base(), type: 'assistant', message: { ...(messageId === undefined ? {} : { id: messageId }), role: 'assistant', content } };
}
const text = (t: string): ConversationBlock => ({ type: 'text', text: t });
const thinking: ConversationBlock = { type: 'thinking' };
const toolUse = (id: string): ConversationBlock => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } });
const result = (id: string): ConversationBlock => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'ok' }] });
const user = (...content: ConversationBlock[]): ConversationEntry => ({ ...base(), type: 'user', message: { role: 'user', content } });

describe('ConversationItemCounter', () => {
  it('counts a prompt, a reply and a tool call with its result', () => {
    expect(countConversationItems([
      user(text('Please list the files.')),
      assistant('m1', thinking),
      assistant('m1', text('Listing them now.')),
      assistant('m1', toolUse('t1')),
      user(result('t1')),
    ])).toBe(4);
  });

  it('joins the text blocks, and the thinking blocks, of one message across entries', () => {
    const entries = [
      assistant('m1', thinking),
      assistant('m1', thinking),
      assistant('m1', text('First part.')),
      assistant('m1', text('Second part.')),
      assistant('m1', toolUse('t1')),
      assistant('m1', toolUse('t2')),
    ];
    expect(countConversationItems(entries)).toBe(4);
  });

  it('joins blocks of one kind inside a single entry too', () => {
    expect(countConversationItems([assistant('m1', text('a'), text('b'), thinking, thinking)])).toBe(2);
  });

  it('keeps messages apart, and joins nothing without a message id', () => {
    expect(countConversationItems([assistant('m1', text('a')), assistant('m2', text('b'))])).toBe(2);
    expect(countConversationItems([assistant(undefined, text('a')), assistant(undefined, text('b'))])).toBe(2);
  });

  it('gives the same count in any order of adding (Tower reads backward, the page forward)', () => {
    const entries = [
      user(text('Go.')),
      assistant('m1', thinking),
      assistant('m1', text('Part one.')),
      assistant('m1', toolUse('t1')),
      user(result('t1')),
      assistant('m2', text('Done.')),
      assistant('m2', text('Really done.')),
    ];
    const forward = new ConversationItemCounter('forward');
    entries.forEach(e => forward.add(e));
    const backward = new ConversationItemCounter('backward');
    [...entries].reverse().forEach(e => backward.add(e));
    expect(backward.count).toBe(forward.count);
    expect(forward.count).toBe(5);
  });

  it('peeks without adding', () => {
    const counter = new ConversationItemCounter();
    const first = assistant('m1', text('a'));
    expect(counter.peek(first)).toBe(1);
    expect(counter.count).toBe(0);
    counter.add(first);
    expect(counter.peek(assistant('m1', text('b')))).toBe(0);
    expect(counter.peek(assistant('m1', toolUse('t1')))).toBe(1);
  });

  it('counts the user entries, system entries and queued lines by their rules', () => {
    expect(countConversationItems([user(result('t1'), result('t2'))])).toBe(0);
    expect(countConversationItems([user(text('x'), result('t1'))])).toBe(1);
    expect(countConversationItems([user()])).toBe(0);
    expect(countConversationItems([
      { ...base(), type: 'system', subtype: 'local_command' },
      { ...base(), type: 'system', subtype: 'compact_boundary' },
      { ...base(), type: 'system', subtype: 'turn_duration', durationMs: 1200 },
    ])).toBe(2);
  });

  it('counts each unknown, image and withheld block of an assistant entry', () => {
    expect(countConversationItems([assistant('m1', { type: 'unknown' }, { type: 'image' }, { type: 'withheld', reason: 'system-reminder' })])).toBe(3);
  });
});

const queue = (operation: 'enqueue' | 'dequeue' | 'remove' | 'popAll', content?: string): ConversationEntry =>
  ({ ...base(), type: 'queue-operation', operation, ...(content === undefined ? {} : { content }) });

function both(entries: ConversationEntry[]): { forward: number; backward: number } {
  const forward = new ConversationItemCounter('forward');
  entries.forEach(e => forward.add(e));
  const backward = new ConversationItemCounter('backward');
  [...entries].reverse().forEach(e => backward.add(e));
  return { forward: forward.count, backward: backward.count };
}

describe('ConversationItemCounter: queued lines', () => {
  it.each<[string, ConversationEntry[], number]>([
    ['a line still queued', [queue('enqueue', 'a')], 1],
    ['a line taken by dequeue', [queue('enqueue', 'a'), queue('dequeue')], 0],
    ['the oldest of two taken by dequeue', [queue('enqueue', 'a'), queue('enqueue', 'b'), queue('dequeue')], 1],
    ['a line taken by remove, by its content', [queue('enqueue', 'a'), queue('enqueue', 'b'), queue('remove', 'b')], 1],
    ['every line taken by popAll', [queue('enqueue', 'a'), queue('enqueue', 'b'), queue('popAll')], 0],
    ['a line queued after popAll', [queue('enqueue', 'a'), queue('popAll'), queue('enqueue', 'b')], 1],
    ['a taking whose line is before the run', [queue('dequeue'), queue('remove', 'z'), queue('enqueue', 'a')], 1],
  ])('%s', (_label, entries, expected) => {
    expect(both(entries)).toEqual({ forward: expected, backward: expected });
  });

  it('a line taken into the turn is drawn once, as the prompt it became, not also as a queued line', () => {
    const prompt: ConversationEntry = { ...base(), type: 'user', message: { role: 'user', content: [text('Also check the tests.')] } };
    const entries = [queue('enqueue', 'Also check the tests.'), assistant('m1', toolUse('t1')), queue('remove', 'Also check the tests.'), prompt];
    expect(both(entries)).toEqual({ forward: 2, backward: 2 });
  });

  it('read forward, a taking is a negative step; read backward, never', () => {
    const forward = new ConversationItemCounter('forward');
    forward.add(queue('enqueue', 'a'));
    expect(forward.peek(queue('dequeue'))).toBe(-1);
    expect(forward.count).toBe(1);
    expect(forward.add(queue('popAll'))).toBe(-1);
    const backward = new ConversationItemCounter('backward');
    expect(backward.add(queue('popAll'))).toBe(0);
    expect(backward.add(queue('enqueue', 'a'))).toBe(0);
  });

  it('agrees forward and backward over every contiguous run of well-formed queue histories', () => {
    // A small deterministic generator, so a failure names its seed.
    let seed = 2136;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let round = 0; round < 200; round++) {
      const history: ConversationEntry[] = [];
      const queued: string[] = [];
      for (let i = 0; i < 24; i++) {
        const choice = random(10);
        if (choice < 4 || queued.length === 0) {
          const content = `line-${random(4)}`;
          queued.push(content);
          history.push(queue('enqueue', content));
        } else if (choice < 6) {
          queued.shift();
          history.push(queue('dequeue'));
        } else if (choice < 8) {
          const [content] = queued.splice(random(queued.length), 1);
          history.push(queue('remove', content));
        } else if (choice < 9) {
          queued.length = 0;
          history.push(queue('popAll'));
        } else {
          history.push(assistant(`m${random(3)}`, text('reply')));
        }
      }
      for (let start = 0; start < history.length; start++) {
        for (let end = start + 1; end <= history.length; end++) {
          const run = history.slice(start, end);
          const { forward, backward } = both(run);
          expect({ round, start, end, backward }).toEqual({ round, start, end, backward: forward });
        }
      }
    }
  });
});
