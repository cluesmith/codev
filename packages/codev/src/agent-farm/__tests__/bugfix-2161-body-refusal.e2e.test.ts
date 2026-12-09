/**
 * Issue #2161, adjacent fix, through a running Tower: an over-limit body, streamed with a
 * declared length and chunked, comes back as a 413 the client RECEIVES, with its JSON body,
 * and Tower answers the next request. One route per reader (parseJsonBody, readBody), the
 * paste-image upload, a route that answers in its own vocabulary (decisions), and one
 * answered by the peer routes' own handler. Decisions are served only for a running workspace
 * (#2156), so the workspace is started with a plain shell, closed before Tower stops.
 *
 * Before the fix the readers and paste-image destroyed the request at the limit, and the
 * client, still sending, got a reset instead of the answer.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { startTower, encodeWorkspacePath, type TowerHandle } from './helpers/tower-test-utils.js';
import { upload } from './helpers/oversized-upload.js';
import { BODY_REFUSAL_LINGER_MS } from '../utils/server-utils.js';

const KiB = 1024;
const MiB = 1024 * KiB;

let tower: TowerHandle;
let output = '';
let workspace: string;
let shellId: string | undefined;

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), 'codev-2161-ws-'));
  tower = await startTower(undefined, undefined, { onOutput: (chunk) => { output += chunk; } });
  const opened = await fetch(`http://127.0.0.1:${tower.port}${ws()}/api/tabs/shell`, {
    method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: '{}',
  });
  expect(opened.ok, `opening a shell: ${opened.status}`).toBe(true);
  shellId = ((await opened.json()) as { id: string }).id;
});

afterAll(async () => {
  if (shellId && tower) {
    const closed = await fetch(`http://127.0.0.1:${tower.port}${ws()}/api/tabs/${shellId}`, { method: 'DELETE', headers: headers() });
    expect(closed.ok, `closing the shell: ${closed.status}`).toBe(true);
  }
  await tower?.stop();
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

const headers = () => ({ [TOWER_KEY_HEADER]: ensureLocalKey() });
const ws = () => `/workspace/${encodeWorkspacePath(workspace)}`;

// [name, path, bytes sent, status, body]. A route with its own refusal vocabulary keeps it:
// the decisions rule answers an oversized body 400 invalid-request, as its own tests pin.
const routes: Array<[string, () => string, number, number, Record<string, unknown>]> = [
  ['send (parseJsonBody, 1 MiB)', () => '/api/send', 2 * MiB, 413, { error: 'Request body too large: at most 1048576 bytes here.' }],
  ['agent-lifecycle (readBody, 8 KiB)', () => '/api/agent-lifecycle', 64 * KiB, 413, { error: 'BODY_TOO_LARGE' }],
  ['paste-image (10 MiB)', () => `${ws()}/api/paste-image`, 12 * MiB, 413, { error: 'Image too large (max 10 MB)' }],
  ['decisions rule (parseJsonBody, 256 KiB, its own refusal)', () => `${ws()}/api/decisions/rule`, 768 * KiB, 400,
    { ok: false, code: 'invalid-request', message: 'The request body could not be read: Request body too large.' }],
  ['peer grants (parseJsonBody, 64 KiB, peer handler)', () => '/api/peer/grants', 256 * KiB, 413, { error: 'BODY_TOO_LARGE', message: 'A request body here is at most 65536 bytes.' }],
];

describe('Tower refuses an over-limit body with a 413 the client receives (#2161)', () => {
  it.each(routes)('%s', async (_name, path, bytes, status, body) => {
    for (const chunked of [false, true]) {
      for (let i = 0; i < 3; i++) {
        const received = await upload(tower.port, path(), bytes, { chunked, headers: headers() });
        expect(received, `${chunked ? 'chunked' : 'declared length'} #${i}`).toEqual({ status, connection: 'close', body });
      }
    }
    // Tower answers the next request.
    const next = await upload(tower.port, '/api/send', 0, { chunked: false, headers: headers(), body: '{}' });
    expect(next.status).toBe(400);
    expect(tower.process.exitCode).toBeNull();
    expect(output).not.toMatch(/Uncaught exception|Unhandled rejection/);
  });

  it('closes an upload still going at the linger, answered, and stays up', async () => {
    // What a client sees when its upload is still going at BODY_REFUSAL_LINGER_MS: the 413 at
    // once, then the connection closed under the rest of its upload.
    const socket = net.connect(tower.port, '127.0.0.1');
    let answer = '';
    socket.setEncoding('latin1');
    socket.on('data', (text: string) => { answer += text; });
    socket.on('error', () => {});
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    const started = Date.now();
    socket.write(`POST /api/send HTTP/1.1\r\nHost: localhost:${tower.port}\r\n${TOWER_KEY_HEADER}: ${ensureLocalKey()}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`);
    const chunk = Buffer.concat([Buffer.from('4000\r\n'), Buffer.alloc(0x4000, 0x61), Buffer.from('\r\n')]);
    const timer = setInterval(() => { if (!socket.destroyed) socket.write(chunk); }, 5);
    try {
      await new Promise<void>((resolve) => socket.once('close', () => resolve()));
    } finally {
      clearInterval(timer);
    }
    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(answer).toContain('Request body too large: at most 1048576 bytes here.');
    expect(Date.now() - started).toBeGreaterThanOrEqual(BODY_REFUSAL_LINGER_MS - 100);
    const next = await upload(tower.port, '/api/send', 0, { chunked: false, headers: headers(), body: '{}' });
    expect(next.status).toBe(400);
    expect(tower.process.exitCode).toBeNull();
    expect(output).not.toMatch(/Uncaught exception|Unhandled rejection/);
  }, 30_000);
});
