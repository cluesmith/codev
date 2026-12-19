/**
 * Issue #2263 — `--json` on `afx send`, `afx peer list`, `afx peer show` and `afx inbox`.
 *
 * Each command runs through the real CLI (`runAgentFarm`) against a fake Tower client: nothing here
 * reaches a live Tower, Codev Cloud or another Tower. What is proven, per command and per outcome it
 * documents: stdout carries exactly one JSON object and nothing else, the exit is what it is without
 * `--json`, and a command that cannot answer prints `{ "error": … }` and exits 1. The contract block
 * pins every field name and code: renaming or removing one fails it.
 */

import { describe, it, expect, vi, beforeEach, afterEach, expectTypeOf } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ResolveError } from '../servers/tower-messages.js';
import {
  PEER_REACH_ANSWERS,
  PEER_SENDER_CHECKS,
  REMOTE_HELD_ON_FAULT_CODE,
  REMOTE_REASON_CODES,
  SEND_JSON_OUTCOMES,
  SEND_REFUSAL_CODES,
  UNVERIFIED_CAUSES,
  type HeldMailReason,
  type PeerAnswerReason,
  type PeerCoordinatorResponse,
  type PeerGrantView,
  type PeerListedTowerView,
  type PeerOutboxMessage,
  type PeerTowersResponse,
  type RemoteReasonCode,
  type SendRefusalCode,
} from '@cluesmith/codev-types';

const sendMessageMock = vi.fn();
const isRunningMock = vi.fn(async () => true);
const getLivenessMock = vi.fn();
const getPeerTowersMock = vi.fn();
const getPeerShowMock = vi.fn();
const requestMock = vi.fn();
const loadStateMock = vi.fn();

vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tower-client.js')>();
  class FakeTowerClient {
    isRunning = isRunningMock;
    probeHealth = async () => ((await isRunningMock()) ? { state: 'running' } : { state: 'not-running' });
    sendMessage = sendMessageMock;
    getLiveness = getLivenessMock;
    getPeerTowers = getPeerTowersMock;
    getPeerShow = getPeerShowMock;
    request = requestMock;
  }
  return { ...actual, TowerClient: FakeTowerClient, getTowerClient: () => new FakeTowerClient() };
});

vi.mock('../state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../state.js')>()),
  loadState: (ws: string) => loadStateMock(ws),
}));

import { runAgentFarm } from '../cli.js';
import { SENDER_CHECK_ORDER } from '../peer/contract.js';

const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const STUDIO = '01JSTUD10000000000000000AA';

let out: string[];
let err: string[];

/** The one object on stdout: one line, and nothing else written there. */
function printed(): Record<string, unknown> {
  const lines = out.join('').split('\n').filter((line) => line !== '');
  expect(lines, `stdout was: ${out.join('')}`).toHaveLength(1);
  return JSON.parse(lines[0]) as Record<string, unknown>;
}

const origCwd = process.cwd();
const savedEnv = { ...process.env };
let dir: string;

beforeEach(() => {
  vi.clearAllMocks();
  isRunningMock.mockResolvedValue(true);
  loadStateMock.mockReturnValue({ builders: [], architects: [], utils: [], annotations: [] });
  // A neutral directory and no agent identity, so the sender resolves as a plain `architect` (#1094).
  dir = mkdtempSync(join(tmpdir(), 'afx-json-2263-'));
  process.chdir(dir);
  delete process.env.CODEV_BUILDER_WORKTREE;
  delete process.env.CODEV_ARCHITECT_NAME;
  delete process.env.CODEV_MACHINE_MANAGER;
  delete process.env.CODEV_SITE_MANAGER;
  out = [];
  err = [];
  const capture = (into: string[]) => ((chunk: unknown) => {
    into.push(String(chunk));
    return true;
  }) as never;
  vi.spyOn(process.stdout, 'write').mockImplementation(capture(out));
  vi.spyOn(process.stderr, 'write').mockImplementation(capture(err));
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(`${a.map(String).join(' ')}\n`));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(`${a.map(String).join(' ')}\n`));
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code}) under --json: the object may be lost`);
  }) as never);
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(origCwd);
  process.env = { ...savedEnv };
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = undefined;
});

// ===========================================================================
// The contract: field names and codes
// ===========================================================================

describe('the contract (field names and codes are not renamed or removed)', () => {
  it('lists the outcomes, the reach answers and the codes', () => {
    expect(SEND_JSON_OUTCOMES).toEqual(['delivered', 'scheduled', 'held', 'unverified', 'refused', 'unknown']);
    expect(PEER_REACH_ANSWERS).toEqual(['yes', 'no', 'unknown']);
    expect(UNVERIFIED_CAUSES).toEqual(['no-echo', 'input-raced', 'submit-wait-ceiling-expired', 'not-submitted']);
    expect(REMOTE_HELD_ON_FAULT_CODE).toBe('REMOTE_HELD_ON_FAULT');
    expect(SEND_REFUSAL_CODES).toEqual([
      'MALFORMED_ADDRESS', 'INVALID_PARAMS', 'NOT_FOUND', 'AMBIGUOUS', 'REFUSED', 'LOCAL_ADDRESS_ONLY', 'MESSAGE_TOO_LARGE',
      'REQUEST_TOO_LARGE', 'TERMINAL_NOT_WRITABLE', 'DIALOG_SHOWING', 'NO_INPUT_BOX', 'STOPPED_IMPORTED', 'REMOTE_REFUSED',
    ]);
    expect(REMOTE_REASON_CODES).toEqual([
      'address', 'remote-off', 'not-connected', 'not-registered', 'no-relay', 'option-not-allowed', 'too-large', 'unknown-tower',
      'builder-rule', 'rate-limited', 'malformed', 'registration-changed', 'invalid-answer', 'cloud-unreachable', 'no-grant',
      'no-such-agent', 'not-addressable', 'expired', 'clock-skew', 'unsupported-version', 'mismatch', 'dismissed', 'busy',
      'peer-too-old', 'unauthenticated', 'peer-unsupported', 'cloud-error', 'tower-error', 'tower-offline', 'no-answer', 'queued', 'not-verified',
    ]);
  });

  it("is the sender's own list of its checks, not a copy of it", () => {
    expect(SENDER_CHECK_ORDER).toBe(PEER_SENDER_CHECKS);
  });

  it('covers every reason the wire contract can answer with', () => {
    expectTypeOf<Exclude<PeerAnswerReason, RemoteReasonCode | HeldMailReason>>().toEqualTypeOf<never>();
  });

  it('lists every code /api/send refuses with', () => {
    // The resolvers' codes, at compile time; `NO_CONTEXT` goes on the wire as `INVALID_PARAMS`.
    type ResolveWireCode = Exclude<ResolveError['code'], 'NO_CONTEXT'> | 'INVALID_PARAMS';
    expectTypeOf<Exclude<ResolveWireCode, SendRefusalCode>>().toEqualTypeOf<never>();
    // The codes the send route and its stopped-import refusal write as literals.
    const routes = readFileSync(fileURLToPath(new URL('../servers/tower-routes.ts', import.meta.url)), 'utf8');
    const body = (name: string): string => {
      const start = routes.indexOf(`function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const rest = routes.slice(start + 1);
      return rest.slice(0, rest.search(/\n(export )?(async )?function /));
    };
    const written = [...['handleSend', 'refusedAsStoppedImported'].map(body).join('\n').matchAll(/error: '([A-Z_]+)'/g)].map((m) => m[1]);
    expect(written).toEqual(expect.arrayContaining(['INVALID_PARAMS', 'NOT_FOUND', 'STOPPED_IMPORTED']));
    expect(written.filter((code) => !(SEND_REFUSAL_CODES as readonly string[]).includes(code))).toEqual([]);
  });
});

// ===========================================================================
// afx send --json
// ===========================================================================

/** In the order the docs show them. */
const SEND_KEYS = ['to', 'resolvedTo', 'outcome', 'reason', 'detail', 'messageId', 'remote'];
const REMOTE_KEYS = ['tower', 'heldWhere', 'ahead', 'duplicate', 'refusedBy', 'retryAfterSec'].sort();

const delivered = { ok: true, resolvedTo: 'builder-spir-42', delivered: true, held: false, bodyLength: 5, mailboxId: 'm-1' };

describe('afx send --json', () => {
  it.each([
    ['delivered', delivered, { outcome: 'delivered', reason: null, detail: null }, undefined],
    ['scheduled', { ok: true, resolvedTo: 'builder-spir-42', scheduled: true, mailboxId: 'm-1' }, { outcome: 'scheduled', reason: null }, undefined],
    [
      'held (busy, with the gate detail)',
      { ok: true, resolvedTo: 'builder-spir-42', delivered: false, held: true, reason: 'busy', detail: 'user-text', mailboxId: 'm-1' },
      { outcome: 'held', reason: 'busy', detail: 'user-text' },
      undefined,
    ],
    [
      'held (no live terminal)',
      { ok: true, resolvedTo: 'builder-spir-42', delivered: false, held: true, reason: 'no-live-pty', mailboxId: 'm-1' },
      { outcome: 'held', reason: 'no-live-pty', detail: null },
      undefined,
    ],
    ['unverified (input raced)', { ...delivered, verified: true, unverifiedCause: 'input-raced' }, { outcome: 'unverified', reason: 'input-raced' }, undefined],
    ['unverified (header not seen)', { ...delivered, verified: false }, { outcome: 'unverified', reason: 'no-echo' }, undefined],
    [
      'unverified (not serialized)',
      { ...delivered, degraded: true, degradedReason: 'submit-wait-ceiling-expired' },
      { outcome: 'unverified', reason: 'submit-wait-ceiling-expired' },
      undefined,
    ],
    [
      'refused (Tower code)',
      { ok: false, error: "Builder 'spir-42' not found", errorCode: 'NOT_FOUND' },
      { outcome: 'refused', reason: 'NOT_FOUND', resolvedTo: null, messageId: null },
      1,
    ],
    ['unknown (no answer)', { ok: false, error: 'Request timeout' }, { outcome: 'unknown', reason: null, messageId: null }, 1],
  ])('%s', async (_name, result, expected, exit) => {
    sendMessageMock.mockResolvedValue(result);
    await runAgentFarm(['send', 'spir-42', 'hello', '--json']);
    const json = printed();
    expect(Object.keys(json)).toEqual(SEND_KEYS);
    expect(json).toMatchObject({ to: 'spir-42', remote: null, ...expected });
    if (result.ok) expect(json).toMatchObject({ resolvedTo: 'builder-spir-42', messageId: 'm-1' });
    // The exit is what it is without --json: 1 for one failed send, else 0.
    expect(process.exitCode).toBe(exit);
  });

  it('keeps --exit-code: a held message exits 3', async () => {
    sendMessageMock.mockResolvedValue({ ok: true, resolvedTo: 'b', held: true, reason: 'busy', mailboxId: 'm-1' });
    await runAgentFarm(['send', 'spir-42', 'hello', '--json', '--exit-code']);
    expect(printed()).toMatchObject({ outcome: 'held' });
    expect(process.exitCode).toBe(3);
  });

  const TO = 'afx://studio/codev:architect:main';
  const RESOLVED = 'afx://studio/codev:architect:main';

  it.each([
    [
      'delivered there',
      { ok: true, resolvedTo: RESOLVED, delivered: true, held: false, mailboxId: 'm-2', remote: { peer: 'studio', duplicate: false } },
      { outcome: 'delivered', reason: null, messageId: 'm-2' },
      { tower: 'studio', heldWhere: null, ahead: null, duplicate: false, refusedBy: null, retryAfterSec: null },
    ],
    [
      'held there for release',
      { ok: true, resolvedTo: RESOLVED, held: true, reason: 'held-for-release', mailboxId: 'm-2', remote: { peer: 'studio', heldWhere: 'recipient', duplicate: false } },
      { outcome: 'held', reason: 'held-for-release' },
      { tower: 'studio', heldWhere: 'recipient', duplicate: false },
    ],
    [
      'held here, the Tower offline',
      { ok: true, resolvedTo: RESOLVED, held: true, reason: 'tower-offline', mailboxId: 'm-2', remote: { peer: 'studio', heldWhere: 'this-tower', ahead: 2 } },
      { outcome: 'held', reason: 'tower-offline' },
      { tower: 'studio', heldWhere: 'this-tower', ahead: 2, duplicate: null },
    ],
    [
      'held here on a fault',
      { ok: false, error: 'Message stored and held on this Tower…', errorCode: 'REMOTE_HELD_ON_FAULT', mailboxId: 'm-2', remote: { peer: 'studio', heldWhere: 'this-tower' } },
      { outcome: 'held', reason: 'REMOTE_HELD_ON_FAULT', messageId: 'm-2' },
      { tower: 'studio', heldWhere: 'this-tower', refusedBy: null },
    ],
    [
      'refused by that Tower, with no grant',
      {
        ok: false,
        error: 'studio refused…',
        errorCode: 'REMOTE_REFUSED',
        refusal: { refusedBy: 'peer', reason: 'no-grant', retryAfterSec: null, mailboxId: null, peer: 'studio', detail: 'ask the owner' },
      },
      { outcome: 'refused', reason: 'no-grant', messageId: null },
      { tower: 'studio', refusedBy: 'peer', retryAfterSec: null, heldWhere: null },
    ],
    [
      'refused here, remote messaging off',
      {
        ok: false,
        error: 'Remote messaging is off…',
        errorCode: 'REMOTE_REFUSED',
        refusal: { refusedBy: 'this-tower', reason: 'remote-off', retryAfterSec: null, mailboxId: null, peer: null, detail: null },
      },
      { outcome: 'refused', reason: 'remote-off' },
      { tower: null, refusedBy: 'this-tower' },
    ],
    [
      'no answer',
      { ok: false, error: 'Request timeout' },
      { outcome: 'unknown', reason: null },
      { tower: null, heldWhere: null, ahead: null, duplicate: null, refusedBy: null, retryAfterSec: null },
    ],
  ])('to another Tower: %s', async (_name, result, expected, remote) => {
    sendMessageMock.mockResolvedValue(result);
    await runAgentFarm(['send', TO, 'hello', '--json']);
    const json = printed();
    expect(json).toMatchObject({ to: TO, ...expected });
    expect(Object.keys(json.remote as object).sort()).toEqual(REMOTE_KEYS);
    expect(json.remote).toMatchObject(remote);
    // Never the receiving Tower's words: only codes.
    expect(JSON.stringify(json)).not.toContain('ask the owner');
    expect(process.exitCode).toBe(result.ok ? undefined : 1);
  });

  it('a refusal by another Tower without its reason is { error }, never a refused without its code', async () => {
    sendMessageMock.mockResolvedValue({ ok: false, error: 'studio refused the message.', errorCode: 'REMOTE_REFUSED' });
    await runAgentFarm(['send', TO, 'hello', '--json']);
    expect(printed()).toEqual({ error: 'studio refused the message.' });
    expect(process.exitCode).toBe(1);
  });

  it('--all prints one entry per builder, and exits as without --json', async () => {
    loadStateMock.mockReturnValue({ builders: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], architects: [], utils: [], annotations: [] });
    sendMessageMock
      .mockResolvedValueOnce({ ...delivered, resolvedTo: 'a' })
      .mockResolvedValueOnce({ ok: true, resolvedTo: 'b', held: true, reason: 'busy', detail: 'no-composer-marker', mailboxId: 'm-b' })
      .mockResolvedValueOnce({ ok: false, error: 'boom', errorCode: 'NOT_FOUND' });
    await runAgentFarm(['send', '--all', 'hello', '--json']);
    const json = printed();
    expect(Object.keys(json)).toEqual(['results']);
    expect(json.results).toEqual([
      { to: 'a', resolvedTo: 'a', outcome: 'delivered', reason: null, detail: null, messageId: 'm-1', remote: null },
      { to: 'b', resolvedTo: 'b', outcome: 'held', reason: 'busy', detail: 'no-composer-marker', messageId: 'm-b', remote: null },
      { to: 'c', resolvedTo: null, outcome: 'refused', reason: 'NOT_FOUND', detail: null, messageId: null, remote: null },
    ]);
    // A failed recipient of --all exits 0 without --exit-code, as it always has.
    expect(process.exitCode).toBeUndefined();
  });

  it('--all with no builders prints no entries, and says why on stderr', async () => {
    await runAgentFarm(['send', '--all', 'hello', '--json']);
    expect(printed()).toEqual({ results: [] });
    expect(err.join('')).toContain('No active builders found.');
  });

  it('prints { error } and exits 1 when there is no message to send', async () => {
    await runAgentFarm(['send', 'spir-42', '--json']);
    expect(printed()).toEqual({ error: expect.stringContaining('No message provided') });
    expect(process.exitCode).toBe(1);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('prints { error } and exits 1 when Tower is not running', async () => {
    isRunningMock.mockResolvedValue(false);
    await runAgentFarm(['send', 'spir-42', 'hello', '--json']);
    expect(printed()).toEqual({ error: expect.any(String) });
    expect(process.exitCode).toBe(1);
  });

  it('prints { error } and exits 1 for a bad --retry', async () => {
    await runAgentFarm(['send', 'spir-42', 'hello', '--json', '--retry', '-1']);
    expect(printed()).toEqual({ error: "--retry '-1': must be a non-negative integer" });
    expect(process.exitCode).toBe(1);
  });

  it('prints { error } and exits 1 for a bad --delay', async () => {
    await runAgentFarm(['send', 'spir-42', 'hello', '--json', '--delay', 'abc']);
    expect(printed()).toEqual({ error: expect.stringContaining("--delay 'abc'") });
    expect(process.exitCode).toBe(1);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('--all gives a recipient whose send threw as unknown: there is no answer to read', async () => {
    loadStateMock.mockReturnValue({ builders: [{ id: 'a' }, { id: 'b' }], architects: [], utils: [], annotations: [] });
    sendMessageMock.mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValueOnce({ ...delivered, resolvedTo: 'b' });
    await runAgentFarm(['send', '--all', 'hello', '--json']);
    expect(printed()).toEqual({
      results: [
        { to: 'a', resolvedTo: null, outcome: 'unknown', reason: null, detail: null, messageId: null, remote: null },
        { to: 'b', resolvedTo: 'b', outcome: 'delivered', reason: null, detail: null, messageId: 'm-1', remote: null },
      ],
    });
  });

  it('prints { error } when an older Tower cannot read the address form, never a not-found', async () => {
    sendMessageMock.mockResolvedValue({ ok: false, error: 'not found', errorCode: 'NOT_FOUND' });
    getLivenessMock.mockResolvedValue({ ok: false, unknownRoute: true, error: '404' });
    await runAgentFarm(['send', 'other:architect:review', 'hello', '--json']);
    expect(printed()).toEqual({ error: expect.stringContaining('older than this CLI') });
    expect(process.exitCode).toBe(1);
  });

  it('prints nothing on stdout but the object without --json either way unchanged', async () => {
    sendMessageMock.mockResolvedValue(delivered);
    await runAgentFarm(['send', 'spir-42', 'hello']);
    expect(out.join('')).toContain('Message delivered to builder-spir-42');
    expect(out.join('')).not.toContain('{');
  });
});

// ===========================================================================
// afx peer list --json
// ===========================================================================

const mailGrant: PeerGrantView = {
  subject: 'tower',
  peerTowerId: STUDIO,
  peerName: 'studio',
  coordinatorNow: null,
  capability: 'mail',
  scope: 'architect',
  mode: 'deliver',
  workspacePath: '/work/codev',
  workspaceName: 'codev',
  architect: 'main',
  recipient: 'codev:architect:main',
  reaches: null,
  matchesNothing: null,
  createdAt: T0,
  updatedAt: T0,
};

function listedTower(overrides: Partial<PeerListedTowerView> = {}): PeerListedTowerView {
  return {
    towerId: STUDIO,
    name: 'studio',
    online: true,
    protocols: [1],
    remoteMessaging: 'on',
    mayMessage: [mailGrant],
    mayRead: [],
    coordinator: false,
    asCoordinator: null,
    marks: [],
    ...overrides,
  };
}

/** The account's coordinator as Tower gives it with the list (Spec 2402). */
const COORDINATOR: PeerCoordinatorResponse = {
  coordinator: { state: 'named', towerId: '01JMBP000000000000000000AA', name: 'mbp' },
  listedAt: T0,
  registration: { serverUrl: 'https://cloud.example', towerId: '01JSELF0000000000000000AAA' },
  towerName: 'laptop',
  remoteMessaging: 'on',
  access: { why: 'connecting', since: null },
  may: { message: 'every architect here', read: true, readDecisions: true },
  maySentence: 'may message every architect here and read this Tower',
  sentence:
    "The account's coordinator (now mbp) may message every architect here and read this Tower: by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny",
};

function towers(overrides: Partial<PeerTowersResponse> = {}, tower = listedTower()): PeerTowersResponse {
  return {
    remoteMessaging: 'on',
    towerName: 'laptop',
    tunnel: 'up',
    relay: { state: 'available', why: null },
    listing: { fresh: true, refreshedAt: T0, problem: null, retryAfterSec: null },
    towers: [tower],
    clockSkewSince: null,
    coordinator: COORDINATOR,
    ...overrides,
  };
}

describe('afx peer list --json', () => {
  async function list(answer: PeerTowersResponse): Promise<Record<string, unknown>> {
    getPeerTowersMock.mockResolvedValue({ ok: true, result: answer });
    await runAgentFarm(['peer', 'list', '--json']);
    return printed();
  }

  it("prints Tower's answer, each Tower with its grants and their scope, and whether its architects can be reached", async () => {
    const json = await list(towers());
    expect(Object.keys(json).sort()).toEqual(
      ['remoteMessaging', 'towerName', 'tunnel', 'relay', 'listing', 'towers', 'clockSkewSince', 'coordinator'].sort(),
    );
    expect(json.coordinator).toEqual(COORDINATOR);
    const [tower] = json.towers as Record<string, unknown>[];
    expect(Object.keys(tower).sort()).toEqual(
      ['towerId', 'name', 'online', 'protocols', 'remoteMessaging', 'mayMessage', 'mayRead', 'coordinator', 'asCoordinator', 'marks', 'architects'].sort(),
    );
    expect(tower.mayMessage).toEqual([mailGrant]);
    // Its grants are known only by asking it: never yes.
    expect(tower.architects).toEqual({ reach: 'unknown', reason: null, by: null });
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ['remote messaging off here', towers({ remoteMessaging: 'off' }), { reach: 'no', reason: 'remote-off', by: 'this-tower' }],
    [
      'not connected to Codev Cloud',
      towers({ listing: { fresh: false, refreshedAt: null, problem: 'not-connected', retryAfterSec: null } }),
      { reach: 'no', reason: 'not-connected', by: 'this-tower' },
    ],
    [
      'its registration removed',
      towers({ listing: { fresh: false, refreshedAt: T0, problem: 'not-registered', retryAfterSec: null } }),
      { reach: 'no', reason: 'not-registered', by: 'this-tower' },
    ],
    ['a cloud with no relay', towers({ relay: { state: 'none', why: 'stated-none' } }), { reach: 'no', reason: 'no-relay', by: 'this-tower' }],
    ["that Tower's switch off", towers({}, listedTower({ remoteMessaging: 'off' })), { reach: 'no', reason: 'remote-off', by: 'peer' }],
    ["that Tower's switch not known", towers({}, listedTower({ remoteMessaging: 'unknown' })), { reach: 'unknown', reason: null, by: null }],
  ])('%s', async (_name, answer, architects) => {
    const json = await list(answer);
    expect((json.towers as Record<string, unknown>[])[0].architects).toEqual(architects);
  });

  it('gives a field an older Tower leaves out as null, never a guess', async () => {
    const older = { ...towers(), towers: [{ ...listedTower() }] } as Record<string, unknown> & PeerTowersResponse;
    delete (older as Partial<PeerTowersResponse>).clockSkewSince;
    delete (older as Partial<PeerTowersResponse>).coordinator;
    for (const field of ['mayRead', 'coordinator', 'asCoordinator', 'marks'] as const) delete (older.towers[0] as Partial<PeerListedTowerView>)[field];
    const json = await list(older);
    expect(json).toMatchObject({ clockSkewSince: null, coordinator: null });
    expect((json.towers as unknown[])[0]).toMatchObject({ mayRead: null, coordinator: null, asCoordinator: null, marks: null });
  });

  it('prints { error } and exits 1 for a Tower older than the peer list', async () => {
    getPeerTowersMock.mockResolvedValue({ ok: false, status: 404, error: 'Not found', unknownRoute: true });
    await runAgentFarm(['peer', 'list', '--json']);
    expect(printed()).toEqual({ error: expect.stringContaining('has no peer list') });
    expect(process.exitCode).toBe(1);
  });

  it('prints { error } and exits 1 when Tower is not running', async () => {
    getPeerTowersMock.mockResolvedValue({ ok: false, status: 0, error: 'refused', notRunning: true });
    await runAgentFarm(['peer', 'list', '--json']);
    expect(printed()).toEqual({ error: 'Tower is not running. Start it with: afx tower start' });
    expect(process.exitCode).toBe(1);
  });
});

// ===========================================================================
// afx peer show --json
// ===========================================================================

const SHOW_KEYS = ['asked', 'towerId', 'tower', 'answered', 'addresses', 'truncated', 'reads', 'architects', 'manager', 'retryAfterSec'].sort();

describe('afx peer show --json', () => {
  async function show(outcome: unknown): Promise<Record<string, unknown>> {
    getPeerShowMock.mockResolvedValue(outcome);
    await runAgentFarm(['peer', 'show', 'studio', '--json']);
    return printed();
  }
  const answered = (addresses: { address: string; live: boolean }[], truncated = false, reads: unknown = ['machine']) => ({
    ok: true,
    result: { tower: { towerId: STUDIO, name: 'studio' }, addresses, truncated, reads },
  });

  it('yes: an address it answered names an architect', async () => {
    const json = await show(
      answered([
        { address: 'afx://studio/codev:architect:main', live: true },
        { address: 'afx://studio/codev:spir-42', live: false },
      ]),
    );
    expect(Object.keys(json).sort()).toEqual(SHOW_KEYS);
    expect(json).toEqual({
      asked: 'studio',
      towerId: STUDIO,
      tower: 'studio',
      answered: true,
      addresses: [
        { address: 'afx://studio/codev:architect:main', live: true, architect: true },
        { address: 'afx://studio/codev:spir-42', live: false, architect: false },
      ],
      truncated: false,
      reads: ['machine'],
      architects: { reach: 'yes', reason: null, by: null },
      // This Tower's response has no `manager`: it is older than the field.
      manager: null,
      retryAfterSec: null,
    });
    expect(process.exitCode).toBeUndefined();
  });

  it('manager (Issue #2105): the Machine Manager is the last address, not an architect, and yes', async () => {
    const outcome = answered([
      { address: 'afx://studio/codev:spir-42', live: true },
      { address: 'afx://studio/manager', live: false },
    ]);
    (outcome.result as Record<string, unknown>).manager = { reach: 'yes', live: false };
    const json = await show(outcome);
    expect(Object.keys(json).sort()).toEqual(SHOW_KEYS);
    expect(json.addresses).toEqual([
      { address: 'afx://studio/codev:spir-42', live: true, architect: false },
      { address: 'afx://studio/manager', live: false, architect: false },
    ]);
    expect(json.manager).toEqual({ reach: 'yes', reason: null, by: null });
    // Existing fields are unchanged by it: no address names an architect.
    expect(json.architects).toEqual({ reach: 'no', reason: 'no-grant', by: 'peer' });
  });

  it.each([
    ['no-grant', { reach: 'no', reason: 'no-grant' }],
    ['no-such-agent', { reach: 'no', reason: 'no-such-agent' }],
    ['peer-too-old (an answer without the field)', { reach: 'no', reason: 'peer-too-old' }],
  ])('manager (Issue #2105): no, %s, by the peer', async (_name, manager) => {
    const outcome = answered([{ address: 'afx://studio/codev:architect', live: true }]);
    (outcome.result as Record<string, unknown>).manager = manager;
    const json = await show(outcome);
    expect(json.manager).toEqual({ ...manager, by: 'peer' });
    expect(json.architects).toEqual({ reach: 'yes', reason: null, by: null });
  });

  it('no (no-grant): no address names an architect, and the list is whole', async () => {
    const json = await show(answered([{ address: 'afx://studio/codev:spir-42', live: true }]));
    expect(json.architects).toEqual({ reach: 'no', reason: 'no-grant', by: 'peer' });
  });

  it('unknown: none does in a list that Tower trimmed', async () => {
    const json = await show(answered([{ address: 'afx://studio/codev:spir-42', live: true }], true));
    expect(json.architects).toEqual({ reach: 'unknown', reason: null, by: null });
  });

  it('reads is null when that Tower did not say', async () => {
    const outcome = answered([]);
    delete (outcome.result as { reads?: unknown }).reads;
    expect((await show(outcome)).reads).toBeNull();
  });

  const refused = (refusedBy: string, reason: string, retryAfterSec: number | null = null) => ({
    ok: false,
    status: 403,
    error: `Refused: ${reason}.`,
    errorCode: 'REMOTE_REFUSED',
    refusal: { refusedBy, reason, retryAfterSec, mailboxId: null, peer: 'studio', detail: null },
  });

  it.each([
    ['offline', refused('cloud', 'tower-offline'), { reach: 'unknown', reason: 'tower-offline', by: 'cloud' }, null],
    ['limited', refused('peer', 'rate-limited', 30), { reach: 'unknown', reason: 'rate-limited', by: 'peer' }, 30],
    ['clocks apart', refused('peer', 'clock-skew'), { reach: 'unknown', reason: 'clock-skew', by: 'peer' }, null],
    ['its switch off', refused('peer', 'remote-off'), { reach: 'no', reason: 'remote-off', by: 'peer' }, null],
    ['this switch off', refused('this-tower', 'remote-off'), { reach: 'no', reason: 'remote-off', by: 'this-tower' }, null],
    ['not one of mine', refused('this-tower', 'unknown-tower'), { reach: 'no', reason: 'unknown-tower', by: 'this-tower' }, null],
  ])('a refusal is an answer too (%s), and exits 1 as without --json', async (_name, outcome, architects, retryAfterSec) => {
    const json = await show(outcome);
    expect(Object.keys(json).sort()).toEqual(SHOW_KEYS);
    expect(json).toEqual({
      asked: 'studio',
      towerId: null,
      tower: 'studio',
      answered: false,
      addresses: null,
      truncated: null,
      reads: null,
      architects,
      // Issue #2105: a refusal says the same of the Machine Manager.
      manager: architects,
      retryAfterSec,
    });
    expect(err.join('')).toContain('Refused:');
    expect(process.exitCode).toBe(1);
  });

  it('prints { error } for a refusal without its code: half an answer is none', async () => {
    const json = await show({ ok: false, status: 403, error: 'Refused.', errorCode: 'REMOTE_REFUSED' });
    expect(json).toEqual({ error: 'Refused.' });
    expect(process.exitCode).toBe(1);
  });

  it('prints { error } for a Tower older than the query', async () => {
    const json = await show({ ok: false, status: 404, error: 'Not found', unknownRoute: true });
    expect(json).toEqual({ error: expect.stringContaining('cannot ask another Tower what runs there') });
    expect(process.exitCode).toBe(1);
  });
});

// ===========================================================================
// afx inbox --json
// ===========================================================================

const HELD_KEYS = ['id', 'to', 'from', 'workspacePath', 'reason', 'detail', 'escalated', 'since', 'notBefore'].sort();
const PEER_KEYS = ['id', 'to', 'from', 'tower', 'state', 'reason', 'since', 'expiresAt', 'nextAttemptAt', 'inFlight', 'attempts'].sort();

const busyRow = {
  id: 'm-1',
  workspacePath: '/work/codev',
  toAgent: 'builder-spir-42',
  fromAgent: 'architect:main',
  reason: 'busy',
  detail: 'user-text',
  escalated: false,
  createdAt: T0,
  notBefore: null,
  // A body a Tower should never list, so it must never be printed if one did.
  body: 'SECRET TEXT',
};
const releaseRow = {
  ...busyRow,
  id: 'm-2',
  toAgent: 'architect:main',
  fromAgent: null,
  reason: 'held-for-release',
  detail: null,
  remoteSender: 'afx://studio/codev:architect:main',
  remoteOwnerEmail: 'owner@example.invalid',
};
const outboxMessage: PeerOutboxMessage = {
  id: 'm-3',
  to: 'afx://studio/codev:architect:main',
  peerTowerId: STUDIO,
  peerName: 'studio',
  fromAgent: 'architect:main',
  workspacePath: '/work/codev',
  sentAt: T0,
  expiresAt: T0 + 30 * 86_400_000,
  state: 'held',
  reason: 'tower-offline',
  lastOutcome: 'unavailable',
  attempts: 2,
  nextAttemptAt: T0 + 60_000,
  inFlight: false,
  resolvedAt: null,
};

describe('afx inbox --json', () => {
  function tower(rows: unknown[], outbox: unknown): void {
    requestMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/inbox')) return { ok: true, status: 200, data: rows };
      if (path.startsWith('/api/peer/outbox')) return outbox;
      throw new Error(`unexpected ${path}`);
    });
  }

  it('prints the held messages by group, with id, recipient, reason code and since when, never a body', async () => {
    tower([busyRow, releaseRow], { ok: true, status: 200, data: { paused: null, messages: [outboxMessage] } });
    await runAgentFarm(['inbox', '--workspace', '/work/codev', '--json']);
    const json = printed();
    expect(Object.keys(json).sort()).toEqual(['workspace', 'waitingForLocalAgent', 'heldForRelease', 'waitingForPeer', 'peerPaused'].sort());
    expect(json.workspace).toBe('/work/codev');
    const [agent] = json.waitingForLocalAgent as Record<string, unknown>[];
    expect(Object.keys(agent).sort()).toEqual(HELD_KEYS);
    expect(agent).toEqual({
      id: 'm-1', to: 'builder-spir-42', from: 'architect:main', workspacePath: '/work/codev',
      reason: 'busy', detail: 'user-text', escalated: false, since: T0, notBefore: null,
    });
    expect(json.heldForRelease).toEqual([
      { id: 'm-2', to: 'architect:main', from: 'afx://studio/codev:architect:main', workspacePath: '/work/codev',
        reason: 'held-for-release', detail: null, escalated: false, since: T0, notBefore: null },
    ]);
    const [peer] = json.waitingForPeer as Record<string, unknown>[];
    expect(Object.keys(peer).sort()).toEqual(PEER_KEYS);
    expect(peer).toEqual({
      id: 'm-3', to: 'afx://studio/codev:architect:main', from: 'architect:main', tower: 'studio', state: 'held',
      reason: 'tower-offline', since: T0, expiresAt: T0 + 30 * 86_400_000, nextAttemptAt: T0 + 60_000, inFlight: false, attempts: 2,
    });
    expect(json.peerPaused).toBeNull();
    expect(JSON.stringify(json)).not.toContain('SECRET TEXT');
    expect(JSON.stringify(json)).not.toContain('owner@example.invalid');
    expect(process.exitCode).toBeUndefined();
  });

  it('gives no next try while the queues are paused, and says why they are', async () => {
    tower([], { ok: true, status: 200, data: { paused: 'remote-off', messages: [outboxMessage] } });
    await runAgentFarm(['inbox', '--workspace', '/work/codev', '--json']);
    const json = printed();
    expect(json.peerPaused).toBe('remote-off');
    expect((json.waitingForPeer as Record<string, unknown>[])[0].nextAttemptAt).toBeNull();
  });

  it('prints empty groups when nothing is held', async () => {
    tower([], { ok: true, status: 200, data: { paused: null, messages: [] } });
    await runAgentFarm(['inbox', '--workspace', '/work/codev', '--json']);
    expect(printed()).toEqual({ workspace: '/work/codev', waitingForLocalAgent: [], heldForRelease: [], waitingForPeer: [], peerPaused: null });
  });

  it("lists the Machine Manager's own mail, in no workspace, and its own waiting for a peer (Issue #2105)", async () => {
    process.env.CODEV_MACHINE_MANAGER = '1';
    const fromManager = { ...outboxMessage, fromAgent: 'manager', workspacePath: 'unknown', to: 'afx://studio/manager' };
    tower([{ ...busyRow, workspacePath: null, toAgent: 'manager' }], { ok: true, status: 200, data: { paused: null, messages: [fromManager] } });
    await runAgentFarm(['inbox', '--json']);
    const json = printed();
    expect(requestMock).toHaveBeenCalledWith('/api/inbox?scope=machine');
    expect(requestMock).toHaveBeenCalledWith('/api/peer/outbox?scope=machine');
    expect(json).toMatchObject({ workspace: null, heldForRelease: [], peerPaused: null });
    expect((json.waitingForLocalAgent as Record<string, unknown>[])[0]).toMatchObject({ to: 'manager', workspacePath: null });
    expect(json.waitingForPeer).toEqual([expect.objectContaining({ id: 'm-3', to: 'afx://studio/manager', from: 'manager' })]);
  });

  it("prints { error } and exits 1 in the Machine Manager's terminal for a Tower older than its waiting list", async () => {
    process.env.CODEV_MACHINE_MANAGER = '1';
    tower([], { ok: false, status: 400, error: "'workspace' is required.", errorCode: 'INVALID_PARAMS' });
    await runAgentFarm(['inbox', '--json']);
    expect(printed()).toEqual({ error: expect.stringContaining("lists none of the Machine Manager's messages waiting for a peer") });
    expect(process.exitCode).toBe(1);
  });

  it("shows Tower's messages waiting for a peer in the Machine Manager's inbox", async () => {
    process.env.CODEV_MACHINE_MANAGER = '1';
    tower([], { ok: true, status: 200, data: { paused: null, messages: [{ ...outboxMessage, fromAgent: null }] } });
    await runAgentFarm(['inbox', '--json']);
    expect(requestMock).toHaveBeenCalledWith('/api/peer/outbox?scope=machine');
    expect(printed()).toMatchObject({ workspace: null, waitingForPeer: [{ id: outboxMessage.id, from: null }] });
  });

  it('prints { error } and exits 1 for a Tower older than the outbox: half a list is none', async () => {
    tower([busyRow], { ok: false, status: 404, error: 'Not found' });
    await runAgentFarm(['inbox', '--workspace', '/work/codev', '--json']);
    expect(printed()).toEqual({ error: expect.stringContaining('lists no messages waiting for a peer') });
    expect(process.exitCode).toBe(1);
  });

  it('prints { error } and exits 1 in a terminal with the retired Machine Manager variable', async () => {
    process.env.CODEV_SITE_MANAGER = '1';
    await runAgentFarm(['inbox', '--json']);
    expect(printed()).toEqual({ error: expect.stringContaining('Refusing to list the inbox') });
    expect(process.exitCode).toBe(1);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('prints { error } and exits 1 when the list cannot be read', async () => {
    requestMock.mockResolvedValue({ ok: false, status: 0, error: 'Tower did not answer' });
    await runAgentFarm(['inbox', '--workspace', '/work/codev', '--json']);
    expect(printed()).toEqual({ error: 'Tower did not answer' });
    expect(process.exitCode).toBe(1);
  });
});
