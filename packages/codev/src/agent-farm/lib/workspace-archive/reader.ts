/**
 * Spec 2104 (I2, I6): reads a workspace archive as untrusted input.
 *
 * One `ArchiveReader` holds one open file descriptor, and both passes read through it, so a
 * file swapped in at the archive's path after validation is never read.
 *
 * - `validate()` writes nothing. It checks every entry (names, types, links, duplicates),
 *   the manifest, each part's checksum and the computed uncompressed total.
 * - `extractPart()` repeats every check on each entry as it extracts, compares each entry
 *   with the validated list, and never writes through a link: files are created
 *   exclusively, links are created as links, and every folder it writes into is one this
 *   extraction created or one the caller claimed. Any difference is a refusal; the caller
 *   removes what it claimed.
 */

import { createHash } from 'node:crypto';
import {
  closeSync, constants as fsConstants, fchmodSync, fstatSync, futimesSync, lstatSync, mkdirSync,
  openSync, read, writeSync, symlinkSync, chmodSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { extract as tarExtract, type Header } from 'tar-stream';
import {
  ArchiveRefusal, EntryRules, MANIFEST_NAME, PART_PREFIX, ROWS_NAME, nonFileSha256,
  partChecksum, sha256Hex, type CheckedEntry, type DigestEntry,
} from './entries.js';
import { ARCHIVE_PARTS, ManifestError, parseManifest, type ArchivePart, type Manifest } from './manifest.js';

/** `manifest.json` and `rows.json` are read into memory; larger ones are refused. */
export const MAX_JSON_BYTES = 64 * 1024 * 1024;
const READ_CHUNK = 1024 * 1024;

export interface ValidatedEntry extends DigestEntry {
  part: ArchivePart | null;
  relPath: string;
  /** Permission bits only (`& 0o777`): set-id and sticky bits never travel. */
  mode: number;
  mtime: Date;
  linkname: string | null;
}

export interface ValidatedArchive {
  manifest: Manifest;
  /** `rows.json`, parsed but not yet checked: row validation is the import's. */
  rows: unknown;
  entries: readonly ValidatedEntry[];
  /** The sum of every entry's size except `manifest.json`'s, computed from the entries. */
  uncompressedBytes: number;
  /** sha256 of the archive file's bytes as validated. */
  archiveSha256: string;
}

export interface ExtractOptions {
  /**
   * Folders, as paths inside the part, that the caller already created exclusively (the
   * conversation folders an import claims). Extraction writes into these and into folders
   * it creates itself, and into nothing else that already exists.
   */
  claimed?: Iterable<string>;
}

export interface ExtractResult {
  /** sha256 of the archive file's bytes, read during this pass. */
  archiveSha256: string;
  files: number;
  directories: number;
  symlinks: number;
  bytes: number;
}

type EntryVisitor = (entry: CheckedEntry, header: Header, body: AsyncIterable<Buffer>) => Promise<void>;

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

/** An operating-system error from a file operation (it names the syscall). */
function isIoError(err: unknown): boolean {
  const e = err as NodeJS.ErrnoException | null;
  return typeof e?.code === 'string' && typeof e.syscall === 'string';
}

/**
 * The file's bytes from offset 0, by positional reads of `fd`, hashing each as it is read.
 * Destroying it never closes `fd` (Node's file streams close even a caller's descriptor
 * on destroy), so one descriptor serves both passes.
 */
function readFromStart(fd: number, hash: ReturnType<typeof createHash>): Readable {
  let position = 0;
  return new Readable({
    highWaterMark: READ_CHUNK,
    read() {
      const buf = Buffer.allocUnsafe(READ_CHUNK);
      read(fd, buf, 0, READ_CHUNK, position, (err, bytesRead) => {
        if (err) {
          this.destroy(err);
          return;
        }
        if (bytesRead === 0) {
          this.push(null);
          return;
        }
        position += bytesRead;
        const chunk = buf.subarray(0, bytesRead);
        hash.update(chunk);
        this.push(chunk);
      });
    },
  });
}

function unreadable(err: Error): ArchiveRefusal {
  return new ArchiveRefusal(null, `is not a readable gzip-compressed tar file (${err.message})`);
}

async function drain(body: AsyncIterable<Buffer>): Promise<void> {
  for await (const _chunk of body) { /* discard */ }
}

async function hashBody(body: AsyncIterable<Buffer>): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of body) hash.update(chunk);
  return hash.digest('hex');
}

async function readBody(body: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function digestOf(entry: CheckedEntry, sha256: string, header: Header): ValidatedEntry {
  return {
    name: entry.name,
    type: entry.type,
    size: entry.size,
    sha256,
    part: entry.part,
    relPath: entry.relPath,
    mode: header.mode & 0o777,
    mtime: header.mtime,
    linkname: entry.linkname,
  };
}

function changedSinceValidation(name: string): ArchiveRefusal {
  return new ArchiveRefusal(name, 'differs from the archive as validated: the file changed after validation');
}

export class ArchiveReader {
  private fd: number | null;
  private validated: ValidatedArchive | null = null;

  private constructor(fd: number) {
    this.fd = fd;
  }

  /** Open the archive at `path`; both passes read this one descriptor. */
  static open(path: string): ArchiveReader {
    const fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
    try {
      if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a regular file`);
    } catch (err) {
      closeSync(fd);
      throw err;
    }
    return new ArchiveReader(fd);
  }

  close(): void {
    if (this.fd === null) return;
    closeSync(this.fd);
    this.fd = null;
  }

  /** `scanHeaders` with every entry checked by a fresh `EntryRules` before `visit` sees it. */
  private scan(visit: EntryVisitor): Promise<string> {
    const rules = new EntryRules();
    return this.scanHeaders((header, body) => visit(rules.check(header), header, body));
  }

  /**
   * The validation pass; writes nothing. A manifest of another format or format version is
   * reported ahead of any problem with the entries (a later Codev may lay its archive out
   * differently); otherwise the first refused entry is reported, then the manifest's
   * fields, then `rows.json`, the checksums and the total.
   */
  async validate(): Promise<ValidatedArchive> {
    const entries: ValidatedEntry[] = [];
    let manifestText: string | null = null;
    let rowsBytes: Buffer | null = null;
    let firstRefusal: ArchiveRefusal | null = null;
    let total = 0;

    const archiveSha256 = await this.scanTolerant(async (entry, header, body) => {
      if (entry.name === MANIFEST_NAME || entry.name === ROWS_NAME) {
        if (entry.size > MAX_JSON_BYTES) {
          throw new ArchiveRefusal(entry.name, `is ${entry.size} bytes, over the ${MAX_JSON_BYTES}-byte limit`);
        }
        const bytes = await readBody(body);
        if (entry.name === MANIFEST_NAME) {
          manifestText = bytes.toString('utf8');
        } else {
          rowsBytes = bytes;
          total += entry.size;
        }
        entries.push(digestOf(entry, sha256Hex(bytes), header));
        return;
      }
      const sha256 = entry.type === 'file' ? await hashBody(body) : nonFileSha256(entry.type, entry.linkname);
      if (entry.type !== 'file') await drain(body);
      total += entry.size;
      entries.push(digestOf(entry, sha256, header));
    }, (refusal) => {
      firstRefusal ??= refusal;
    }, async (header, body) => {
      // After a refused entry, keep reading only to find the manifest.
      if (header.name === MANIFEST_NAME && header.size <= MAX_JSON_BYTES) {
        manifestText = (await readBody(body)).toString('utf8');
      } else {
        await drain(body);
      }
    });

    const refused = firstRefusal as ArchiveRefusal | null;
    const text = manifestText as string | null;
    if (text === null) {
      throw refused ?? new ArchiveRefusal(null, `has no ${MANIFEST_NAME}: it is not a Codev workspace export`);
    }
    let manifest: Manifest;
    try {
      manifest = parseManifest(text);
    } catch (err) {
      if (!(err instanceof ManifestError)) throw err;
      const manifestRefusal = new ArchiveRefusal(MANIFEST_NAME, err.reason);
      if (err.kind === 'format' || err.kind === 'version' || refused === null) throw manifestRefusal;
      throw refused;
    }
    if (refused !== null) throw refused;

    const rowsRaw = rowsBytes as Buffer | null;
    if (rowsRaw === null) throw new ArchiveRefusal(null, `has no ${ROWS_NAME}`);
    let rows: unknown;
    try {
      rows = JSON.parse(rowsRaw.toString('utf8'));
    } catch {
      throw new ArchiveRefusal(ROWS_NAME, 'is not valid JSON');
    }
    if (`sha256:${sha256Hex(rowsRaw)}` !== manifest.checksums['rows.json']) {
      throw new ArchiveRefusal(ROWS_NAME, 'does not match the checksum in manifest.json');
    }
    for (const part of ARCHIVE_PARTS) {
      if (partChecksum(entries.filter((e) => e.part === part)) !== manifest.checksums[part]) {
        throw new ArchiveRefusal(PART_PREFIX[part], 'holds entries that do not match the checksum in manifest.json');
      }
    }
    if (total !== manifest.uncompressedBytes) {
      throw new ArchiveRefusal(null, `entries total ${total} bytes, but manifest.json says ${manifest.uncompressedBytes}`);
    }

    this.validated = { manifest, rows, entries, uncompressedBytes: total, archiveSha256 };
    return this.validated;
  }

  /**
   * `scan`, but a refused entry does not end the pass: it is reported to `onRefused`, and
   * every later entry goes to `afterRefusal` unchecked. Only the validation pass uses this,
   * and it writes nothing.
   */
  private async scanTolerant(
    visit: EntryVisitor,
    onRefused: (refusal: ArchiveRefusal) => void,
    afterRefusal: (header: Header, body: AsyncIterable<Buffer>) => Promise<void>,
  ): Promise<string> {
    const rules = new EntryRules();
    let refused = false;
    return this.scanHeaders(async (header, body) => {
      if (refused) {
        await afterRefusal(header, body);
        return;
      }
      try {
        await visit(rules.check(header), header, body);
      } catch (err) {
        if (!(err instanceof ArchiveRefusal)) throw err;
        refused = true;
        onRefused(err);
        await drain(body);
      }
    });
  }

  /**
   * The archive from its first byte, through the gunzip and the tar decoder, entry by
   * entry; returns the sha256 of every byte read. A gzip or tar decoding error is a
   * refusal; an I/O error and a refusal from `visit` pass through as they are.
   */
  private async scanHeaders(visit: (header: Header, body: AsyncIterable<Buffer>) => Promise<void>): Promise<string> {
    if (this.fd === null) throw new Error('archive reader is closed');
    const whole = createHash('sha256');
    const raw = readFromStart(this.fd, whole);
    const gunzip = createGunzip();
    const tar = tarExtract();
    raw.on('error', (err) => tar.destroy(err));
    gunzip.on('error', (err) => tar.destroy(unreadable(err)));
    raw.pipe(gunzip).pipe(tar);
    try {
      for await (const body of tar) await visit(body.header, body as AsyncIterable<unknown> as AsyncIterable<Buffer>);
    } catch (err) {
      if (err instanceof ArchiveRefusal || isIoError(err)) throw err;
      // tar-stream reports a bad header or a truncated archive as a plain Error.
      if (err instanceof Error && err.constructor === Error) throw unreadable(err);
      throw err;
    } finally {
      raw.unpipe();
      raw.destroy();
      gunzip.destroy();
    }
    return whole.digest('hex');
  }

  /**
   * The extraction pass for one part, into `destRoot` (which must exist: the caller
   * claimed it). Requires a successful `validate()` on this reader.
   */
  async extractPart(part: ArchivePart, destRoot: string, opts: ExtractOptions = {}): Promise<ExtractResult> {
    const validated = this.validated;
    if (validated === null) throw new Error('archive reader: validate() must succeed before extractPart()');
    const claimed = new Set(opts.claimed ?? []);
    const created = new Set<string>();
    const folderModes: Array<{ path: string; mode: number; depth: number }> = [];
    const result = { files: 0, directories: 0, symlinks: 0, bytes: 0 };
    let index = 0;

    /**
     * Make `relPath` a folder this extraction may write into: one it creates now (mkdir never
     * follows a link), or one the caller claimed that is a real folder. Anything else that
     * already exists there is a refusal.
     */
    const ensureFolder = (relPath: string, entryName: string): void => {
      if (created.has(relPath)) return;
      const abs = join(destRoot, ...relPath.split('/'));
      try {
        mkdirSync(abs, 0o700);
        created.add(relPath);
        return;
      } catch (err) {
        if (errnoCode(err) !== 'EEXIST') throw err;
      }
      const st = lstatSync(abs);
      if (claimed.has(relPath) && st.isDirectory() && !st.isSymbolicLink()) {
        created.add(relPath);
        return;
      }
      throw new ArchiveRefusal(entryName, `needs ${abs}, which already exists and was not created by this import`);
    };

    const ensureParents = (relPath: string, entryName: string): void => {
      const segments = relPath.split('/');
      for (let i = 1; i < segments.length; i++) ensureFolder(segments.slice(0, i).join('/'), entryName);
    };

    const archiveSha256 = await this.scan(async (entry, header, body) => {
      const expected = validated.entries[index++];
      const mode = header.mode & 0o777;
      if (
        expected === undefined
        || expected.name !== entry.name
        || expected.type !== entry.type
        || expected.size !== entry.size
        || expected.mode !== mode
        || expected.linkname !== entry.linkname
      ) {
        throw changedSinceValidation(entry.name);
      }

      if (entry.part !== part) {
        const sha256 = entry.type === 'file' ? await hashBody(body) : nonFileSha256(entry.type, entry.linkname);
        if (entry.type !== 'file') await drain(body);
        if (sha256 !== expected.sha256) throw changedSinceValidation(entry.name);
        return;
      }

      const abs = join(destRoot, ...entry.relPath.split('/'));
      ensureParents(entry.relPath, entry.name);

      if (entry.type === 'directory') {
        await drain(body);
        ensureFolder(entry.relPath, entry.name);
        folderModes.push({ path: abs, mode, depth: entry.relPath.split('/').length });
        result.directories++;
        return;
      }

      if (entry.type === 'symlink') {
        await drain(body);
        try {
          symlinkSync(entry.linkname as string, abs);
        } catch (err) {
          if (errnoCode(err) === 'EEXIST') throw new ArchiveRefusal(entry.name, `would replace ${abs}, which already exists`);
          throw err;
        }
        result.symlinks++;
        return;
      }

      const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
      let fd: number;
      try {
        fd = openSync(abs, flags, 0o600);
      } catch (err) {
        if (errnoCode(err) === 'EEXIST') throw new ArchiveRefusal(entry.name, `would replace ${abs}, which already exists`);
        throw err;
      }
      const hash = createHash('sha256');
      let written = 0;
      try {
        for await (const chunk of body) {
          hash.update(chunk);
          let offset = 0;
          while (offset < chunk.length) offset += writeSync(fd, chunk, offset, chunk.length - offset);
          written += chunk.length;
        }
        fchmodSync(fd, mode);
        futimesSync(fd, header.mtime, header.mtime);
      } finally {
        closeSync(fd);
      }
      if (written !== expected.size || hash.digest('hex') !== expected.sha256) throw changedSinceValidation(entry.name);
      result.files++;
      result.bytes += written;
    });

    if (index !== validated.entries.length) {
      throw new ArchiveRefusal(null, 'has fewer entries than when it was validated: the file changed after validation');
    }
    if (archiveSha256 !== validated.archiveSha256) {
      throw new ArchiveRefusal(null, 'differs from the archive as validated: the file changed after validation');
    }
    // Folder modes last, deepest first, so a read-only folder does not block its own contents.
    folderModes.sort((a, b) => b.depth - a.depth);
    for (const folder of folderModes) chmodSync(folder.path, folder.mode);

    return { archiveSha256, ...result };
  }
}
