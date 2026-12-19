/**
 * Spec 1819 — the decisions routes against real temporary workspaces: reading, the
 * configured path and its containment, serialized atomic writes, and the state flag.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import Database from 'better-sqlite3';
import type { DecisionsDocument, StuckTerminal } from '@cluesmith/codev-types';
import {
  handleDecisionsGet,
  handleDecisionsImage,
  handleDecisionsRule,
  MAX_DECISIONS_IMAGE_BYTES,
  MAX_RULE_BODY_BYTES,
} from '../servers/decisions/routes.js';
import { CONFIGURED_PATH_MEMO_MS, decisionsFilePresent, DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { withStuck, withThreads, type ThreadReader } from '../servers/decisions/thread.js';
import { WORKSPACE_FILE_CSP } from '../servers/tower-utils.js';

// The fixture is LF; a CRLF checkout (core.autocrlf on Windows) is normalized back, and
// the CRLF behaviour is tested in decisions-parse and decisions-splice.
const FIXTURE = fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/decisions/issue-format.md'), 'utf8').replace(/\r\n/g, '\n');
const ACCEPT_LINE = '**Your word:** `accept` = merge as is / `rework` = send back / `hold`';
const COMMENT = "accept but don't add the limit on additional tests. That could easily backfire.";

let tmpDir: string;
let origHome: string | undefined;
let workspace: string;
let decisionsFile: string;
let log: ReturnType<typeof vi.fn>;
let notify: ReturnType<typeof vi.fn>;
let db: Database.Database;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-routes-')));
  origHome = process.env.HOME;
  process.env.HOME = path.join(tmpDir, 'home');
  workspace = path.join(tmpDir, 'workspace');
  decisionsFile = path.join(workspace, DEFAULT_DECISIONS_FILE);
  fs.mkdirSync(path.dirname(decisionsFile), { recursive: true });
  log = vi.fn();
  notify = vi.fn(async () => {});
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env.HOME = origHome;
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeConfig(config: unknown, file = 'config.json'): void {
  fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.codev', file), typeof config === 'string' ? config : JSON.stringify(config));
}

function makeRes() {
  let status = 0;
  let body = '';
  const res = {
    writeHead: (code: number) => { status = code; },
    write: (data: string) => { body += data; },
    end: (data?: string) => { body += data ?? ''; },
  } as unknown as http.ServerResponse;
  return { res, status: () => status, json: () => JSON.parse(body) };
}

function makeReq(body: unknown): http.IncomingMessage {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return Object.assign(Readable.from([Buffer.from(raw)]), { method: 'POST', headers: {} }) as unknown as http.IncomingMessage;
}

/** The questions and answers Tower keeps for a workspace (Spec 2209): none here. Theirs are decisions-ask's. */
const threads = (ws: string): ThreadReader => ({ db, workspacePath: ws, architects: () => ['main'], workspaceName: () => 'one' });

/** The workspace's stuck terminals (Spec 2294): none here, unless a test says so. Theirs are stuck-reads'. */
let stuck: StuckTerminal[] = [];

/** The version a page is given for a file's text. */
const versionOf = (text: string): string =>
  withStuck(withThreads(toDecisionsDocument(parseDecisions(text), DEFAULT_DECISIONS_FILE), threads(workspace)), stuck).version;

async function get(ws = workspace) {
  const r = makeRes();
  await handleDecisionsGet(r.res, ws, threads(ws), async () => stuck);
  return { status: r.status(), body: r.json() };
}

async function rule(body: unknown, ws = workspace) {
  const r = makeRes();
  await handleDecisionsRule(makeReq(body), r.res, ws, log, notify, threads(ws), async () => stuck);
  return { status: r.status(), body: r.json() };
}

function fingerprintOf(text: string, id: string): string {
  const item = parseDecisions(text).items.find(i => i.id === id);
  if (!item) throw new Error(`no item ${id}`);
  return item.fingerprint;
}

/** The fixture with `ruling` inserted after main-11's Your-word line. */
function fixtureRuledWith(ruling: string): string {
  expect(FIXTURE.split(`${ACCEPT_LINE}\n`)).toHaveLength(2);
  return FIXTURE.replace(`${ACCEPT_LINE}\n`, `${ACCEPT_LINE}\n${ruling}`);
}

describe('GET decisions', () => {
  it('returns the parsed document for the default path', async () => {
    fs.writeFileSync(decisionsFile, FIXTURE);
    const { status, body } = await get();
    expect(status).toBe(200);
    const document = body.document as DecisionsDocument;
    expect(body.ok).toBe(true);
    expect(document.path).toBe('codev/state/pending-decisions.md');
    expect(document.items.map(i => i.id)).toEqual(['onboarding-3', 'main-11']);
    expect(document.version).toBe(versionOf(FIXTURE));
  });

  it('is not-found when the file is absent', async () => {
    const { status, body } = await get();
    expect(status).toBe(404);
    expect(body).toEqual({ ok: false, code: 'not-found', message: expect.stringContaining(DEFAULT_DECISIONS_FILE) });
  });

  it('refuses a configured path outside the workspace', async () => {
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), FIXTURE);
    writeConfig({ dashboard: { decisionsFile: '../outside.md' } });
    const { status, body } = await get();
    expect(status).toBe(400);
    expect(body.code).toBe('outside-workspace');
  });

  it('refuses a symlinked file whose target is outside the workspace', async () => {
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), FIXTURE);
    fs.symlinkSync(path.join(tmpDir, 'outside.md'), decisionsFile);
    const { status, body } = await get();
    expect(status).toBe(400);
    expect(body.code).toBe('outside-workspace');
  });

  it('refuses a path that passes through a symlinked directory outside the workspace', async () => {
    fs.mkdirSync(path.join(tmpDir, 'elsewhere'));
    fs.writeFileSync(path.join(tmpDir, 'elsewhere', 'pending-decisions.md'), FIXTURE);
    fs.rmSync(path.dirname(decisionsFile), { recursive: true });
    fs.symlinkSync(path.join(tmpDir, 'elsewhere'), path.dirname(decisionsFile));
    const { status, body } = await get();
    expect(status).toBe(400);
    expect(body.code).toBe('outside-workspace');
  });

  it('refuses an outside path even when nothing exists there', async () => {
    writeConfig({ dashboard: { decisionsFile: '../missing/dir/decisions.md' } });
    const { status, body } = await get();
    expect(status).toBe(400);
    expect(body.code).toBe('outside-workspace');
  });

  it('reports a config that does not load as config-error', async () => {
    fs.writeFileSync(decisionsFile, FIXTURE);
    writeConfig('{ not json');
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body.code).toBe('config-error');
  });

  it('reports an absolute dashboard.decisionsFile as config-error, even inside the workspace', async () => {
    fs.writeFileSync(decisionsFile, FIXTURE);
    writeConfig({ dashboard: { decisionsFile: decisionsFile } });
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toEqual({ ok: false, code: 'config-error', message: expect.stringContaining('relative to the workspace root') });
  });

  it('reports a non-string dashboard.decisionsFile as config-error', async () => {
    fs.writeFileSync(decisionsFile, FIXTURE);
    writeConfig({ dashboard: { decisionsFile: 42 } });
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toEqual({ ok: false, code: 'config-error', message: expect.stringContaining('dashboard.decisionsFile') });
  });
});

describe('GET decisions/image (#1938)', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const decisionsDir = () => path.dirname(decisionsFile);

  beforeEach(() => {
    fs.writeFileSync(decisionsFile, FIXTURE);
  });

  async function image(requested: string | null) {
    let status = 0;
    let headers: Record<string, unknown> = {};
    const chunks: Buffer[] = [];
    const res = {
      writeHead: (code: number, h?: Record<string, unknown>) => { status = code; headers = h ?? {}; },
      end: (data?: string | Buffer) => { if (data !== undefined) chunks.push(Buffer.from(data)); },
    } as unknown as http.ServerResponse;
    await handleDecisionsImage(res, workspace, requested);
    const body = Buffer.concat(chunks);
    return { status, headers, body, json: () => JSON.parse(body.toString('utf8')) };
  }

  function writeImage(rel: string, bytes: Buffer | string = PNG): string {
    const file = path.join(workspace, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
  }

  it('serves a relative path from beside the decisions file, as an image that is never sniffed', async () => {
    writeImage('codev/state/decision-assets/compact.png');
    const r = await image('decision-assets/compact.png');
    expect(r.status).toBe(200);
    expect(r.body.equals(PNG)).toBe(true);
    expect(r.headers).toMatchObject({
      'Content-Type': 'image/png',
      'Content-Length': PNG.length,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': expect.stringContaining('sandbox'),
    });
    // Tower's global `Cache-Control: no-store` is left to stand.
    expect(r.headers).not.toHaveProperty('Cache-Control');
  });

  it('is not-found when the image goes between being located and being read', async () => {
    writeImage('codev/state/going.png');
    const enoent = Object.assign(new Error('gone'), { code: 'ENOENT' });
    vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(enoent);
    const r = await image('going.png');
    expect(r.status).toBe(404);
    expect(r.json().code).toBe('not-found');
  });

  it('serves an SVG with nosniff and the sandboxing policy every workspace file carries (#2084)', async () => {
    writeImage('codev/state/evil.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const r = await image('evil.svg');
    expect(r.status).toBe(200);
    expect(r.headers).toMatchObject({
      'Content-Type': 'image/svg+xml',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': WORKSPACE_FILE_CSP,
    });
  });

  it('resolves a `/`-rooted path against the workspace root', async () => {
    writeImage('docs/stacked.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const r = await image('/docs/stacked.svg');
    expect(r.status).toBe(200);
    expect(r.headers['Content-Type']).toBe('image/svg+xml');
  });

  it('resolves a relative path against the configured decisions file, not the default', async () => {
    writeConfig({ dashboard: { decisionsFile: 'notes/decisions.md' } });
    fs.mkdirSync(path.join(workspace, 'notes'));
    fs.writeFileSync(path.join(workspace, 'notes/decisions.md'), FIXTURE);
    writeImage('notes/shot.JPEG');
    writeImage('codev/state/shot.JPEG');
    expect((await image('shot.JPEG')).headers['Content-Type']).toBe('image/jpeg');
    fs.rmSync(path.join(workspace, 'notes/shot.JPEG'));
    expect((await image('shot.JPEG')).json().code).toBe('not-found');
  });

  it.each([
    ['a relative path through ..', () => '../../../outside.png'],
    ['a `/`-rooted path through ..', () => '/../outside.png'],
    ['a sibling directory whose name extends the workspace\'s', () => `../../../${path.basename(workspace)}-sibling/x.png`],
  ])('refuses %s as outside-workspace', async (_what, requested) => {
    fs.writeFileSync(path.join(tmpDir, 'outside.png'), PNG);
    const r = await image(requested());
    expect(r.status).toBe(400);
    expect(r.json()).toEqual({ ok: false, code: 'outside-workspace', message: expect.stringContaining(requested()) });
  });

  it('reaches nothing outside through an absolute filesystem path', async () => {
    const outside = path.join(tmpDir, 'outside.png');
    fs.writeFileSync(outside, PNG);
    // POSIX reads it as `/`-rooted at the workspace, where nothing is; a drive path is plainly outside.
    expect((await image(outside)).json().code).toBe(process.platform === 'win32' ? 'outside-workspace' : 'not-found');
  });

  it('refuses a symlink that points outside the workspace', async () => {
    fs.writeFileSync(path.join(tmpDir, 'outside.png'), PNG);
    fs.symlinkSync(path.join(tmpDir, 'outside.png'), path.join(decisionsDir(), 'linked.png'));
    const r = await image('linked.png');
    expect(r.status).toBe(400);
    expect(r.json().code).toBe('outside-workspace');
  });

  it('refuses a path through a symlinked directory outside the workspace', async () => {
    fs.mkdirSync(path.join(tmpDir, 'elsewhere'));
    fs.writeFileSync(path.join(tmpDir, 'elsewhere', 'x.png'), PNG);
    fs.symlinkSync(path.join(tmpDir, 'elsewhere'), path.join(decisionsDir(), 'assets'));
    expect((await image('assets/x.png')).json().code).toBe('outside-workspace');
  });

  it('serves a symlink to an image inside the workspace', async () => {
    writeImage('docs/real.png');
    fs.symlinkSync(path.join(workspace, 'docs/real.png'), path.join(decisionsDir(), 'linked.png'));
    expect((await image('linked.png')).status).toBe(200);
  });

  it.each(['notes.md', '.env', 'image.png.txt', 'noextension', 'shot.bmp'])('refuses %s as not-an-image, even when it exists', async (rel) => {
    writeImage(`codev/state/${rel}`, 'secret');
    const r = await image(rel);
    expect(r.status).toBe(415);
    expect(r.json().code).toBe('not-an-image');
  });

  it('refuses an image-named symlink to a file that is not an image', async () => {
    writeImage('.env', 'TOKEN=secret');
    fs.symlinkSync(path.join(workspace, '.env'), path.join(decisionsDir(), 'innocent.png'));
    const r = await image('innocent.png');
    expect(r.status).toBe(415);
    expect(r.body.toString()).not.toContain('secret');
  });

  it('refuses an image over the size limit, and serves one at it', async () => {
    const big = writeImage('codev/state/big.png', '');
    fs.truncateSync(big, MAX_DECISIONS_IMAGE_BYTES + 1);
    const r = await image('big.png');
    expect(r.status).toBe(413);
    expect(r.json().code).toBe('image-too-large');
    fs.truncateSync(big, MAX_DECISIONS_IMAGE_BYTES);
    expect((await image('big.png')).status).toBe(200);
  });

  it('is not-found for a missing image, a directory named like one, and a path through a file', async () => {
    fs.mkdirSync(path.join(decisionsDir(), 'dir.png'));
    for (const requested of ['missing.png', 'dir.png', 'pending-decisions.md/x.png']) {
      const r = await image(requested);
      expect(r.status).toBe(404);
      expect(r.json().code).toBe('not-found');
    }
  });

  it.each([null, '', 'a\0.png'])('refuses the path %j as invalid-request', async (requested) => {
    const r = await image(requested);
    expect(r.status).toBe(400);
    expect(r.json().code).toBe('invalid-request');
  });

  it('serves nothing when the decisions file is missing or outside the workspace', async () => {
    writeImage('codev/state/x.png');
    fs.rmSync(decisionsFile);
    expect((await image('x.png')).json().code).toBe('not-found');
    writeConfig({ dashboard: { decisionsFile: '../outside.md' } });
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), FIXTURE);
    expect((await image('/codev/state/x.png')).json().code).toBe('outside-workspace');
  });
});

describe('POST decisions/rule', () => {
  beforeEach(() => {
    fs.writeFileSync(decisionsFile, FIXTURE);
  });

  it('writes a valid ruling to disk and returns the re-parsed document', async () => {
    const { status, body } = await rule({ id: 'main-11', word: 'accept', comment: COMMENT, fingerprint: fingerprintOf(FIXTURE, 'main-11') });
    expect(status).toBe(200);
    const written = fs.readFileSync(decisionsFile, 'utf8');
    expect(written).toBe(fixtureRuledWith(`accept\n\n${COMMENT}\n`));
    expect(body).toEqual({ ok: true, document: expect.any(Object) });
    const item = (body.document as DecisionsDocument).items.find(i => i.id === 'main-11')!;
    expect(item.currentRuling).toBe(`accept\n\n${COMMENT}`);
    expect(item.fingerprint).toBe(fingerprintOf(written, 'main-11'));
    expect((body.document as DecisionsDocument).version).toBe(versionOf(written));
    expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('main-11'));
  });

  describe('telling the hub architect (#1828)', () => {
    it('sends one notice, after the ruling is on disk', async () => {
      let onDisk = '';
      notify.mockImplementation(async () => { onDisk = fs.readFileSync(decisionsFile, 'utf8'); });
      expect((await rule({ id: 'main-11', word: 'accept', comment: COMMENT, fingerprint: fingerprintOf(FIXTURE, 'main-11') })).status).toBe(200);
      expect(notify.mock.calls).toEqual([[`RULED main-11: accept\n${COMMENT}`]]);
      expect(onDisk).toBe(fixtureRuledWith(`accept\n\n${COMMENT}\n`));
    });

    it('sends a comment-only submit as an answer in the owner\'s own words, not as a question (Issue #2443)', async () => {
      await rule({ id: 'main-11', comment: `  ${COMMENT}\n`, fingerprint: fingerprintOf(FIXTURE, 'main-11') });
      expect(notify.mock.calls).toEqual([[`ANSWERED main-11 in the owner's own words:\n${COMMENT}`]]);
    });

    it('logs a failed notice and leaves the ruling response unchanged', async () => {
      const request = { id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') };
      const told = await rule(request);
      fs.writeFileSync(decisionsFile, FIXTURE);
      notify.mockRejectedValueOnce(new Error('no architect registered'));
      const untold = await rule(request);
      expect(untold).toEqual(told);
      expect(untold.status).toBe(200);
      expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(fixtureRuledWith('accept\n'));
      expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('no architect registered'));
    });
  });

  it('never takes the file path from the request', async () => {
    const outside = path.join(tmpDir, 'outside.md');
    fs.writeFileSync(outside, FIXTURE);
    const { status } = await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11'), path: outside, file: outside });
    expect(status).toBe(200);
    expect(fs.readFileSync(outside, 'utf8')).toBe(FIXTURE);
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(fixtureRuledWith('accept\n'));
  });

  const refusals: Array<[string, () => unknown, number, string]> = [
    ['an unknown word', () => ({ id: 'main-11', word: 'merge', fingerprint: fingerprintOf(FIXTURE, 'main-11') }), 409, 'unknown-word'],
    ['a stale fingerprint', () => ({ id: 'main-11', word: 'accept', fingerprint: 'stale' }), 409, 'item-changed'],
    ['a missing item', () => ({ id: 'main-99', word: 'accept', fingerprint: 'x' }), 409, 'heading-missing'],
    ['no word and no comment', () => ({ id: 'main-11', comment: '  ', fingerprint: fingerprintOf(FIXTURE, 'main-11') }), 400, 'empty-ruling'],
    ['a comment with a heading', () => ({ id: 'main-11', comment: 'ok\n## Ruled', fingerprint: fingerprintOf(FIXTURE, 'main-11') }), 400, 'comment-heading'],
    ['malformed JSON', () => '{ "id": ', 400, 'invalid-request'],
    ['a JSON array', () => [], 400, 'invalid-request'],
    ['a missing id', () => ({ word: 'accept', fingerprint: 'x' }), 400, 'invalid-request'],
    ['a missing fingerprint', () => ({ id: 'main-11', word: 'accept' }), 400, 'invalid-request'],
    ['a non-string word', () => ({ id: 'main-11', word: 1, fingerprint: 'x' }), 400, 'invalid-request'],
    ['a non-string comment', () => ({ id: 'main-11', comment: ['x'], fingerprint: 'x' }), 400, 'invalid-request'],
    ['an oversized body', () => JSON.stringify({ id: 'main-11', comment: 'x'.repeat(MAX_RULE_BODY_BYTES), fingerprint: 'x' }), 400, 'invalid-request'],
  ];

  for (const [what, body, status, code] of refusals) {
    it(`refuses ${what} (${code}) and leaves the file byte-identical`, async () => {
      const result = await rule(body());
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ ok: false, code, message: expect.any(String) });
      expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(FIXTURE);
      expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining(code));
      expect(notify).not.toHaveBeenCalled();
    });
  }

  it('rules a task with its word and tells the hub, and refuses an unknown kind (unknown-kind, 409) leaving the file as it was (Spec 2209)', async () => {
    const kinded = (kind: string) =>
      `## Open\n\n### web-8 · 2026-12-11 16:40 UTC · Sign in?\n\n**Kind:** ${kind}\n\n- **Impact:** x.\n\n**Your word:** \`done\` = signed in / \`cannot\` = say why\n`;
    fs.writeFileSync(decisionsFile, kinded('task'));
    const done = await rule({ id: 'web-8', word: 'done', fingerprint: fingerprintOf(kinded('task'), 'web-8') });
    expect(done.status).toBe(200);
    expect(done.body.document.items[0]).toMatchObject({ kind: 'task', currentRuling: 'done' });
    expect(notify.mock.calls).toEqual([['RULED web-8: done']]);

    notify.mockClear();
    fs.writeFileSync(decisionsFile, kinded('chore'));
    const refused = await rule({ id: 'web-8', word: 'done', fingerprint: fingerprintOf(kinded('chore'), 'web-8') });
    expect(refused).toEqual({ status: 409, body: { ok: false, code: 'unknown-kind', message: expect.stringContaining('"chore"') } });
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(kinded('chore'));
    expect(notify).not.toHaveBeenCalled();
    const read = await get();
    expect(read.body.document.items[0]).toMatchObject({ kind: 'unknown', kindWritten: 'chore', writable: false, questionTo: 'main' });
  });

  it('refuses a ruling that would change the structure (structure-changed, 422)', async () => {
    const text = FIXTURE.replace(ACCEPT_LINE, '**Your word:** `####` = a heading / `hold`');
    fs.writeFileSync(decisionsFile, text);
    const result = await rule({ id: 'main-11', word: '####', fingerprint: fingerprintOf(text, 'main-11') });
    expect(result.status).toBe(422);
    expect(result.body.code).toBe('structure-changed');
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(text);
  });

  it('refuses a file that is not valid UTF-8 and leaves its bytes alone', async () => {
    const bytes = Buffer.concat([Buffer.from(FIXTURE), Buffer.from([0xff, 0xfe, 0x0a])]);
    fs.writeFileSync(decisionsFile, bytes);
    const result = await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(bytes.toString('utf8'), 'main-11') });
    expect(result.status).toBe(422);
    expect(result.body.code).toBe('not-utf8');
    expect(fs.readFileSync(decisionsFile).equals(bytes)).toBe(true);
  });

  it('is not-found when the file is absent', async () => {
    fs.rmSync(decisionsFile);
    const result = await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') });
    expect(result.status).toBe(404);
    expect(result.body.code).toBe('not-found');
    expect(fs.existsSync(decisionsFile)).toBe(false);
  });

  it('refuses to write through a symlink that leaves the workspace', async () => {
    const outside = path.join(tmpDir, 'outside.md');
    fs.writeFileSync(outside, FIXTURE);
    fs.rmSync(decisionsFile);
    fs.symlinkSync(outside, decisionsFile);
    const result = await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') });
    expect(result.status).toBe(400);
    expect(result.body.code).toBe('outside-workspace');
    expect(fs.readFileSync(outside, 'utf8')).toBe(FIXTURE);
  });

  it('honours the configured path, including a config.local.json override', async () => {
    const projectPath = path.join(workspace, 'notes', 'project.md');
    const localPath = path.join(workspace, 'notes', 'local.md');
    fs.mkdirSync(path.dirname(projectPath), { recursive: true });
    fs.writeFileSync(projectPath, FIXTURE);
    fs.writeFileSync(localPath, FIXTURE);
    writeConfig({ dashboard: { decisionsFile: 'notes/project.md' } });
    writeConfig({ dashboard: { decisionsFile: 'notes/local.md' } }, 'config.local.json');

    expect((await get()).body.document.path).toBe('notes/local.md');
    const result = await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') });
    expect(result.status).toBe(200);
    expect(result.body.document.path).toBe('notes/local.md');
    expect(fs.readFileSync(localPath, 'utf8')).toBe(fixtureRuledWith('accept\n'));
    expect(fs.readFileSync(projectPath, 'utf8')).toBe(FIXTURE);
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(FIXTURE);
  });

  it('reads the config on every request', async () => {
    const other = path.join(workspace, 'other.md');
    fs.writeFileSync(other, FIXTURE);
    expect((await get()).body.document.path).toBe(DEFAULT_DECISIONS_FILE);
    writeConfig({ dashboard: { decisionsFile: 'other.md' } });
    expect((await get()).body.document.path).toBe('other.md');
    expect((await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') })).body.document.path).toBe('other.md');
  });

  it('applies exactly one of two concurrent rulings for the same item', async () => {
    const fingerprint = fingerprintOf(FIXTURE, 'main-11');
    const [first, second] = await Promise.all([
      rule({ id: 'main-11', word: 'accept', fingerprint }),
      rule({ id: 'main-11', word: 'rework', fingerprint }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const refused = first.status === 409 ? first : second;
    expect(refused.body.code).toBe('already-ruled');
    const winner = first.status === 200 ? 'accept' : 'rework';
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(fixtureRuledWith(`${winner}\n`));
    expect(notify.mock.calls).toEqual([[`RULED main-11: ${winner}`]]);
  });

  it('replaces the file by rename: a new inode, and nothing written in place', async () => {
    const before = fs.statSync(decisionsFile).ino;
    await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') });
    expect(fs.statSync(decisionsFile).ino).not.toBe(before);
    expect(fs.readdirSync(path.dirname(decisionsFile))).toEqual(['pending-decisions.md']);
  });

  it('refuses as write-failed, leaving the original intact and no temporary file, when the rename fails', async () => {
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EIO: rename failed'), { code: 'EIO' }));
    const request = { id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') };
    const failed = await rule(request);
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ ok: false, code: 'write-failed', message: expect.stringContaining('EIO: rename failed') });
    expect(rename).toHaveBeenCalledOnce();
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(FIXTURE);
    expect(fs.readdirSync(path.dirname(decisionsFile))).toEqual(['pending-decisions.md']);
    expect(notify).not.toHaveBeenCalled();

    // The failure does not wedge the file's write queue.
    expect((await rule(request)).status).toBe(200);
    expect(fs.readFileSync(decisionsFile, 'utf8')).toBe(fixtureRuledWith('accept\n'));
  });

  it('keeps a symlinked decisions file a symlink and updates its in-workspace target', async () => {
    const target = path.join(workspace, 'docs', 'decisions.md');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, FIXTURE);
    fs.rmSync(decisionsFile);
    fs.symlinkSync('../../docs/decisions.md', decisionsFile);
    // Read back rather than compared with the literal: Windows stores the link target with
    // backslash separators, and the assertion is that the write leaves the link as made.
    const linkTarget = fs.readlinkSync(decisionsFile);

    const result = await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') });
    expect(result.status).toBe(200);
    expect(result.body.document.path).toBe(DEFAULT_DECISIONS_FILE);
    expect(fs.lstatSync(decisionsFile).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(decisionsFile)).toBe(linkTarget);
    expect(fs.readFileSync(target, 'utf8')).toBe(fixtureRuledWith('accept\n'));
    expect(fs.readdirSync(path.dirname(target))).toEqual(['decisions.md']);
  });

  // POSIX-only assertion: checks the 0640 mode bits, which NTFS does not carry (Node reports 0666).
  it.skipIf(process.platform === 'win32')('keeps the file permissions', async () => {
    fs.chmodSync(decisionsFile, 0o640);
    await rule({ id: 'main-11', word: 'accept', fingerprint: fingerprintOf(FIXTURE, 'main-11') });
    expect(fs.statSync(decisionsFile).mode & 0o7777).toBe(0o640);
  });
});

describe('decisionsFilePresent (the state flag)', () => {
  it('is true when the file exists and false when it does not', async () => {
    expect(await decisionsFilePresent(workspace, log)).toBe(false);
    fs.writeFileSync(decisionsFile, FIXTURE);
    expect(await decisionsFilePresent(workspace, log)).toBe(true);
    fs.rmSync(decisionsFile);
    expect(await decisionsFilePresent(workspace, log)).toBe(false);
  });

  it('is false for a file outside the workspace', async () => {
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), FIXTURE);
    fs.symlinkSync(path.join(tmpDir, 'outside.md'), decisionsFile);
    expect(await decisionsFilePresent(workspace, log)).toBe(false);
  });

  it('is false on a config error, logged once rather than on every poll', async () => {
    fs.writeFileSync(decisionsFile, FIXTURE);
    writeConfig('{ not json');
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await decisionsFilePresent(workspace, log)).toBe(false);
    vi.setSystemTime(Date.now() + CONFIGURED_PATH_MEMO_MS);
    expect(await decisionsFilePresent(workspace, log)).toBe(false);
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining(workspace));
  });

  it('sees a config change after the memo window', async () => {
    fs.writeFileSync(decisionsFile, FIXTURE);
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await decisionsFilePresent(workspace, log)).toBe(true);
    writeConfig({ dashboard: { decisionsFile: 'absent.md' } });
    vi.setSystemTime(Date.now() + CONFIGURED_PATH_MEMO_MS - 1);
    expect(await decisionsFilePresent(workspace, log)).toBe(true);
    vi.setSystemTime(Date.now() + 1);
    expect(await decisionsFilePresent(workspace, log)).toBe(false);
  });

  it('memoizes only the configured path, never the file: presence follows the disk at once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await decisionsFilePresent(workspace, log)).toBe(false);
    fs.writeFileSync(decisionsFile, FIXTURE);
    expect(await decisionsFilePresent(workspace, log)).toBe(true);
  });
});
