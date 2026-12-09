/**
 * Spec 2104: the rules every entry of a workspace archive obeys, shared by the writer and
 * both passes of the reader, so what Codev writes and what it accepts cannot drift apart.
 */

import { createHash } from 'node:crypto';
import type { ArchivePart } from './manifest.js';

export const MANIFEST_NAME = 'manifest.json';
export const ROWS_NAME = 'rows.json';

/** Where each part's entries live inside the archive. */
export const PART_PREFIX: Record<ArchivePart, string> = {
  workspace: 'workspace/',
  conversations: 'conversations/claude/',
};

/** The only entry types an archive may hold. */
export type EntryType = 'file' | 'directory' | 'symlink';

/** The header fields the rules read, as tar-stream decodes or the writer builds them. */
export interface EntryHeaderLike {
  name: string;
  type: string | null | undefined;
  size?: number | null;
  linkname?: string | null;
}

export interface CheckedEntry {
  /** The archive name without a directory's trailing `/`. */
  name: string;
  /** The part it belongs to, or null for `manifest.json` and `rows.json`. */
  part: ArchivePart | null;
  /** Its path inside the part, `/`-separated; empty for `manifest.json` and `rows.json`. */
  relPath: string;
  type: EntryType;
  size: number;
  linkname: string | null;
}

/**
 * An archive refused as untrusted input: what is wrong, naming the entry when one entry is
 * at fault.
 */
export class ArchiveRefusal extends Error {
  constructor(
    readonly entry: string | null,
    readonly reason: string,
  ) {
    super(entry === null ? `Archive ${reason}` : `Archive entry "${entry}" ${reason}`);
    this.name = 'ArchiveRefusal';
  }
}

/** The archive name of `relPath` in `part` (no trailing `/`). */
export function archiveName(part: ArchivePart, relPath: string): string {
  return PART_PREFIX[part] + relPath;
}

const OUTSIDE_ROOTS = `is outside ${MANIFEST_NAME}, ${ROWS_NAME}, workspace/ and conversations/claude/`;

/**
 * The checks of one pass over an archive's entries, in order. One instance per pass: it
 * remembers the names, links and files already seen, because an entry is refused for what
 * came before it as well as for itself.
 */
export class EntryRules {
  private readonly seen = new Set<string>();
  private readonly symlinks = new Set<string>();
  private readonly files = new Set<string>();
  /** Every proper prefix of every name seen: names that must stay folders. */
  private readonly parents = new Set<string>();

  /** Check one entry; throws `ArchiveRefusal` naming it, and records it only when it passes. */
  check(header: EntryHeaderLike): CheckedEntry {
    const raw = header.name;
    const type = header.type ?? 'unknown';
    if (raw.length === 0) throw new ArchiveRefusal(raw, 'has an empty name');
    if (raw.includes('\0')) throw new ArchiveRefusal(raw, 'has a NUL character in its name');
    if (raw.startsWith('/')) throw new ArchiveRefusal(raw, 'is an absolute path');

    const name = type === 'directory' && raw.endsWith('/') ? raw.slice(0, -1) : raw;
    const segments = name.split('/');
    if (segments.includes('..')) throw new ArchiveRefusal(raw, 'has a ".." segment');
    if (name.endsWith('/') || segments.some((s) => s === '' || s === '.')) {
      throw new ArchiveRefusal(raw, 'has an empty or "." segment in its name');
    }

    let part: ArchivePart | null;
    let relPath: string;
    if (name === MANIFEST_NAME || name === ROWS_NAME) {
      part = null;
      relPath = '';
    } else if (segments[0] === 'workspace' && segments.length >= 2) {
      part = 'workspace';
      relPath = segments.slice(1).join('/');
    } else if (segments[0] === 'conversations' && segments[1] === 'claude' && segments.length >= 3) {
      part = 'conversations';
      relPath = segments.slice(2).join('/');
    } else {
      throw new ArchiveRefusal(name, OUTSIDE_ROOTS);
    }

    if (type === 'link') throw new ArchiveRefusal(name, 'is a hard link');
    if (type === 'character-device' || type === 'block-device') throw new ArchiveRefusal(name, 'is a device file');
    if (type === 'fifo') throw new ArchiveRefusal(name, 'is a FIFO');
    if (type !== 'file' && type !== 'directory' && type !== 'symlink') {
      throw new ArchiveRefusal(name, `has an unsupported entry type "${type}"`);
    }
    if (part === null && type !== 'file') throw new ArchiveRefusal(name, 'must be a file');
    if (part === 'conversations' && type === 'symlink') {
      throw new ArchiveRefusal(name, 'is a symbolic link; conversations carry only files and folders');
    }

    const size = header.size ?? 0;
    if (!Number.isSafeInteger(size) || size < 0) throw new ArchiveRefusal(name, 'has an invalid size');
    if (type !== 'file' && size !== 0) throw new ArchiveRefusal(name, `is a ${type} with content`);

    let linkname: string | null = null;
    if (type === 'symlink') {
      linkname = header.linkname ?? '';
      if (linkname.length === 0) throw new ArchiveRefusal(name, 'is a symbolic link with no target');
      if (linkname.includes('\0')) throw new ArchiveRefusal(name, 'is a symbolic link whose target has a NUL character');
    }

    if (this.seen.has(name)) throw new ArchiveRefusal(name, 'appears twice');
    for (let i = 1; i < segments.length; i++) {
      const prefix = segments.slice(0, i).join('/');
      if (this.symlinks.has(prefix)) {
        throw new ArchiveRefusal(name, `is written through the symbolic link "${prefix}", an earlier entry`);
      }
      if (this.files.has(prefix)) {
        throw new ArchiveRefusal(name, `is under "${prefix}", an earlier file entry`);
      }
    }
    if (type !== 'directory' && this.parents.has(name)) {
      throw new ArchiveRefusal(name, `is a ${type}, but earlier entries are inside it`);
    }

    this.seen.add(name);
    if (type === 'symlink') this.symlinks.add(name);
    if (type === 'file') this.files.add(name);
    for (let i = 1; i < segments.length; i++) this.parents.add(segments.slice(0, i).join('/'));

    return { name, part, relPath, type, size, linkname };
  }
}

/** One entry of a part's ordered list: what its checksum covers. */
export interface DigestEntry {
  name: string;
  type: EntryType;
  size: number;
  /** Hex sha256 of the file's bytes, of a symlink's target, or of nothing for a folder. */
  sha256: string;
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The sha256 a folder or symlink entry is listed with. */
export function nonFileSha256(type: 'directory' | 'symlink', linkname: string | null): string {
  return sha256Hex(type === 'symlink' ? (linkname ?? '') : '');
}

/**
 * A part's checksum: sha256 over its entries in archive order, each as
 * `[name, type, size, sha256]`, serialized as one JSON array.
 */
export function partChecksum(entries: readonly DigestEntry[]): string {
  const list = entries.map((e) => [e.name, e.type, e.size, e.sha256]);
  return `sha256:${sha256Hex(JSON.stringify(list))}`;
}
