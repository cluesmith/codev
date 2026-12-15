/**
 * Spec 2104: writes a workspace archive — a gzip-compressed POSIX (pax) tar — entry by
 * entry. tar-stream encodes the headers; this writer chooses every entry, reads every
 * source file itself, and hashes the bytes as it writes them, so the manifest's checksums
 * describe exactly what the archive holds even when a source file changes during export.
 */

import { createHash } from 'node:crypto';
import {
  closeSync, constants as fsConstants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync,
  readSync, readlinkSync, unlinkSync, write, type Stats,
} from 'node:fs';
import { Writable } from 'node:stream';
import { createGzip, type Gzip } from 'node:zlib';
import { pack as tarPack, type Header, type Pack } from 'tar-stream';
import {
  EntryRules, MANIFEST_NAME, ROWS_NAME, archiveName, nonFileSha256,
  partChecksum, sha256Hex, type DigestEntry,
} from './entries.js';
import { lastCompleteLineLengthOfFd } from './jsonl.js';
import {
  FORMAT, FORMAT_VERSION, parseManifest, type ArchivePart, type Manifest,
  type ManifestFields,
} from './manifest.js';

/** A value's bytes as an archive holds them: what {@link ArchiveWriter.addJson} writes, and the reader limits. */
export function archivedJson(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

/** Files up to this size are read whole before their entry is written. */
const DEFAULT_WHOLE_READ_LIMIT = 8 * 1024 * 1024;
const STREAM_CHUNK = 1024 * 1024;
const USTAR_NAME_LIMIT = 100;

/** The header fields this writer sets; tar-stream fills in the rest. */
type EntryHeader = Partial<Header> & Pick<Header, 'name'>;

export interface ArchiveWriterOptions {
  /**
   * Files up to this many bytes are read whole, and their entry holds exactly the bytes
   * read, so a file rewritten in place during export still travels as one consistent read.
   * Larger files are streamed; one that gets shorter while it is read fails the writer.
   */
  wholeReadLimit?: number;
  /** Test seam: called after a source file is opened and measured, before it is read. */
  beforeRead?: (sourcePath: string) => void;
}

export interface AddFileOptions {
  /** Copy a `.jsonl` transcript only up to its last complete line (X7). */
  jsonlTruncate?: boolean;
  /**
   * Copy at most this many bytes. Export passes the length it checked a transcript at, so
   * lines appended after the check, which the check never read, do not travel.
   */
  maxBytes?: number;
}

export interface WrittenEntry {
  name: string;
  size: number;
  sha256: string;
}

export interface FinishedArchive {
  path: string;
  manifest: Manifest;
  /** The size of the archive file (compressed). */
  archiveBytes: number;
}

export interface ArchiveWriter {
  /** A folder entry (empty folders included). */
  addDir(part: ArchivePart, relPath: string, sourcePath: string): Promise<WrittenEntry>;
  /** A regular file entry, read from `sourcePath` without following a link. */
  addFile(part: ArchivePart, relPath: string, sourcePath: string, opts?: AddFileOptions): Promise<WrittenEntry>;
  /** A symbolic link entry, carried as a link: its target is never read. */
  addSymlink(part: ArchivePart, relPath: string, sourcePath: string): Promise<WrittenEntry>;
  /** `rows.json`, written once. */
  addJson(name: typeof ROWS_NAME, value: unknown): Promise<WrittenEntry>;
  /** Writes `manifest.json` last, describing exactly what was written, and closes the file. */
  finish(fields: ManifestFields): Promise<FinishedArchive>;
  /** Stops writing and removes the output file this writer created. Safe to call twice. */
  abort(): Promise<void>;
}

export class FileShrankError extends Error {
  constructor(sourcePath: string, read: number, expected: number) {
    super(`${sourcePath} got shorter while it was being read (${read} of ${expected} bytes); the archive is incomplete. Run the export again.`);
    this.name = 'FileShrankError';
  }
}

type WriterState = 'open' | 'busy' | 'failed' | 'finished' | 'aborted';

/** Pax headers carry long and non-ASCII names, which a plain ustar header cannot hold. */
function needsPax(name: string, linkname: string | null): boolean {
  const unusual = (s: string) => Buffer.byteLength(s) > USTAR_NAME_LIMIT || /[^\x20-\x7e]/.test(s);
  return unusual(name) || (linkname !== null && unusual(linkname));
}

/**
 * Appends to `fd` by positional writes. Destroying it never closes `fd` (Node's file
 * streams close even a caller's descriptor on destroy); the writer closes it itself.
 */
function writeToFd(fd: number): Writable {
  let position = 0;
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      const writeRest = (offset: number) => {
        write(fd, chunk, offset, chunk.length - offset, position, (err, written) => {
          if (err) {
            callback(err);
            return;
          }
          position += written;
          if (offset + written < chunk.length) writeRest(offset + written);
          else callback();
        });
      };
      writeRest(0);
    },
  });
}

function openForReading(sourcePath: string): number {
  // O_NONBLOCK keeps a FIFO swapped in for a file from blocking the open; the fstat below
  // then refuses it. O_NOFOLLOW refuses a link swapped in for a file.
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  return openSync(sourcePath, flags);
}

/** Read up to `size` bytes from the start of `fd`, stopping early at end of file. */
function readUpTo(fd: number, size: number): Buffer {
  const buf = Buffer.allocUnsafe(size);
  let filled = 0;
  while (filled < size) {
    const read = readSync(fd, buf, filled, size - filled, filled);
    if (read === 0) break;
    filled += read;
  }
  return buf.subarray(0, filled);
}

class Writer implements ArchiveWriter {
  private state: WriterState = 'open';
  private failure: Error | null = null;
  private readonly pack: Pack;
  private readonly gzip: Gzip;
  private readonly out: Writable;
  private readonly outDone: Promise<void>;
  private fdOpen = true;
  private readonly rules = new EntryRules();
  private readonly parts: Record<ArchivePart, DigestEntry[]> = { workspace: [], conversations: [] };
  private rowsSha256: string | null = null;
  private uncompressedBytes = 0;
  private readonly wholeReadLimit: number;

  constructor(
    private readonly outPath: string,
    private readonly fd: number,
    private readonly identity: { dev: number; ino: number },
    private readonly opts: ArchiveWriterOptions,
  ) {
    this.wholeReadLimit = opts.wholeReadLimit ?? DEFAULT_WHOLE_READ_LIMIT;
    this.pack = tarPack();
    this.gzip = createGzip();
    this.out = writeToFd(fd);
    this.outDone = new Promise<void>((resolve, reject) => {
      this.out.on('finish', resolve);
      const fail = (err: Error) => {
        this.fail(err);
        reject(err);
      };
      this.pack.on('error', fail);
      this.gzip.on('error', fail);
      this.out.on('error', fail);
    });
    this.outDone.catch(() => { /* surfaced through this.failure and finish() */ });
    this.pack.pipe(this.gzip).pipe(this.out);
  }

  private fail(err: Error): void {
    if (this.state === 'aborted' || this.state === 'finished') return;
    this.state = 'failed';
    this.failure ??= err;
  }

  /** Run one operation; operations never overlap, and none runs after a failure. */
  private async run<T>(op: () => Promise<T>): Promise<T> {
    if (this.state === 'busy') throw new Error('archive writer: an earlier entry is still being written');
    if (this.state === 'failed') throw new Error(`archive writer failed earlier: ${this.failure?.message}`);
    if (this.state !== 'open') throw new Error(`archive writer is ${this.state}`);
    this.state = 'busy';
    try {
      const result = await op();
      if (this.state === 'busy') this.state = 'open';
      return result;
    } catch (err) {
      if (this.state === 'busy') this.state = 'open';
      throw err;
    }
  }

  /** Write one entry. A failure once the header is out leaves the tar corrupt: the writer fails. */
  private async emit(header: EntryHeader, body: Buffer | (() => Iterable<Buffer>) | null): Promise<void> {
    const pax = needsPax(header.name, header.type === 'symlink' ? (header.linkname ?? null) : null);
    const full: EntryHeader = { ...header, uid: 0, gid: 0, uname: '', gname: '', pax: pax ? {} : null };
    try {
      await new Promise<void>((resolve, reject) => {
        const done = (err?: Error | null) => (err ? reject(err) : resolve());
        if (body === null) {
          this.pack.entry(full, done);
          return;
        }
        if (Buffer.isBuffer(body)) {
          this.pack.entry(full, body, done);
          return;
        }
        const sink = this.pack.entry(full, done);
        // A failed entry destroys its sink; the error reaches the caller through `done`.
        sink.on('error', () => {});
        const pump = async () => {
          for (const chunk of body()) {
            if (!sink.write(chunk)) {
              await new Promise<void>((resume, stop) => {
                const onDrain = () => { sink.off('close', onClose); resume(); };
                const onClose = () => { sink.off('drain', onDrain); stop(new Error('archive entry closed while writing')); };
                sink.once('drain', onDrain);
                sink.once('close', onClose);
              });
            }
          }
          sink.end(null);
        };
        pump().catch((err: Error) => {
          sink.destroy(err);
          reject(err);
        });
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.fail(error);
      throw error;
    }
  }

  private record(part: ArchivePart, entry: DigestEntry): WrittenEntry {
    this.parts[part].push(entry);
    this.uncompressedBytes += entry.size;
    return { name: entry.name, size: entry.size, sha256: entry.sha256 };
  }

  addDir(part: ArchivePart, relPath: string, sourcePath: string): Promise<WrittenEntry> {
    return this.run(async () => {
      const st = lstatSync(sourcePath);
      if (!st.isDirectory()) throw new Error(`${sourcePath} is not a folder`);
      const name = archiveName(part, relPath);
      this.rules.check({ name: `${name}/`, type: 'directory', size: 0 });
      await this.emit({ name: `${name}/`, type: 'directory', size: 0, mode: st.mode & 0o777, mtime: st.mtime }, null);
      return this.record(part, { name, type: 'directory', size: 0, sha256: nonFileSha256('directory', null) });
    });
  }

  addSymlink(part: ArchivePart, relPath: string, sourcePath: string): Promise<WrittenEntry> {
    return this.run(async () => {
      const st = lstatSync(sourcePath);
      if (!st.isSymbolicLink()) throw new Error(`${sourcePath} is not a symbolic link`);
      const linkname = readlinkSync(sourcePath);
      const name = archiveName(part, relPath);
      this.rules.check({ name, type: 'symlink', size: 0, linkname });
      await this.emit({ name, type: 'symlink', size: 0, linkname, mode: st.mode & 0o777, mtime: st.mtime }, null);
      return this.record(part, { name, type: 'symlink', size: 0, sha256: nonFileSha256('symlink', linkname) });
    });
  }

  addFile(part: ArchivePart, relPath: string, sourcePath: string, opts: AddFileOptions = {}): Promise<WrittenEntry> {
    return this.run(async () => {
      const name = archiveName(part, relPath);
      const fd = openForReading(sourcePath);
      try {
        const st = fstatSync(fd);
        if (!st.isFile()) throw new Error(`${sourcePath} is not a regular file`);
        const available = opts.jsonlTruncate ? lastCompleteLineLengthOfFd(fd, st.size) : st.size;
        const size = opts.maxBytes === undefined ? available : Math.min(available, opts.maxBytes);
        this.opts.beforeRead?.(sourcePath);
        const entry = size <= this.wholeReadLimit
          ? await this.writeWholeFile(name, fd, size, st)
          : await this.streamFile(name, fd, size, st, sourcePath);
        return this.record(part, entry);
      } finally {
        closeSync(fd);
      }
    });
  }

  private async writeWholeFile(name: string, fd: number, size: number, st: Stats): Promise<DigestEntry> {
    const bytes = readUpTo(fd, size);
    this.rules.check({ name, type: 'file', size: bytes.length });
    await this.emit({ name, type: 'file', size: bytes.length, mode: st.mode & 0o777, mtime: st.mtime }, bytes);
    return { name, type: 'file', size: bytes.length, sha256: sha256Hex(bytes) };
  }

  private async streamFile(name: string, fd: number, size: number, st: Stats, sourcePath: string): Promise<DigestEntry> {
    this.rules.check({ name, type: 'file', size });
    const hash = createHash('sha256');
    function* chunks(): Iterable<Buffer> {
      let position = 0;
      while (position < size) {
        const buf = Buffer.allocUnsafe(Math.min(STREAM_CHUNK, size - position));
        const read = readSync(fd, buf, 0, buf.length, position);
        if (read === 0) throw new FileShrankError(sourcePath, position, size);
        const chunk = buf.subarray(0, read);
        hash.update(chunk);
        position += read;
        yield chunk;
      }
    }
    await this.emit({ name, type: 'file', size, mode: st.mode & 0o777, mtime: st.mtime }, chunks);
    return { name, type: 'file', size, sha256: hash.digest('hex') };
  }

  addJson(name: typeof ROWS_NAME, value: unknown): Promise<WrittenEntry> {
    return this.run(async () => {
      if (name !== ROWS_NAME) throw new Error(`archive writer: addJson writes only ${ROWS_NAME}`);
      const bytes = archivedJson(value);
      this.rules.check({ name, type: 'file', size: bytes.length });
      await this.emit({ name, type: 'file', size: bytes.length, mode: 0o600, mtime: new Date() }, bytes);
      this.rowsSha256 = sha256Hex(bytes);
      this.uncompressedBytes += bytes.length;
      return { name, size: bytes.length, sha256: this.rowsSha256 };
    });
  }

  finish(fields: ManifestFields): Promise<FinishedArchive> {
    return this.run(async () => {
      if (this.rowsSha256 === null) throw new Error(`archive writer: ${ROWS_NAME} must be written before finish()`);
      const draft: Manifest = {
        format: FORMAT,
        formatVersion: FORMAT_VERSION,
        codevVersion: fields.codevVersion,
        exportedAt: fields.exportedAt,
        platform: fields.platform,
        workspacePath: fields.workspacePath,
        workspaceName: fields.workspaceName,
        source: fields.source,
        harnessVersions: fields.harnessVersions,
        includesEnv: fields.includesEnv,
        trust: fields.trust,
        trustNotRead: fields.trustNotRead,
        uncompressedBytes: this.uncompressedBytes,
        checksums: {
          'rows.json': `sha256:${this.rowsSha256}`,
          workspace: partChecksum(this.parts.workspace),
          conversations: partChecksum(this.parts.conversations),
        },
        excluded: fields.excluded,
        conversations: fields.conversations,
        agents: fields.agents,
      };
      const text = `${JSON.stringify(draft, null, 2)}\n`;
      // The reader's own parser: an archive Codev writes is never one its reader refuses.
      const manifest = parseManifest(text);
      const bytes = Buffer.from(text);
      this.rules.check({ name: MANIFEST_NAME, type: 'file', size: bytes.length });
      await this.emit({ name: MANIFEST_NAME, type: 'file', size: bytes.length, mode: 0o600, mtime: new Date() }, bytes);
      this.pack.finalize();
      await this.outDone;
      fsyncSync(this.fd);
      const archiveBytes = fstatSync(this.fd).size;
      this.closeFd();
      this.state = 'finished';
      return { path: this.outPath, manifest, archiveBytes };
    });
  }

  private closeFd(): void {
    if (!this.fdOpen) return;
    this.fdOpen = false;
    closeSync(this.fd);
  }

  async abort(): Promise<void> {
    if (this.state === 'aborted') return;
    this.state = 'aborted';
    this.pack.destroy();
    this.gzip.destroy();
    this.out.destroy();
    this.closeFd();
    // Remove the file only while it is still the one this writer created.
    try {
      const st = lstatSync(this.outPath);
      if (st.dev === this.identity.dev && st.ino === this.identity.ino) unlinkSync(this.outPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}

/**
 * Create the archive at `outPath`: exclusive create (an existing file is never
 * overwritten) with mode 0600, since an archive is as sensitive as its conversations.
 */
export function createArchiveWriter(outPath: string, opts: ArchiveWriterOptions = {}): ArchiveWriter {
  const fd = openSync(outPath, 'wx', 0o600);
  try {
    fchmodSync(fd, 0o600);
    const st = fstatSync(fd);
    return new Writer(outPath, fd, { dev: st.dev, ino: st.ino }, opts);
  } catch (err) {
    closeSync(fd);
    unlinkSync(outPath);
    throw err;
  }
}
