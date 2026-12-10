/**
 * Issue #2147 (1): `afx workspace start` on a folder that is not a Codev project has Tower adopt
 * it, which writes project files into the person's folder. It used to say only "codev/ directory
 * created"; now it names each top-level entry adopt added and each it changed, and how to undo it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const state = vi.hoisted(() => ({ workspaceRoot: '' }));
const mockActivate = vi.fn();
const warn = vi.fn();
const info = vi.fn();

vi.mock('../lib/tower-client.js', () => ({
  DEFAULT_TOWER_PORT: 4100,
  getTowerClient: () => ({
    towerPort: { port: 4100, source: 'default' },
    probeHealth: async () => ({ state: 'running' }),
    activateWorkspace: (...a: unknown[]) => mockActivate(...a),
    getWorkspaceUrl: () => 'http://localhost:4100/workspace/alpha/',
  }),
}));
vi.mock('../commands/tower.js', () => ({ towerStart: vi.fn() }));
vi.mock('../utils/index.js', () => ({ getConfig: () => ({ workspaceRoot: state.workspaceRoot }) }));
vi.mock('../utils/shell.js', () => ({ openBrowser: vi.fn() }));
vi.mock('../utils/logger.js', () => ({
  logger: { header: vi.fn(), info: (...a: unknown[]) => info(...a), success: vi.fn(), debug: vi.fn(), blank: vi.fn(), warn: (...a: unknown[]) => warn(...a), error: vi.fn(), kv: vi.fn() },
  fatal: (message: string) => {
    throw new Error(`FATAL: ${message}`);
  },
}));

const { start, adoptedLines, topLevelEntries } = await import('../commands/start.js');

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2147-'));
  state.workspaceRoot = root;
  mockActivate.mockReset();
  warn.mockReset();
  info.mockReset();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Stands in for Tower's `codev adopt --yes`: adds codev/, .codev/ and CLAUDE.md, appends to .gitignore. */
function adoptInto(dir: string): void {
  fs.mkdirSync(path.join(dir, 'codev', 'specs'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.codev'));
  fs.writeFileSync(path.join(dir, '.codev', 'config.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Project\n');
  fs.appendFileSync(path.join(dir, '.gitignore'), '.agent-farm/\n');
}

function warned(): string[] {
  return warn.mock.calls.map((call) => String(call[0]));
}

describe('afx workspace start names what auto-adopt wrote (#2147)', () => {
  it('names each entry added and each changed, and how to undo it', async () => {
    fs.writeFileSync(path.join(root, 'README.md'), 'hello\n');
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    // An mtime well in the past, so the append is seen as a change on any file system.
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(root, '.gitignore'), past, past);
    mockActivate.mockImplementation(async () => {
      adoptInto(root);
      return { ok: true, adopted: true };
    });

    await start({ noBrowser: true });

    expect(warned()).toEqual([
      'This folder was not a Codev project, so Tower adopted it and wrote into it:',
      '  added: .codev/, CLAUDE.md, codev/',
      '  changed: .gitignore',
      'To undo: run `afx workspace stop` here, delete what was added and restore what was changed (in a git repository, `git status` lists both).',
    ]);
    expect(info.mock.calls.map((call) => String(call[0]))).not.toContain('Workspace auto-adopted (codev/ directory created)');
  });

  it('says nothing of adoption when the folder is already a Codev project', async () => {
    fs.mkdirSync(path.join(root, 'codev'));
    mockActivate.mockResolvedValue({ ok: true });

    await start({ noBrowser: true });

    expect(warned().filter((line) => line.includes('adopted'))).toEqual([]);
  });
});

describe('adoptedLines', () => {
  it('says what is known when a folder could not be read', () => {
    expect(adoptedLines(null, new Map())).toEqual(['This folder was not a Codev project, so Tower adopted it (it wrote a codev/ directory into it).']);
  });

  it('a folder that cannot be read has no entries to compare', () => {
    expect(topLevelEntries(path.join(root, 'missing'))).toBeNull();
  });
});
