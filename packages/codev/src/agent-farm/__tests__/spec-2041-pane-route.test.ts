/**
 * Spec 2041 (plan phase 9): the Machine Manager pane's route, `GET /pane/<name>`.
 *
 * The landing page loads the pane's script and stylesheet by tags, which cannot carry the key,
 * so exactly those two files are served keyless. Nothing else under `/pane/` is public or
 * served, no request path reaches the filesystem (`../` in any spelling), any other method is
 * refused, and a pane that was never built answers 404.
 *
 * Real Tower request handler behind a real HTTP server and the real key check, with the local
 * key mocked and a dashboard-dist of its own in the system temp directory.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import type { RouteContext } from '../servers/tower-routes.js';

const TEST_KEY = 'b'.repeat(64);

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

const { handleRequest } = await import('../servers/tower-routes.js');
const { isPublicRoute, resetExpectedKeyCache, PANE_FILES } = await import('../utils/server-utils.js');

const SCRIPT = '(function(){window.codevMachineManagerPane={};})();\n';
const STYLES = '.codev-sm-pane{display:flex}\n';
const SECRET = 'not for the pane route';

interface Answer {
  status: number;
  contentType: string | undefined;
  allow: string | undefined;
  body: string;
  cacheControl: string | undefined;
}

/** A request sent with its path exactly as written (fetch would resolve `..` before sending). */
function send(port: number, method: string, rawPath: string, withKey: boolean): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = withKey ? { [TOWER_KEY_HEADER]: TEST_KEY } : {};
    const req = http.request({ hostname: '127.0.0.1', port, path: rawPath, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        contentType: res.headers['content-type'],
        allow: res.headers.allow,
        body,
        cacheControl: res.headers['cache-control'],
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

function contextFor(reactDashboardPath: string): RouteContext {
  return {
    log: vi.fn(),
    port: 4100,
    version: '9.8.7',
    startedAt: '2026-12-02T00:00:00.000Z',
    templatePath: null,
    reactDashboardPath,
    hasReactDashboard: fs.existsSync(reactDashboardPath),
    getShellperManager: () => null,
    broadcastNotification: vi.fn(),
    addSseClient: vi.fn(() => true),
    removeSseClient: vi.fn(),
  } as unknown as RouteContext;
}

async function listen(ctx: RouteContext): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) => void handleRequest(req, res, ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

describe('Spec 2041 — the pane route', () => {
  let root: string;
  let built: { server: http.Server; port: number };
  let unbuilt: { server: http.Server; port: number };

  beforeAll(async () => {
    resetExpectedKeyCache();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-pane-route-'));
    const dist = path.join(root, 'dashboard-dist');
    fs.mkdirSync(path.join(dist, 'pane'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'pane', 'machine-manager-pane.js'), SCRIPT);
    fs.writeFileSync(path.join(dist, 'pane', 'machine-manager-pane.css'), STYLES);
    // Files the route must never serve: one beside the pane's, one above it.
    fs.writeFileSync(path.join(dist, 'pane', 'machine-manager-pane.js.map'), SECRET);
    fs.writeFileSync(path.join(dist, 'secret.txt'), SECRET);
    fs.writeFileSync(path.join(root, 'secret.txt'), SECRET);
    built = await listen(contextFor(dist));
    // A dashboard build with no pane in it, as a source checkout without a pane build has.
    const bare = path.join(root, 'bare-dist');
    fs.mkdirSync(bare);
    fs.writeFileSync(path.join(bare, 'index.html'), '<!doctype html>');
    unbuilt = await listen(contextFor(bare));
  });

  afterAll(async () => {
    await Promise.all([built, unbuilt].map(({ server }) => new Promise<void>((resolve) => server.close(() => resolve()))));
    fs.rmSync(root, { recursive: true, force: true });
    resetExpectedKeyCache();
  });

  it('serves the script keyless, as JavaScript', async () => {
    const answer = await send(built.port, 'GET', '/pane/machine-manager-pane.js', false);
    expect(answer.status).toBe(200);
    expect(answer.contentType).toBe('application/javascript');
    expect(answer.body).toBe(SCRIPT);
    // A stable name: a browser re-checks it rather than run a pane cached before an upgrade.
    expect(answer.cacheControl).toBe('no-cache');
  });

  it('serves the stylesheet keyless, as CSS', async () => {
    const answer = await send(built.port, 'GET', '/pane/machine-manager-pane.css', false);
    expect(answer.status).toBe(200);
    expect(answer.contentType).toBe('text/css');
    expect(answer.body).toBe(STYLES);
    expect(answer.cacheControl).toBe('no-cache');
  });

  it.each([
    ['another file beside them', '/pane/machine-manager-pane.js.map'],
    ['the bare prefix', '/pane/'],
    ['a path below a pane file', '/pane/machine-manager-pane.js/x'],
    ['an encoded separator', '/pane/..%2fsecret.txt'],
  ])('refuses %s keyless, and with the key does not serve it', async (_label, rawPath) => {
    expect((await send(built.port, 'GET', rawPath, false)).status).toBe(401);
    const keyed = await send(built.port, 'GET', rawPath, true);
    expect(keyed.status).toBe(404);
    expect(keyed.body).not.toContain(SECRET);
  });

  it.each([
    ['../', '/pane/../secret.txt'],
    ['../../', '/pane/../../secret.txt'],
    ['an encoded ..', '/pane/%2e%2e/secret.txt'],
  ])('never reaches a file above the pane through %s', async (_label, rawPath) => {
    for (const withKey of [false, true]) {
      const answer = await send(built.port, 'GET', rawPath, withKey);
      expect(answer.status).not.toBe(200);
      expect(answer.body).not.toContain(SECRET);
    }
  });

  it.each(['POST', 'PUT', 'DELETE', 'HEAD'])('refuses %s: keyless as any keyed route, and 405 with the key', async (method) => {
    expect((await send(built.port, method, '/pane/machine-manager-pane.js', false)).status).toBe(401);
    const keyed = await send(built.port, method, '/pane/machine-manager-pane.js', true);
    expect(keyed.status).toBe(405);
    expect(keyed.allow).toBe('GET');
  });

  it('answers 404 for each pane file when no pane was built', async () => {
    for (const name of PANE_FILES) {
      expect((await send(unbuilt.port, 'GET', `/pane/${name}`, false)).status).toBe(404);
    }
  });

  it('isPublicRoute lets through exactly the two names, by GET', () => {
    expect([...PANE_FILES].sort()).toEqual(['machine-manager-pane.css', 'machine-manager-pane.js']);
    expect(isPublicRoute('GET', '/pane/machine-manager-pane.js')).toBe(true);
    expect(isPublicRoute('GET', '/pane/machine-manager-pane.css')).toBe(true);
    expect(isPublicRoute('POST', '/pane/machine-manager-pane.js')).toBe(false);
    expect(isPublicRoute('GET', '/pane/')).toBe(false);
    expect(isPublicRoute('GET', '/pane/index.html')).toBe(false);
    expect(isPublicRoute('GET', '/pane/machine-manager-pane.js.map')).toBe(false);
    expect(isPublicRoute('GET', '/machine-manager-pane.js')).toBe(false);
  });
});
