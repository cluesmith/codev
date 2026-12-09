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
    const forward = new ConversationItemCounter();
    entries.forEach(e => forward.add(e));
    const backward = new ConversationItemCounter();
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
    expect(countConversationItems([
      { ...base(), type: 'queue-operation', operation: 'enqueue', content: 'later' },
      { ...base(), type: 'queue-operation', operation: 'dequeue' },
      { ...base(), type: 'queue-operation', operation: 'popAll' },
    ])).toBe(1);
  });

  it('counts each unknown, image and withheld block of an assistant entry', () => {
    expect(countConversationItems([assistant('m1', { type: 'unknown' }, { type: 'image' }, { type: 'withheld', reason: 'system-reminder' })])).toBe(3);
  });
});
