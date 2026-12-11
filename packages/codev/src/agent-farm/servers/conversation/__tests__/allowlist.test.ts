/**
 * Spec 2136, phase 2: what of a session record may leave Tower (R4), and the fit check's verdicts
 * on it (R11.2). Every record line here is invented; `fixtures/marker-record.jsonl` carries a
 * distinct `XDROP-` marker in each thing that must not leave Tower and an `XKEEP-` marker in each
 * conversation item that must (SC1.5).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TOOL_INPUT_CUT_BYTES,
  TOOL_RESULT_CUT_BYTES,
  countConversationItems,
  ConversationItemCounter,
  type ConversationEntry,
} from '@cluesmith/codev-types';
import { allowEntry, cutUtf8, stripReminders, type AllowResult } from '../allowlist.js';

const FIXTURE = join(__dirname, 'fixtures', 'marker-record.jsonl');

type Raw = Record<string, unknown>;

function allow(raw: Raw, place = 'queue-0'): AllowResult {
  return allowEntry(raw, place);
}

function passed(raw: Raw, place = 'queue-0'): ConversationEntry {
  const result = allow(raw, place);
  if (!('entry' in result)) throw new Error(`expected an entry, got ${JSON.stringify(result)}`);
  return result.entry;
}

const base = (rest: Raw): Raw => ({ uuid: 'u-1', timestamp: '2026-12-09T00:00:00.000Z', ...rest });
const prompt = (content: unknown, rest: Raw = {}): Raw => base({ type: 'user', message: { role: 'user', content }, ...rest });
const reply = (content: unknown, rest: Raw = {}): Raw => base({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', content }, ...rest });
const toolResult = (content: unknown): Raw => prompt([{ type: 'tool_result', tool_use_id: 'toolu_1', content }]);

describe('the marker fixture (SC1.5)', () => {
  const text = readFileSync(FIXTURE, 'utf8');
  const lines = text.split('\n').filter(line => line !== '');
  const results = lines.map((line, index) => allowEntry(JSON.parse(line) as Raw, `queue-${index}`));
  const entries = results.flatMap(result => ('entry' in result ? [result.entry] : []));
  const sent = JSON.stringify(entries);

  it('sends no marker of anything that must stay in Tower', () => {
    expect(text).toContain('XDROP-');
    expect(sent.match(/XDROP-[A-Za-z0-9_-]*/g)).toBeNull();
  });

  it('sends every conversation item', () => {
    const kept = new Set(text.match(/XKEEP-[A-Za-z0-9_-]+/g));
    expect(kept.size).toBeGreaterThan(20);
    for (const marker of kept) expect(sent, marker).toContain(marker);
  });

  it('fits every line: no misfit in the fixture', () => {
    expect(results.filter(result => 'misfit' in result)).toEqual([]);
  });

  it('withholds each malformed reminder case whole, in prompts, tool results and slash output', () => {
    const withheldBlocks = entries.flatMap(entry => (entry.type === 'user' ? entry.message.content : []))
      .filter(block => block.type === 'withheld');
    const withheldParts = entries.flatMap(entry => (entry.type === 'user' ? entry.message.content : []))
      .flatMap(block => (block.type === 'tool_result' ? block.content : []))
      .filter(part => part.type === 'withheld');
    const withheldSystem = entries.filter(entry => entry.type === 'system' && entry.withheld === 'system-reminder');
    expect(withheldBlocks).toHaveLength(3);
    expect(withheldParts).toHaveLength(3);
    expect(withheldSystem).toHaveLength(1);
    for (const block of [...withheldBlocks, ...withheldParts]) expect(block).toEqual({ type: 'withheld', reason: 'system-reminder' });
  });

  it('marks each cut with the bytes not sent', () => {
    const raw = lines.map(line => JSON.parse(line) as Raw);
    const longInput = ((raw.find(entry => entry.uuid === 'uuid-tool-use-long') as Raw).message as { content: Array<{ input: { content: string } }> }).content[0].input.content;
    const longResult = ((raw.find(entry => entry.uuid === 'uuid-result-long') as Raw).message as { content: Array<{ content: string }> }).content[0].content;

    const call = entries.find(entry => entry.uuid === 'uuid-tool-use-long');
    if (call?.type !== 'assistant' || call.message.content[0].type !== 'tool_use') throw new Error('no long call');
    const block = call.message.content[0];
    const sentInput = (block.input as { content: string }).content;
    expect(block.cuts).toEqual([{ path: ['content'], cut: Buffer.byteLength(longInput) - Buffer.byteLength(sentInput) }]);
    expect(Buffer.byteLength(sentInput)).toBeLessThanOrEqual(TOOL_INPUT_CUT_BYTES);
    expect(Buffer.byteLength(sentInput)).toBeGreaterThan(TOOL_INPUT_CUT_BYTES - 4);
    expect((block.input as { file_path: string }).file_path).toBe('XKEEP-path');

    const result = entries.find(entry => entry.uuid === 'uuid-result-long');
    if (result?.type !== 'user' || result.message.content[0].type !== 'tool_result') throw new Error('no long result');
    const part = result.message.content[0].content[0];
    if (part.type !== 'text') throw new Error('no text part');
    expect(part.cut).toBe(Buffer.byteLength(longResult) - Buffer.byteLength(part.text));
    expect(Buffer.byteLength(part.text)).toBeLessThanOrEqual(TOOL_RESULT_CUT_BYTES);
    expect(Buffer.byteLength(part.text)).toBeGreaterThan(TOOL_RESULT_CUT_BYTES - 4);
  });
});

describe('entries (R4.1)', () => {
  it('passes user, assistant, system and queue-operation entries', () => {
    expect(passed(prompt('Hello.')).type).toBe('user');
    expect(passed(reply([{ type: 'text', text: 'Hi.' }])).type).toBe('assistant');
    expect(passed(base({ type: 'system', subtype: 'turn_duration', durationMs: 5 })).type).toBe('system');
    expect(passed({ type: 'queue-operation', operation: 'enqueue', timestamp: 't', content: 'Later.' }).type).toBe('queue-operation');
  });

  it.each([
    'api-request', 'api-request-blob', 'api-request-route', 'api-request-shape', 'cost-state',
    'data-flow-records', 'session-owner', 'atis-latch', 'mode', 'permission-mode', 'ai-title',
    'last-prompt', 'tools-used', 'file-history-snapshot',
  ])('drops %s as not conversation', type => {
    expect(allow(base({ type, content: 'x' }))).toEqual({ drop: 'not-conversation' });
  });

  it('drops a type it has never seen, counted apart', () => {
    expect(allow(base({ type: 'zz-future-type', message: { role: 'user', content: 'x' } }))).toEqual({ drop: 'unknown-type' });
    expect(allow(base({ message: { role: 'user', content: 'x' } }))).toEqual({ drop: 'unknown-type' });
  });

  it('drops a user entry marked isMeta', () => {
    expect(allow(prompt('Caveat: the messages below were generated by the user.', { isMeta: true }))).toEqual({ drop: 'meta' });
  });

  it('passes the three system subtypes and drops every other', () => {
    for (const subtype of ['turn_duration', 'compact_boundary']) {
      expect(passed(base({ type: 'system', subtype })).type).toBe('system');
    }
    expect(passed(base({ type: 'system', subtype: 'local_command', content: '<command-name>/clear</command-name>' })).type).toBe('system');
    for (const subtype of ['stop_hook_summary', 'informational', 'away_summary', 'scheduled_task_fire', 'zz-future']) {
      expect(allow(base({ type: 'system', subtype, content: 'x' }))).toEqual({ drop: 'subtype' });
    }
    expect(allow(base({ type: 'system' }))).toEqual({ drop: 'subtype' });
  });

  it('passes the four queue operations; an unknown one is a misfit', () => {
    for (const operation of ['enqueue', 'dequeue', 'remove', 'popAll']) {
      expect(passed({ type: 'queue-operation', operation, timestamp: 't' }).type).toBe('queue-operation');
    }
    expect(allow({ type: 'queue-operation', operation: 'shuffle', timestamp: 't' })).toEqual({ misfit: 'unknown queue operation' });
    expect(allow({ type: 'queue-operation', timestamp: 't' })).toEqual({ misfit: 'unknown queue operation' });
  });
});

describe('fields (R4.2)', () => {
  it('builds a user entry from the named fields only', () => {
    expect(passed(prompt('Hello.', {
      isSidechain: false, isCompactSummary: false, permissionMode: 'plan', origin: { kind: 'human', producer: 'p' },
      cwd: '/w', gitBranch: 'b', version: '2.1.340', userType: 'external', sessionId: 's', requestId: 'r',
      toolUseResult: { stdout: 'x' }, parentUuid: 'p', promptId: 'q',
    }))).toEqual({
      uuid: 'u-1', timestamp: '2026-12-09T00:00:00.000Z', isSidechain: false, type: 'user',
      isCompactSummary: false, permissionMode: 'plan', origin: { kind: 'human' },
      message: { role: 'user', content: [{ type: 'text', text: 'Hello.' }] },
    });
  });

  it('builds an assistant entry from the named fields only', () => {
    expect(passed(base({
      type: 'assistant', isApiErrorMessage: true, thinkingDurationMs: 1200, requestId: 'r',
      message: { id: 'msg_9', role: 'assistant', model: 'm', usage: { input_tokens: 1 }, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] },
    }))).toEqual({
      uuid: 'u-1', timestamp: '2026-12-09T00:00:00.000Z', type: 'assistant', isApiErrorMessage: true,
      thinkingDurationMs: 1200, message: { id: 'msg_9', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
    });
  });

  it('builds a queue entry from its operation and string content, with the uuid given', () => {
    expect(passed({
      type: 'queue-operation', operation: 'remove', timestamp: 't', content: 'Take this.', sessionId: 's',
      reason: 'absorbed_mid_turn', commandUuid: 'c', deliveryId: 'd',
    }, 'queue-512')).toEqual({ uuid: 'queue-512', timestamp: 't', type: 'queue-operation', operation: 'remove', content: 'Take this.' });
    expect(passed({ type: 'queue-operation', operation: 'enqueue', timestamp: 't', content: ['not', 'text'] }))
      .toEqual({ uuid: 'queue-0', timestamp: 't', type: 'queue-operation', operation: 'enqueue' });
  });

  it('passes content on local_command only, and drops it from every other subtype', () => {
    expect(passed(base({ type: 'system', subtype: 'local_command', level: 'info', isMeta: false, commandRun: {}, content: '<local-command-stdout>ok</local-command-stdout>' })))
      .toEqual({ uuid: 'u-1', timestamp: '2026-12-09T00:00:00.000Z', type: 'system', subtype: 'local_command', content: '<local-command-stdout>ok</local-command-stdout>' });
    for (const subtype of ['compact_boundary', 'turn_duration']) {
      const entry = passed(base({ type: 'system', subtype, content: 'Conversation compacted', compactMetadata: {} }));
      expect(entry).not.toHaveProperty('content');
      expect(entry).not.toHaveProperty('compactMetadata');
    }
  });

  it('strips and cuts a slash command output like a tool result text', () => {
    const entry = passed(base({ type: 'system', subtype: 'local_command', content: `<local-command-stdout>${'a'.repeat(TOOL_RESULT_CUT_BYTES)}<system-reminder>r</system-reminder></local-command-stdout>` }));
    if (entry.type !== 'system') throw new Error('not system');
    expect(entry.content).toBe(`<local-command-stdout>${'a'.repeat(TOOL_RESULT_CUT_BYTES - '<local-command-stdout>'.length)}`);
    expect(entry.cut).toBe('<local-command-stdout>'.length + '</local-command-stdout>'.length);
    expect(allow(base({ type: 'system', subtype: 'local_command', content: 42 }))).toEqual({ misfit: 'slash command content is not text' });
    expect(allow(base({ type: 'system', subtype: 'local_command' }))).toEqual({ misfit: 'slash command content is not text' });
  });

  it('withholds a slash command output whose reminders do not balance', () => {
    const entry = passed(base({ type: 'system', subtype: 'local_command', content: 'a </system-reminder> b' }));
    expect(entry).toEqual({ uuid: 'u-1', timestamp: '2026-12-09T00:00:00.000Z', type: 'system', subtype: 'local_command', withheld: 'system-reminder' });
  });

  it('a conversation entry without a uuid or timestamp is a misfit', () => {
    expect(allow({ type: 'user', timestamp: 't', message: { role: 'user', content: 'x' } })).toEqual({ misfit: 'entry without a uuid' });
    expect(allow({ type: 'assistant', uuid: 'u', message: { role: 'assistant', content: [] } })).toEqual({ misfit: 'entry without a timestamp' });
    expect(allow({ type: 'queue-operation', operation: 'dequeue' })).toEqual({ misfit: 'entry without a timestamp' });
  });
});

describe('queued lines taken into the running turn (R4.1, amended while building)', () => {
  const attachment = (inner: Raw, rest: Raw = {}): Raw => base({ type: 'attachment', attachment: inner, cwd: '/w', rendered: 'r', ...rest });

  it('passes queued_command as the only attachment type', () => {
    for (const type of ['hook_additional_context', 'skill_listing', 'todo_reminder', 'deferred_tools_delta', 'zz-future-attachment']) {
      expect(allow(attachment({ type, prompt: 'x', content: 'x' }))).toEqual({ drop: 'attachment' });
    }
    expect(allow(base({ type: 'attachment' }))).toEqual({ drop: 'attachment' });
    expect(passed(attachment({ type: 'queued_command', prompt: 'x' })).type).toBe('user');
  });

  it('passes a person\'s queued line as a user entry marked queued, with its origin', () => {
    expect(passed(attachment({
      type: 'queued_command', prompt: 'Also check the tests.', commandMode: 'prompt',
      origin: { kind: 'human', producer: 'p' }, delivery_id: 'd', source_uuid: 's', humanTurn: true, timestamp: 'a',
    }, { isSidechain: false }))).toEqual({
      uuid: 'u-1', timestamp: '2026-12-09T00:00:00.000Z', isSidechain: false, type: 'user', origin: { kind: 'human' }, queued: true,
      message: { role: 'user', content: [{ type: 'text', text: 'Also check the tests.' }] },
    });
  });

  it('passes a task notification taken in, and one with no origin, by the same rule', () => {
    const notification = '<task-notification><summary>Done</summary></task-notification>';
    expect(passed(attachment({ type: 'queued_command', prompt: notification, origin: { kind: 'task-notification' } })))
      .toMatchObject({ type: 'user', queued: true, origin: { kind: 'task-notification' }, message: { content: [{ type: 'text', text: notification }] } });
    const bare = passed(attachment({ type: 'queued_command', prompt: notification, commandMode: 'task-notification' }));
    expect(bare).toMatchObject({ type: 'user', queued: true });
    expect(bare).not.toHaveProperty('origin');
  });

  it('passes a queued line of text and image blocks through the user block rules', () => {
    expect(passed(attachment({
      type: 'queued_command', origin: { kind: 'human' },
      prompt: [{ type: 'text', text: 'See this <system-reminder>r</system-reminder>' }, { type: 'image', source: { data: 'AAAA' } }],
    }))).toMatchObject({ queued: true, message: { content: [{ type: 'text', text: 'See this ' }, { type: 'image' }] } });
  });

  it('a queued line that is neither text nor blocks is a misfit', () => {
    expect(allow(attachment({ type: 'queued_command', prompt: 7 }))).toEqual({ misfit: 'queued line is neither text nor a list of blocks' });
  });

  it('is counted once, in either direction, with its enqueue and remove', () => {
    const run: ConversationEntry[] = [
      passed({ type: 'queue-operation', operation: 'enqueue', timestamp: 't', content: 'Also this.' }, 'queue-1'),
      passed(reply([{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }])),
      passed({ type: 'queue-operation', operation: 'remove', timestamp: 't', content: 'Also this.' }, 'queue-2'),
      passed(attachment({ type: 'queued_command', prompt: 'Also this.', origin: { kind: 'human' } }, { uuid: 'u-2' })),
    ];
    expect(countConversationItems(run)).toBe(2);
    const backward = new ConversationItemCounter('backward');
    for (const entry of [...run].reverse()) backward.add(entry);
    expect(backward.count).toBe(2);
  });
});

describe('content blocks (R4.3)', () => {
  it('turns string content into one text block', () => {
    expect(passed(prompt('Hi.'))).toMatchObject({ message: { content: [{ type: 'text', text: 'Hi.' }] } });
  });

  it('keeps only each block\'s named fields', () => {
    const entry = passed(reply([
      { type: 'text', text: 'a', citations: [] },
      { type: 'thinking', thinking: 'secret', signature: 's' },
      { type: 'redacted_thinking', data: 'd' },
      { type: 'image', source: { type: 'base64', data: 'AAAA' } },
      { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/x' }, caller: {} },
    ]));
    expect(entry).toMatchObject({ message: { content: [
      { type: 'text', text: 'a' },
      { type: 'thinking' },
      { type: 'redacted_thinking' },
      { type: 'image' },
      { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/x' } },
    ] } });
    expect(JSON.stringify(entry)).not.toMatch(/citations|secret|signature|AAAA|caller|"d"/);
  });

  it('turns a block of an unknown type into unknown, keeping the rest of the entry', () => {
    expect(passed(reply([{ type: 'server_tool_use', id: 'x', input: {} }, { type: 'text', text: 'after' }])))
      .toMatchObject({ message: { content: [{ type: 'unknown' }, { type: 'text', text: 'after' }] } });
  });

  it('passes a tool result\'s text and image parts, and makes any other part unknown', () => {
    expect(passed(prompt([{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, extra: 'x', content: [
      { type: 'text', text: 'out' }, { type: 'image', source: { data: 'AAAA' } }, { type: 'tool_reference', tool_name: 'x' },
    ] }]))).toMatchObject({ message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: [
      { type: 'text', text: 'out' }, { type: 'image' }, { type: 'unknown' },
    ] }] } });
    expect(passed(prompt([{ type: 'tool_result', tool_use_id: 'toolu_1', content: [] }])))
      .toMatchObject({ message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [] }] } });
    expect(passed(prompt([{ type: 'tool_result', tool_use_id: 'toolu_1', content: '' }])))
      .toMatchObject({ message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: '' }] }] } });
  });

  it.each([
    ['content that is neither text nor a list of blocks', prompt(42), 'message content is neither text nor a list of blocks'],
    ['a user entry without a message', base({ type: 'user' }), 'user entry without a message'],
    ['an assistant entry without a message', base({ type: 'assistant' }), 'assistant entry without a message'],
    ['a block that is not an object', reply(['text']), 'content block is not an object'],
    ['a text block without text', reply([{ type: 'text' }]), 'text block without text'],
    ['a tool call without its id', reply([{ type: 'tool_use', name: 'Bash', input: {} }]), 'tool call without its id, name or input'],
    ['a tool call without its input', reply([{ type: 'tool_use', id: 't', name: 'Bash' }]), 'tool call without its id, name or input'],
    ['a tool result without its call id', prompt([{ type: 'tool_result', content: 'x' }]), 'tool result without its call id'],
    ['a tool result whose content is a number', toolResult(3), 'tool result content is neither text nor a list of parts'],
    ['a tool result without its content', prompt([{ type: 'tool_result', tool_use_id: 'toolu_1' }]), 'tool result content is neither text nor a list of parts'],
    ['a tool result text part without text', toolResult([{ type: 'text' }]), 'tool result text part without text'],
    ['a tool result part that is not an object', toolResult(['out']), 'tool result part is not an object'],
  ])('a misshapen conversation entry is a misfit: %s', (_name, raw, reason) => {
    expect(allow(raw)).toEqual({ misfit: reason });
  });

  it('cuts each string of a tool call\'s input at 64 KiB, marking where', () => {
    const long = 'x'.repeat(TOOL_INPUT_CUT_BYTES + 10);
    const entry = passed(reply([{ type: 'tool_use', id: 't', name: 'MultiEdit', input: { edits: [{ old_string: 'a', new_string: long }], path: 'p' } }]));
    if (entry.type !== 'assistant' || entry.message.content[0].type !== 'tool_use') throw new Error('no call');
    const block = entry.message.content[0];
    expect(block.cuts).toEqual([{ path: ['edits', 0, 'new_string'], cut: 10 }]);
    expect((block.input as { edits: Array<{ new_string: string }> }).edits[0].new_string).toHaveLength(TOOL_INPUT_CUT_BYTES);
    const short = passed(reply([{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }]));
    expect(short).toMatchObject({ message: { content: [{ type: 'tool_use' }] } });
    expect(JSON.stringify(short)).not.toContain('cuts');
  });

  it('keeps every key of a tool call\'s input as its own field, __proto__ included', () => {
    const raw = JSON.parse('{"type":"assistant","uuid":"u","timestamp":"t","message":{"role":"assistant","content":[{"type":"tool_use","id":"t","name":"Write","input":{"__proto__":{"x":1},"path":"p"}}]}}') as Raw;
    const entry = passed(raw);
    expect(JSON.stringify(entry)).toContain('"input":{"__proto__":{"x":1},"path":"p"}');
  });

  it('does not cut text the person or the agent wrote', () => {
    const long = 'y'.repeat(TOOL_INPUT_CUT_BYTES * 2);
    expect(passed(prompt(long))).toMatchObject({ message: { content: [{ type: 'text', text: long }] } });
    expect(passed(reply([{ type: 'text', text: long }]))).toMatchObject({ message: { content: [{ type: 'text', text: long }] } });
  });
});

describe('reminders (R4.4)', () => {
  it('removes well-formed spans from a prompt and from a tool result', () => {
    expect(passed(prompt('a<system-reminder>one</system-reminder>b<system-reminder>two</system-reminder>c')))
      .toMatchObject({ message: { content: [{ type: 'text', text: 'abc' }] } });
    expect(passed(toolResult('out<system-reminder>r</system-reminder>')))
      .toMatchObject({ message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: 'out' }] }] } });
  });

  it.each([
    ['nested', 'a <system-reminder>x <system-reminder>y</system-reminder> z</system-reminder> b'],
    ['unterminated', 'a <system-reminder>x'],
    ['stray closing tag', 'a </system-reminder> b'],
    ['stray closing tag after a well-formed span', '<system-reminder>x</system-reminder> a </system-reminder>'],
  ])('withholds the whole text when the tags do not balance: %s', (_name, text) => {
    expect(passed(prompt(text))).toMatchObject({ message: { content: [{ type: 'withheld', reason: 'system-reminder' }] } });
    expect(passed(prompt([{ type: 'text', text: 'kept' }, { type: 'text', text }])))
      .toMatchObject({ message: { content: [{ type: 'text', text: 'kept' }, { type: 'withheld', reason: 'system-reminder' }] } });
    expect(passed(toolResult([{ type: 'text', text }])))
      .toMatchObject({ message: { content: [{ type: 'tool_result', content: [{ type: 'withheld', reason: 'system-reminder' }] }] } });
  });

  it('drops a text that was only reminders, and an entry left with nothing', () => {
    expect(passed(prompt([{ type: 'text', text: 'a' }, { type: 'text', text: '\n<system-reminder>r</system-reminder>\n' }])))
      .toMatchObject({ message: { content: [{ type: 'text', text: 'a' }] } });
    expect(allow(prompt('<system-reminder>r</system-reminder>'))).toEqual({ drop: 'reminder-only' });
    expect(passed(toolResult('<system-reminder>r</system-reminder>')))
      .toMatchObject({ message: { content: [{ type: 'tool_result', content: [] }] } });
  });

  it('keeps empty content as it is', () => {
    expect(passed(prompt([]))).toMatchObject({ message: { content: [] } });
    expect(passed(prompt(''))).toMatchObject({ message: { content: [{ type: 'text', text: '' }] } });
  });

  it('leaves the agent\'s own text alone', () => {
    const text = 'The tag is written </system-reminder> like this.';
    expect(passed(reply([{ type: 'text', text }]))).toMatchObject({ message: { content: [{ type: 'text', text }] } });
  });

  it('stripReminders matches exact tags only', () => {
    expect(stripReminders('no tags')).toBe('no tags');
    expect(stripReminders('<system-reminder x>a</system-reminder')).toBe('<system-reminder x>a</system-reminder');
    expect(stripReminders('<system-reminder></system-reminder><system-reminder>b</system-reminder>')).toBe('');
    expect(stripReminders('<system-reminder>a</system-reminder></system-reminder>')).toBeNull();
  });
});

describe('cutUtf8', () => {
  it('leaves text at or under the limit whole', () => {
    expect(cutUtf8('abcd', 4)).toEqual({ text: 'abcd' });
    expect(cutUtf8('ab', 4)).toEqual({ text: 'ab' });
    expect(cutUtf8('éé', 4)).toEqual({ text: 'éé' });
  });

  it('cuts over the limit, counting the bytes not sent', () => {
    expect(cutUtf8('abcdef', 4)).toEqual({ text: 'abcd', cut: 2 });
  });

  it.each([
    ['two-byte', 'aé', 2, 'a', 2],
    ['three-byte', 'a€€', 3, 'a', 6],
    ['three-byte at the edge', 'a€€', 4, 'a€', 3],
    ['four-byte', 'a😀', 4, 'a', 4],
    ['four-byte whole', 'a😀b', 5, 'a😀', 1],
  ])('cuts on a character boundary: %s', (_name, text, limit, kept, cut) => {
    expect(cutUtf8(text, limit)).toEqual({ text: kept, cut });
  });
});
