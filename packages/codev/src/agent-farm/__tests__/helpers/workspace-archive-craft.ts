/**
 * Spec 2104: a workspace archive built with tar-stream's `pack()` directly, with a manifest
 * whose checksums and total are correct for its entries, so that only the defect under test is
 * wrong. Shared by the archive library's tests and the import command's.
 */

import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { pack as tarPack } from 'tar-stream';
import type { ArchivePart, ManifestFields } from '../../lib/workspace-archive/manifest.js';

export interface CraftEntry {
  name: string;
  type?: string;
  body?: string;
  linkname?: string;
  devmajor?: number;
  devminor?: number;
}

export interface CraftOptions {
  fields: ManifestFields;
  rows: unknown;
  tweak?: (manifest: Record<string, unknown>) => void;
  omitManifest?: boolean;
  omitRows?: boolean;
  rowsBody?: string;
  mtime?: Date;
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The spec's part checksum, computed here independently of the library. */
export function expectedPartChecksum(list: Array<[string, string, number, string]>): string {
  return `sha256:${sha256(JSON.stringify(list))}`;
}

export async function craftArchive(out: string, entries: CraftEntry[], opts: CraftOptions): Promise<void> {
  const rowsBody = opts.rowsBody ?? JSON.stringify(opts.rows);
  const parts: Record<ArchivePart, Array<[string, string, number, string]>> = { workspace: [], conversations: [] };
  let total = Buffer.byteLength(rowsBody);
  for (const e of entries) {
    const type = e.type ?? 'file';
    const name = type === 'directory' ? e.name.replace(/\/$/, '') : e.name;
    const size = type === 'file' ? Buffer.byteLength(e.body ?? '') : 0;
    const digest = type === 'file' ? sha256(e.body ?? '') : sha256(type === 'symlink' ? (e.linkname ?? '') : '');
    const part: ArchivePart | null = name.startsWith('workspace/') ? 'workspace'
      : name.startsWith('conversations/claude/') ? 'conversations' : null;
    if (part) parts[part].push([name, type, size, digest]);
    total += size;
  }
  const manifest: Record<string, unknown> = {
    format: 'codev-workspace-export',
    formatVersion: 1,
    ...opts.fields,
    uncompressedBytes: total,
    checksums: {
      'rows.json': `sha256:${sha256(rowsBody)}`,
      workspace: expectedPartChecksum(parts.workspace),
      conversations: expectedPartChecksum(parts.conversations),
    },
  };
  opts.tweak?.(manifest);

  const pack = tarPack();
  const output = createWriteStream(out);
  pack.pipe(createGzip()).pipe(output);
  const mtime = opts.mtime ?? new Date('2026-01-01T00:00:00Z');
  const add = (header: Record<string, unknown>, body?: string) => new Promise<void>((resolve, reject) => {
    const done = (err?: Error | null) => (err ? reject(err) : resolve());
    const full = { mtime, ...header };
    if (body === undefined) pack.entry(full as never, done);
    else pack.entry(full as never, Buffer.from(body), done);
  });
  for (const e of entries) {
    const type = e.type ?? 'file';
    const { body, ...header } = e;
    await add({ ...header, type }, type === 'file' ? (body ?? '') : undefined);
  }
  if (!opts.omitRows) await add({ name: 'rows.json', type: 'file' }, rowsBody);
  if (!opts.omitManifest) await add({ name: 'manifest.json', type: 'file' }, JSON.stringify(manifest));
  pack.finalize();
  await once(output, 'finish');
}
