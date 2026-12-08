/**
 * Spec 2045 (plan phase 7, R19c): the pane's files under hashed URLs, cached and gzipped.
 *
 * The landing page references the pane's script and stylesheet at `?v=<hash of their bytes>`.
 * Tower answers that URL `immutable` and any other (bare, stale) `no-cache`; gzips when the
 * request accepts it, from a gzip made once per version of the file; always varies on
 * Accept-Encoding; and never answers 304 or 204, which the cloud's proxy cannot pass.
 *
 * `PaneAssets` on its own, then the real Tower request handler behind a real HTTP server with the
 * real key check, the local key mocked, the real landing page template, and a dashboard-dist of
 * its own in the system temp directory.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { RouteContext } from '../servers/tower-routes.js';

const TEST_KEY = 'c'.repeat(64);

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache, isPublicRoute } = await import('../utils/server-utils.js');
const { PaneAssets, acceptsGzip, PANE_IMMUTABLE_CACHE } = await import('../servers/pane-assets.js');

const TOWER_HTML = path.resolve(import.meta.dirname, '../../../templates/tower.html');
const SCRIPT = `(function(){window.codevMachineManagerPane={machine:{}};})();\n${'// padding so gzip has something to do\n'.repeat(40)}`;
const STYLES = `.codev-sm-pane{display:flex}\n${'.codev-machine-row{color:#ddd}\n'.repeat(40)}`;
const IMMUTABLE = 'public, max-age=31536000, immutable';

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

let root: string;

beforeAll(() => {
  resetExpectedKeyCache();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2045-pane-assets-'));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
  resetExpectedKeyCache();
});

/** A fresh dashboard-dist with the pane's two files in it, and the pane's directory. */
function makeDist(files: { script?: string; styles?: string } = { script: SCRIPT, styles: STYLES }): { dist: string; pane: string } {
  const dist = fs.mkdtempSync(path.join(root, 'dist-'));
  const pane = path.join(dist, 'pane');
  fs.mkdirSync(pane);
  if (files.script !== undefined) fs.writeFileSync(path.join(pane, 'machine-manager-pane.js'), files.script);
  if (files.styles !== undefined) fs.writeFileSync(path.join(pane, 'machine-manager-pane.css'), files.styles);
  return { dist, pane };
}

/** Rewrite a file with new bytes and a later mtime, as a rebuild does. */
function rebuild(filePath: string, text: string): void {
  fs.writeFileSync(filePath, text);
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(filePath, later, later);
}

describe('acceptsGzip', () => {
  it.each([
    ['gzip, deflate, br', true],
    ['br;q=1.0, gzip;q=0.8, *;q=0.1', true],
    ['GZIP', true],
    ['x-gzip', true],
    ['*', true],
    ['identity', false],
    ['br', false],
    ['gzip;q=0', false],
    ['gzip;q=0, *', false],
    ['*;q=0', false],
    ['', false],
  ])('%j → %s', (header, expected) => {
    expect(acceptsGzip(header)).toBe(expected);
  });

  it('accepts nothing but identity when the header is absent', () => {
    expect(acceptsGzip(undefined)).toBe(false);
  });
});

describe('PaneAssets', () => {
  it('holds each pane file with the first 16 hex characters of its SHA-256 and its gzip', () => {
    const { pane } = makeDist();
    const assets = new PaneAssets(pane);
    const script = assets.get('machine-manager-pane.js');
    expect(script?.hash).toBe(hashOf(SCRIPT));
    expect(script?.plain.toString()).toBe(SCRIPT);
    expect(zlib.gunzipSync(script!.gzip).toString()).toBe(SCRIPT);
    expect(assets.get('machine-manager-pane.css')?.hash).toBe(hashOf(STYLES));
  });

  it('serves no other name, and nothing for a file that is not there', () => {
    const { pane } = makeDist({ script: SCRIPT });
    fs.writeFileSync(path.join(pane, 'machine-manager-pane.js.map'), '{}');
    const assets = new PaneAssets(pane);
    expect(assets.get('machine-manager-pane.js.map')).toBeNull();
    expect(assets.get('../machine-manager-pane.js')).toBeNull();
    expect(assets.get('machine-manager-pane.css')).toBeNull();
  });

  it('compresses once per version of a file, and again only after the file changes', () => {
    const { pane } = makeDist();
    const compress = vi.fn((bytes: Buffer) => zlib.gzipSync(bytes));
    const assets = new PaneAssets(pane, compress);
    for (let i = 0; i < 5; i += 1) assets.get('machine-manager-pane.js');
    expect(compress).toHaveBeenCalledTimes(1);

    rebuild(path.join(pane, 'machine-manager-pane.js'), `${SCRIPT}// rebuilt\n`);
    const rebuilt = assets.get('machine-manager-pane.js');
    expect(rebuilt?.hash).toBe(hashOf(`${SCRIPT}// rebuilt\n`));
    for (let i = 0; i < 5; i += 1) assets.get('machine-manager-pane.js');
    expect(compress).toHaveBeenCalledTimes(2);
  });

  it('forgets a file that goes away, and reads it afresh when it comes back', () => {
    const { pane } = makeDist();
    const assets = new PaneAssets(pane);
    expect(assets.get('machine-manager-pane.js')).not.toBeNull();
    fs.rmSync(path.join(pane, 'machine-manager-pane.js'));
    expect(assets.get('machine-manager-pane.js')).toBeNull();
    fs.writeFileSync(path.join(pane, 'machine-manager-pane.js'), 'window.x = 1;\n');
    expect(assets.get('machine-manager-pane.js')?.hash).toBe(hashOf('window.x = 1;\n'));
  });

  it('throws a filesystem error that is not a missing file', () => {
    const { pane } = makeDist({ styles: STYLES });
    fs.mkdirSync(path.join(pane, 'machine-manager-pane.js'));
    expect(() => new PaneAssets(pane).get('machine-manager-pane.js')).toThrow();
  });
});

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** A request sent as written, with no Accept-Encoding unless given. */
function send(port: number, rawPath: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: rawPath, method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function contextFor(reactDashboardPath: string, log = vi.fn()): RouteContext {
  return {
    log,
    port: 4100,
    version: '9.8.7',
    startedAt: '2026-12-03T00:00:00.000Z',
    templatePath: TOWER_HTML,
    reactDashboardPath,
    hasReactDashboard: true,
    getShellperManager: () => null,
    broadcastNotification: vi.fn(),
    addSseClient: vi.fn(() => true),
    removeSseClient: vi.fn(),
  } as unknown as RouteContext;
}

const servers: http.Server[] = [];

async function listen(ctx: RouteContext): Promise<number> {
  const server = http.createServer((req, res) => void handleRequest(req, res, ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

/** The pane references the landing page carries, as written in its tags. */
async function paneReferences(port: number): Promise<{ script: string; styles: string }> {
  const page = (await send(port, '/')).body.toString();
  const script = /<script src="(pane\/machine-manager-pane\.js[^"]*)"/.exec(page)?.[1];
  const styles = /<link rel="stylesheet" href="(pane\/machine-manager-pane\.css[^"]*)"/.exec(page)?.[1];
  if (!script || !styles) throw new Error('the landing page has no pane script or stylesheet tag');
  return { script, styles };
}

describe('Spec 2045 — the pane route, cached and gzipped', () => {
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  });

  it('the landing page references each pane file at its hash, and that URL answers immutable', async () => {
    const { dist } = makeDist();
    const port = await listen(contextFor(dist));
    const refs = await paneReferences(port);
    expect(refs.script).toBe(`pane/machine-manager-pane.js?v=${hashOf(SCRIPT)}`);
    expect(refs.styles).toBe(`pane/machine-manager-pane.css?v=${hashOf(STYLES)}`);

    for (const [ref, text, type] of [[refs.script, SCRIPT, 'application/javascript'], [refs.styles, STYLES, 'text/css']]) {
      const answer = await send(port, `/${ref}`);
      expect(answer.status).toBe(200);
      expect(answer.headers['cache-control']).toBe(IMMUTABLE);
      expect(answer.headers['content-type']).toBe(type);
      expect(answer.body.toString()).toBe(text);
    }
    expect(PANE_IMMUTABLE_CACHE).toBe(IMMUTABLE);
  });

  it('a bare URL and a stale hash answer no-cache', async () => {
    const { dist } = makeDist();
    const port = await listen(contextFor(dist));
    for (const rawPath of ['/pane/machine-manager-pane.js', '/pane/machine-manager-pane.js?v=0000000000000000', '/pane/machine-manager-pane.js?v=']) {
      const answer = await send(port, rawPath);
      expect(answer.status, rawPath).toBe(200);
      expect(answer.headers['cache-control'], rawPath).toBe('no-cache');
      expect(answer.body.toString(), rawPath).toBe(SCRIPT);
    }
  });

  it('gzips when the request accepts it and sends the plain bytes when not, each varying on Accept-Encoding', async () => {
    const { dist } = makeDist();
    const port = await listen(contextFor(dist));
    const { script } = await paneReferences(port);

    const gzipped = await send(port, `/${script}`, { 'Accept-Encoding': 'gzip, deflate, br' });
    expect(gzipped.status).toBe(200);
    expect(gzipped.headers['content-encoding']).toBe('gzip');
    expect(gzipped.headers.vary).toBe('Accept-Encoding');
    expect(Number(gzipped.headers['content-length'])).toBe(gzipped.body.length);
    expect(gzipped.body.length).toBeLessThan(Buffer.byteLength(SCRIPT));
    expect(zlib.gunzipSync(gzipped.body).toString()).toBe(SCRIPT);

    for (const headers of [{}, { 'Accept-Encoding': 'identity' }, { 'Accept-Encoding': 'gzip;q=0' }]) {
      const plain = await send(port, `/${script}`, headers);
      expect(plain.status).toBe(200);
      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.headers.vary).toBe('Accept-Encoding');
      expect(Number(plain.headers['content-length'])).toBe(Buffer.byteLength(SCRIPT));
      expect(plain.body.toString()).toBe(SCRIPT);
    }

    // The bare URL is no-cache in both encodings, and varies all the same.
    const bare = await send(port, '/pane/machine-manager-pane.css', { 'Accept-Encoding': 'gzip' });
    expect(bare.headers['cache-control']).toBe('no-cache');
    expect(bare.headers.vary).toBe('Accept-Encoding');
    expect(zlib.gunzipSync(bare.body).toString()).toBe(STYLES);
  });

  it('keeps the front door Vary on Origin beside Accept-Encoding', async () => {
    const { dist } = makeDist();
    const port = await listen(contextFor(dist));
    const answer = await send(port, '/pane/machine-manager-pane.js', { Origin: `http://localhost:${port}`, 'Accept-Encoding': 'gzip' });
    expect(answer.status).toBe(200);
    expect(answer.headers['access-control-allow-origin']).toBe(`http://localhost:${port}`);
    expect(answer.headers.vary).toBe('Origin, Accept-Encoding');
  });

  it('gzips each version of a file once, however many requests ask for it', async () => {
    const gzipSync = vi.spyOn(zlib, 'gzipSync');
    try {
      const { dist } = makeDist();
      const port = await listen(contextFor(dist));
      const { script, styles } = await paneReferences(port);
      for (let i = 0; i < 4; i += 1) {
        for (const ref of [script, styles, 'pane/machine-manager-pane.js']) {
          expect((await send(port, `/${ref}`, { 'Accept-Encoding': 'gzip' })).headers['content-encoding']).toBe('gzip');
        }
        await paneReferences(port);
      }
      // One per file: the script and the stylesheet.
      expect(gzipSync).toHaveBeenCalledTimes(2);
    } finally {
      gzipSync.mockRestore();
    }
  });

  it('after the pane is rebuilt, the page references the new hash, which answers immutable, and the old one no-cache', async () => {
    const { dist, pane } = makeDist();
    const port = await listen(contextFor(dist));
    const before = await paneReferences(port);

    const rebuiltScript = `${SCRIPT}window.rebuilt = true;\n`;
    rebuild(path.join(pane, 'machine-manager-pane.js'), rebuiltScript);
    const after = await paneReferences(port);
    expect(after.script).toBe(`pane/machine-manager-pane.js?v=${hashOf(rebuiltScript)}`);
    expect(after.script).not.toBe(before.script);
    expect(after.styles).toBe(before.styles);

    const current = await send(port, `/${after.script}`, { 'Accept-Encoding': 'gzip' });
    expect(current.headers['cache-control']).toBe(IMMUTABLE);
    expect(zlib.gunzipSync(current.body).toString()).toBe(rebuiltScript);
    const old = await send(port, `/${before.script}`);
    expect(old.headers['cache-control']).toBe('no-cache');
    expect(old.body.toString()).toBe(rebuiltScript);
  });

  it('never answers 304 or 204, conditional request or not', async () => {
    const { dist } = makeDist();
    const port = await listen(contextFor(dist));
    const { script, styles } = await paneReferences(port);
    const conditional = { 'If-None-Match': '*', 'If-Modified-Since': new Date(Date.now() + 86_400_000).toUTCString() };
    for (const ref of [script, styles, 'pane/machine-manager-pane.js', 'pane/machine-manager-pane.css']) {
      for (const headers of [{}, conditional, { ...conditional, 'Accept-Encoding': 'gzip' }]) {
        const answer = await send(port, `/${ref}`, headers);
        expect(answer.status, ref).toBe(200);
        expect(answer.body.length, ref).toBeGreaterThan(0);
        expect(answer.headers.etag, ref).toBeUndefined();
      }
    }
  });

  it('serves the hashed URL keyless: the key check reads the path, not the query', async () => {
    expect(isPublicRoute('GET', new URL('http://x/pane/machine-manager-pane.js?v=0123456789abcdef').pathname)).toBe(true);
    expect(isPublicRoute('GET', new URL('http://x/pane/machine-manager-pane.css?v=0123456789abcdef').pathname)).toBe(true);
    const { dist } = makeDist();
    const port = await listen(contextFor(dist));
    const { script } = await paneReferences(port);
    expect((await send(port, `/${script}`)).status).toBe(200);
    // A name that is not a pane file stays keyed, query or not.
    expect((await send(port, `/pane/machine-manager-pane.js.map?v=${hashOf(SCRIPT)}`)).status).toBe(401);
  });

  it('leaves a missing pane file referenced bare, and answers it 404', async () => {
    const { dist } = makeDist({ styles: STYLES });
    const port = await listen(contextFor(dist));
    const refs = await paneReferences(port);
    expect(refs.script).toBe('pane/machine-manager-pane.js');
    expect(refs.styles).toBe(`pane/machine-manager-pane.css?v=${hashOf(STYLES)}`);
    expect((await send(port, '/pane/machine-manager-pane.js')).status).toBe(404);
  });

  it('leaves an unreadable pane file referenced bare, and answers it 500 without its path', async () => {
    const { dist, pane } = makeDist({ styles: STYLES });
    fs.mkdirSync(path.join(pane, 'machine-manager-pane.js'));
    const log = vi.fn();
    const port = await listen(contextFor(dist, log));

    const page = await send(port, '/');
    expect(page.status).toBe(200);
    expect(page.body.toString()).toContain('<script src="pane/machine-manager-pane.js" defer>');
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('machine-manager-pane.js could not be read'));

    const answer = await send(port, '/pane/machine-manager-pane.js');
    expect(answer.status).toBe(500);
    expect(answer.body.toString()).toBe('Pane file could not be read');
    expect(answer.body.toString()).not.toContain(root);
    expect(log).toHaveBeenCalledWith('ERROR', expect.stringContaining('machine-manager-pane.js could not be read'));
  });
});
