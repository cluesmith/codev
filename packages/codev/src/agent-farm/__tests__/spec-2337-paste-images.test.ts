/**
 * Spec 2337 R1: the paste-image route's images. Only PNG, JPEG, GIF and WebP, read from the bytes; kept
 * owner-only in Tower's own state folder; swept a day after each file's own upload, so one just pasted is
 * never removed; and {@link ownPasteImage}, which a line's attachments are checked with (R2.2).
 *
 * Every case runs in a temporary folder passed in: never the real `~/.agent-farm`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NOT_ATTACHABLE, PASTE_IMAGE_MAX_BYTES } from '@cluesmith/codev-types';
import {
  PASTE_IMAGE_KEEP_MS,
  PASTE_IMAGE_NAME,
  ensurePasteImageDir,
  imageKind,
  ownPasteImage,
  pasteImageDir,
  sweepPasteImages,
  writePasteImage,
} from '../servers/paste-images.js';

const POSIX = process.platform !== 'win32';
const HOUR = 60 * 60 * 1000;

/** The first bytes of each kind, then a little more: enough for the sniff. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const GIF87 = Buffer.from('GIF87a\x01\x00\x01\x00\x00\x00', 'latin1');
const GIF89 = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([30, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

let state: string;
let dir: string;

beforeEach(() => {
  state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2337-state-')));
  dir = pasteImageDir(state);
});

afterEach(() => {
  fs.rmSync(state, { recursive: true, force: true });
});

const name = (ext: string): string => `paste-${crypto.randomUUID()}.${ext}`;

/** A file in the folder, last changed `ageMs` ago. */
function put(fileName: string, bytes: Buffer, ageMs: number, now: number, inDir = dir): string {
  fs.mkdirSync(inDir, { recursive: true, mode: 0o700 });
  const file = path.join(inDir, fileName);
  fs.writeFileSync(file, bytes);
  const at = (now - ageMs) / 1000;
  fs.utimesSync(file, at, at);
  return file;
}

describe('imageKind: what the bytes are (R1.2)', () => {
  it('reads the four kinds the Claude API takes', () => {
    expect(imageKind(PNG)).toBe('png');
    expect(imageKind(JPEG)).toBe('jpg');
    expect(imageKind(GIF87)).toBe('gif');
    expect(imageKind(GIF89)).toBe('gif');
    expect(imageKind(WEBP)).toBe('webp');
  });

  it('refuses anything else: empty, text, a BMP, a RIFF that is not WebP, a short PNG signature', () => {
    expect(imageKind(Buffer.alloc(0))).toBeNull();
    expect(imageKind(Buffer.from('hello, this is text'))).toBeNull();
    expect(imageKind(Buffer.from('BM\x36\x00\x00\x00', 'latin1'))).toBeNull();
    expect(imageKind(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')]))).toBeNull();
    expect(imageKind(PNG.subarray(0, 7))).toBeNull();
  });
});

describe('writePasteImage: the route\'s upload (R1.2, R1.3)', () => {
  it.each([['png', PNG], ['jpg', JPEG], ['gif', GIF89], ['webp', WEBP]] as const)('keeps a %s with its own extension, in <state>/paste-images', (ext, bytes) => {
    const written = writePasteImage(bytes, dir);

    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(path.dirname(written.path)).toBe(dir);
    expect(path.basename(written.path)).toMatch(PASTE_IMAGE_NAME);
    expect(path.extname(written.path)).toBe(`.${ext}`);
    expect(fs.readFileSync(written.path)).toEqual(bytes);
  });

  it('names the file by what its bytes are, whatever the request said: a JPEG is .jpg', () => {
    const written = writePasteImage(JPEG, dir);
    expect(written.ok && path.extname(written.path)).toBe('.jpg');
  });

  it.each([
    ['an empty body', Buffer.alloc(0)],
    ['text with no name', Buffer.from('not an image at all')],
    ['a BMP', Buffer.from('BM\x36\x00\x00\x00\x00\x00', 'latin1')],
  ])('refuses %s with 415 and writes nothing', (_what, bytes) => {
    const written = writePasteImage(bytes, dir);

    expect(written).toEqual({ ok: false, status: 415, error: NOT_ATTACHABLE });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it.runIf(POSIX)('makes the folder 0700 and each file 0600', () => {
    const written = writePasteImage(PNG, dir);

    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(written.ok && fs.statSync(written.path).mode & 0o777).toBe(0o600);
  });

  it.runIf(POSIX)('sets a folder already there at 0755 to 0700', () => {
    fs.mkdirSync(dir, { mode: 0o755 });
    fs.chmodSync(dir, 0o755);

    expect(writePasteImage(PNG, dir).ok).toBe(true);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });

  it.runIf(POSIX)('refuses a link in the folder\'s place with 500 naming it, and writes nothing there', () => {
    const elsewhere = fs.mkdtempSync(path.join(state, 'elsewhere-'));
    fs.symlinkSync(elsewhere, dir);

    const written = writePasteImage(PNG, dir);

    expect(written.ok).toBe(false);
    expect(!written.ok && written.status).toBe(500);
    expect(!written.ok && written.error).toContain(dir);
    expect(!written.ok && written.error).toContain('is a link');
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it.runIf(POSIX)('refuses a folder of another account with 500, and writes nothing', () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const owner = fs.statSync(dir).uid;

    const written = writePasteImage(PNG, dir, { getuid: () => owner + 1 });

    expect(written.ok).toBe(false);
    expect(!written.ok && written.status).toBe(500);
    expect(!written.ok && written.error).toContain('belongs to another account');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.runIf(POSIX)('refuses a file in the folder\'s place with 500', () => {
    const fileInItsPlace = dir;
    fs.writeFileSync(fileInItsPlace, 'a file');

    const written = writePasteImage(PNG, fileInItsPlace);

    expect(!written.ok && written.status).toBe(500);
    expect(!written.ok && written.error).toContain(fileInItsPlace);
  });

  it('checks no mode or owner on Windows: another owner\'s folder is used there', () => {
    fs.mkdirSync(dir, { recursive: true });

    const written = writePasteImage(PNG, dir, { platform: 'win32', getuid: () => -42 });

    expect(written.ok).toBe(true);
  });

  it('ensurePasteImageDir makes the state folder too when it is not there', () => {
    const fresh = pasteImageDir(path.join(state, 'not-yet'));
    ensurePasteImageDir(fresh);
    expect(fs.statSync(fresh).isDirectory()).toBe(true);
  });
});

describe('sweepPasteImages: kept a day from each file\'s own upload (R1.5)', () => {
  it('removes the route\'s files a day old; keeps one just uploaded, one 23 h old, and every other name', () => {
    const now = Date.now();
    const old = put(name('png'), PNG, 25 * HOUR, now);
    const oldJpeg = put(name('jpg'), JPEG, 30 * HOUR, now);
    const young = put(name('png'), PNG, 23 * HOUR, now);
    const notes = put('notes.txt', Buffer.from('mine'), 72 * HOUR, now);
    const lookalike = put('paste-x.png', PNG, 72 * HOUR, now);
    const justNow = writePasteImage(PNG, dir);

    const sweep = sweepPasteImages(now, dir);

    expect(sweep).toEqual({ removed: 2, failed: [] });
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(oldJpeg)).toBe(false);
    expect(fs.existsSync(young)).toBe(true);
    expect(fs.existsSync(notes)).toBe(true);
    expect(fs.existsSync(lookalike)).toBe(true);
    expect(justNow.ok && fs.existsSync(justNow.path)).toBe(true);
  });

  it('a file uploaded a moment before a sweep stays (the architect\'s ask: a terminal paste must not vanish)', () => {
    const written = writePasteImage(PNG, dir);

    expect(sweepPasteImages(Date.now() + 1000, dir).removed).toBe(0);
    expect(written.ok && fs.existsSync(written.path)).toBe(true);
    // A day and a moment later, it goes.
    expect(sweepPasteImages(Date.now() + PASTE_IMAGE_KEEP_MS + 1000, dir).removed).toBe(1);
  });

  it('has nothing to sweep before the folder is made', () => {
    expect(sweepPasteImages(Date.now(), dir)).toEqual({ removed: 0, failed: [] });
  });

  it.runIf(POSIX)('refuses to sweep through a link in the folder\'s place', () => {
    const elsewhere = fs.mkdtempSync(path.join(state, 'elsewhere-'));
    const now = Date.now();
    const theirs = put(name('png'), PNG, 30 * HOUR, now, elsewhere);
    fs.symlinkSync(elsewhere, dir);

    expect(() => sweepPasteImages(now, dir)).toThrow(/is a link/);
    expect(fs.existsSync(theirs)).toBe(true);
  });

  it('never touches the old <temporary folder>/codev-paste (E5: left as it is)', () => {
    const now = Date.now();
    const oldFolder = path.join(state, 'tmp', 'codev-paste');
    const leftAsItIs = put(name('png'), PNG, 72 * HOUR, now, oldFolder);

    writePasteImage(PNG, dir);
    sweepPasteImages(now, dir);

    expect(fs.existsSync(leftAsItIs)).toBe(true);
    expect(fs.readdirSync(oldFolder)).toEqual([path.basename(leftAsItIs)]);
  });
});

describe('ownPasteImage: a line\'s attachment is the route\'s own image (R2.2)', () => {
  it('own: a file the route wrote', () => {
    const written = writePasteImage(PNG, dir);
    expect(written.ok && ownPasteImage(written.path, dir)).toBe('own');
  });

  it('missing: the route\'s name in its folder, removed (swept)', () => {
    const written = writePasteImage(PNG, dir);
    if (written.ok) fs.rmSync(written.path);
    expect(written.ok && ownPasteImage(written.path, dir)).toBe('missing');
  });

  it('missing: the folder itself removed', () => {
    expect(ownPasteImage(path.join(dir, name('png')), dir)).toBe('missing');
  });

  it('not-own: not a string, a relative path, another folder, another name', () => {
    const now = Date.now();
    const elsewhere = put(name('png'), PNG, 0, now, path.join(state, 'other'));
    const otherName = put('picture.png', PNG, 0, now);

    expect(ownPasteImage(42, dir)).toBe('not-own');
    expect(ownPasteImage(`paste-${crypto.randomUUID()}.png`, dir)).toBe('not-own');
    expect(ownPasteImage(elsewhere, dir)).toBe('not-own');
    expect(ownPasteImage(otherName, dir)).toBe('not-own');
    expect(ownPasteImage(path.join(dir, '..', 'paste-images', '..', 'other', path.basename(elsewhere)), dir)).toBe('not-own');
  });

  it.runIf(POSIX)('not-own: a link in the folder named as the route names its files', () => {
    const now = Date.now();
    const target = put(name('png'), PNG, 0, now, path.join(state, 'other'));
    fs.mkdirSync(dir, { recursive: true });
    const link = path.join(dir, name('png'));
    fs.symlinkSync(target, link);

    expect(ownPasteImage(link, dir)).toBe('not-own');
  });

  it('not-own: bytes that are not the image its name says, empty, or over the limit', () => {
    const now = Date.now();
    const textAsPng = put(name('png'), Buffer.from('not an image'), 0, now);
    const jpegAsPng = put(name('png'), JPEG, 0, now);
    const empty = put(name('png'), Buffer.alloc(0), 0, now);
    const tooLarge = put(name('png'), Buffer.concat([PNG, Buffer.alloc(PASTE_IMAGE_MAX_BYTES)]), 0, now);

    expect(ownPasteImage(textAsPng, dir)).toBe('not-own');
    expect(ownPasteImage(jpegAsPng, dir)).toBe('not-own');
    expect(ownPasteImage(empty, dir)).toBe('not-own');
    expect(ownPasteImage(tooLarge, dir)).toBe('not-own');
  });

  it('own through another spelling of the same folder', () => {
    const written = writePasteImage(PNG, dir);
    const spelled = written.ok ? path.join(dir, '..', 'paste-images', path.basename(written.path)) : '';
    expect(ownPasteImage(spelled, dir)).toBe('own');
  });
});
