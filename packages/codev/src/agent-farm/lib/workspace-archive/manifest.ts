/**
 * Spec 2104: the manifest of a workspace archive (`manifest.json`), and its one parser.
 *
 * The writer runs every manifest it is about to write through `parseManifest`, so an
 * archive Codev writes is never one its own reader refuses.
 */

import type { SourceTower } from '@cluesmith/codev-types';

export const FORMAT = 'codev-workspace-export';
export const FORMAT_VERSION = 1;

/** The two parts of an archive that land on disk: the workspace folder and the conversations. */
export type ArchivePart = 'workspace' | 'conversations';
export const ARCHIVE_PARTS: readonly ArchivePart[] = ['workspace', 'conversations'];

export interface TrustEntry {
  harness: 'claude';
  path: string;
  trusted: boolean;
}

export interface ExcludedFolder {
  path: string;
  bytes: number;
}

export interface ManifestExcluded {
  credentialFiles: string[];
  envFiles: string[];
  folders: ExcludedFolder[];
  special: string[];
}

export interface ManifestConversation {
  harness: 'claude';
  folder: string;
  cwd: string;
  sessions: number;
}

export interface ManifestAgent {
  kind: 'architect' | 'builder';
  id: string;
  /** `claude`, `codex`, a custom harness name, or `unknown` (a builder with no conversation found). */
  harness: string;
  carried: boolean;
  sessions: number;
  reason: string | null;
}

/** `sha256:<hex>` for `rows.json`'s bytes, and for each part's ordered entry list. */
export interface ManifestChecksums {
  'rows.json': string;
  workspace: string;
  conversations: string;
}

export interface Manifest {
  format: typeof FORMAT;
  formatVersion: typeof FORMAT_VERSION;
  codevVersion: string;
  exportedAt: string;
  platform: 'darwin' | 'linux';
  workspacePath: string;
  workspaceName: string;
  source: SourceTower;
  harnessVersions: { claude: string | null };
  includesEnv: boolean;
  trust: TrustEntry[];
  /**
   * Why the source's Claude Code state file was not read (missing, unreadable or malformed), so
   * `trust` is empty for that reason; null when it was read, and `trust` holds what it said.
   * Import uses it to say which.
   */
  trustNotRead: string | null;
  /** The sum of the sizes of every entry except `manifest.json` itself. */
  uncompressedBytes: number;
  checksums: ManifestChecksums;
  excluded: ManifestExcluded;
  conversations: ManifestConversation[];
  agents: ManifestAgent[];
}

/** What the caller gives the writer; the writer computes the rest from what it wrote. */
export type ManifestFields = Omit<Manifest, 'format' | 'formatVersion' | 'uncompressedBytes' | 'checksums'>;

/**
 * Why a manifest was refused. `format` and `version` mean the file is not one this Codev
 * reads at all, and the reader reports them ahead of any other problem in the archive.
 */
export type ManifestErrorKind = 'not-json' | 'format' | 'version' | 'field';

export class ManifestError extends Error {
  constructor(
    readonly kind: ManifestErrorKind,
    readonly reason: string,
  ) {
    super(`manifest.json ${reason}`);
    this.name = 'ManifestError';
  }
}

const SHA256_REF = /^sha256:[0-9a-f]{64}$/;

type Json = unknown;

function fieldError(path: string, rule: string): ManifestError {
  return new ManifestError('field', `field "${path}" ${rule}`);
}

function isPlainObject(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The object at `path`, with exactly `keys`: every key present, no other key. */
function exactObject(value: Json, path: string, keys: readonly string[]): Record<string, Json> {
  if (!isPlainObject(value)) throw fieldError(path, 'must be an object');
  const missing = keys.filter((k) => !Object.prototype.hasOwnProperty.call(value, k));
  const unknown = Object.keys(value).filter((k) => !keys.includes(k));
  const where = path === '' ? '' : ` in "${path}"`;
  if (missing.length > 0) {
    throw new ManifestError('field', `is missing field${missing.length > 1 ? 's' : ''} ${quoteList(missing)}${where}`);
  }
  if (unknown.length > 0) {
    throw new ManifestError('field', `has unknown field${unknown.length > 1 ? 's' : ''} ${quoteList(unknown)}${where}`);
  }
  return value;
}

function quoteList(names: string[]): string {
  return names.map((n) => `"${n}"`).join(', ');
}

function str(value: Json, path: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw fieldError(path, 'must be a non-empty string');
  }
  return value;
}

function strOrNull(value: Json, path: string): string | null {
  return value === null ? null : str(value, path);
}

function bool(value: Json, path: string): boolean {
  if (typeof value !== 'boolean') throw fieldError(path, 'must be true or false');
  return value;
}

function count(value: Json, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw fieldError(path, 'must be a whole number, zero or more');
  }
  return value;
}

function absolutePosixPath(value: Json, path: string): string {
  const s = str(value, path);
  if (!s.startsWith('/')) throw fieldError(path, 'must be an absolute POSIX path');
  return s;
}

function oneOf<T extends string>(value: Json, path: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw fieldError(path, `must be one of ${quoteList([...allowed])}`);
  }
  return value as T;
}

function list<T>(value: Json, path: string, item: (v: Json, p: string) => T): T[] {
  if (!Array.isArray(value)) throw fieldError(path, 'must be a list');
  return value.map((v, i) => item(v, `${path}[${i}]`));
}

function checksum(value: Json, path: string): string {
  if (typeof value !== 'string' || !SHA256_REF.test(value)) {
    throw fieldError(path, 'must be "sha256:" followed by 64 lowercase hex digits');
  }
  return value;
}

const TOP_LEVEL_KEYS = [
  'format', 'formatVersion', 'codevVersion', 'exportedAt', 'platform', 'workspacePath',
  'workspaceName', 'source', 'harnessVersions', 'includesEnv', 'trust', 'trustNotRead', 'uncompressedBytes',
  'checksums', 'excluded', 'conversations', 'agents',
] as const;

/**
 * Parse and check `manifest.json`. Refuses, in this order: text that is not a JSON object;
 * a `format` other than Codev's; a `formatVersion` this Codev does not read (naming the
 * Codev version that made the archive); then any missing field, unknown field or field of
 * the wrong shape, at any depth.
 */
export function parseManifest(text: string): Manifest {
  let raw: Json;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ManifestError('not-json', 'is not valid JSON');
  }
  if (!isPlainObject(raw)) throw new ManifestError('not-json', 'is not a JSON object');

  if (raw.format !== FORMAT) {
    throw new ManifestError('format', `does not describe a Codev workspace export (its "format" is ${JSON.stringify(raw.format ?? null)}, not "${FORMAT}")`);
  }
  if (raw.formatVersion !== FORMAT_VERSION) {
    const madeBy = typeof raw.codevVersion === 'string' && raw.codevVersion.length > 0
      ? `Codev ${raw.codevVersion}`
      : 'an unknown Codev version';
    throw new ManifestError(
      'version',
      `is format version ${JSON.stringify(raw.formatVersion ?? null)}, made by ${madeBy}; this Codev reads format version ${FORMAT_VERSION}. Use a Codev that reads it to import this archive.`,
    );
  }

  const top = exactObject(raw, '', TOP_LEVEL_KEYS);

  const exportedAt = str(top.exportedAt, 'exportedAt');
  if (Number.isNaN(Date.parse(exportedAt))) throw fieldError('exportedAt', 'must be an ISO 8601 time');

  const source = exactObject(top.source, 'source', ['towerId', 'towerSlug', 'hostname']);
  const harnessVersions = exactObject(top.harnessVersions, 'harnessVersions', ['claude']);
  const checksums = exactObject(top.checksums, 'checksums', ['rows.json', 'workspace', 'conversations']);
  const excluded = exactObject(top.excluded, 'excluded', ['credentialFiles', 'envFiles', 'folders', 'special']);
  const trust = list(top.trust, 'trust', (v, p) => {
    const t = exactObject(v, p, ['harness', 'path', 'trusted']);
    return {
      harness: oneOf(t.harness, `${p}.harness`, ['claude'] as const),
      path: absolutePosixPath(t.path, `${p}.path`),
      trusted: bool(t.trusted, `${p}.trusted`),
    };
  });
  const trustNotRead = strOrNull(top.trustNotRead, 'trustNotRead');
  if (trustNotRead !== null && trust.length > 0) {
    throw fieldError('trustNotRead', 'says the source\'s Claude Code state was not read, yet "trust" lists what it said');
  }

  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    codevVersion: str(top.codevVersion, 'codevVersion'),
    exportedAt,
    platform: oneOf(top.platform, 'platform', ['darwin', 'linux'] as const),
    workspacePath: absolutePosixPath(top.workspacePath, 'workspacePath'),
    workspaceName: str(top.workspaceName, 'workspaceName'),
    source: {
      towerId: strOrNull(source.towerId, 'source.towerId'),
      towerSlug: strOrNull(source.towerSlug, 'source.towerSlug'),
      hostname: str(source.hostname, 'source.hostname'),
    },
    harnessVersions: { claude: strOrNull(harnessVersions.claude, 'harnessVersions.claude') },
    includesEnv: bool(top.includesEnv, 'includesEnv'),
    trust,
    trustNotRead,
    uncompressedBytes: count(top.uncompressedBytes, 'uncompressedBytes'),
    checksums: {
      'rows.json': checksum(checksums['rows.json'], 'checksums.rows.json'),
      workspace: checksum(checksums.workspace, 'checksums.workspace'),
      conversations: checksum(checksums.conversations, 'checksums.conversations'),
    },
    excluded: {
      credentialFiles: list(excluded.credentialFiles, 'excluded.credentialFiles', str),
      envFiles: list(excluded.envFiles, 'excluded.envFiles', str),
      folders: list(excluded.folders, 'excluded.folders', (v, p) => {
        const f = exactObject(v, p, ['path', 'bytes']);
        return { path: str(f.path, `${p}.path`), bytes: count(f.bytes, `${p}.bytes`) };
      }),
      special: list(excluded.special, 'excluded.special', str),
    },
    conversations: list(top.conversations, 'conversations', (v, p) => {
      const c = exactObject(v, p, ['harness', 'folder', 'cwd', 'sessions']);
      return {
        harness: oneOf(c.harness, `${p}.harness`, ['claude'] as const),
        folder: str(c.folder, `${p}.folder`),
        cwd: absolutePosixPath(c.cwd, `${p}.cwd`),
        sessions: count(c.sessions, `${p}.sessions`),
      };
    }),
    agents: list(top.agents, 'agents', (v, p) => {
      const a = exactObject(v, p, ['kind', 'id', 'harness', 'carried', 'sessions', 'reason']);
      return {
        kind: oneOf(a.kind, `${p}.kind`, ['architect', 'builder'] as const),
        id: str(a.id, `${p}.id`),
        harness: str(a.harness, `${p}.harness`),
        carried: bool(a.carried, `${p}.carried`),
        sessions: count(a.sessions, `${p}.sessions`),
        reason: strOrNull(a.reason, `${p}.reason`),
      };
    }),
  };
}
