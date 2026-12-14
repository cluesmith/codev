/**
 * Issue #2146: `afx interrupt` into a builder at a dialog only a person answers.
 *
 * Tower refuses the ESC (`409 DIALOG_SHOWING`, tested at the route in tower-routes.test.ts); this
 * pins the client half: the real sdk Tower client, answered by a stub transport (never a live
 * Tower), hands the refusal's words through unaltered, `afx interrupt` prints them as its error,
 * and `--force` reaches Tower in the request.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TowerClient as SdkTowerClient } from '@cluesmith/codev-sdk/tower-client';

const requests: Array<Record<string, unknown>> = [];
let answer: { status: number; body: unknown } = { status: 200, body: {} };

const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
  requests.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
});

vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  TowerClient: class extends SdkTowerClient {
    constructor() { super({ port: 1, fetchFn: fetchFn as unknown as typeof fetch }); }
    override probeHealth = async () => ({ state: 'running' as const });
  },
}));

vi.mock('../commands/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/send.js')>()),
  detectWorkspaceRoot: () => '/srv/dialog-fixture/workspace',
  detectCurrentBuilderId: () => null,
  architectSenderId: () => 'architect',
}));

const logged: string[] = [];
vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn((m: string) => logged.push(m)), warn: vi.fn((m: string) => logged.push(m)), error: vi.fn(), debug: vi.fn(),
    success: vi.fn((m: string) => logged.push(m)), header: vi.fn(), kv: vi.fn(), blank: vi.fn(), row: vi.fn(),
  },
  fatal: vi.fn((msg: string) => { throw new Error(`FATAL: ${msg}`); }),
}));

import { interrupt } from '../commands/interrupt.js';

const REFUSAL =
  "Not sent: 'builder-spir-7' is waiting at a Claude Code dialog: it asks which account this session continues under; " +
  'a person must choose in its terminal. … Instead, open its terminal (the Tower dashboard, or \'afx attach\') and let the ' +
  'person answer it there. To send the ESC anyway, repeat with --force.';

describe('Issue #2146 — afx interrupt at a dialog', () => {
  beforeEach(() => {
    requests.length = 0;
    logged.length = 0;
  });

  it("prints Tower's refusal as its error, word for word, and sends no force it was not given", async () => {
    answer = { status: 409, body: { error: 'DIALOG_SHOWING', message: REFUSAL } };
    await expect(interrupt({ builder: 'spir-7' })).rejects.toThrow(`FATAL: ${REFUSAL}`);
    expect(requests).toHaveLength(1);
    expect((requests[0].options as Record<string, unknown>).escape).toBe(true);
    expect((requests[0].options as Record<string, unknown>).force).toBeUndefined();
    expect(logged.some((line) => line.startsWith('Interrupt (ESC) sent'))).toBe(false);
  });

  it('--force asks Tower to write it anyway', async () => {
    answer = { status: 200, body: { ok: true, resolvedTo: 'builder-spir-7', delivered: true } };
    await interrupt({ builder: 'spir-7', force: true });
    expect((requests[0].options as Record<string, unknown>).force).toBe(true);
    expect(logged).toContain('Interrupt (ESC) sent to builder-spir-7');
  });

  // Issue #2290: whether the Enter followed is Tower's answer, never assumed. An older Tower says nothing
  // and always wrote it.
  it.each([
    ['sent', { enterSent: true }, 'Enter followed the ESC'],
    ['an older Tower', {}, 'Enter followed the ESC'],
    ['not sent', { enterSent: false }, 'No Enter followed the ESC: after it, Tower saw no input box on builder-spir-7\'s screen'],
  ])('says what became of the Enter: %s', async (_what, field, words) => {
    answer = { status: 200, body: { ok: true, resolvedTo: 'builder-spir-7', ...field } };
    await interrupt({ builder: 'spir-7' });
    expect(logged.filter(line => line.includes('Enter followed'))).toEqual([expect.stringContaining(words)]);
  });

  it('says nothing of an Enter with --no-enter', async () => {
    answer = { status: 200, body: { ok: true, resolvedTo: 'builder-spir-7' } };
    await interrupt({ builder: 'spir-7', noEnter: true });
    expect(logged.filter(line => line.includes('Enter'))).toEqual([]);
  });
});
