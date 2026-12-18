/**
 * Issue #2395: `POST /api/paste-image` at Tower's root, the image upload of Tower's own page (the Machine
 * Manager's conversation and terminal, machine shells, the Attention view). Before it, Tower answered the
 * route only under a workspace's base, and every upload from its own page was 404.
 *
 * Through Tower's real request handler behind a real HTTP server, with the real key and Host check (the
 * local key mocked) and the route's real image code, keeping its files in a temporary folder:
 * - accepted: the image kept owner-only in the folder, its path answered;
 * - refused, nothing kept: not on the attachment list (415; Issue #2460), over the limit (413), no key or a wrong one,
 *   or a Host Tower does not take (401);
 * - over the tunnel (the tunnel client's mark, with the key it stamps): taken as from this machine;
 * - the root and a workspace's base answer every case alike: they share one handler.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PASTE_IMAGE_MAX_BYTES, PASTE_IMAGE_MAX_MB, TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import type { RouteContext } from '../servers/tower-routes.js';
import { upload } from './helpers/oversized-upload.js';

const TEST_KEY = 'f'.repeat(64);
const POSIX = process.platform !== 'win32';

const holder = vi.hoisted(() => ({ dir: '' }));

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

// The route's own code, keeping its files in this test's folder rather than Tower's state folder.
vi.mock('../servers/paste-images.js', async (importActual) => {
  const actual = await importActual<typeof import('../servers/paste-images.js')>();
  return {
    ...actual,
    writePasteImage: (bytes: Uint8Array, _dir?: string, _checks?: object, name: string | null = null) => actual.writePasteImage(bytes, holder.dir, {}, name),
  };
});

const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const { TUNNEL_PROXY_HEADER } = await import('../lib/tunnel-client.js');
const { encodeWorkspacePath } = await import('../lib/tower-client.js');
const { PASTE_IMAGE_NAME } = await import('../servers/paste-images.js');
const { NOT_ATTACHABLE } = await import('@cluesmith/codev-types');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const TEXT = Buffer.from('not a picture');

const ctx = {
  log: vi.fn(),
  port: 4567,
  version: '9.8.7',
  startedAt: '2026-12-15T00:00:00.000Z',
  templatePath: null,
  reactDashboardPath: '/nonexistent/dashboard/dist',
  hasReactDashboard: false,
  getShellperManager: () => null,
  broadcastNotification: vi.fn(),
  addSseClient: vi.fn(() => true),
  removeSseClient: vi.fn(),
} as unknown as RouteContext;

let server: http.Server;
let port: number;
let root: string;
let workspaceRoute: string;

const ROOT_ROUTE = '/api/paste-image';

interface Answer { status: number; text: string; json: Record<string, unknown> | null }

function post(target: string, body: Buffer, headers: Record<string, string> = { [TOWER_KEY_HEADER]: TEST_KEY }, method = 'POST'): Promise<Answer> {
  return new Promise((resolve, reject) => {
    // A connection of its own each time, as the machine shells' route tests do.
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers: { 'content-type': 'image/png', ...headers }, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json: Record<string, unknown> | null = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode ?? 0, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

function kept(): string[] {
  return fs.existsSync(holder.dir) ? fs.readdirSync(holder.dir) : [];
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2395-'));
  holder.dir = path.join(root, 'paste-images');
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  workspaceRoute = `/workspace/${encodeWorkspacePath(fs.realpathSync(workspace))}/api/paste-image`;
  resetExpectedKeyCache();
  server = http.createServer((req, res) => void handleRequest(req, res, ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  fs.rmSync(holder.dir, { recursive: true, force: true });
});

describe('POST /api/paste-image at the root (Issue #2395)', () => {
  it('keeps an image, owner-only, and answers its path', async () => {
    const answer = await post(ROOT_ROUTE, PNG);
    expect(answer.status).toBe(200);
    const file = String(answer.json?.path);
    expect(path.dirname(file)).toBe(holder.dir);
    expect(path.basename(file)).toMatch(PASTE_IMAGE_NAME);
    expect(fs.readFileSync(file).equals(PNG)).toBe(true);
    if (POSIX) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(kept()).toEqual([path.basename(file)]);
  });

  it('refuses what is not on the list with 415 and its reason, keeping nothing: text with no name', async () => {
    const answer = await post(ROOT_ROUTE, TEXT, { [TOWER_KEY_HEADER]: TEST_KEY, 'content-type': 'image/png' });
    expect(answer.status).toBe(415);
    expect(answer.json).toEqual({ error: NOT_ATTACHABLE });
    expect(kept()).toEqual([]);
  });

  it('Issue #2460: keeps a PDF and a named text file under their names made safe; refuses text named as an office file', async () => {
    const pdf = await post(`${ROOT_ROUTE}?name=${encodeURIComponent('../../elsewhere/Q3 report.pdf')}`, Buffer.from('%PDF-1.7\ninvented'));
    expect(pdf.status).toBe(200);
    expect(path.dirname(String(pdf.json?.path))).toBe(holder.dir);
    expect(path.basename(String(pdf.json?.path))).toMatch(/^paste-[0-9a-f-]{36}-Q3-report\.pdf$/u);
    const notes = await post(`${workspaceRoute}?name=notes.md`, Buffer.from('# Notes\n'));
    expect(notes.status).toBe(200);
    expect(path.basename(String(notes.json?.path))).toMatch(/^paste-[0-9a-f-]{36}-notes\.md$/u);
    const word = await post(`${ROOT_ROUTE}?name=letter.docx`, TEXT);
    expect(word.status).toBe(415);
    expect(word.json).toEqual({ error: NOT_ATTACHABLE });
    expect(kept().sort()).toEqual([path.basename(String(pdf.json?.path)), path.basename(String(notes.json?.path))].sort());
  });

  it('refuses an image over the limit with a 413 the client receives, keeping nothing', async () => {
    const received = await upload(port, ROOT_ROUTE, PASTE_IMAGE_MAX_BYTES + 1, {
      chunked: false,
      headers: { [TOWER_KEY_HEADER]: TEST_KEY, 'content-type': 'image/png' },
    });
    expect(received).toMatchObject({ status: 413, body: { error: `Image too large (max ${PASTE_IMAGE_MAX_MB} MB)` } });
    expect(kept()).toEqual([]);
  });

  it.each([
    ['no key', {}],
    ['a wrong key', { [TOWER_KEY_HEADER]: 'a'.repeat(64) }],
    ['a Host Tower does not take, with the key', { [TOWER_KEY_HEADER]: TEST_KEY, host: 'attacker.example' }],
  ])('refuses a request with %s: 401, nothing kept', async (_case, headers: Record<string, string>) => {
    const answer = await post(ROOT_ROUTE, PNG, headers);
    expect(answer).toMatchObject({ status: 401, text: 'Unauthorized' });
    expect(kept()).toEqual([]);
  });

  it('takes an upload over the tunnel (its mark, with the key it stamps) as from this machine', async () => {
    const answer = await post(ROOT_ROUTE, PNG, { [TOWER_KEY_HEADER]: TEST_KEY, [TUNNEL_PROXY_HEADER]: '1' });
    expect(answer.status).toBe(200);
    expect(path.dirname(String(answer.json?.path))).toBe(holder.dir);
  });

  it('answers each case as a workspace\'s route does: one handler for both', async () => {
    const cases: Array<[string, (target: string) => Promise<unknown>]> = [
      ['an image', async (target) => {
        const answer = await post(target, PNG);
        return { status: answer.status, folder: path.dirname(String(answer.json?.path)) };
      }],
      ['not an image', async (target) => {
        const answer = await post(target, TEXT);
        return { status: answer.status, json: answer.json };
      }],
      ['over the limit, chunked', async (target) => {
        const received = await upload(port, target, PASTE_IMAGE_MAX_BYTES + 1, { chunked: true, headers: { [TOWER_KEY_HEADER]: TEST_KEY, 'content-type': 'image/png' } });
        return { status: received.status, body: received.body };
      }],
      ['no key', async (target) => {
        const answer = await post(target, PNG, {});
        return { status: answer.status, text: answer.text };
      }],
    ];
    for (const [name, send] of cases) {
      expect(await send(ROOT_ROUTE), name).toEqual(await send(workspaceRoute));
    }
  });
});
