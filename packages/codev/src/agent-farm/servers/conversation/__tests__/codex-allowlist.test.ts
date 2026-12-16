/**
 * Spec 2410, R6 and R9.2 (SC-REC-2, SC-REC-3's server half): what of a Codex record leaves Tower.
 *
 * The fixtures (`fixtures/codex/`, see its README) hold the same conversation in both history modes, every
 * kind that passes and many that do not, and fields that must never pass, each marked `SECRET`. The entries
 * are compared whole, every key of every entry is walked, and the counts of what was skipped are checked.
 */

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationAssistantEntry, ConversationEntry, ConversationUserEntry } from '@cluesmith/codev-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowCodexLine, LINE_NOT_SHAPED } from '../harnesses/codex/allowlist.js';
import { createCodexHarness } from '../harnesses/codex/definition.js';
import { HEAD_NOT_SESSION_META, HEAD_OTHER_SESSION, HEAD_UNKNOWN_MODE, readCodexHead } from '../harnesses/codex/head.js';
import type { HarnessLineResult } from '../harnesses/types.js';
import { RecordReaderRegistry, type RecordReaderLimits, type RecordWindow } from '../record-reader.js';

const PAG = '019b2410-0000-7000-8000-00000000c0de';
const LEG = '019b2410-0000-7000-8000-0000000001e9';
const FIXTURES = join(__dirname, 'fixtures', 'codex');

interface Line {
  raw: Record<string, unknown>;
  offset: number;
}

/** A fixture's lines, parsed, each with its byte offset. */
function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    if (line !== '') lines.push({ raw: JSON.parse(line) as Record<string, unknown>, offset });
    offset += Buffer.byteLength(line, 'utf8') + 1;
  }
  return lines;
}

const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

/** Each line's result, read as the reader reads it: the head first, then every line in its light. */
function read(name: string, sessionId: string): { results: HarnessLineResult[]; lines: Line[]; head: ReturnType<typeof readCodexHead> } {
  const lines = linesOf(fixture(name));
  const head = readCodexHead(lines[0].raw, sessionId);
  const value = 'head' in head ? head.head : undefined;
  return { results: lines.map(line => allowCodexLine(line.raw, line.offset, value)), lines, head };
}

function entriesOf(results: readonly HarnessLineResult[]): ConversationEntry[] {
  return results.flatMap(each => ('entry' in each ? [each.entry] : 'entries' in each ? [...each.entries] : []));
}

function drops(results: readonly HarnessLineResult[]): Record<string, number> {
  const counted: Record<string, number> = {};
  for (const each of results) if ('drop' in each) counted[each.drop] = (counted[each.drop] ?? 0) + 1;
  return counted;
}

const at = (n: number) => `2026-12-16T10:00:${String(n).padStart(2, '0')}.000Z`;
const user = (uuid: string, n: number, content: unknown[]) => ({ uuid, timestamp: at(n), type: 'user', message: { role: 'user', content } });
const assistant = (uuid: string, n: number, content: unknown[]) => ({ uuid, timestamp: at(n), type: 'assistant', message: { role: 'assistant', content } });
const toolUse = (uuid: string, n: number, id: string, name: string, input: unknown) => assistant(uuid, n, [{ type: 'tool_use', id, name, input }]);
const toolResult = (uuid: string, n: number, id: string, content: unknown[], isError = false) =>
  user(uuid, n, [{ type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content }]);
const text = (words: string) => ({ type: 'text', text: words });
const system = (uuid: string, n: number, subtype: string) => ({ uuid, timestamp: at(n), type: 'system', subtype });

/** Every key of `value`, recursively, except inside a tool's own `arguments` (passed whole, R6.4). */
function keysOf(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, into);
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      into.add(key);
      if (key !== 'arguments') keysOf(item, into);
    }
  }
  return into;
}

/** Every key R6 lets an entry carry. */
const ALLOWED_KEYS = new Set([
  'uuid', 'timestamp', 'type', 'subtype', 'message', 'role', 'content', 'text', 'id', 'name', 'input', 'cuts', 'path', 'cut',
  'tool_use_id', 'is_error', 'command', 'status', 'exit_code', 'changes', 'kind', 'diff', 'patch', 'explanation', 'steps',
  'step', 'server', 'tool', 'arguments', 'query',
]);

describe('a paginated record (R6.2, R6.3, R6.5, R6.8)', () => {
  const { results, lines, head } = read('paginated.jsonl', PAG);
  const id = (index: number) => `codex:${lines[index].offset}`;

  it('reads its head: paginated, its version', () => {
    expect(head).toEqual({ head: { mode: 'paginated', version: '0.178.0' } });
  });

  it('passes exactly the entries R6 names, in order', () => {
    expect(entriesOf(results)).toEqual([
      user(id(5), 2, [text('Fix the failing test'), { type: 'image' }, { type: 'image' }]),
      assistant(id(6), 3, [{ type: 'thinking' }]),
      assistant(id(7), 4, [text('Running the tests first.')]),
      toolUse(`${id(8)}:call`, 5, 'call-cmd-1', 'codex.command', { command: 'bash -lc npm test', status: 'completed', exit_code: 1 }),
      toolResult(`${id(8)}:result`, 5, 'call-cmd-1', [text('1 failing\n')], true),
      toolUse(`${id(9)}:call`, 6, 'call-fc-1', 'codex.file-change', {
        changes: [
          { path: 'src/a.ts', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b\n' },
          { path: 'src/new.ts', kind: 'add' },
          { path: 'src/old.ts', kind: 'delete' },
        ],
        status: 'completed',
      }),
      toolResult(`${id(9)}:result`, 6, 'call-fc-1', []),
      toolUse(`${id(10)}:call`, 7, 'call-mcp-1', 'codex.mcp', { server: 'docs', tool: 'search', arguments: { q: 'hooks' }, status: 'completed' }),
      toolResult(`${id(10)}:result`, 7, 'call-mcp-1', [text('3 results')]),
      toolUse(`${id(11)}:call`, 8, 'call-mcp-2', 'codex.mcp', { server: 'docs', tool: 'fetch', status: 'failed' }),
      toolResult(`${id(11)}:result`, 8, 'call-mcp-2', [text('not reachable')], true),
      toolUse(id(12), 9, 'ws-1', 'codex.web-search', { query: 'codex hooks docs' }),
      toolUse(id(13), 10, 'plan-1', 'codex.plan', { text: '1. Read\n2. Fix' }),
      system(id(19), 14, 'compact_boundary'),
      system(id(20), 15, 'interrupted'),
      assistant(id(23), 17, [text('All green now.')]),
    ]);
  });

  it('skips and counts every other line, by reason, and fits every line it passes', () => {
    expect(results.filter(each => 'misfit' in each)).toEqual([]);
    expect(drops(results)).toEqual({
      'session-meta': 1, 'line-type': 3, 'response-item': 3, 'event-type': 4, 'item-kind': 1, 'turn-aborted': 1,
    });
  });

  it('lets no field outside R6 leave Tower (every key walked)', () => {
    const entries = entriesOf(results);
    expect([...keysOf(entries)].filter(key => !ALLOWED_KEYS.has(key))).toEqual([]);
    expect(JSON.stringify(entries)).not.toMatch(/SECRET|secret-project|secret-model|secret-shot|base64|text_elements|cwd/);
  });
});

describe('a legacy record (R6.2, R6.4, R6.5, R6.8)', () => {
  const { results, lines, head } = read('legacy.jsonl', LEG);
  const id = (index: number) => `codex:${lines[index].offset}`;

  it('reads its head: no history mode is legacy', () => {
    expect(head).toEqual({ head: { mode: 'legacy', version: '0.162.1' } });
  });

  it('passes exactly the entries R6 names, each call and each output its own entry', () => {
    expect(entriesOf(results)).toEqual([
      user(id(4), 2, [text('Fix the failing test'), { type: 'image' }, { type: 'image' }]),
      assistant(id(6), 3, [{ type: 'thinking' }]),
      assistant(id(8), 4, [text('Running the tests first.')]),
      toolUse(id(10), 5, 'call_1', 'codex.command', { command: 'bash -lc npm test' }),
      toolResult(id(11), 6, 'call_1', [text('1 failing\n')]),
      toolUse(id(12), 7, 'call_2', 'codex.patch', { patch: '*** Begin Patch\n*** Update File: src/a.ts\n-a\n+b\n*** End Patch' }),
      toolResult(id(14), 8, 'call_2', [text('Done!')]),
      toolUse(id(15), 9, 'call_3', 'codex.plan', { explanation: 'Two steps', steps: [{ step: 'Read', status: 'completed' }, { step: 'Fix', status: 'in_progress' }] }),
      toolResult(id(16), 9, 'call_3', [text('Plan updated')]),
      toolUse(id(17), 10, 'call_4', 'codex.tool', { name: 'view_image', arguments: { path: 'docs/a.png' } }),
      toolResult(id(18), 10, 'call_4', [text('seen')]),
      toolUse(id(19), 11, 'call_5', 'codex.command', { command: 'ls -la' }),
      toolResult(id(20), 11, 'call_5', [text('total 0')]),
      toolUse(id(21), 12, 'call_6', 'codex.command', { command: 'git status' }),
      toolResult(id(22), 12, 'call_6', [text('clean')]),
      system(id(25), 14, 'compact_boundary'),
      system(id(27), 15, 'interrupted'),
      assistant(id(31), 17, [text('All green now.')]),
    ]);
  });

  it('skips and counts every other line: no response_item message of any role passes', () => {
    expect(results.filter(each => 'misfit' in each)).toEqual([]);
    expect(drops(results)).toEqual({
      'session-meta': 1, 'response-item': 5, 'line-type': 3, 'event-type': 3, 'other-mode': 1, 'turn-aborted': 1,
    });
  });

  it('lets no field outside R6 leave Tower (every key walked)', () => {
    const entries = entriesOf(results);
    expect([...keysOf(entries)].filter(key => !ALLOWED_KEYS.has(key))).toEqual([]);
    expect(JSON.stringify(entries)).not.toMatch(/SECRET|secret-project|secret-model|secret-shot|base64|workdir|working_directory/);
  });
});

describe('misfits (R9.2, Test Scenario 5)', () => {
  it('a first line that is not session_meta, a head naming another session, an unknown history mode', () => {
    expect(read('misfit-not-session-meta.jsonl', LEG).head).toEqual({ misfit: HEAD_NOT_SESSION_META });
    expect(read('misfit-other-session.jsonl', LEG).head).toEqual({ misfit: HEAD_OTHER_SESSION, version: '0.162.1' });
    expect(read('misfit-unknown-mode.jsonl', PAG).head).toEqual({ misfit: HEAD_UNKNOWN_MODE, version: '0.178.0' });
  });

  it('a UserMessage without content, a function_call without call_id', () => {
    expect(read('misfit-usermessage-no-content.jsonl', PAG).results.filter(each => 'misfit' in each))
      .toEqual([{ misfit: 'a UserMessage item lacks content' }]);
    expect(read('misfit-function-call-no-call-id.jsonl', LEG).results.filter(each => 'misfit' in each))
      .toEqual([{ misfit: 'a function_call lacks call_id' }]);
  });

  it('a line that passes without a timestamp; a line not shaped as a Codex line; an item_completed without its item', () => {
    const paginated = { mode: 'paginated', version: '1' };
    expect(allowCodexLine({ type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted' } }, 10, paginated))
      .toEqual({ misfit: 'a line the view passes lacks timestamp' });
    expect(allowCodexLine({ type: 'event_msg', payload: 'text' }, 10, paginated)).toEqual({ misfit: LINE_NOT_SHAPED });
    expect(allowCodexLine({ timestamp: at(1), type: 'event_msg', payload: { type: 'item_completed' } }, 10, paginated))
      .toEqual({ misfit: 'an item_completed line lacks item' });
    // A line that does not pass needs no timestamp.
    expect(allowCodexLine({ type: 'turn_context', payload: {} }, 10, paginated)).toEqual({ drop: 'line-type' });
  });
});

describe('cuts (R6.7)', () => {
  it("cuts a tool's input strings at 64 KiB and its output at 16 KiB, saying how much was left out", () => {
    const paginated = { mode: 'paginated', version: '1' };
    const result = allowCodexLine({
      timestamp: at(1), type: 'event_msg',
      payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'c', command: ['x'.repeat(70 * 1024)], status: 'completed', aggregated_output: 'y'.repeat(20 * 1024) } },
    }, 0, paginated);
    const [call, output] = (result as { entries: ConversationEntry[] }).entries;
    const use = (call as { message: { content: Array<{ input: { command: string }; cuts: unknown }> } }).message.content[0];
    expect(use.input.command).toHaveLength(64 * 1024);
    expect(use.cuts).toEqual([{ path: ['command'], cut: 6 * 1024 }]);
    const part = (output as { message: { content: Array<{ content: Array<{ text: string; cut: number }> }> } }).message.content[0].content[0];
    expect(part.text).toHaveLength(16 * 1024);
    expect(part.cut).toBe(4 * 1024);
  });
});

describe('through the record reader', () => {
  let root: string;
  let registry: RecordReaderRegistry;

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2410-codex-reader-')));
  });

  afterEach(() => {
    registry?.stopAll();
    rmSync(root, { recursive: true, force: true });
  });

  function reader(sessionId: string, text: string, limits: Partial<RecordReaderLimits> = {}) {
    const home = join(root, 'codex-home');
    const day = join(home, 'sessions', '2026', '12', '16');
    mkdirSync(day, { recursive: true });
    const path = join(day, `rollout-2026-12-16T10-00-00-${sessionId}.jsonl`);
    writeFileSync(path, text);
    registry = new RecordReaderRegistry({ log: () => {}, limits: { pollMs: 20, idleStopMs: 100, ...limits } });
    return { path, reader: registry.acquire(path, sessionId, createCodexHarness({ home })).reader };
  }

  const uuids = (window: RecordWindow) => window.entries.map(entry => entry.uuid);

  it('a window boundary between a legacy call and its output gives both, each in its own window', async () => {
    const lines = fixture('legacy.jsonl').split('\n');
    // The head, the shell call, an answer, the call's output, an answer: two items fill a window, and the
    // output (no item of its own) is read with the newer answers, its call one window earlier.
    const text = [lines[0], lines[10], lines[8], lines[11], lines[31]].join('\n') + '\n';
    const { reader: codex } = reader(LEG, text, { windowItems: 2 });
    const latest = await codex.window();
    expect(latest.entries.map(entry => entry.type)).toEqual(['assistant', 'user', 'assistant']);
    expect((latest.entries[1] as ConversationUserEntry).message.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_1' });
    expect(latest.hasEarlier).toBe(true);
    const earlier = await codex.before(latest.earliest, 2) as RecordWindow;
    expect(earlier.entries).toHaveLength(1);
    expect((earlier.entries[0] as ConversationAssistantEntry).message.content[0]).toMatchObject({ type: 'tool_use', id: 'call_1', name: 'codex.command' });
    expect(earlier.hasEarlier).toBe(false);
    expect(new Set(uuids(earlier).concat(uuids(latest))).size).toBe(4);
  });

  it('an incomplete first line is an empty record, not a misfit; once whole, the record is read', async () => {
    const whole = fixture('paginated.jsonl');
    const firstEnd = whole.indexOf('\n');
    const { path, reader: codex } = reader(PAG, whole.slice(0, 40));
    const empty = await codex.window();
    expect(empty.entries).toEqual([]);
    expect(empty.misfit).toBeUndefined();
    appendFileSync(path, whole.slice(40, firstEnd + 1));
    expect((await codex.window()).entries).toEqual([]);
    appendFileSync(path, whole.slice(firstEnd + 1));
    const window = await codex.window();
    expect(window.entries.length).toBeGreaterThan(10);
    expect(window.misfit).toBeUndefined();
    expect(codex.version).toBe('0.178.0');
  });

  it("a head that does not fit makes every line a misfit, with the version the head names", async () => {
    const { reader: codex } = reader(LEG, fixture('misfit-other-session.jsonl'));
    const window = await codex.window();
    expect(window.entries).toEqual([]);
    expect(window.misfit).toEqual({ reason: HEAD_OTHER_SESSION, version: '0.162.1' });
  });

  it('counts what it skips, by the reasons above', async () => {
    const { reader: codex } = reader(PAG, fixture('paginated.jsonl'));
    await codex.window();
    expect(Object.fromEntries(codex.counts.drops)).toEqual({
      'session-meta': 1, 'line-type': 3, 'response-item': 3, 'event-type': 4, 'item-kind': 1, 'turn-aborted': 1,
    });
  });
});
