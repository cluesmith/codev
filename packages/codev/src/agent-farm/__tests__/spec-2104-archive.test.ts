/**
 * Spec 2104 (plan phase 2): the workspace archive format library.
 *
 * - A round trip (write, validate, extract) reproduces files, modes, links as links, empty
 *   folders and names over ustar's 100 bytes; the manifest is exact; `tar -tzf` reads it.
 * - Validation refuses each crafted archive before anything is written, naming the entry.
 * - Extraction re-validates every entry, reads through the descriptor validation read,
 *   and never writes into a folder it did not create or the caller did not claim.
 * - Checksums cover the bytes written, a `.jsonl` travels to its last complete line, and
 *   the output is created 0600, never over an existing file.
 *
 * The archive is used only on macOS and Linux (export and import refuse on Windows), so
 * this file does not run on Windows.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  closeSync, createWriteStream, ftruncateSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync,
  writeFileSync, writeSync, chmodSync, existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { pack as tarPack } from 'tar-stream';
import { createArchiveWriter, FileShrankError, type ArchiveWriter } from '../lib/workspace-archive/writer.js';
import { ArchiveReader } from '../lib/workspace-archive/reader.js';
import { ArchiveRefusal, EntryRules, type EntryHeaderLike } from '../lib/workspace-archive/entries.js';
import { ManifestError, parseManifest, type ArchivePart, type ManifestFields } from '../lib/workspace-archive/manifest.js';
import { lastCompleteLineLength } from '../lib/workspace-archive/jsonl.js';

const FIELDS: ManifestFields = {
  codevVersion: '4.0.0-test',
  exportedAt: '2026-12-08T01:15:00.000Z',
  platform: 'linux',
  workspacePath: '/x/ws',
  workspaceName: 'ws',
  source: { towerId: null, towerSlug: null, hostname: 'source-host' },
  harnessVersions: { claude: '2.1.0' },
  includesEnv: false,
  trust: [{ harness: 'claude', path: '/x/ws', trusted: true }],
  excluded: {
    credentialFiles: ['secrets/id_rsa'],
    envFiles: ['.env'],
    folders: [{ path: 'node_modules', bytes: 10 }],
    special: ['run/agent.sock'],
  },
  conversations: [{ harness: 'claude', folder: '-x-ws', cwd: '/x/ws', sessions: 1 }],
  agents: [{ kind: 'architect', id: 'main', harness: 'claude', carried: true, sessions: 1, reason: null }],
};

const ROWS = { known_workspaces: { workspace_path: '/x/ws', name: 'ws', address_name: null }, architect: [], builders: [], cron_tasks: [] };

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The spec's part checksum, computed here independently of the library. */
function expectedPartChecksum(list: Array<[string, string, number, string]>): string {
  return `sha256:${sha256(JSON.stringify(list))}`;
}

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'spec-2104-archive-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Add a source tree to the writer as the export walk will: each folder before its contents. */
async function addTree(writer: ArchiveWriter, part: ArchivePart, srcRoot: string, rel = ''): Promise<void> {
  const dir = rel === '' ? srcRoot : join(srcRoot, rel);
  for (const name of readdirSync(dir).sort()) {
    const relPath = rel === '' ? name : `${rel}/${name}`;
    const abs = join(srcRoot, relPath);
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) {
      await writer.addSymlink(part, relPath, abs);
    } else if (st.isDirectory()) {
      await writer.addDir(part, relPath, abs);
      await addTree(writer, part, srcRoot, relPath);
    } else {
      await writer.addFile(part, relPath, abs, { jsonlTruncate: relPath.endsWith('.jsonl') });
    }
  }
}

async function writeArchive(out: string, wsSrc: string, convSrc?: string): Promise<void> {
  const writer = createArchiveWriter(out);
  await addTree(writer, 'workspace', wsSrc);
  if (convSrc) await addTree(writer, 'conversations', convSrc);
  await writer.addJson('rows.json', ROWS);
  await writer.finish(FIELDS);
}

interface CraftEntry {
  name: string;
  type?: string;
  body?: string;
  linkname?: string;
  devmajor?: number;
  devminor?: number;
}

/**
 * An archive built with tar-stream's `pack()` directly, with a manifest whose checksums and
 * total are correct for its entries, so that only the defect under test is wrong.
 */
async function craft(
  out: string,
  entries: CraftEntry[],
  tweak: (manifest: Record<string, unknown>) => void = () => {},
  opts: { omitManifest?: boolean; omitRows?: boolean; rowsBody?: string; mtime?: Date } = {},
): Promise<void> {
  const rowsBody = opts.rowsBody ?? JSON.stringify(ROWS);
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
    ...FIELDS,
    uncompressedBytes: total,
    checksums: {
      'rows.json': `sha256:${sha256(rowsBody)}`,
      workspace: expectedPartChecksum(parts.workspace),
      conversations: expectedPartChecksum(parts.conversations),
    },
  };
  tweak(manifest);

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

async function expectRefusal(archive: string, entry: string | null, fragment: string): Promise<void> {
  const reader = ArchiveReader.open(archive);
  try {
    let caught: unknown = null;
    try {
      await reader.validate();
    } catch (err) {
      caught = err;
    }
    expect(caught, 'validation should refuse').toBeInstanceOf(ArchiveRefusal);
    expect((caught as ArchiveRefusal).entry).toBe(entry);
    expect((caught as Error).message).toContain(fragment);
    // Nothing can be extracted from an archive that failed validation.
    await expect(reader.extractPart('workspace', root)).rejects.toThrow(/validate\(\) must succeed/);
  } finally {
    reader.close();
  }
}

describe.skipIf(process.platform === 'win32')('Spec 2104 workspace archive', () => {
  const LONG_ID = `spir-${'a'.repeat(120)}`;

  function buildSource(): { ws: string; conv: string } {
    const ws = join(root, 'src-ws');
    mkdirSync(join(ws, 'bin'), { recursive: true });
    mkdirSync(join(ws, 'empty'));
    mkdirSync(join(ws, 'private'));
    mkdirSync(join(ws, '.builders', LONG_ID, 'src'), { recursive: true });
    writeFileSync(join(ws, 'README.md'), 'hello\n');
    chmodSync(join(ws, 'README.md'), 0o644);
    writeFileSync(join(ws, 'bin', 'run.sh'), '#!/bin/sh\necho run\n');
    chmodSync(join(ws, 'bin', 'run.sh'), 0o755);
    writeFileSync(join(ws, 'private', 'notes.txt'), 'mine\n');
    chmodSync(join(ws, 'private', 'notes.txt'), 0o600);
    writeFileSync(join(ws, '.builders', LONG_ID, 'src', 'deep-file-with-a-long-name.ts'), 'export {};\n');
    symlinkSync('README.md', join(ws, 'link-to-readme'));
    symlinkSync('/nonexistent/target/of/a/dangling/link', join(ws, 'dangling'));

    const conv = join(root, 'src-projects');
    mkdirSync(join(conv, '-x-ws', 'sess-1', 'subagents'), { recursive: true });
    writeFileSync(join(conv, '-x-ws', 'sess-1.jsonl'), '{"cwd":"/x/ws","n":1}\n{"cwd":"/x/ws","n":2}\n');
    writeFileSync(join(conv, '-x-ws', 'sess-1', 'subagents', 'agent-1.jsonl'), '{"cwd":"/x/ws"}\n');
    return { ws, conv };
  }

  describe('round trip', () => {
    it('reproduces files, modes, symlinks as links, empty folders and a name over 100 bytes; the manifest is exact', async () => {
      const { ws, conv } = buildSource();
      const out = join(root, 'ws.codev-workspace.tar.gz');
      const writer = createArchiveWriter(out);
      await addTree(writer, 'workspace', ws);
      await addTree(writer, 'conversations', conv);
      await writer.addJson('rows.json', ROWS);
      const finished = await writer.finish(FIELDS);

      const reader = ArchiveReader.open(out);
      try {
        const validated = await reader.validate();
        expect(validated.manifest).toEqual(finished.manifest);
        expect(validated.manifest).toMatchObject({ format: 'codev-workspace-export', formatVersion: 1, ...FIELDS });
        expect(validated.rows).toEqual(ROWS);
        expect(validated.archiveSha256).toBe(sha256(readFileSync(out)));
        expect(finished.archiveBytes).toBe(statSync(out).size);

        // Each part's checksum, recomputed here from the source files themselves.
        const sourceOf = (name: string): string => name.startsWith('workspace/')
          ? join(ws, name.slice('workspace/'.length))
          : join(conv, name.slice('conversations/claude/'.length));
        for (const part of ['workspace', 'conversations'] as const) {
          const list = validated.entries.filter((e) => e.part === part).map((e): [string, string, number, string] => {
            const src = sourceOf(e.name);
            const digest = e.type === 'file' ? sha256(readFileSync(src))
              : e.type === 'symlink' ? sha256(readlinkSync(src)) : sha256('');
            return [e.name, e.type, e.size, digest];
          });
          expect(validated.manifest.checksums[part]).toBe(expectedPartChecksum(list));
        }
        expect(validated.manifest.checksums['rows.json']).toBe(`sha256:${sha256(`${JSON.stringify(ROWS, null, 2)}\n`)}`);
        const fileBytes = validated.entries
          .filter((e) => e.name !== 'manifest.json')
          .reduce((sum, e) => sum + e.size, 0);
        expect(validated.manifest.uncompressedBytes).toBe(fileBytes);
        expect(validated.uncompressedBytes).toBe(fileBytes);
        expect(validated.entries.some((e) => Buffer.byteLength(e.name) > 100)).toBe(true);

        const destWs = join(root, 'dest-ws');
        const destProjects = join(root, 'dest-projects');
        mkdirSync(destWs);
        mkdirSync(join(destProjects, '-x-ws'), { recursive: true });
        const wsResult = await reader.extractPart('workspace', destWs);
        const convResult = await reader.extractPart('conversations', destProjects, { claimed: ['-x-ws'] });
        expect(wsResult.archiveSha256).toBe(validated.archiveSha256);
        expect(convResult.archiveSha256).toBe(validated.archiveSha256);
        expect(wsResult.symlinks).toBe(2);
        expect(convResult.files).toBe(2);

        for (const rel of ['README.md', 'bin/run.sh', 'private/notes.txt', `.builders/${LONG_ID}/src/deep-file-with-a-long-name.ts`]) {
          expect(readFileSync(join(destWs, rel), 'utf8')).toBe(readFileSync(join(ws, rel), 'utf8'));
          expect(statSync(join(destWs, rel)).mode & 0o777).toBe(statSync(join(ws, rel)).mode & 0o777);
        }
        expect(statSync(join(destWs, 'bin', 'run.sh')).mode & 0o777).toBe(0o755);
        expect(statSync(join(destWs, 'private', 'notes.txt')).mode & 0o777).toBe(0o600);
        expect(lstatSync(join(destWs, 'link-to-readme')).isSymbolicLink()).toBe(true);
        expect(readlinkSync(join(destWs, 'link-to-readme'))).toBe('README.md');
        expect(lstatSync(join(destWs, 'dangling')).isSymbolicLink()).toBe(true);
        expect(readlinkSync(join(destWs, 'dangling'))).toBe('/nonexistent/target/of/a/dangling/link');
        expect(statSync(join(destWs, 'empty')).isDirectory()).toBe(true);
        expect(readdirSync(join(destWs, 'empty'))).toEqual([]);
        expect(readFileSync(join(destProjects, '-x-ws', 'sess-1.jsonl'), 'utf8')).toBe(readFileSync(join(conv, '-x-ws', 'sess-1.jsonl'), 'utf8'));
        expect(existsSync(join(destProjects, '-x-ws', 'sess-1', 'subagents', 'agent-1.jsonl'))).toBe(true);
      } finally {
        reader.close();
      }
    });

    const hasTar = spawnSync('tar', ['--version']).status === 0;
    it.skipIf(!hasTar)('is readable by standard tar: tar -tzf lists every entry, the long name included (skipped where no tar binary exists)', async () => {
      const { ws, conv } = buildSource();
      const out = join(root, 'ws.tar.gz');
      await writeArchive(out, ws, conv);
      const listed = spawnSync('tar', ['-tzf', out], { encoding: 'utf8' });
      expect(listed.status).toBe(0);
      const names = listed.stdout.split('\n').filter(Boolean).map((n) => n.replace(/\/$/, ''));

      const reader = ArchiveReader.open(out);
      try {
        const validated = await reader.validate();
        expect(names.sort()).toEqual(validated.entries.map((e) => e.name).sort());
        expect(names).toContain(`workspace/.builders/${LONG_ID}/src/deep-file-with-a-long-name.ts`);
      } finally {
        reader.close();
      }
    });
  });

  describe('validation refuses a crafted archive, naming the entry', () => {
    const archive = () => join(root, 'crafted.tar.gz');

    it('accepts the crafted baseline (so each refusal below is the defect under test)', async () => {
      await craft(archive(), [
        { name: 'workspace/dir/', type: 'directory' },
        { name: 'workspace/dir/a.txt', body: 'a' },
        { name: 'workspace/link', type: 'symlink', linkname: 'dir' },
        { name: 'conversations/claude/-x-ws/s.jsonl', body: '{}\n' },
      ]);
      const reader = ArchiveReader.open(archive());
      try {
        await expect(reader.validate()).resolves.toMatchObject({ manifest: { workspacePath: '/x/ws' } });
      } finally {
        reader.close();
      }
    });

    it('an absolute name', async () => {
      await craft(archive(), [{ name: '/etc/evil', body: 'x' }]);
      await expectRefusal(archive(), '/etc/evil', 'is an absolute path');
    });

    it('a ".." name', async () => {
      await craft(archive(), [{ name: 'workspace/../escape.txt', body: 'x' }]);
      await expectRefusal(archive(), 'workspace/../escape.txt', 'has a ".." segment');
    });

    it('a name outside the four roots', async () => {
      await craft(archive(), [{ name: 'elsewhere/file.txt', body: 'x' }]);
      await expectRefusal(archive(), 'elsewhere/file.txt', 'is outside manifest.json, rows.json, workspace/ and conversations/claude/');
    });

    it('a hard link', async () => {
      await craft(archive(), [
        { name: 'workspace/a.txt', body: 'a' },
        { name: 'workspace/hard', type: 'link', linkname: 'workspace/a.txt' },
      ]);
      await expectRefusal(archive(), 'workspace/hard', 'is a hard link');
    });

    it('a device file', async () => {
      await craft(archive(), [{ name: 'workspace/null', type: 'character-device', devmajor: 1, devminor: 3 }]);
      await expectRefusal(archive(), 'workspace/null', 'is a device file');
    });

    it('a FIFO', async () => {
      await craft(archive(), [{ name: 'workspace/pipe', type: 'fifo' }]);
      await expectRefusal(archive(), 'workspace/pipe', 'is a FIFO');
    });

    it('a duplicate', async () => {
      await craft(archive(), [
        { name: 'workspace/a.txt', body: 'a' },
        { name: 'workspace/a.txt', body: 'b' },
      ]);
      await expectRefusal(archive(), 'workspace/a.txt', 'appears twice');
    });

    it('a file under an earlier symlink', async () => {
      await craft(archive(), [
        { name: 'workspace/link', type: 'symlink', linkname: '/outside' },
        { name: 'workspace/link/evil.txt', body: 'x' },
      ]);
      await expectRefusal(archive(), 'workspace/link/evil.txt', 'is written through the symbolic link "workspace/link"');
    });

    it('a directory under an earlier symlink', async () => {
      await craft(archive(), [
        { name: 'workspace/link', type: 'symlink', linkname: '/outside' },
        { name: 'workspace/link/sub/', type: 'directory' },
      ]);
      await expectRefusal(archive(), 'workspace/link/sub', 'is written through the symbolic link "workspace/link"');
    });

    it('a symlink under an earlier symlink', async () => {
      await craft(archive(), [
        { name: 'workspace/link', type: 'symlink', linkname: '/outside' },
        { name: 'workspace/link/again', type: 'symlink', linkname: '/etc' },
      ]);
      await expectRefusal(archive(), 'workspace/link/again', 'is written through the symbolic link "workspace/link"');
    });

    it('a bad part checksum', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], (m) => {
        (m.checksums as Record<string, string>).workspace = `sha256:${'0'.repeat(64)}`;
      });
      await expectRefusal(archive(), 'workspace/', 'do not match the checksum in manifest.json');
    });

    it('a bad rows.json checksum', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], (m) => {
        (m.checksums as Record<string, string>)['rows.json'] = `sha256:${'1'.repeat(64)}`;
      });
      await expectRefusal(archive(), 'rows.json', 'does not match the checksum in manifest.json');
    });

    it('an uncompressedBytes mismatch', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'abc' }], (m) => {
        m.uncompressedBytes = (m.uncompressedBytes as number) + 1;
      });
      await expectRefusal(archive(), null, 'but manifest.json says');
    });

    it('an unknown formatVersion, naming the Codev version that made the archive', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], (m) => {
        m.formatVersion = 2;
        m.codevVersion = '9.9.9';
      });
      await expectRefusal(archive(), 'manifest.json', 'is format version 2, made by Codev 9.9.9');
    });

    it('an unknown manifest field', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], (m) => {
        m.surprise = true;
      });
      await expectRefusal(archive(), 'manifest.json', 'has unknown field "surprise"');
    });

    it('a missing manifest field', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], (m) => {
        delete m.trust;
      });
      await expectRefusal(archive(), 'manifest.json', 'is missing field "trust"');
    });

    it('a missing manifest.json', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], () => {}, { omitManifest: true });
      await expectRefusal(archive(), null, 'has no manifest.json');
    });

    it('a missing rows.json', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], () => {}, { omitRows: true });
      await expectRefusal(archive(), null, 'has no rows.json');
    });

    it('a rows.json that is not JSON', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], () => {}, { rowsBody: '{not json' });
      await expectRefusal(archive(), 'rows.json', 'is not valid JSON');
    });

    it('a rows.json over the size limit', async () => {
      await craft(archive(), [{ name: 'workspace/a.txt', body: 'a' }], () => {}, { rowsBody: ' '.repeat(64 * 1024 * 1024 + 1) });
      await expectRefusal(archive(), 'rows.json', 'over the 67108864-byte limit');
    });

    it('reports an unknown formatVersion ahead of an entry this format does not allow', async () => {
      await craft(archive(), [{ name: 'layout-v2/file.txt', body: 'x' }], (m) => {
        m.formatVersion = 2;
        m.codevVersion = '9.9.9';
      });
      await expectRefusal(archive(), 'manifest.json', 'is format version 2');
    });

    it('a file that is not a gzip-compressed tar', async () => {
      writeFileSync(archive(), 'this is not an archive');
      await expectRefusal(archive(), null, 'is not a readable gzip-compressed tar file');
    });
  });

  describe('extraction', () => {
    function threeFiles(): string {
      const ws = join(root, 'src-ws');
      mkdirSync(ws);
      writeFileSync(join(ws, 'a.txt'), 'AAAA');
      writeFileSync(join(ws, 'b.txt'), 'BBBB');
      writeFileSync(join(ws, 'c.txt'), 'CCCC');
      return ws;
    }

    it('re-validates: an archive changed in place after validation is refused at the changed entry', async () => {
      const ws = threeFiles();
      const original = join(root, 'a.tar.gz');
      const changed = join(root, 'b.tar.gz');
      await writeArchive(original, ws);
      writeFileSync(join(ws, 'b.txt'), 'XXXX');
      await writeArchive(changed, ws);

      const reader = ArchiveReader.open(original);
      try {
        await reader.validate();
        // Rewrite the validated file's bytes in place, through a second handle.
        const replacement = readFileSync(changed);
        const fd = openSync(original, 'r+');
        writeSync(fd, replacement, 0, replacement.length, 0);
        ftruncateSync(fd, replacement.length);
        closeSync(fd);

        const dest = join(root, 'dest');
        mkdirSync(dest);
        let caught: unknown = null;
        try {
          await reader.extractPart('workspace', dest);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ArchiveRefusal);
        expect((caught as ArchiveRefusal).entry).toBe('workspace/b.txt');
        expect((caught as Error).message).toContain('changed after validation');
        expect(readFileSync(join(dest, 'a.txt'), 'utf8')).toBe('AAAA');
        expect(existsSync(join(dest, 'c.txt'))).toBe(false);
      } finally {
        reader.close();
      }
    });

    it('reads the descriptor it validated: a file swapped in at the path afterwards is not read', async () => {
      const ws = threeFiles();
      const original = join(root, 'a.tar.gz');
      const other = join(root, 'other.tar.gz');
      await writeArchive(original, ws);
      writeFileSync(join(ws, 'b.txt'), 'XXXX');
      await writeArchive(other, ws);

      const reader = ArchiveReader.open(original);
      try {
        const validated = await reader.validate();
        renameSync(other, original);
        const dest = join(root, 'dest');
        mkdirSync(dest);
        const result = await reader.extractPart('workspace', dest);
        expect(result.archiveSha256).toBe(validated.archiveSha256);
        expect(readFileSync(join(dest, 'b.txt'), 'utf8')).toBe('BBBB');
      } finally {
        reader.close();
      }
    });

    it('requires validate() first', async () => {
      const ws = threeFiles();
      const out = join(root, 'a.tar.gz');
      await writeArchive(out, ws);
      const reader = ArchiveReader.open(out);
      try {
        await expect(reader.extractPart('workspace', root)).rejects.toThrow(/validate\(\) must succeed/);
      } finally {
        reader.close();
      }
    });

    it('never replaces a file that already exists at the destination', async () => {
      const ws = threeFiles();
      const out = join(root, 'a.tar.gz');
      await writeArchive(out, ws);
      const dest = join(root, 'dest');
      mkdirSync(dest);
      writeFileSync(join(dest, 'b.txt'), 'already here');
      const reader = ArchiveReader.open(out);
      try {
        await reader.validate();
        await expect(reader.extractPart('workspace', dest)).rejects.toThrow(/workspace\/b\.txt" would replace .* which already exists/);
        expect(readFileSync(join(dest, 'b.txt'), 'utf8')).toBe('already here');
      } finally {
        reader.close();
      }
    });

    it('never writes into a conversation folder that already exists unless the caller claimed it', async () => {
      const ws = threeFiles();
      const conv = join(root, 'src-projects');
      mkdirSync(join(conv, '-x-ws'), { recursive: true });
      writeFileSync(join(conv, '-x-ws', 's.jsonl'), '{}\n');
      const out = join(root, 'a.tar.gz');
      await writeArchive(out, ws, conv);

      const projects = join(root, 'projects');
      mkdirSync(join(projects, '-x-ws'), { recursive: true });
      writeFileSync(join(projects, '-x-ws', 'existing.jsonl'), '{}\n');
      const reader = ArchiveReader.open(out);
      try {
        await reader.validate();
        await expect(reader.extractPart('conversations', projects)).rejects.toThrow(/conversations\/claude\/-x-ws" needs .* which already exists and was not created by this import/);
        expect(readdirSync(join(projects, '-x-ws'))).toEqual(['existing.jsonl']);
      } finally {
        reader.close();
      }
    });

    it('never writes into an existing folder an archive names only as a parent', async () => {
      await craft(join(root, 'c.tar.gz'), [{ name: 'conversations/claude/-x-ws/s.jsonl', body: '{}\n' }]);
      const projects = join(root, 'projects');
      mkdirSync(join(projects, '-x-ws'), { recursive: true });
      const reader = ArchiveReader.open(join(root, 'c.tar.gz'));
      try {
        await reader.validate();
        await expect(reader.extractPart('conversations', projects)).rejects.toThrow(/conversations\/claude\/-x-ws\/s\.jsonl" needs .* which already exists/);
        expect(readdirSync(join(projects, '-x-ws'))).toEqual([]);
        // A folder the caller claimed is written into.
        await reader.extractPart('conversations', projects, { claimed: ['-x-ws'] });
        expect(readFileSync(join(projects, '-x-ws', 's.jsonl'), 'utf8')).toBe('{}\n');
      } finally {
        reader.close();
      }
    });
  });

  describe('extraction refuses an archive changed after validation', () => {
    function overwriteInPlace(target: string, source: string): void {
      const replacement = readFileSync(source);
      const fd = openSync(target, 'r+');
      writeSync(fd, replacement, 0, replacement.length, 0);
      ftruncateSync(fd, replacement.length);
      closeSync(fd);
    }

    it('when it now ends early (fewer entries)', async () => {
      const entries = [{ name: 'workspace/a.txt', body: 'a' }, { name: 'workspace/b.txt', body: 'b' }];
      const validatedPath = join(root, 'v.tar.gz');
      const shorter = join(root, 's.tar.gz');
      await craft(validatedPath, entries);
      await craft(shorter, entries, () => {}, { omitManifest: true });
      const reader = ArchiveReader.open(validatedPath);
      try {
        await reader.validate();
        overwriteInPlace(validatedPath, shorter);
        const dest = join(root, 'dest');
        mkdirSync(dest);
        await expect(reader.extractPart('workspace', dest)).rejects.toThrow('Archive has fewer entries than when it was validated');
      } finally {
        reader.close();
      }
    });

    it('when every entry matches but the file bytes differ', async () => {
      const entries = [{ name: 'workspace/a.txt', body: 'a' }];
      const validatedPath = join(root, 'v.tar.gz');
      const restamped = join(root, 'r.tar.gz');
      await craft(validatedPath, entries, () => {}, { mtime: new Date('2020-01-01T00:00:00Z') });
      await craft(restamped, entries, () => {}, { mtime: new Date('2021-01-01T00:00:00Z') });
      const reader = ArchiveReader.open(validatedPath);
      try {
        await reader.validate();
        overwriteInPlace(validatedPath, restamped);
        const dest = join(root, 'dest');
        mkdirSync(dest);
        let caught: unknown = null;
        try {
          await reader.extractPart('workspace', dest);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ArchiveRefusal);
        expect((caught as ArchiveRefusal).entry).toBeNull();
        expect((caught as Error).message).toContain('differs from the archive as validated');
      } finally {
        reader.close();
      }
    });

    it('never replaces an existing entry with a symlink', async () => {
      await craft(join(root, 'l.tar.gz'), [{ name: 'workspace/link', type: 'symlink', linkname: '/etc' }]);
      const dest = join(root, 'dest');
      mkdirSync(dest);
      writeFileSync(join(dest, 'link'), 'a file');
      const reader = ArchiveReader.open(join(root, 'l.tar.gz'));
      try {
        await reader.validate();
        await expect(reader.extractPart('workspace', dest)).rejects.toThrow(/workspace\/link" would replace .* which already exists/);
        expect(readFileSync(join(dest, 'link'), 'utf8')).toBe('a file');
      } finally {
        reader.close();
      }
    });
  });

  describe('entry rules (shared by the writer and both reader passes)', () => {
    it.each<[string, EntryHeaderLike, string]>([
      ['an empty name', { name: '', type: 'file' }, 'has an empty name'],
      ['a NUL in a name', { name: 'workspace/a\0b', type: 'file' }, 'has a NUL character in its name'],
      ['an empty segment', { name: 'workspace//a', type: 'file' }, 'has an empty or "." segment'],
      ['a "." segment', { name: 'workspace/./a', type: 'file' }, 'has an empty or "." segment'],
      ['a trailing slash on a file', { name: 'workspace/a/', type: 'file' }, 'has an empty or "." segment'],
      ['the bare workspace root', { name: 'workspace/', type: 'directory' }, 'is outside manifest.json'],
      ['a conversation outside conversations/claude/', { name: 'conversations/codex/s.jsonl', type: 'file' }, 'is outside manifest.json'],
      ['an unsupported type', { name: 'workspace/a', type: 'contiguous-file' }, 'has an unsupported entry type "contiguous-file"'],
      ['a header with no decoded type', { name: 'workspace/a', type: null }, 'has an unsupported entry type "unknown"'],
      ['manifest.json as a folder', { name: 'manifest.json/', type: 'directory' }, 'must be a file'],
      ['a negative size', { name: 'workspace/a', type: 'file', size: -1 }, 'has an invalid size'],
      ['a folder with content', { name: 'workspace/d/', type: 'directory', size: 5 }, 'is a directory with content'],
      ['a symlink with no target', { name: 'workspace/l', type: 'symlink', linkname: '' }, 'is a symbolic link with no target'],
      ['a symlink target with a NUL', { name: 'workspace/l', type: 'symlink', linkname: 'a\0b' }, 'whose target has a NUL character'],
    ])('refuses %s', (_label, header, fragment) => {
      expect(() => new EntryRules().check(header)).toThrow(fragment);
    });

    it('refuses an entry under an earlier file', () => {
      const rules = new EntryRules();
      rules.check({ name: 'workspace/a', type: 'file' });
      expect(() => rules.check({ name: 'workspace/a/b', type: 'file' })).toThrow('is under "workspace/a", an earlier file entry');
    });

    it('refuses a file or symlink where earlier entries are inside it, and accepts a folder there', () => {
      const rules = new EntryRules();
      rules.check({ name: 'workspace/d/x', type: 'file' });
      expect(() => rules.check({ name: 'workspace/d', type: 'file' })).toThrow('is a file, but earlier entries are inside it');
      expect(() => rules.check({ name: 'workspace/d', type: 'symlink', linkname: '/outside' })).toThrow('is a symlink, but earlier entries are inside it');
      expect(rules.check({ name: 'workspace/d/', type: 'directory' })).toMatchObject({ name: 'workspace/d', part: 'workspace', relPath: 'd' });
    });

    it('records an entry only when it passes', () => {
      const rules = new EntryRules();
      expect(() => rules.check({ name: 'workspace/x', type: 'fifo' })).toThrow('is a FIFO');
      expect(rules.check({ name: 'workspace/x', type: 'file', size: 1 })).toMatchObject({ part: 'workspace', relPath: 'x', size: 1 });
    });
  });

  describe('writer', () => {
    it('creates the output with mode 0600 and never overwrites an existing file', async () => {
      const out = join(root, 'out.tar.gz');
      const writer = createArchiveWriter(out);
      expect(statSync(out).mode & 0o777).toBe(0o600);
      await writer.abort();
      expect(existsSync(out)).toBe(false);

      writeFileSync(out, 'keep me');
      expect(() => createArchiveWriter(out)).toThrow(/EEXIST/);
      expect(readFileSync(out, 'utf8')).toBe('keep me');
    });

    it('checksums cover the written bytes: a source file changed after it was measured still yields an archive that validates', async () => {
      const ws = join(root, 'src-ws');
      mkdirSync(ws);
      writeFileSync(join(ws, 'same-size.txt'), 'aaaa');
      writeFileSync(join(ws, 'shrinks.txt'), 'a much longer first version');
      const out = join(root, 'out.tar.gz');
      const writer = createArchiveWriter(out, {
        beforeRead: (path) => {
          if (path.endsWith('same-size.txt')) writeFileSync(path, 'bbbb');
          if (path.endsWith('shrinks.txt')) writeFileSync(path, 'short');
        },
      });
      await addTree(writer, 'workspace', ws);
      await writer.addJson('rows.json', ROWS);
      await writer.finish(FIELDS);

      const reader = ArchiveReader.open(out);
      try {
        await reader.validate();
        const dest = join(root, 'dest');
        mkdirSync(dest);
        await reader.extractPart('workspace', dest);
        expect(readFileSync(join(dest, 'same-size.txt'), 'utf8')).toBe('bbbb');
        expect(readFileSync(join(dest, 'shrinks.txt'), 'utf8')).toBe('short');
      } finally {
        reader.close();
      }
    });

    it('fails, naming the file, when a streamed file gets shorter while it is read; abort removes the output', async () => {
      const ws = join(root, 'src-ws');
      mkdirSync(ws);
      writeFileSync(join(ws, 'big.bin'), 'x'.repeat(64));
      const out = join(root, 'out.tar.gz');
      const writer = createArchiveWriter(out, {
        wholeReadLimit: 8,
        beforeRead: (path) => writeFileSync(path, 'xy'),
      });
      await expect(writer.addFile('workspace', 'big.bin', join(ws, 'big.bin'))).rejects.toThrow(FileShrankError);
      await expect(writer.addJson('rows.json', ROWS)).rejects.toThrow(/failed earlier: .*big\.bin got shorter/);
      await writer.abort();
      expect(existsSync(out)).toBe(false);
    });

    it('streams a file larger than the whole-read limit intact', async () => {
      const ws = join(root, 'src-ws');
      mkdirSync(ws);
      const big = Buffer.alloc(3 * 1024 * 1024 + 17, 7);
      writeFileSync(join(ws, 'big.bin'), big);
      const out = join(root, 'out.tar.gz');
      const writer = createArchiveWriter(out, { wholeReadLimit: 1024 });
      await addTree(writer, 'workspace', ws);
      await writer.addJson('rows.json', ROWS);
      await writer.finish(FIELDS);
      const reader = ArchiveReader.open(out);
      try {
        await reader.validate();
        const dest = join(root, 'dest');
        mkdirSync(dest);
        await reader.extractPart('workspace', dest);
        expect(readFileSync(join(dest, 'big.bin')).equals(big)).toBe(true);
      } finally {
        reader.close();
      }
    });

    it('writes a .jsonl with a partial last line up to its last newline', async () => {
      const conv = join(root, 'src-projects');
      mkdirSync(join(conv, '-x-ws'), { recursive: true });
      writeFileSync(join(conv, '-x-ws', 's.jsonl'), '{"a":1}\n{"b":2}\n{"c":');
      const ws = join(root, 'src-ws');
      mkdirSync(ws);
      const out = join(root, 'out.tar.gz');
      await writeArchive(out, ws, conv);
      const reader = ArchiveReader.open(out);
      try {
        await reader.validate();
        const projects = join(root, 'projects');
        mkdirSync(join(projects, '-x-ws'), { recursive: true });
        await reader.extractPart('conversations', projects, { claimed: ['-x-ws'] });
        expect(readFileSync(join(projects, '-x-ws', 's.jsonl'), 'utf8')).toBe('{"a":1}\n{"b":2}\n');
      } finally {
        reader.close();
      }
    });

    it('refuses to write an entry the reader would refuse, and stays usable', async () => {
      const ws = join(root, 'src-ws');
      mkdirSync(ws);
      writeFileSync(join(ws, 'a.txt'), 'a');
      symlinkSync('a.txt', join(ws, 'link'));
      const out = join(root, 'out.tar.gz');
      const writer = createArchiveWriter(out);
      await expect(writer.addFile('workspace', '../a.txt', join(ws, 'a.txt'))).rejects.toThrow(ArchiveRefusal);
      await expect(writer.addSymlink('conversations', '-x-ws/link', join(ws, 'link'))).rejects.toThrow(/conversations carry only files and folders/);
      await writer.addFile('workspace', 'a.txt', join(ws, 'a.txt'));
      await expect(writer.addFile('workspace', 'a.txt', join(ws, 'a.txt'))).rejects.toThrow(/appears twice/);
      await writer.addJson('rows.json', ROWS);
      await writer.finish(FIELDS);
      const reader = ArchiveReader.open(out);
      try {
        await expect(reader.validate()).resolves.toBeDefined();
      } finally {
        reader.close();
      }
    });

    const hasMkfifo = spawnSync('sh', ['-c', 'command -v mkfifo']).status === 0;
    it.skipIf(!hasMkfifo)('refuses a source that is not a regular file without blocking on it: a FIFO (skipped where mkfifo does not exist)', async () => {
      const fifo = join(root, 'pipe');
      expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
      const writer = createArchiveWriter(join(root, 'out.tar.gz'));
      await expect(writer.addFile('workspace', 'pipe', fifo)).rejects.toThrow(/is not a regular file/);
      await writer.abort();
    });

    it('refuses a source of the wrong kind for addDir and addSymlink', async () => {
      const file = join(root, 'a.txt');
      writeFileSync(file, 'a');
      const writer = createArchiveWriter(join(root, 'out.tar.gz'));
      await expect(writer.addDir('workspace', 'a', file)).rejects.toThrow(/is not a folder/);
      await expect(writer.addSymlink('workspace', 'a', file)).rejects.toThrow(/is not a symbolic link/);
      await writer.abort();
    });

    it('refuses an operation while an earlier entry is still being written', async () => {
      const file = join(root, 'a.txt');
      writeFileSync(file, 'a');
      const writer = createArchiveWriter(join(root, 'out.tar.gz'));
      const first = writer.addFile('workspace', 'a.txt', file);
      await expect(writer.addFile('workspace', 'b.txt', file)).rejects.toThrow(/an earlier entry is still being written/);
      await first;
      await writer.abort();
    });

    it('requires rows.json before finish(), and writes no other JSON entry', async () => {
      const writer = createArchiveWriter(join(root, 'out.tar.gz'));
      await expect(writer.finish(FIELDS)).rejects.toThrow(/rows\.json must be written before finish\(\)/);
      await expect(writer.addJson('manifest.json' as 'rows.json', {})).rejects.toThrow(/addJson writes only rows\.json/);
      await writer.abort();
    });

    it('finish() refuses to write a manifest its reader would refuse', async () => {
      const writer = createArchiveWriter(join(root, 'out.tar.gz'));
      await writer.addJson('rows.json', ROWS);
      await expect(writer.finish({ ...FIELDS, workspacePath: 'relative/path' })).rejects.toThrow(ManifestError);
      await writer.abort();
    });
  });

  describe('lastCompleteLineLength', () => {
    it('measures up to the last newline, or 0 when there is none', () => {
      const file = join(root, 'f.jsonl');
      writeFileSync(file, 'abc');
      expect(lastCompleteLineLength(file)).toBe(0);
      writeFileSync(file, 'abc\n');
      expect(lastCompleteLineLength(file)).toBe(4);
      writeFileSync(file, 'abc\ndef');
      expect(lastCompleteLineLength(file)).toBe(4);
      // A partial line longer than one scan chunk.
      writeFileSync(file, `first\n${'z'.repeat(200 * 1024)}`);
      expect(lastCompleteLineLength(file)).toBe(6);
    });
  });

  describe('parseManifest', () => {
    const valid = () => ({
      format: 'codev-workspace-export',
      formatVersion: 1,
      ...FIELDS,
      uncompressedBytes: 0,
      checksums: { 'rows.json': `sha256:${'a'.repeat(64)}`, workspace: `sha256:${'b'.repeat(64)}`, conversations: `sha256:${'c'.repeat(64)}` },
    });

    it('accepts the spec shape', () => {
      expect(parseManifest(JSON.stringify(valid()))).toEqual(valid());
    });

    it('refuses an unknown field at any depth, a wrong type and another format', () => {
      expect(() => parseManifest(JSON.stringify({ ...valid(), source: { ...FIELDS.source, apiKey: 'x' } })))
        .toThrow('has unknown field "apiKey" in "source"');
      expect(() => parseManifest(JSON.stringify({ ...valid(), includesEnv: 'no' })))
        .toThrow('field "includesEnv" must be true or false');
      expect(() => parseManifest(JSON.stringify({ ...valid(), format: 'other' })))
        .toThrow('does not describe a Codev workspace export');
      expect(() => parseManifest('not json')).toThrow('is not valid JSON');
      expect(() => parseManifest('[]')).toThrow('is not a JSON object');
    });
  });
});
