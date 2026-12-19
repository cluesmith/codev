/**
 * Spec 2337 R1, through a running Tower: the paste-image route its three callers share.
 *
 * - The VS Code extension's upload, as it sends it (the SDK's `TowerClient.pasteImage`, PNG bytes,
 *   `Content-Type: image/png`), and the terminal view's (the page's request: the clipboard's type and the
 *   key header) each get a path in `<Tower's state folder>/paste-images`, the file owner-only.
 * - What is not an image is refused 415 with the route's reason, which the SDK hands back as its error
 *   (VS Code shows `Image upload failed: <reason>`), and nothing is kept.
 * - When Tower starts it sweeps the route's files a day old, and keeps one just uploaded and every other
 *   file in the folder (the architect's ask: an image pasted a moment before a sweep never vanishes).
 *
 * A throwaway Tower (its own port, state folder and socket folder; never 4100) on a throwaway workspace.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';
import { TowerClient } from '@cluesmith/codev-sdk/tower-client';
import { NOT_ATTACHABLE, TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { createIsolatedAgentFarmDir, encodeWorkspacePath, removeIsolatedAgentFarmDir, startTower, waitFor, type TowerHandle } from './helpers/tower-test-utils.js';
import { PASTE_IMAGE_NAME } from '../servers/paste-images.js';

const POSIX = process.platform !== 'win32';
const HOUR = 60 * 60 * 1000;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

let tower: TowerHandle;
let stateDir: string;
let images: string;
let workspace: string;
let seeded: { dayOld: string; fresh: string; notes: string };

/** A file in the image folder, last changed `ageMs` ago. */
function seed(name: string, bytes: Buffer, ageMs: number): string {
  const file = path.join(images, name);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  const at = (Date.now() - ageMs) / 1000;
  fs.utimesSync(file, at, at);
  return file;
}

beforeAll(async () => {
  workspace = fs.mkdtempSync(path.join(tmpdir(), 'codev-2337-ws-'));
  // Tower's state folder, made here so its image folder holds files before Tower starts.
  stateDir = createIsolatedAgentFarmDir();
  images = path.join(stateDir, 'paste-images');
  fs.mkdirSync(images, { mode: 0o700 });
  seeded = {
    dayOld: seed(`paste-${crypto.randomUUID()}.png`, PNG, 25 * HOUR),
    fresh: seed(`paste-${crypto.randomUUID()}.png`, PNG, 0),
    notes: seed('notes.txt', Buffer.from('not the route\'s'), 72 * HOUR),
  };
  tower = await startTower(undefined, { CODEV_AGENT_FARM_DIR: stateDir });
});

afterAll(async () => {
  await tower?.stop();
  if (stateDir) removeIsolatedAgentFarmDir(stateDir);
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true });
});

const routeUrl = (): string => `http://127.0.0.1:${tower.port}/workspace/${encodeWorkspacePath(workspace)}/api/paste-image`;

/** The VS Code extension's client, as `connection-manager` builds it: the local key, this Tower's port. */
const vscodeClient = (): TowerClient => new TowerClient({ port: tower.port, host: '127.0.0.1', getAuthKey: () => ensureLocalKey() });

/** The terminal view's request (`uploadPasteImage`): the clipboard blob's type, the key header. */
const pageUpload = (bytes: Buffer, type: string): Promise<Response> => fetch(routeUrl(), {
  method: 'POST',
  headers: { 'Content-Type': type, [TOWER_KEY_HEADER]: ensureLocalKey() },
  body: bytes,
});

const routeFiles = (): string[] => fs.readdirSync(images).filter(name => PASTE_IMAGE_NAME.test(name)).sort();

describe('the paste-image route\'s callers keep working (Spec 2337 R1, SC7a)', () => {
  it('at start, Tower swept the route\'s file a day old and kept the fresh one and the folder\'s other files', async () => {
    // The sweep is start-up maintenance after Tower takes requests (tower-server.ts), so it may still be
    // on its way when the health check answers.
    expect(await waitFor(async () => !fs.existsSync(seeded.dayOld), 10_000)).toBe(true);
    expect(fs.existsSync(seeded.fresh)).toBe(true);
    expect(fs.existsSync(seeded.notes)).toBe(true);
  });

  it('VS Code\'s upload (TowerClient.pasteImage, PNG) gets a path in <state>/paste-images, owner-only', async () => {
    const result = await vscodeClient().pasteImage(workspace, new Uint8Array(PNG), 'image/png');

    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(path.dirname(result.path!)).toBe(images);
    expect(path.basename(result.path!)).toMatch(/^paste-.*\.png$/);
    expect(fs.readFileSync(result.path!)).toEqual(PNG);
    if (POSIX) {
      expect(fs.statSync(result.path!).mode & 0o777).toBe(0o600);
      expect(fs.statSync(images).mode & 0o777).toBe(0o700);
    }
  });

  it('the terminal view\'s upload gets a path in the same folder; a JPEG is kept as .jpg whatever its type said', async () => {
    const png = await pageUpload(PNG, 'image/png');
    const jpeg = await pageUpload(JPEG, 'image/png');

    expect(png.status).toBe(200);
    expect(jpeg.status).toBe(200);
    const pngPath = ((await png.json()) as { path: string }).path;
    const jpegPath = ((await jpeg.json()) as { path: string }).path;
    expect(path.dirname(pngPath)).toBe(images);
    expect(path.extname(jpegPath)).toBe('.jpg');
    expect(fs.readFileSync(jpegPath)).toEqual(JPEG);
  });

  it('what is not an image is refused 415 with the route\'s reason, to each caller, and nothing is kept', async () => {
    const before = routeFiles();

    const fromVscode = await vscodeClient().pasteImage(workspace, new Uint8Array(Buffer.from('plain text, not a picture')), 'image/png');
    const fromPage = await pageUpload(Buffer.from('plain text, not a picture'), 'image/png');
    const empty = await pageUpload(Buffer.alloc(0), 'image/png');

    expect(fromVscode).toEqual({ ok: false, error: NOT_ATTACHABLE });
    expect(fromPage.status).toBe(415);
    expect(await fromPage.json()).toEqual({ error: NOT_ATTACHABLE });
    expect(empty.status).toBe(415);
    expect(routeFiles()).toEqual(before);
  });
});
