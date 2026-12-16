/**
 * Issue #2375: Tower names its build to an open page, twice: written into each HTML shell it serves
 * (`window.__CODEV_BUILD__`, beside the key), and in the event stream's `connected` frame. The page
 * reloads when the two differ; a build with no stamp names none, and its pages are never reloaded.
 *
 * Real Tower request handler behind a real HTTP server, with the local key mocked and the build's
 * value under the test's control.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { TOWER_KEY_HEADER, type CodevBuild } from '@cluesmith/codev-types';
import type { RouteContext } from '../servers/tower-routes.js';

const TEST_KEY = 'c'.repeat(64);
const BUILD = '0123456789abcdef';

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

vi.mock('../../lib/build-info.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/build-info.js')>()),
  buildId: vi.fn(() => BUILD),
}));

const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const buildInfo = await import('../../lib/build-info.js');
const realBuildInfo = await vi.importActual<typeof import('../../lib/build-info.js')>('../../lib/build-info.js');

const TEMPLATE = '<!doctype html><html><head><!-- CODEV_TOWER_KEY_INJECTION --></head><body></body></html>';
const KEY_SCRIPT = `<script>window.__CODEV_TOWER_KEY__ = "${TEST_KEY}";</script>`;
const BUILD_SCRIPT = `<script>window.__CODEV_BUILD__ = "${BUILD}";</script>`;

function get(port: number, rawPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: rawPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

/** The stream's `connected` frame, parsed; the connection is closed once it has come. */
function connectedFrame(port: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: '/api/events', headers: { [TOWER_KEY_HEADER]: TEST_KEY } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
        const line = text.split('\n').find((l) => l.startsWith('data: ') && l.includes('"connected"'));
        if (line === undefined) return;
        req.destroy();
        resolve(JSON.parse(line.slice('data: '.length)) as Record<string, unknown>);
      });
    });
    req.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
    });
  });
}

describe('Issue #2375: Tower names its build to the page', () => {
  let root: string;
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    resetExpectedKeyCache();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2375-page-build-'));
    const templatePath = path.join(root, 'tower.html');
    fs.writeFileSync(templatePath, TEMPLATE);
    const ctx = {
      log: vi.fn(),
      port: 4100,
      version: '9.8.7',
      startedAt: '2026-12-15T00:00:00.000Z',
      templatePath,
      reactDashboardPath: path.join(root, 'no-dashboard'),
      hasReactDashboard: false,
      getShellperManager: () => null,
      broadcastNotification: vi.fn(),
      addSseClient: vi.fn(() => true),
      removeSseClient: vi.fn(),
    } as unknown as RouteContext;
    server = http.createServer((req, res) => void handleRequest(req, res, ctx));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(() => {
    vi.mocked(buildInfo.buildId).mockImplementation(() => BUILD);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
    resetExpectedKeyCache();
  });

  it("writes the build into Tower's page beside the key, the key's script as it was", async () => {
    const page = await get(port, '/');
    expect(page).toContain(`<head>${KEY_SCRIPT}${BUILD_SCRIPT}</head>`);
  });

  it('names the build in the stream\'s connected frame', async () => {
    const frame = await connectedFrame(port);
    expect(frame).toMatchObject({ type: 'connected', build: BUILD });
    expect(typeof frame.id).toBe('string');
  });

  it('a build with no stamp names none, in the page or the frame', async () => {
    vi.mocked(buildInfo.buildId).mockImplementation(() => null);
    expect(await get(port, '/')).toContain(`<head>${KEY_SCRIPT}</head>`);
    const frame = await connectedFrame(port);
    expect(frame.type).toBe('connected');
    expect('build' in frame).toBe(false);
  });
});

describe('Issue #2375: the build value', () => {
  const build: CodevBuild = { version: '4.0.0', commit: 'a'.repeat(40), uncommitted: false, builtAt: '2026-12-15T10:00:00.000Z', unreadable: null };

  it('is the same for the same build, and opaque hex safe to write into a page', () => {
    expect(realBuildInfo.buildId(build)).toBe(realBuildInfo.buildId({ ...build }));
    expect(realBuildInfo.buildId(build)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('differs between two builds of one version and one commit', () => {
    expect(realBuildInfo.buildId({ ...build, builtAt: '2026-12-15T10:00:00.001Z' })).not.toBe(realBuildInfo.buildId(build));
    expect(realBuildInfo.buildId({ ...build, uncommitted: true })).not.toBe(realBuildInfo.buildId(build));
    expect(realBuildInfo.buildId({ ...build, version: '4.0.1' })).not.toBe(realBuildInfo.buildId(build));
  });

  it('is none for a build whose stamp records no time (no stamp, or run from source)', () => {
    expect(realBuildInfo.buildId({ ...build, commit: null, uncommitted: null, builtAt: null })).toBeNull();
  });
});
