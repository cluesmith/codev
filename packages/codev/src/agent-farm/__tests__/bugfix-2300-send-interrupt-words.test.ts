/**
 * Issue #2300: what `afx send --interrupt` prints when Tower sent nothing, or sent its first key alone.
 *
 * What Tower writes and answers is tested at the route (tower-routes.test.ts); this pins the client half:
 * the real sdk Tower client, answered by a stub transport (never a live Tower), hands the words through
 * unaltered, and the command prints them.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TowerClient as SdkTowerClient } from '@cluesmith/codev-sdk/tower-client';

const requests: Array<{ options: Record<string, unknown> }> = [];
let answer: { status: number; body: unknown } = { status: 200, body: {} };

const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
  requests.push(JSON.parse(String(init?.body ?? '{}')) as { options: Record<string, unknown> });
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
});

vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  TowerClient: class extends SdkTowerClient {
    constructor() { super({ port: 1, fetchFn: fetchFn as unknown as typeof fetch }); }
    override isRunning = async () => true;
    override probeHealth = async () => ({ state: 'running' as const });
  },
}));

vi.mock('../state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../state.js')>()),
  loadState: () => ({ architect: null, builders: [{ id: 'builder-spir-7' }, { id: 'builder-spir-8' }], utils: [], annotations: [] }),
}));

const logged: string[] = [];
vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn((m: string) => logged.push(`info: ${m}`)), warn: vi.fn((m: string) => logged.push(`warn: ${m}`)), error: vi.fn((m: string) => logged.push(`error: ${m}`)),
    debug: vi.fn(), success: vi.fn((m: string) => logged.push(`ok: ${m}`)), header: vi.fn(), kv: vi.fn(), blank: vi.fn(), row: vi.fn(),
  },
  fatal: vi.fn((msg: string) => { throw new Error(`FATAL: ${msg}`); }),
}));

import { send } from '../commands/send.js';
import { interruptRefusedNote, notWrittenNote } from '../servers/interrupt-enter.js';

describe('Issue #2300 — afx send --interrupt', () => {
  // Outside any worktree, so the sender is not looked up as a builder.
  const from = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'codev-2300-'));
  beforeAll(() => process.chdir(dir));
  afterAll(() => {
    process.chdir(from);
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    requests.length = 0;
    logged.length = 0;
  });

  it.each(['no-box', 'no-profile'] as const)('nothing sent (%s): the refusal is the error, word for word', async saw => {
    const words = interruptRefusedNote('builder-spir-7', saw);
    answer = { status: 409, body: { error: 'NO_INPUT_BOX', message: words } };
    await expect(send({ builder: 'builder-spir-7', message: 'stop', interrupt: true })).rejects.toThrow(`FATAL: ${words}`);
    expect(logged.some(line => line.startsWith('ok:'))).toBe(false);
  });

  it('the Ctrl+C sent and the message not: held, and why, never delivered', async () => {
    const note = notWrittenNote('builder-spir-7', 'ctrl-c', 'no-box');
    answer = { status: 200, body: { ok: true, resolvedTo: 'builder-spir-7', delivered: false, held: true, reason: 'busy', detail: 'user-text', mailboxId: 'm1', interruptNote: note } };
    expect(await send({ builder: 'builder-spir-7', message: 'stop', interrupt: true })).toBe('held');
    expect(logged[0]).toContain('info: Message held for builder-spir-7 (busy:user-text) — message id m1');
    expect(logged[1]).toBe(`warn: ${note}`);
    expect(logged.some(line => line.startsWith('ok:'))).toBe(false);
  });

  it('--all says so for each builder it happened to', async () => {
    const note = notWrittenNote('builder-spir-7', 'esc', 'ask');
    answer = { status: 200, body: { ok: true, resolvedTo: 'x', delivered: false, held: true, reason: 'busy', interruptNote: note } };
    expect(await send({ all: true, builder: 'stop', interrupt: true })).toBe('held');
    expect(logged.filter(line => line === `warn: ${note}`)).toHaveLength(2);
  });

  it.each<[string, { all?: boolean; builder: string; message?: string }, number]>([
    ['one send', { builder: 'builder-spir-7', message: 'stop' }, 1],
    ['--all', { all: true, builder: 'stop' }, 2],
  ])('--json, %s: the object alone on stdout, the words on stderr', async (_what, options, times) => {
    const note = notWrittenNote('builder-spir-7', 'ctrl-c', 'no-box');
    answer = { status: 200, body: { ok: true, resolvedTo: 'builder-spir-7', delivered: false, held: true, reason: 'busy', detail: 'user-text', mailboxId: 'm1', interruptNote: note } };
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(await send({ ...options, interrupt: true, json: true })).toBe('held');
      const stdout = [...out.mock.calls, ...written.mock.calls].map(([text]) => String(text)).join('');
      expect(stdout).toContain('"outcome":"held"');
      expect(stdout).not.toContain(note);
      expect(err.mock.calls.filter(([text]) => text === note)).toHaveLength(times);
    } finally {
      for (const spy of [err, out, written]) spy.mockRestore();
    }
  });

  it('--force reaches Tower', async () => {
    answer = { status: 200, body: { ok: true, resolvedTo: 'builder-spir-7', delivered: true } };
    await send({ builder: 'builder-spir-7', message: 'stop', interrupt: true, force: true });
    expect(requests[0].options).toMatchObject({ interrupt: true, force: true });
  });
});
