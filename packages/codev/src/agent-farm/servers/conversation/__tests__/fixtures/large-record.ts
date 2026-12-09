/**
 * A large session record of invented entries (Spec 2136, SC1.8), written to a temporary directory
 * at test time and never committed.
 *
 * Its mix follows averages measured once over this workspace's own records (numbers only, nothing
 * of their content read into the repository; recorded in the review): about 13.7 KB of record per
 * conversation item, 2.1 KB per item as sent, 1.66 entries per item, and 57% of the record's bytes
 * in conversation lines (the rest is `api-request` and the like). A turn here is a prompt, six to
 * fourteen steps (each one message: usually a thought, then a tool call, then its result, about
 * one result in fifty past the 16 KiB cut), a reply of two text blocks, a turn duration, and the
 * requests' own lines; every fifth turn a line is queued and taken. Each conversation line also
 * carries about 2 KB of a field the allowlist drops, as real lines carry fields beyond the
 * conversation.
 */

import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface LargeRecord {
  dir: string;
  /** The Claude home it is written under: the record is `<home>/projects/<project>/<session id>.jsonl`. */
  home: string;
  path: string;
  sessionId: string;
  bytes: number;
  lines: number;
  remove(): void;
}

const WORDS = [
  'the', 'record', 'reader', 'window', 'cursor', 'entry', 'tower', 'page', 'item', 'line', 'queue',
  'agent', 'builder', 'architect', 'message', 'review', 'phase', 'plan', 'spec', 'test', 'check',
  'reply', 'tool', 'result', 'bounded', 'allowlist', 'stream', 'reset', 'offset', 'tail',
];

/** A small seeded generator, so every run writes the same record. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Write a record of about `bytes` bytes (default 50 MB). */
export function writeLargeRecord(options: { bytes?: number; seed?: number } = {}): LargeRecord {
  const target = options.bytes ?? 50 * 1024 * 1024;
  const random = generator(options.seed ?? 2136);
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
  const words = (bytes: number) => {
    const parts: string[] = [];
    let length = 0;
    while (length < bytes) {
      const word = WORDS[Math.floor(random() * WORDS.length)];
      parts.push(word);
      length += word.length + 1;
    }
    return parts.join(' ');
  };

  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2136-large-')));
  const sessionId = '0b6f2a1c-2136-4e8d-9a3b-00000000050a';
  const project = join(dir, 'projects', '-invented-project');
  mkdirSync(project, { recursive: true });
  const path = join(project, `${sessionId}.jsonl`);
  const fd = openSync(path, 'w');
  let written = 0;
  let lines = 0;
  let pending: string[] = [];
  let pendingBytes = 0;
  let sequence = 0;
  let turnBytes = 0;
  const flush = () => {
    if (pending.length === 0) return;
    written += writeSync(fd, pending.join(''));
    pending = [];
    pendingBytes = 0;
  };
  const line = (entry: Record<string, unknown>) => {
    const text = JSON.stringify(entry) + '\n';
    pending.push(text);
    pendingBytes += Buffer.byteLength(text, 'utf8');
    turnBytes += Buffer.byteLength(text, 'utf8');
    lines += 1;
    if (pendingBytes > 1024 * 1024) flush();
  };
  const at = () => new Date(Date.UTC(2026, 11, 1) + sequence * 1000).toISOString();
  const conversation = (type: string, rest: Record<string, unknown>) => {
    sequence += 1;
    line({
      parentUuid: `parent-${sequence}`, isSidechain: false, userType: 'external', cwd: '/work/invented-project',
      sessionId, version: '2.1.340', gitBranch: 'builder/invented', entrypoint: 'cli',
      type, uuid: `entry-${sequence}`, timestamp: at(), ...rest,
      // The fields real lines carry beyond the conversation (about 2 KB each), all dropped.
      attribution: words(between(1500, 2700)),
    });
  };

  try {
    for (let turn = 0; written + pendingBytes < target; turn += 1) {
      turnBytes = 0;
      if (turn % 5 === 4) {
        const queued = `Queued ${words(between(40, 400))}`;
        sequence += 1;
        line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(), sessionId, content: queued });
        sequence += 1;
        line({ type: 'queue-operation', operation: 'dequeue', timestamp: at(), sessionId });
      }
      conversation('user', { permissionMode: 'default', origin: { kind: 'human' }, message: { role: 'user', content: `Please ${words(between(200, 5000))}` } });
      const assistant = (messageId: string, block: Record<string, unknown>, extra: Record<string, unknown> = {}) => conversation('assistant', {
        requestId: `req_${messageId}`, ...extra,
        message: { id: messageId, type: 'message', role: 'assistant', model: 'invented-model', content: [block], usage: { input_tokens: 10, output_tokens: 20 } },
      });
      // Each step is one message: usually a thought, then a tool call, then its result.
      const calls = between(6, 14);
      for (let call = 0; call < calls; call += 1) {
        const messageId = `msg_${turn}_${call}`;
        if (random() < 0.7) assistant(messageId, { type: 'thinking', thinking: '', signature: words(300) }, { thinkingDurationMs: between(500, 20000) });
        const id = `toolu_${turn}_${call}`;
        assistant(messageId, { type: 'tool_use', id, name: 'Bash', input: { command: words(between(80, 2400)), description: words(40) } });
        const result = random() < 0.02 ? words(between(17_000, 40_000)) : words(between(50, 3600));
        conversation('user', {
          toolUseResult: { stdout: result, stderr: '', interrupted: false },
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: false }] },
        });
      }
      const replyId = `msg_${turn}_reply`;
      for (let text = 0; text < 2; text += 1) assistant(replyId, { type: 'text', text: words(between(100, 1200)) });
      conversation('system', { subtype: 'turn_duration', durationMs: between(2000, 300000) });
      // The requests' own lines: about 43% of a real record's bytes.
      const conversationBytes = turnBytes;
      sequence += 1;
      line({ type: 'api-request', timestamp: at(), sessionId, body: words(Math.round(conversationBytes * 0.75)) });
    }
    flush();
  } finally {
    closeSync(fd);
  }

  return {
    dir,
    home: dir,
    path,
    sessionId,
    bytes: written,
    lines,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
