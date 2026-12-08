/**
 * Spec 2093 (R5, test scenarios 2–5): the session-token reader, over made-up Claude transcripts and
 * Codex rollouts written into a temporary directory, with a fake clock.
 *
 * - Counting: a Claude message once, within a block and across a boundary; a repeated Codex event;
 *   the Codex baseline before the window; lines outside the window; a cut-off last line; a line
 *   that does not parse; a file of no known shape.
 * - Attribution: a worktree, a nested workspace, `/x/codev-cloud` beside `/x/codev`, a symbolic
 *   link, a session that names no directory.
 * - Cost: a refresh after an append reads only the new bytes; a replaced or truncated file is read
 *   again; the seek lands on the window's first counted line; a file out of time order is read whole;
 *   blocks and files leave the cache; the 5 s budget stops a pass and the next resumes it; slices are
 *   at most 1 MB with a yield between them; a refresh already running is not doubled.
 * - States: all read, reading, one source unlistable beside a read one, none read, a missing
 *   folder, a file that cannot be opened.
 *
 * Every name, path and figure here is made up.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineHarnessQuota } from '@cluesmith/codev-types';
import { USAGE_BLOCK_MS, blockStartOf, usageWindow } from '../lib/usage-window.js';
import { attributeDirectory, resolvedPathKey, workspaceRoots } from '../servers/session-tokens/attribute.js';
import { ClaudeCounter } from '../servers/session-tokens/claude.js';
import { CodexCounter } from '../servers/session-tokens/codex.js';
import type { TokenCounts } from '../servers/session-tokens/counts.js';
import { listClaudeTranscripts, listCodexRollouts } from '../servers/session-tokens/listing.js';
import {
  SESSION_TOKENS_NOT_RUNNING,
  SessionTokenReader,
  TOKEN_PASS_BUDGET_MS,
  TOKEN_SLICE_BYTES,
  UNRECOGNISED_FORMAT,
  type OpenedFile,
  type SessionTokenPorts,
  type SessionTokensReport,
  type TokenHarness,
} from '../servers/session-tokens/reader.js';
import { PROBE_STEP_BYTES, seekWindowStart, type ByteFile } from '../servers/session-tokens/seek.js';
import { GEMINI_TOKENS_REASON, OPENCODE_TOKENS_REASON, usageOf } from '../servers/machine-usage.js';
import type { OwnerTimeReport } from '../servers/owner-time.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The fake clock's start: 12:03:30, so the window starts at 12:06 the day before. */
const NOW = Date.UTC(2026, 11, 6, 12, 3, 30);
const W = usageWindow(NOW).start;

const iso = (ms: number) => new Date(ms).toISOString();
const counts = (input: number, cachedInput: number, output: number): TokenCounts => ({ input, cachedInput, output });

let root: string;
let claudeDir: string;
let codexDir: string;
let clock: number;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-tokens-')));
  claudeDir = path.join(root, 'home', '.claude', 'projects');
  codexDir = path.join(root, 'home', '.codex', 'sessions');
  clock = NOW;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** A workspace directory under the scratch root. */
function workspace(...parts: string[]): string {
  const dir = path.join(root, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function claudeLine(o: { id: string; at: number; input?: number; cacheWrite?: number; cacheRead?: number; output?: number; cwd?: string | null; pad?: number }): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    ...(o.cwd === null ? {} : { cwd: o.cwd ?? '/scratch/none' }),
    sessionId: 'session-made-up',
    type: 'assistant',
    message: {
      id: o.id,
      role: 'assistant',
      model: 'model-made-up',
      content: [{ type: 'text', text: 'x'.repeat(o.pad ?? 0) }],
      usage: {
        input_tokens: o.input ?? 0,
        cache_creation_input_tokens: o.cacheWrite ?? 0,
        cache_read_input_tokens: o.cacheRead ?? 0,
        output_tokens: o.output ?? 0,
      },
    },
    timestamp: iso(o.at),
  });
}

function userLine(at: number, cwd: string | null, pad = 0): string {
  return JSON.stringify({ ...(cwd === null ? {} : { cwd }), type: 'user', message: { role: 'user', content: 'y'.repeat(pad) }, timestamp: iso(at) });
}

function codexMeta(cwd: string | null, at: number): string {
  return JSON.stringify({ timestamp: iso(at), type: 'session_meta', payload: { id: 'session-made-up', ...(cwd === null ? {} : { cwd }), creator_account_id: 'acct-made-up' } });
}

function codexCount(at: number, input: number, cached: number, output: number): string {
  const usage = { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output };
  return JSON.stringify({ timestamp: iso(at), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage }, rate_limits: null } });
}

function codexOther(at: number, pad = 0): string {
  return JSON.stringify({ timestamp: iso(at), type: 'response_item', payload: { type: 'message', content: 'z'.repeat(pad) } });
}

/** Write a file of lines, its modification time on the fake clock (a minute before now by default). */
function write(file: string, lines: string[], options: { newline?: boolean; mtime?: number } = {}): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join('\n') + (options.newline === false ? '' : '\n'));
  touch(file, options.mtime);
}

function append(file: string, text: string, mtime?: number): void {
  fs.appendFileSync(file, text);
  touch(file, mtime);
}

function touch(file: string, mtime = clock - MINUTE): void {
  fs.utimesSync(file, mtime / 1000, mtime / 1000);
}

const claudeFile = (name: string, folder = 'folder-made-up') => path.join(claudeDir, folder, `${name}.jsonl`);
const codexFile = (name: string, day = ['2026', '12', '01']) => path.join(codexDir, ...day, `rollout-${name}.jsonl`);

function reader(over: Partial<SessionTokenPorts> = {}): SessionTokenReader {
  return new SessionTokenReader({
    now: () => clock,
    claudeProjectsDir: claudeDir,
    codexSessionsDir: codexDir,
    yieldToLoop: async () => {},
    ...over,
  });
}

function sums(report: SessionTokensReport, workspacePath: string | null, harness: TokenHarness): TokenCounts | undefined {
  return report.rows.get(workspacePath)?.[harness];
}

function state(report: SessionTokensReport, harness: TokenHarness) {
  return report.sources.find((s) => s.harness === harness)!;
}

describe('Spec 2093 R5 — Claude transcripts', () => {
  it('counts a message once, within a block and across a block boundary, in the block of its first line', () => {
    const counter = new ClaudeCounter();
    const boundary = blockStartOf(NOW - 2 * HOUR);
    const lines = [
      claudeLine({ id: 'msg-a', at: boundary - 5 * MINUTE, input: 100, cacheWrite: 20, cacheRead: 1000, output: 50 }),
      claudeLine({ id: 'msg-a', at: boundary - 5 * MINUTE + 1000, input: 100, cacheWrite: 20, cacheRead: 1000, output: 50 }),
      claudeLine({ id: 'msg-b', at: boundary - 1000, input: 10, output: 5 }),
      claudeLine({ id: 'msg-b', at: boundary + 1000, input: 10, output: 5 }),
    ];
    for (const line of lines) expect(counter.line(Buffer.from(line), W)).toBe('counted');
    expect([...counter.blocks]).toEqual([[boundary - USAGE_BLOCK_MS, counts(130, 1000, 55)]]);
  });

  it('forgets the ids counted with their block, so the set never outgrows the window', () => {
    const counter = new ClaudeCounter();
    const early = W + 10 * MINUTE;
    counter.line(Buffer.from(claudeLine({ id: 'msg-a', at: early, input: 7 })), W);
    const later = blockStartOf(early) + USAGE_BLOCK_MS;
    counter.prune(later);
    expect(counter.blocks.size).toBe(0);
    // Its block gone, the id is forgotten: a line naming it again in the window counts.
    counter.line(Buffer.from(claudeLine({ id: 'msg-a', at: later + MINUTE, input: 7 })), later);
    expect([...counter.blocks.values()]).toEqual([counts(7, 0, 0)]);
  });

  it('hand-checked totals: lines outside the window, a cut-off last line and an unparseable line', async () => {
    const ws = workspace('ws', 'alpha');
    const file = claudeFile('session-1');
    write(file, [
      userLine(W - 3 * HOUR, ws),
      claudeLine({ id: 'old', at: W - 2 * HOUR, input: 999, output: 999, cwd: ws }),
      claudeLine({ id: 'in-1', at: W + HOUR, input: 300, cacheWrite: 40, cacheRead: 2000, output: 80, cwd: ws }),
      '{"type":"assistant","message":{"usage":{"input_tokens":5',
      userLine(W + 2 * HOUR, ws, 50),
      claudeLine({ id: 'in-2', at: NOW - MINUTE, input: 60, output: 20, cwd: ws }),
      claudeLine({ id: 'cut', at: NOW - 30_000, input: 1, output: 1, cwd: ws }).slice(0, 80),
    ], { newline: false });
    const tokens = reader();
    await tokens.refresh();
    const report = tokens.report([ws]);
    expect(sums(report, ws, 'claude')).toEqual(counts(400, 2000, 100));
    expect(state(report, 'claude')).toEqual({ harness: 'claude', state: 'read', reason: '1 Claude line could not be parsed' });

    // The cut-off line, finished, counts on the next refresh.
    const finished = claudeLine({ id: 'cut', at: NOW - 30_000, input: 1, output: 1, cwd: ws });
    append(file, `${finished.slice(80)}\n`);
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(401, 2000, 101));
  });

  it('reads the transcripts of subagents too, and nothing else under a session\'s folder', async () => {
    const ws = workspace('ws', 'alpha');
    write(claudeFile('session-1'), [claudeLine({ id: 'main', at: NOW - HOUR, input: 10, cwd: ws })]);
    write(path.join(claudeDir, 'folder-made-up', 'session-1', 'subagents', 'agent-1.jsonl'), [claudeLine({ id: 'sub', at: NOW - HOUR, input: 5, cwd: ws })]);
    write(path.join(claudeDir, 'folder-made-up', 'session-1', 'tool-results', 'result.jsonl'), [claudeLine({ id: 'no', at: NOW - HOUR, input: 1000, cwd: ws })]);
    const tokens = reader();
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(15, 0, 0));
  });

  it('a source whose usage lines are none of the known shape is "unrecognised record format", never zero', async () => {
    write(claudeFile('session-1'), [
      JSON.stringify({ kind: 'reply', at: iso(NOW - HOUR), spent: { in: 5, out: 6 } }),
      JSON.stringify({ type: 'assistant', message: { id: 'm', consumption: { input_tokens: 5 } }, timestamp: iso(NOW - HOUR) }),
    ]);
    // A Codex session with no model call yet: its token_count carries rate limits only. Not a usage line.
    write(codexFile('fresh'), [
      codexMeta(null, NOW - HOUR),
      JSON.stringify({ timestamp: iso(NOW - HOUR), type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { plan_type: 'pro' } } }),
    ]);
    const tokens = reader();
    await tokens.refresh();
    let report = tokens.report([]);
    expect(state(report, 'claude')).toEqual({ harness: 'claude', state: 'unreadable', reason: UNRECOGNISED_FORMAT });
    expect(state(report, 'codex')).toEqual({ harness: 'codex', state: 'read', reason: null });
    expect(report.rows.size).toBe(0);

    // A token_count whose usage is of a shape the reader does not know.
    write(codexFile('renamed'), [
      codexMeta(null, NOW - HOUR),
      JSON.stringify({ timestamp: iso(NOW - HOUR), type: 'event_msg', payload: { type: 'token_count', info: { cumulative: { tokens_in: 5 } } } }),
    ]);
    await tokens.refresh();
    report = tokens.report([]);
    expect(state(report, 'codex')).toEqual({ harness: 'codex', state: 'unreadable', reason: UNRECOGNISED_FORMAT });
  });
});

describe('Spec 2093 R5 — Codex rollouts', () => {
  it('counts each token_count event\'s growth, from the last one before the window, and a repeated event adds nothing', async () => {
    const ws = workspace('ws', 'beta');
    write(codexFile('a'), [
      codexMeta(ws, W - 3 * 24 * HOUR),
      codexCount(W - 3 * 24 * HOUR + HOUR, 400, 100, 30),
      codexCount(W - 2 * HOUR, 1000, 200, 100),
      codexCount(W + 10 * MINUTE, 1500, 300, 150),
      codexCount(W + 10 * MINUTE + 1000, 1500, 300, 150),
      codexCount(NOW - MINUTE, 1700, 400, 160),
    ]);
    const tokens = reader();
    await tokens.refresh();
    // Growth inside the window: input (1700 - 400) - (1000 - 200) = 500; cached 400 - 200; output 160 - 100.
    expect(sums(tokens.report([ws]), ws, 'codex')).toEqual(counts(500, 200, 60));
  });

  it('a session begun inside the window has no baseline: its first figures count whole', async () => {
    const ws = workspace('ws', 'beta');
    write(codexFile('b'), [codexMeta(ws, NOW - HOUR), codexCount(NOW - 50 * MINUTE, 120, 20, 10), codexCount(NOW - 40 * MINUTE, 220, 20, 30)]);
    const tokens = reader();
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'codex')).toEqual(counts(200, 20, 30));
  });

  it('a large session begun days ago: the seek and the read-back count only its growth, without reading the file', async () => {
    const ws = workspace('ws', 'beta');
    const file = codexFile('c');
    const lines = [codexMeta(ws, W - 5 * 24 * HOUR)];
    for (let i = 0; i < 6000; i++) {
      const at = W - 4 * 24 * HOUR + i * 20_000;
      lines.push(codexOther(at, 600));
      if (i % 50 === 0) lines.push(codexCount(at, 1000 + i, 100, 10 + i));
    }
    // The last before the window: input 1000 + 5950, output 10 + 5950.
    lines.push(codexCount(W + HOUR, 9000, 300, 8000));
    write(file, lines);
    const tokens = reader();
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'codex')).toEqual(counts(9000 - 300 - (6950 - 100), 200, 8000 - 5960));
    expect(tokens.bytesRead).toBeLessThan(fs.statSync(file).size / 4);
  });
});

describe('Spec 2093 R5 — attribution', () => {
  it('the longest whole-segment prefix: a worktree, a nested workspace, and /x/codev-cloud beside /x/codev', () => {
    const codev = workspace('x', 'codev');
    const nested = workspace('x', 'codev', 'inner');
    const roots = workspaceRoots([codev, nested]);
    expect(attributeDirectory(resolvedPathKey(path.join(codev, '.builders', 'spir-1')), roots)).toBe(codev);
    expect(attributeDirectory(resolvedPathKey(codev), roots)).toBe(codev);
    expect(attributeDirectory(resolvedPathKey(path.join(nested, 'sub')), roots)).toBe(nested);
    expect(attributeDirectory(resolvedPathKey(path.join(root, 'x', 'codev-cloud')), roots)).toBeNull();
    expect(attributeDirectory(null, roots)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('a workspace reached through a symbolic link', () => {
    const real = workspace('real-ws');
    const link = path.join(root, 'link-ws');
    fs.symlinkSync(real, link);
    const roots = workspaceRoots([link]);
    // The session recorded the real directory; the workspace is listed by its link.
    expect(attributeDirectory(resolvedPathKey(path.join(real, 'sub')), roots)).toBe(link);
    // A removed worktree under the link still resolves through its nearest existing ancestor.
    expect(attributeDirectory(resolvedPathKey(path.join(link, '.builders', 'gone')), roots)).toBe(link);
  });

  it('sessions in no known workspace, and sessions that name no directory, go to "not in a workspace"', async () => {
    const ws = workspace('ws', 'alpha');
    write(claudeFile('elsewhere'), [claudeLine({ id: 'a', at: NOW - HOUR, input: 3, cwd: path.join(root, 'elsewhere') })]);
    write(claudeFile('no-cwd'), [claudeLine({ id: 'b', at: NOW - HOUR, input: 4, cwd: null })]);
    write(codexFile('no-cwd'), [codexMeta(null, NOW - HOUR), codexCount(NOW - HOUR, 9, 0, 1)]);
    write(claudeFile('in-ws'), [claudeLine({ id: 'c', at: NOW - HOUR, input: 5, cwd: path.join(ws, '.builders', 'spir-9') })]);
    const tokens = reader();
    await tokens.refresh();
    const report = tokens.report([ws]);
    expect(sums(report, null, 'claude')).toEqual(counts(7, 0, 0));
    expect(sums(report, null, 'codex')).toEqual(counts(9, 0, 1));
    expect(sums(report, ws, 'claude')).toEqual(counts(5, 0, 0));
  });

  it('attributes as the read asks: a workspace known only after the pass gets its tokens at once', async () => {
    const ws = workspace('ws', 'later');
    write(claudeFile('s'), [claudeLine({ id: 'a', at: NOW - HOUR, input: 11, cwd: ws })]);
    const tokens = reader();
    await tokens.refresh();
    expect(sums(tokens.report([]), null, 'claude')).toEqual(counts(11, 0, 0));
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(11, 0, 0));
  });

  it('resolves the listed workspaces once per set until the next pass, not on every read', async () => {
    const ws = workspace('ws', 'cached');
    write(claudeFile('s'), [claudeLine({ id: 'a', at: NOW - HOUR, input: 2, cwd: ws })]);
    const tokens = reader();
    await tokens.refresh();
    // The file's own directory key is resolved on its first report and kept on its entry.
    tokens.report([]);
    const realpath = vi.spyOn(fs, 'realpathSync');
    try {
      const resolvesOf = () => realpath.mock.calls.filter(([p]) => String(p) === ws).length;
      tokens.report([ws]);
      tokens.report([ws]);
      tokens.report([ws]);
      expect(resolvesOf()).toBe(1);
      // Another set is resolved at once; a pass drops what was resolved.
      const other = workspace('ws', 'other');
      tokens.report([ws, other]);
      expect(resolvesOf()).toBe(2);
      await tokens.refresh();
      expect(sums(tokens.report([ws, other]), ws, 'claude')).toEqual(counts(2, 0, 0));
      expect(resolvesOf()).toBe(3);
    } finally {
      realpath.mockRestore();
    }
  });
});

/** A file over a buffer, recording each read's length. */
function bufferFile(buffer: Buffer, reads: number[] = []): ByteFile {
  return {
    size: buffer.length,
    async read(position: number, length: number) {
      reads.push(length);
      return buffer.subarray(position, position + length);
    },
  };
}

const claudeAt = (bytes: Buffer): number | null => {
  const record = JSON.parse(bytes.toString('utf-8')) as { type?: string; timestamp?: string };
  return record.type === 'assistant' && record.timestamp ? Date.parse(record.timestamp) : null;
};

describe('Spec 2093 R5 — the seek', () => {
  it('lands on the first counted line inside the window, past user lines out of time order, reading a small part of the file', async () => {
    const lines: string[] = [];
    for (let i = 0; i < 4000; i++) {
      const at = W - 30 * HOUR + i * 20_000;
      lines.push(claudeLine({ id: `m${i}`, at, pad: 100 }));
      // Claude's user lines can carry a time hours before the line above them.
      lines.push(userLine(at - 5 * HOUR, '/scratch/none', 100));
    }
    const firstIn = lines.length;
    lines.push(claudeLine({ id: 'first-in', at: W + 1000 }), claudeLine({ id: 'second-in', at: W + 2000 }));
    const text = `${lines.join('\n')}\n`;
    const expected = Buffer.byteLength(`${lines.slice(0, firstIn).join('\n')}\n`);
    const reads: number[] = [];
    const found = await seekWindowStart(bufferFile(Buffer.from(text), reads), W, claudeAt);
    expect(found).toEqual({ offset: expected, ordered: true });
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(Buffer.byteLength(text) / 4);
    expect(Math.max(...reads)).toBeLessThanOrEqual(PROBE_STEP_BYTES);
  });

  it('a file whose first counted line is inside the window is read from it', async () => {
    const text = `${userLine(W - HOUR, null)}\n${claudeLine({ id: 'a', at: W + 5 })}\n${claudeLine({ id: 'b', at: W + 6 })}\n`;
    const found = await seekWindowStart(bufferFile(Buffer.from(text)), W, claudeAt);
    expect(found).toEqual({ offset: Buffer.byteLength(`${userLine(W - HOUR, null)}\n`), ordered: true });
  });

  it('probes out of time order mark the file unordered: it is read from its start', async () => {
    const lines = [claudeLine({ id: 'old-first', at: W - HOUR })];
    // A second half older than the first.
    for (let i = 0; i < 2000; i++) lines.push(claudeLine({ id: `a${i}`, at: W - 2 * HOUR + i * 1000, pad: 100 }));
    for (let i = 0; i < 2000; i++) lines.push(claudeLine({ id: `b${i}`, at: W - 30 * HOUR + i * 1000, pad: 100 }));
    const found = await seekWindowStart(bufferFile(Buffer.from(`${lines.join('\n')}\n`)), W, claudeAt);
    expect(found).toEqual({ offset: 0, ordered: false });
  });
});

describe('Spec 2093 R5 — incremental reads and the cache', () => {
  it('a second refresh after an append reads only the new bytes', async () => {
    const ws = workspace('ws', 'alpha');
    const file = claudeFile('s');
    write(file, [claudeLine({ id: 'a', at: NOW - HOUR, input: 10, cwd: ws })]);
    write(codexFile('a'), [codexMeta(ws, NOW - HOUR), codexCount(NOW - HOUR, 5, 0, 1)]);
    const tokens = reader();
    await tokens.refresh();
    const before = tokens.bytesRead;
    const added = `${claudeLine({ id: 'b', at: NOW - MINUTE, input: 20, cwd: ws })}\n`;
    append(file, added);
    await tokens.refresh();
    expect(tokens.bytesRead - before).toBe(Buffer.byteLength(added));
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(30, 0, 0));
    // Nothing new: nothing read.
    await tokens.refresh();
    expect(tokens.bytesRead - before).toBe(Buffer.byteLength(added));
  });

  it('a truncated file, and a file replaced by another (a new inode), are read again', async () => {
    const ws = workspace('ws', 'alpha');
    const file = claudeFile('s');
    write(file, [claudeLine({ id: 'a', at: NOW - HOUR, input: 10, cwd: ws }), claudeLine({ id: 'b', at: NOW - HOUR, input: 20, cwd: ws })]);
    const tokens = reader();
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(30, 0, 0));

    write(file, [claudeLine({ id: 'c', at: NOW - HOUR, input: 1, cwd: ws })]);
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(1, 0, 0));

    const replacement = `${file}.new`;
    write(replacement, [
      claudeLine({ id: 'd', at: NOW - HOUR, input: 2, cwd: ws }),
      claudeLine({ id: 'e', at: NOW - HOUR, input: 3, cwd: ws }),
      claudeLine({ id: 'f', at: NOW - HOUR, input: 4, cwd: ws }),
    ]);
    fs.renameSync(replacement, file);
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(9, 0, 0));
  });

  it('a file found out of time order where it is read is read again from its start', async () => {
    const ws = workspace('ws', 'alpha');
    const file = claudeFile('s');
    const lines = [claudeLine({ id: 'p0', at: W - 10 * HOUR, cwd: ws })];
    // Hidden from the seek: an in-window line just after the first.
    lines.push(claudeLine({ id: 'hidden', at: W + 1000, input: 7, cwd: ws }));
    for (let i = 0; i < 3000; i++) lines.push(claudeLine({ id: `p${i + 1}`, at: W - 9 * HOUR + i * 1000, pad: 100, cwd: ws }));
    lines.push(
      claudeLine({ id: 'x', at: W + 5000, input: 100, cwd: ws }),
      claudeLine({ id: 'y', at: W - 10_000, input: 1000, cwd: ws }),
      claudeLine({ id: 'z', at: W + 20_000, input: 10, cwd: ws }),
    );
    write(file, lines);
    const tokens = reader();
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(117, 0, 0));
    expect(tokens.bytesRead).toBeGreaterThanOrEqual(fs.statSync(file).size);
  });

  it('blocks leave with the window, and files no longer modified in it leave the cache', async () => {
    const ws = workspace('ws', 'alpha');
    const file = claudeFile('s');
    write(file, [
      claudeLine({ id: 'early', at: W + 30 * MINUTE, input: 100, cwd: ws }),
      claudeLine({ id: 'late', at: NOW - 30 * MINUTE, input: 1, cwd: ws }),
    ], { mtime: NOW - 20 * MINUTE });
    const tokens = reader();
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(101, 0, 0));
    expect(tokens.cachedFiles).toBe(1);

    clock = NOW + 2 * HOUR;
    await tokens.refresh();
    expect(sums(tokens.report([ws]), ws, 'claude')).toEqual(counts(1, 0, 0));

    clock = NOW + 25 * HOUR;
    await tokens.refresh();
    expect(tokens.cachedFiles).toBe(0);
    expect(tokens.report([ws]).rows.size).toBe(0);
  });

  it('the 5 s budget stops a pass, and the next carries on where it stopped (fake clock)', async () => {
    const ws = workspace('ws', 'alpha');
    const file = claudeFile('big');
    const lines: string[] = [];
    let total = 0;
    for (let i = 0; total < 3.5 * TOKEN_SLICE_BYTES; i++) {
      const line = claudeLine({ id: `m${i}`, at: NOW - HOUR + i, input: 1, cwd: ws, pad: 500 });
      lines.push(line);
      total += line.length + 1;
    }
    write(file, lines);
    // Each yield between slices takes 2 s of the budget: the pass reads three slices and stops.
    const tokens = reader({ yieldToLoop: async () => { clock += 2000; } });
    await tokens.refresh();
    const report = tokens.report([ws]);
    expect(state(report, 'claude').state).toBe('reading');
    expect(report.asOf).toBeNull();
    const firstPass = tokens.bytesRead;
    expect(firstPass).toBeLessThan(fs.statSync(file).size);

    await tokens.refresh();
    const done = tokens.report([ws]);
    expect(state(done, 'claude').state).toBe('read');
    expect(done.asOf).toBe(clock);
    expect(sums(done, ws, 'claude')).toEqual(counts(lines.length, 0, 0));
    // The second pass read on from where the first stopped (the last half slice), not from the start.
    expect(tokens.bytesRead - firstPass).toBeLessThan(TOKEN_SLICE_BYTES);
    expect(TOKEN_PASS_BUDGET_MS).toBe(5000);
  });

  it('reads in slices of at most 1 MB, yielding between them', async () => {
    const file = claudeFile('big');
    const lines: string[] = [];
    let total = 0;
    for (let i = 0; total < 2.5 * TOKEN_SLICE_BYTES; i++) {
      const line = claudeLine({ id: `m${i}`, at: NOW - HOUR + i, input: 1, pad: 500 });
      lines.push(line);
      total += line.length + 1;
    }
    write(file, lines);
    const events: Array<number | 'yield'> = [];
    const open = async (name: string, size: number): Promise<OpenedFile> => {
      const handle = await fs.promises.open(name, 'r');
      return {
        size,
        async read(position, length) {
          events.push(length);
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await handle.read(buffer, 0, length, position);
          return buffer.subarray(0, bytesRead);
        },
        close: () => handle.close(),
      };
    };
    const tokens = reader({ open, yieldToLoop: async () => { events.push('yield'); } });
    await tokens.refresh();
    const reads = events.filter((e): e is number => e !== 'yield');
    expect(Math.max(...reads)).toBeLessThanOrEqual(TOKEN_SLICE_BYTES);
    // The slices (reads larger than a probe's step): three, each after the first preceded by a yield.
    const sliceAt = events.flatMap((e, i) => (typeof e === 'number' && e > PROBE_STEP_BYTES ? [i] : []));
    expect(sliceAt).toHaveLength(3);
    for (const i of sliceAt.slice(1)) expect(events[i - 1]).toBe('yield');
  });

  it('a refresh asked for while one runs is the same one', async () => {
    write(claudeFile('s'), [claudeLine({ id: 'a', at: NOW - HOUR, input: 1 })]);
    const tokens = reader();
    const [a, b] = [tokens.refresh(), tokens.refresh()];
    expect(a).toBe(b);
    await a;
    expect(tokens.passes).toBe(1);
  });
});

describe('Spec 2093 R5 — the sources\' states', () => {
  it('before the first pass both are reading; after it, both read, with their figures', async () => {
    const ws = workspace('ws', 'alpha');
    write(claudeFile('s'), [claudeLine({ id: 'a', at: NOW - HOUR, input: 1, cwd: ws })]);
    write(codexFile('a'), [codexMeta(ws, NOW - HOUR), codexCount(NOW - HOUR, 5, 0, 1)]);
    const tokens = reader();
    expect(tokens.report([ws]).sources.map((s) => s.state)).toEqual(['reading', 'reading']);
    await tokens.refresh();
    const report = tokens.report([ws]);
    expect(report.sources).toEqual([
      { harness: 'claude', state: 'read', reason: null },
      { harness: 'codex', state: 'read', reason: null },
    ]);
    expect(report.asOf).toBe(NOW);
  });

  it('a folder that does not exist holds no records: read, nothing found', async () => {
    const tokens = reader();
    await tokens.refresh();
    const report = tokens.report([]);
    expect(report.sources.map((s) => s.state)).toEqual(['read', 'read']);
    expect(report.rows.size).toBe(0);
  });

  it('a folder that cannot be listed makes its source unreadable, beside one that is read', async () => {
    const ws = workspace('ws', 'alpha');
    write(claudeFile('s'), [claudeLine({ id: 'a', at: NOW - HOUR, input: 1, cwd: ws })]);
    // Codex's sessions folder is a file: it exists and cannot be listed.
    fs.mkdirSync(path.dirname(codexDir), { recursive: true });
    fs.writeFileSync(codexDir, 'not a folder');
    const tokens = reader();
    await tokens.refresh();
    const report = tokens.report([ws]);
    expect(state(report, 'claude').state).toBe('read');
    expect(state(report, 'codex')).toEqual({ harness: 'codex', state: 'unreadable', reason: "could not list Codex's session records (ENOTDIR)" });
    expect(sums(report, ws, 'claude')).toEqual(counts(1, 0, 0));
    expect(sums(report, ws, 'codex')).toBeUndefined();
  });

  it('a file that cannot be opened is passed over and counted; the others still count', async () => {
    const ws = workspace('ws', 'alpha');
    write(claudeFile('ok'), [claudeLine({ id: 'a', at: NOW - HOUR, input: 1, cwd: ws })]);
    write(claudeFile('locked'), [claudeLine({ id: 'b', at: NOW - HOUR, input: 100, cwd: ws })]);
    write(claudeFile('locked-too'), [claudeLine({ id: 'c', at: NOW - HOUR, input: 100, cwd: ws })]);
    const tokens = reader({
      open: async (name, size) => {
        if (name.includes('locked')) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        const handle = await fs.promises.open(name, 'r');
        return {
          size,
          async read(position, length) {
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, position);
            return buffer.subarray(0, bytesRead);
          },
          close: () => handle.close(),
        };
      },
    });
    await tokens.refresh();
    const report = tokens.report([ws]);
    expect(state(report, 'claude')).toEqual({ harness: 'claude', state: 'read', reason: '2 Claude session files could not be read' });
    expect(sums(report, ws, 'claude')).toEqual(counts(1, 0, 0));
  });
});

describe('Spec 2093 R5 — the listings', () => {
  it('lists only files modified in the window, and a missing root as none', async () => {
    write(claudeFile('new'), [claudeLine({ id: 'a', at: NOW - HOUR })]);
    write(claudeFile('old'), [claudeLine({ id: 'b', at: W - HOUR })], { mtime: W - HOUR });
    write(codexFile('new', ['2026', '11', '20']), [codexMeta(null, NOW)]);
    const claude = await listClaudeTranscripts(claudeDir, W);
    expect(claude.kind === 'listed' && claude.files.map((f) => path.basename(f.file))).toEqual(['new.jsonl']);
    const codex = await listCodexRollouts(codexDir, W);
    expect(codex.kind === 'listed' && codex.files.map((f) => path.basename(f.file))).toEqual(['rollout-new.jsonl']);
    expect(await listClaudeTranscripts(path.join(root, 'absent'), W)).toEqual({ kind: 'listed', files: [] });
  });
});

describe('Spec 2093 R3, R10 — the usage read\'s tokens', () => {
  const time: OwnerTimeReport = { time: { state: 'read', since: null, reason: null }, minutes: [{ path: '/scratch/alpha', minutes: 12 }] };
  const quota: MachineHarnessQuota[] = [];
  const report = (sources: SessionTokensReport['sources'], rows: SessionTokensReport['rows'] = new Map()): SessionTokensReport => ({ sources, asOf: NOW, rows });
  const read = (harness: TokenHarness) => ({ harness, state: 'read' as const, reason: null });

  it('all read: state read, as of the last pass, rows with each source\'s sums joined to the time', () => {
    const rows: SessionTokensReport['rows'] = new Map([
      ['/scratch/alpha', { claude: counts(100, 10, 5), codex: counts(0, 0, 0) }],
      [null, { codex: counts(7, 0, 1) }],
    ]);
    const usage = usageOf(NOW, time, quota, { report: report([read('claude'), read('codex')], rows), opencodeInstalled: false });
    expect(usage.tokens.state).toBe('read');
    expect(usage.tokens.asOf).toBe(iso(NOW));
    expect(usage.tokens.sources).toEqual([read('claude'), read('codex'), { harness: 'gemini', state: 'not-recorded', reason: GEMINI_TOKENS_REASON }]);
    expect(usage.rows).toEqual([
      { path: '/scratch/alpha', tokens: [{ harness: 'claude', input: 100, cachedInput: 10, output: 5 }], minutes: 12 },
      { path: null, tokens: [{ harness: 'codex', input: 7, cachedInput: 0, output: 1 }], minutes: 0 },
    ]);
  });

  it('one source reading: reading; one unreadable beside one read: partial; none read: unreadable', () => {
    const unreadable = (harness: TokenHarness) => ({ harness, state: 'unreadable' as const, reason: 'could not list' });
    const stateOf = (sources: SessionTokensReport['sources']) => usageOf(NOW, time, quota, { report: report(sources), opencodeInstalled: false }).tokens.state;
    expect(stateOf([read('claude'), { harness: 'codex', state: 'reading', reason: null }])).toBe('reading');
    expect(stateOf([unreadable('claude'), read('codex')])).toBe('partial');
    expect(stateOf([unreadable('claude'), unreadable('codex')])).toBe('unreadable');
  });

  it('the reader not running: unreadable, saying so; OpenCode named only when installed', () => {
    const usage = usageOf(NOW, time, quota, { report: null, opencodeInstalled: true });
    expect(usage.tokens.state).toBe('unreadable');
    expect(usage.tokens.asOf).toBeNull();
    expect(usage.tokens.sources.map((s) => [s.harness, s.state, s.reason])).toEqual([
      ['claude', 'unreadable', SESSION_TOKENS_NOT_RUNNING],
      ['codex', 'unreadable', SESSION_TOKENS_NOT_RUNNING],
      ['gemini', 'not-recorded', GEMINI_TOKENS_REASON],
      ['opencode', 'not-recorded', OPENCODE_TOKENS_REASON],
    ]);
  });
});
