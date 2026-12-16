/**
 * Spec 2045 (plan phase 2): the Decisions files' parse cache, against real temporary workspaces.
 *
 * - An unchanged file costs a path resolution and a `stat`: the file reader and the parser are
 *   watched, and neither runs on a second read.
 * - A change of modification time, size or inode parses again; with inode 0, time and size alone.
 * - A file holding a time-only stamp is parsed on every read, and its instants follow the clock
 *   across midnight; a reader that uses no instant (Spec 2296) is given the parse already made.
 * - An unchanged workspace config is not read again when the configured path's memo runs out.
 * - No file, an unreadable file or directory, an invalid or escaping configured path, file-level
 *   and item problems, ruled items, and entries dropped for workspaces no longer known.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DecisionsParseCache, type DecisionsParseCacheDeps } from '../servers/decisions/parse-cache.js';
import { CONFIGURED_PATH_MEMO_MS, DEFAULT_DECISIONS_FILE, configuredDecisionsPath, writeFileAtomic } from '../servers/decisions/file.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';

// LF, as decisions-routes reads it; CRLF behaviour is the parser's, tested in decisions-parse.
const FIXTURE = fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/decisions/issue-format.md'), 'utf8').replace(/\r\n/g, '\n');

const file = (open: string, extra = ''): string => `# Decisions\n\n_Zone: PT_\n\n## Open\n\n${open}\n\n## Ruled\n\n- old ruling\n${extra}`;
const item = (id: string, word = '', heading = `${id} · 2026-10-16 9:45 pm PT · Ship ${id}?`): string =>
  `### ${heading}\n\n- **Context:** ${id}.\n\n**Your word:** \`yes\` / \`no\`\n${word ? `\n${word}\n` : ''}`;

let tmpDir: string;
let origHome: string | undefined;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-parse-cache-')));
  origHome = process.env.HOME;
  process.env.HOME = path.join(tmpDir, 'home');
});

afterEach(() => {
  vi.useRealTimers();
  process.env.HOME = origHome;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A workspace with `text` as its Decisions file (none when null). */
function workspace(name: string, text: string | null = FIXTURE): string {
  const root = path.join(tmpDir, name);
  fs.mkdirSync(path.join(root, path.dirname(DEFAULT_DECISIONS_FILE)), { recursive: true });
  if (text !== null) fs.writeFileSync(path.join(root, DEFAULT_DECISIONS_FILE), text);
  return root;
}

function writeConfig(root: string, config: unknown): void {
  fs.mkdirSync(path.join(root, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codev', 'config.json'), JSON.stringify(config));
}

/** The disk, watched; `key` overrides what `stat` reports, so a test can move one key at a time. */
function watched(key: { mtimeNs?: bigint; size?: bigint; ino?: bigint } = {}) {
  const deps = {
    stat: vi.fn(async (p: string) => {
      const s = await fsp.stat(p, { bigint: true });
      return { mtimeNs: key.mtimeNs ?? s.mtimeNs, size: key.size ?? s.size, ino: key.ino ?? s.ino };
    }),
    readFile: vi.fn((p: string) => fsp.readFile(p)),
    parse: vi.fn((text: string, displayPath: string) => toDecisionsDocument(parseDecisions(text), displayPath)),
  } satisfies DecisionsParseCacheDeps;
  return { deps, cache: new DecisionsParseCache(deps) };
}

describe('Spec 2045 — the Decisions parse cache', () => {
  it("serves the file's open section as the tab parses it, without the ruled history", async () => {
    const root = workspace('a');
    const read = await new DecisionsParseCache().read(root);

    const { ruledMarkdown, ...expected } = toDecisionsDocument(parseDecisions(FIXTURE), DEFAULT_DECISIONS_FILE);
    expect(ruledMarkdown).not.toBe('');
    expect(read).toEqual({ hasFile: true, filePath: DEFAULT_DECISIONS_FILE, open: expected, reason: null });
    expect(read.open).not.toHaveProperty('ruledMarkdown');
    // The invariant the contract states: the file's path and the document's are the same display path.
    expect(read.filePath).toBe(read.open!.path);
  });

  it('an unchanged file is stat\'ed on each read, and neither read nor parsed again', async () => {
    const root = workspace('a');
    const { deps, cache } = watched();

    const first = await cache.read(root);
    expect([deps.stat.mock.calls.length, deps.readFile.mock.calls.length, deps.parse.mock.calls.length]).toEqual([1, 1, 1]);
    const second = await cache.read(root);
    expect([deps.stat.mock.calls.length, deps.readFile.mock.calls.length, deps.parse.mock.calls.length]).toEqual([2, 1, 1]);
    expect(second).toEqual(first);
  });

  it('a change of modification time, size or inode parses again', async () => {
    const root = workspace('a');
    const key: { mtimeNs?: bigint; size?: bigint; ino?: bigint } = { mtimeNs: 1_000_000_001n, size: 500n, ino: 77n };
    const { deps, cache } = watched(key);

    await cache.read(root);
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(1);

    key.mtimeNs = 1_000_000_002n; // one nanosecond: the file system's full resolution
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(2);
    key.size = 501n;
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(3);
    key.ino = 78n;
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(4);
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(4);
    expect(deps.readFile).toHaveBeenCalledTimes(4);
  });

  it('where the file system reports inode 0, a change of time or size still parses again', async () => {
    const root = workspace('a');
    const key: { mtimeNs?: bigint; size?: bigint; ino?: bigint } = { mtimeNs: 5n, size: 500n, ino: 0n };
    const { deps, cache } = watched(key);

    await cache.read(root);
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(1);
    key.mtimeNs = 6n;
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(2);
    key.size = 501n;
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(3);
  });

  it('real edits are seen: a rewrite in place and an atomic replacement, as a ruling writes it', async () => {
    const root = workspace('a', file(item('main-1')));
    const target = path.join(root, DEFAULT_DECISIONS_FILE);
    const { deps, cache } = watched();

    expect((await cache.read(root)).open!.items.map((i) => i.id)).toEqual(['main-1']);
    fs.writeFileSync(target, file(`${item('main-1')}\n${item('main-2')}`));
    expect((await cache.read(root)).open!.items.map((i) => i.id)).toEqual(['main-1', 'main-2']);
    await writeFileAtomic(target, file(item('main-2')));
    expect((await cache.read(root)).open!.items.map((i) => i.id)).toEqual(['main-2']);
    expect(deps.parse).toHaveBeenCalledTimes(3);
  });

  it('a file with a time-only stamp is parsed on every read, and its instants follow the clock across midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-19T18:00:00.000Z')); // 11 am PDT, 19 Oct
    const root = workspace('a', file(item('main-3', '', 'main-3 · 6:30 pm · Ship it?')));
    const { deps, cache } = watched();

    const before = await cache.read(root);
    expect(before.open!.items[0].stamp).toEqual({ raw: '6:30 pm', instant: '2026-10-20T01:30:00.000Z', timeOnly: true });
    vi.setSystemTime(new Date('2026-10-20T08:00:00.000Z')); // 1 am PDT, 20 Oct: past midnight
    const after = await cache.read(root);
    expect(after.open!.items[0].stamp?.instant).toBe('2026-10-21T01:30:00.000Z');
    await cache.read(root);
    expect(deps.parse).toHaveBeenCalledTimes(3);
    expect(deps.readFile).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['question', '- **You asked (6:30 pm):** why?'],
    ['answer', "- **Main's answer (6:30 pm):** because."],
  ])("a time-only stamp on a %s alone has the file parsed on every read too (Spec 2209)", async (_kind, line) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-19T18:00:00.000Z'));
    const root = workspace('a', file(item('main-3').replace('- **Context:**', `${line}\n- **Context:**`)));
    const { deps, cache } = watched();

    expect((await cache.read(root)).open!.items[0].qa[0]).toMatchObject({ instant: '2026-10-20T01:30:00.000Z', timeOnly: true });
    vi.setSystemTime(new Date('2026-10-20T08:00:00.000Z'));
    expect((await cache.read(root)).open!.items[0].qa[0]).toMatchObject({ instant: '2026-10-21T01:30:00.000Z', timeOnly: true });
    expect(deps.parse).toHaveBeenCalledTimes(2);
  });

  it('a reader that uses no instant reuses the parse of an unchanged file with a time-only stamp (Spec 2296)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-19T18:00:00.000Z'));
    const root = workspace('a', file(item('main-3', '', 'main-3 · 6:30 pm · Ship it?')));
    const { deps, cache } = watched();

    const [first] = await cache.readMany([root], [root], { anyDay: true });
    vi.setSystemTime(new Date('2026-10-20T08:00:00.000Z')); // past midnight
    const [second] = await cache.readMany([root], [root], { anyDay: true });
    expect(second.open).toBe(first.open);
    expect([deps.readFile.mock.calls.length, deps.parse.mock.calls.length]).toEqual([1, 1]);

    // The page's read of the same file is still that day's, and the next one may reuse it.
    const page = await cache.read(root);
    expect(page.open!.items[0].stamp?.instant).toBe('2026-10-21T01:30:00.000Z');
    expect((await cache.readMany([root], [root], { anyDay: true }))[0].open).toBe(page.open);
    expect(deps.parse).toHaveBeenCalledTimes(2);

    // An edit is read by either.
    fs.writeFileSync(path.join(root, DEFAULT_DECISIONS_FILE), file(item('main-4', '', 'main-4 · 6:30 pm · Ship it now?')));
    expect((await cache.readMany([root], [root], { anyDay: true }))[0].open!.items[0].id).toBe('main-4');
  });

  describe('the configured path, once its memo has run out', () => {
    const later = (): void => void vi.setSystemTime(Date.now() + CONFIGURED_PATH_MEMO_MS + 1);

    it('is kept while the config files are unchanged, and read again when one changes, appears or goes (Spec 2296)', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const root = workspace('a');
      const config = path.join(root, '.codev', 'config.json');
      const writeAt = (decisionsFile: string, seconds: number): void => {
        writeConfig(root, { dashboard: { decisionsFile } });
        fs.utimesSync(config, seconds, seconds);
      };

      writeAt('a.md', 1_000_000);
      expect(configuredDecisionsPath(root, { fresh: false })).toBe('a.md');
      // Other words under the same date and size show whether the file was read again: it was not.
      writeAt('b.md', 1_000_000);
      later();
      expect(configuredDecisionsPath(root, { fresh: false })).toBe('a.md');
      expect(configuredDecisionsPath(root, { fresh: true })).toBe('b.md');

      writeAt('c.md', 1_000_001);
      later();
      expect(configuredDecisionsPath(root, { fresh: false })).toBe('c.md');
      fs.writeFileSync(path.join(root, '.codev', 'config.local.json'), JSON.stringify({ dashboard: { decisionsFile: 'mine.md' } }));
      later();
      expect(configuredDecisionsPath(root, { fresh: false })).toBe('mine.md');
      fs.rmSync(path.join(root, '.codev', 'config.local.json'));
      later();
      expect(configuredDecisionsPath(root, { fresh: false })).toBe('c.md');
    });

    it('a config error is looked into again, since its cause can be outside the config files', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const root = workspace('a');
      writeConfig(root, { dashboard: { decisionsFile: 7 } });
      expect(() => configuredDecisionsPath(root, { fresh: false })).toThrow(/must be a non-empty string/);
      writeConfig(root, { dashboard: { decisionsFile: 'a.md' } });
      expect(() => configuredDecisionsPath(root, { fresh: false })).toThrow(/must be a non-empty string/); // within the memo
      later();
      expect(configuredDecisionsPath(root, { fresh: false })).toBe('a.md');
    });
  });

  it('no file: none, at the configured path, and nothing read', async () => {
    const root = workspace('a', null);
    const { deps, cache } = watched();
    expect(await cache.read(root)).toEqual({ hasFile: false, filePath: DEFAULT_DECISIONS_FILE, open: null, reason: null });
    expect(deps.readFile).not.toHaveBeenCalled();
  });

  it('a file that goes between its stat and its read is no file', async () => {
    const root = workspace('a');
    const { deps, cache } = watched();
    deps.readFile.mockRejectedValueOnce(Object.assign(new Error('ENOENT: gone'), { code: 'ENOENT' }));
    expect(await cache.read(root)).toEqual({ hasFile: false, filePath: DEFAULT_DECISIONS_FILE, open: null, reason: null });
  });

  it('an unreadable file: it is there, at its path, with the reason', async () => {
    const root = workspace('a');
    const { deps, cache } = watched();
    deps.readFile.mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    expect(await cache.read(root)).toEqual({
      hasFile: true,
      filePath: DEFAULT_DECISIONS_FILE,
      open: null,
      reason: `${DEFAULT_DECISIONS_FILE} could not be read: EACCES: permission denied`,
    });
    // Nothing was kept for it: the next read reads again.
    expect((await cache.read(root)).open).not.toBeNull();
    expect(deps.readFile).toHaveBeenCalledTimes(2);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'an unreadable directory: whether there is a file cannot be told, with the reason',
    async () => {
      const root = workspace('a');
      const dir = path.join(root, path.dirname(DEFAULT_DECISIONS_FILE));
      fs.chmodSync(dir, 0o000);
      try {
        const read = await new DecisionsParseCache().read(root);
        expect(read).toMatchObject({ hasFile: null, filePath: null, open: null });
        expect(read.reason).toMatch(new RegExp(`^whether there is a Decisions file at ${DEFAULT_DECISIONS_FILE} could not be told: .*EACCES`));
      } finally {
        fs.chmodSync(dir, 0o755);
      }
    },
  );

  it('an invalid dashboard.decisionsFile cannot be told, with the reason', async () => {
    for (const [name, value, words] of [
      ['absolute', '/etc/decisions.md', 'must be relative to the workspace root'],
      ['empty', '  ', 'must be a non-empty string'],
      ['number', 7, 'must be a non-empty string'],
    ] as const) {
      const root = workspace(name);
      writeConfig(root, { dashboard: { decisionsFile: value } });
      const read = await new DecisionsParseCache().read(root);
      expect(read).toMatchObject({ hasFile: null, filePath: null, open: null });
      expect(read.reason).toContain('the codev config could not be loaded: dashboard.decisionsFile');
      expect(read.reason).toContain(words);
    }
  });

  it('a dashboard.decisionsFile that escapes the workspace is not read, by path or by symlink', async () => {
    const outside = path.join(tmpDir, 'outside.md');
    fs.writeFileSync(outside, FIXTURE);
    const byPath = workspace('by-path');
    writeConfig(byPath, { dashboard: { decisionsFile: '../outside.md' } });
    const bySymlink = workspace('by-symlink', null);
    fs.symlinkSync(outside, path.join(bySymlink, DEFAULT_DECISIONS_FILE));
    const { deps, cache } = watched();

    for (const root of [byPath, bySymlink]) {
      const read = await cache.read(root);
      expect(read).toMatchObject({ hasFile: null, filePath: null, open: null });
      expect(read.reason).toMatch(/resolves to .*outside\.md, outside the workspace, so it was not read$/);
    }
    expect(deps.stat).not.toHaveBeenCalled();
    expect(deps.readFile).not.toHaveBeenCalled();
  });

  it('a configured path inside the workspace is followed', async () => {
    const root = workspace('a', null);
    fs.writeFileSync(path.join(root, 'decisions.md'), file(item('main-1')));
    writeConfig(root, { dashboard: { decisionsFile: 'decisions.md' } });
    const read = await new DecisionsParseCache().read(root);
    expect(read).toMatchObject({ hasFile: true, filePath: 'decisions.md', reason: null });
    expect(read.open!.path).toBe('decisions.md');
  });

  it("file-level problems are served with whatever items the parser gives, in the tab's words", async () => {
    const cases: Array<[string, string, string[]]> = [
      ['open-missing', '# Decisions\n\n## Ruled\n\n- old\n', []],
      ['open-multiple', `# Decisions\n\n## Open\n\n${item('main-1')}\n## Open\n\n${item('main-2')}`, ['main-1', 'main-2']],
      ['ruled-multiple', file(item('main-1'), '\n## Ruled\n\n- again\n'), ['main-1']],
    ];
    for (const [problem, text, ids] of cases) {
      const read = await new DecisionsParseCache().read(workspace(problem, text));
      expect(read.reason).toBeNull();
      expect(read.open!.problems).toEqual([problem]);
      expect(read.open!.items.map((i) => i.id)).toEqual(ids);
    }
  });

  it('an item with its own problem is served with it; a ruled item is served with its ruling', async () => {
    const noWord = '### main-2 · 2026-10-16 9:45 pm PT · No word line?\n\n- **Context:** none.\n';
    const read = await new DecisionsParseCache().read(workspace('a', file(`${item('main-1', '`yes`')}\n${noWord}\n${item('main-3')}`)));
    expect(read.open!.items.map((i) => [i.id, i.currentRuling, i.problems])).toEqual([
      ['main-1', '`yes`', []],
      ['main-2', '', ['your-word-missing']],
      ['main-3', '', []],
    ]);
  });

  it('a workspace that is not a local path cannot be told', async () => {
    expect(await new DecisionsParseCache().read('remote:host/ws')).toEqual({ hasFile: null, filePath: null, open: null, reason: 'not a local path' });
  });

  it('readMany drops the entries of workspaces no longer known, and keeps the others', async () => {
    const a = workspace('a');
    const b = workspace('b');
    const { deps, cache } = watched();

    await cache.readMany([a, b], [a, b]);
    expect(deps.parse).toHaveBeenCalledTimes(2);
    await cache.readMany([a], [a]); // b is no longer known: its entry goes
    expect(deps.parse).toHaveBeenCalledTimes(2);
    await cache.readMany([a, b], [a, b]); // a was kept; b is read afresh
    expect(deps.parse).toHaveBeenCalledTimes(3);
  });

  it("readMany: one workspace's failure leaves the others' answers intact, and carries its reason", async () => {
    const good = workspace('good');
    const bad = workspace('bad', file(item('boom')));
    const { deps, cache } = watched();
    deps.parse.mockImplementation((text, displayPath) => {
      if (text.includes('boom')) throw new Error('the parser fell over');
      return toDecisionsDocument(parseDecisions(text), displayPath);
    });

    const [first, second, third] = await cache.readMany([good, bad, 'remote:x'], [good, bad, 'remote:x']);
    expect(first.open!.items.length).toBeGreaterThan(0);
    expect(second).toEqual({ hasFile: null, filePath: null, open: null, reason: 'the Decisions file could not be read: the parser fell over' });
    expect(third.reason).toBe('not a local path');
  });
});
