/**
 * The Machine Manager pane's two built files as Tower serves them (Spec 2045 R19c).
 *
 * The landing page references each file at a URL carrying a hash of its bytes, so a browser may
 * keep it for good and a page load after the first downloads nothing; the first load is gzipped.
 * Nothing here relies on a conditional request: the cloud's proxy can pass neither a 304 nor a 204.
 *
 * Each file's bytes, hash and gzip are computed once per version of the file, not per request. A
 * version is the file's mtime, size and inode, read with one `stat` per call, so a rebuilt pane is
 * picked up without restarting Tower.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PANE_FILES } from '../utils/server-utils.js';

/** One version of a pane file. */
export interface PaneAsset {
  /** The first 16 hex characters of the SHA-256 of `plain`: the `v` its immutable URL carries. */
  readonly hash: string;
  readonly plain: Buffer;
  readonly gzip: Buffer;
}

interface Held {
  version: string;
  asset: PaneAsset;
}

/** The cache lifetime of a pane file requested at its current hash: the bytes under it never change. */
export const PANE_IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

export class PaneAssets {
  private readonly held = new Map<string, Held>();

  /**
   * @param paneDir the built pane's directory, `dashboard-dist/pane/`.
   * @param compress the gzip compressor; looked up per call so a test can count its calls.
   */
  constructor(
    private readonly paneDir: string,
    private readonly compress: (bytes: Buffer) => Buffer = (bytes) => zlib.gzipSync(bytes),
  ) {}

  /**
   * The current version of the pane file `name`, or null when `name` is not a pane file or the
   * file does not exist (a source checkout without a pane build). Any other filesystem error is
   * thrown: it is not a missing pane.
   */
  get(name: string): PaneAsset | null {
    if (!PANE_FILES.has(name)) return null;
    const filePath = path.join(this.paneDir, name);
    const stat = statIfPresent(filePath);
    if (!stat) {
      this.held.delete(name);
      return null;
    }
    const version = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    const current = this.held.get(name);
    if (current && current.version === version) return current.asset;

    // Recorded under the stat taken before the read: a file rewritten in between is read again
    // at the next request, whose stat no longer matches.
    const plain = fs.readFileSync(filePath);
    const asset: PaneAsset = {
      hash: createHash('sha256').update(plain).digest('hex').slice(0, 16),
      plain,
      gzip: this.compress(plain),
    };
    this.held.set(name, { version, asset });
    return asset;
  }
}

function statIfPresent(filePath: string): fs.Stats | null {
  try {
    return fs.statSync(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * Whether an `Accept-Encoding` header accepts gzip: `gzip` (or `x-gzip`) with a non-zero weight,
 * or, when gzip is not named, `*` with a non-zero weight. An absent header accepts only the
 * identity encoding.
 */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  if (!header) return false;
  const value = Array.isArray(header) ? header.join(',') : header;
  let gzipWeight: number | null = null;
  let anyWeight: number | null = null;
  for (const entry of value.split(',')) {
    const [coding, ...params] = entry.trim().toLowerCase().split(';').map((part) => part.trim());
    let weight = 1;
    for (const param of params) {
      const match = /^q=(.*)$/.exec(param);
      if (match) weight = Number(match[1]);
    }
    if (coding === 'gzip' || coding === 'x-gzip') gzipWeight = weight;
    else if (coding === '*') anyWeight = weight;
  }
  if (gzipWeight !== null) return gzipWeight > 0;
  return anyWeight !== null && anyWeight > 0;
}
