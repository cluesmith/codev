/**
 * The images Tower's `paste-image` route keeps (Spec 2337 R1): the terminal view's paste, the VS Code
 * extension's and the conversation view's attachments all upload through it.
 *
 * - Only PNG, JPEG, GIF and WebP are kept, read from the bytes themselves ({@link imageKind}); the file's
 *   extension is what the bytes are, never the request's `Content-Type`.
 * - They are kept in `<Tower's state folder>/paste-images` (`AGENT_FARM_DIR`), not the shared temporary
 *   folder: inside the account's own folder, which no other account can create first or read. On macOS
 *   and Linux the folder is 0700 and each file 0600, and a folder that is a link or another account's is
 *   refused, with nothing written; on Windows the folder takes the private access of the profile it is in.
 * - They are kept a day ({@link sweepPasteImages}): a file's age is its own, so one uploaded a moment ago
 *   is never removed.
 * - No route reads them back: the route answers the path alone.
 *
 * `AGENT_FARM_DIR` is fixed when `@cluesmith/codev-core/constants` loads, so every function takes the
 * folder as an argument too; the tests pass a temporary one.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';
import { PASTE_IMAGE_MAX_BYTES } from '@cluesmith/codev-types';

/** What the bytes are, as the file's extension: the four types the Claude API takes. */
export type ImageKind = 'png' | 'jpg' | 'gif' | 'webp';

/** The route's refusal of anything else, an empty body included. */
export const NOT_AN_IMAGE = 'Not an image: PNG, JPEG, GIF or WebP only';

/** How long the route's files are kept: a day from each file's own upload. */
export const PASTE_IMAGE_KEEP_MS = 24 * 60 * 60 * 1000;

/** How often a running Tower sweeps them, after its sweep at start. */
export const PASTE_IMAGE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** The names the route gives its files, before this change and after: `paste-<uuid>.<extension>`. */
export const PASTE_IMAGE_NAME = /^paste-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;

/** How many leading bytes {@link imageKind} reads. */
const SNIFF_BYTES = 12;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

function startsWith(bytes: Uint8Array, expected: readonly number[], at = 0): boolean {
  if (bytes.length < at + expected.length) return false;
  return expected.every((byte, i) => bytes[at + i] === byte);
}

function ascii(text: string): number[] {
  return [...text].map(char => char.charCodeAt(0));
}

/** What image the bytes begin as, or null for anything else (an empty body included). */
export function imageKind(bytes: Uint8Array): ImageKind | null {
  if (startsWith(bytes, PNG)) return 'png';
  if (startsWith(bytes, JPEG)) return 'jpg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'webp';
  return null;
}

/** The route's folder: `<AGENT_FARM_DIR>/paste-images`. */
export function pasteImageDir(stateDir: string = AGENT_FARM_DIR): string {
  return path.join(stateDir, 'paste-images');
}

/** What the folder checks may be told instead of the running process's (tests). */
export interface FolderChecks {
  /** The account Tower runs as (`process.getuid`). */
  getuid?: () => number;
  /** `process.platform`: on Windows no mode or owner is checked. */
  platform?: NodeJS.Platform;
}

/** The folder is not one Tower may keep images in: a link, a file, or another account's. */
export class PasteImageFolderError extends Error {}

/**
 * Refuse a folder that is not a real folder owned by Tower's account (macOS and Linux), and set its
 * mode to 0700. On Windows nothing is checked.
 */
function checkFolder(dir: string, checks: FolderChecks): void {
  if ((checks.platform ?? process.platform) === 'win32') return;
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink()) throw new PasteImageFolderError(`The image folder ${dir} is a link, not a folder: nothing was stored`);
  if (!stat.isDirectory()) throw new PasteImageFolderError(`The image folder ${dir} is not a folder: nothing was stored`);
  const uid = (checks.getuid ?? process.getuid)?.();
  if (uid !== undefined && stat.uid !== uid) {
    throw new PasteImageFolderError(`The image folder ${dir} belongs to another account: nothing was stored`);
  }
  if ((stat.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
}

/** Create the folder (0700), or check the one there; throws {@link PasteImageFolderError} for one refused. */
export function ensurePasteImageDir(dir: string = pasteImageDir(), checks: FolderChecks = {}): void {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new PasteImageFolderError(`The image folder ${dir} could not be made: ${(err as Error).message}`);
  }
  checkFolder(dir, checks);
}

/** What the route answers for an upload. */
export type PasteImageWrite =
  | { ok: true; path: string }
  | { ok: false; status: 415 | 500; error: string };

/**
 * Keep an uploaded image: refused 415 unless the bytes are one of the four images; refused 500, nothing
 * written, when the folder is refused. The file is `paste-<uuid>.<what the bytes are>`, mode 0600.
 */
export function writePasteImage(bytes: Uint8Array, dir: string = pasteImageDir(), checks: FolderChecks = {}): PasteImageWrite {
  const kind = imageKind(bytes);
  if (kind === null) return { ok: false, status: 415, error: NOT_AN_IMAGE };
  try {
    ensurePasteImageDir(dir, checks);
  } catch (err) {
    if (err instanceof PasteImageFolderError) return { ok: false, status: 500, error: err.message };
    throw err;
  }
  const file = path.join(dir, `paste-${crypto.randomUUID()}.${kind}`);
  fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
  return { ok: true, path: file };
}

/** What a sweep did. */
export interface PasteImageSweep {
  removed: number;
  /** Files it should have removed and could not, with why. */
  failed: string[];
}

/**
 * Remove the route's own files (named {@link PASTE_IMAGE_NAME}) last changed more than
 * {@link PASTE_IMAGE_KEEP_MS} before `now`. Nothing else in the folder is touched. A folder not there yet
 * has nothing to sweep; one that is refused (a link, another account's) or cannot be read throws.
 * Like an upload, a sweep checks the folder first, and so sets its mode back to 0700 on macOS and Linux
 * if something widened it (R1.3).
 */
export function sweepPasteImages(now: number, dir: string = pasteImageDir(), checks: FolderChecks = {}): PasteImageSweep {
  if (!fs.existsSync(dir) && !isLink(dir)) return { removed: 0, failed: [] };
  checkFolder(dir, checks);
  const sweep: PasteImageSweep = { removed: 0, failed: [] };
  for (const name of fs.readdirSync(dir)) {
    if (!PASTE_IMAGE_NAME.test(name)) continue;
    const file = path.join(dir, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(file);
    } catch (err) {
      // Removed since the listing: by a sweep of another Tower on this folder, say.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      sweep.failed.push(`${name}: ${(err as Error).message}`);
      continue;
    }
    if (!stat.isFile() || now - stat.mtimeMs <= PASTE_IMAGE_KEEP_MS) continue;
    try {
      fs.unlinkSync(file);
      sweep.removed += 1;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      sweep.failed.push(`${name}: ${(err as Error).message}`);
    }
  }
  return sweep;
}

function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Whether `file` is one of the route's own images (Spec 2337 R2.2), for a line's attachments:
 * - `own`: a regular file directly in the folder, named as the route names its files, at most the size
 *   limit, whose bytes are the image its extension says;
 * - `missing`: named as one of the route's files in the folder, and no longer there (swept);
 * - `not-own`: anything else: another folder, a link, another name, another kind of file.
 */
export function ownPasteImage(file: unknown, dir: string = pasteImageDir()): 'own' | 'missing' | 'not-own' {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return 'not-own';
  const name = path.basename(file);
  const named = PASTE_IMAGE_NAME.exec(name);
  if (named === null) return 'not-own';
  let realDir: string;
  let realParent: string;
  try {
    realDir = fs.realpathSync(dir);
    realParent = fs.realpathSync(path.dirname(file));
  } catch {
    // The folder itself is gone: what was in it is missing, if it was named as the folder's.
    return path.resolve(path.dirname(file)) === path.resolve(dir) ? 'missing' : 'not-own';
  }
  if (realParent !== realDir) return 'not-own';
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(path.join(realDir, name));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'not-own';
  }
  if (!stat.isFile() || stat.size === 0 || stat.size > PASTE_IMAGE_MAX_BYTES) return 'not-own';
  const head = Buffer.alloc(SNIFF_BYTES);
  let read: number;
  try {
    const fd = fs.openSync(path.join(realDir, name), 'r');
    try {
      read = fs.readSync(fd, head, 0, SNIFF_BYTES, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    // Swept between the look and the read; anything else that cannot be read is not taken.
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'not-own';
  }
  return imageKind(head.subarray(0, read)) === named[1] ? 'own' : 'not-own';
}
