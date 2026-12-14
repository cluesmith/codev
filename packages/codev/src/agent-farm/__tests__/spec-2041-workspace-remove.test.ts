/**
 * Spec 2041 (plan phase 8, test 18): `afx workspace remove <workspace> [--yes] [--force]`.
 *
 * - Dry run by default: it reports what it would delete, ignored files included, and deletes
 *   nothing. With `--yes` every check runs again; then the tree is deleted, then Tower purges.
 * - Refused always: a workspace Tower does not know (a builder worktree included), one that is
 *   running, a symbolic link, a filesystem root, the home directory, the Machine Manager's home,
 *   the agent-farm directory (inside or holding it), a target holding or inside another
 *   workspace, and a tree holding a mount point (an injected `lstat`) or an entry whose kind
 *   cannot be determined. Links, Windows junctions included, are listed with their targets and
 *   removed as links (architect's ruling, 2 Dec 2026).
 * - The unsent mail Tower will cancel (messages for another Tower, delayed sends not yet due) is
 *   in the dry run, and what was cancelled in the result.
 * - Refused always (architect's ruling, 2 Dec 2026): a workspace holding its repository's git data
 *   while a worktree of that repository lies outside it, named with how to remove it first; and a
 *   path whose existence cannot be checked (only ENOENT and ENOTDIR mean missing).
 * - Refused unless `--force`: uncommitted, untracked, stashed and unpushed work (no remote, a
 *   branch ahead, a detached HEAD), in the workspace, a builder worktree and a submodule, and a
 *   directory that is not a git repository.
 * - Deletion removes links as links and never enters another device; a deletion that fails
 *   part-way exits non-zero, lists what remains and keeps Tower's records.
 *
 * Tower is a stand-in here; `spec-2041-purge-route.test.ts` covers its side, and the e2e test
 * runs both against a test Tower.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { RemoveRecordsRequest, RemoveRecordsResponse } from '../lib/workspace-removal-contract.js';
import { findRegisteredWorkspace } from '../utils/workspace-address.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { SPAWNING_TEST_TIMEOUT_MS } from '../../__tests__/helpers/spawning-test-timeout.js';

// Every test here builds repositories and inspects them through git: 0.3 to 1.6 s alone, up to
// 55 git processes (a workspace with a submodule), past 5 s on a loaded machine (#2076).
vi.setConfig({ testTimeout: SPAWNING_TEST_TIMEOUT_MS });

vi.mock('../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/logger.js')>();
  const silent = Object.fromEntries(Object.keys(actual.logger).map((k) => [k, vi.fn()]));
  return { ...actual, logger: silent };
});

const {
  inspectRemoval,
  workspaceRemove,
  formatReport,
  presenceNoFollow,
  parseStatusZ,
  parseWorktreeList,
  parseGitlinks,
  runGit,
} = await import('../commands/workspace-remove.js');
const { removeWorktreeDirectory } = await import('../lib/worktree-links.js');
const { runAgentFarm } = await import('../cli.js');
const { logger } = await import('../utils/logger.js');

/**
 * An empty global git config for the fixtures, so the machine's own (signing, hooks) never
 * applies. A file, not `os.devNull`: that is `\\.\nul` on Windows, which git cannot read.
 */
const EMPTY_GIT_CONFIG = (() => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-gitconfig-')), 'gitconfig');
  fs.writeFileSync(file, '');
  return file;
})();
afterAll(() => fs.rmSync(path.dirname(EMPTY_GIT_CONFIG), { recursive: true, force: true }));
/** git for building fixtures, untouched by the machine's own git config (signing, hooks). */
function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'protocol.file.allow=always', ...args], {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_CONFIG_GLOBAL: EMPTY_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

function write(file: string, text = 'text\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function commitAll(repo: string, message: string): void {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

let root: string;
let home: string;
let agentFarm: string;
let machineManagerHome: string;

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-remove-')));
  home = path.join(root, 'home');
  agentFarm = path.join(home, '.agent-farm');
  machineManagerHome = path.join(agentFarm, 'site-manager');
  fs.mkdirSync(machineManagerHome, { recursive: true });
  vi.mocked(logger.error).mockClear();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** A workspace with one commit, pushed to a bare remote, `.builders/` and `node_modules/` ignored. */
function cleanWorkspace(name = 'alpha'): string {
  const remote = path.join(root, 'remotes', `${name}.git`);
  fs.mkdirSync(remote, { recursive: true });
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  const ws = path.join(root, 'ws', name);
  fs.mkdirSync(ws, { recursive: true });
  git(ws, 'init', '-q', '-b', 'main');
  write(path.join(ws, 'README.md'));
  write(path.join(ws, '.gitignore'), '.builders/\nnode_modules/\n');
  commitAll(ws, 'initial');
  git(ws, 'remote', 'add', 'origin', remote);
  git(ws, 'push', '-q', '-u', 'origin', 'main');
  return ws;
}

const NO_PURGE = { registry: 0, architects: 0, builders: 0, terminalSessions: 0, fileTabs: 0, cronTasks: 0, peerGrants: 0, heldMailDismissed: 0 };

/** Tower, as far as removal asks it: which workspaces it knows, and what runs. */
function standInTower(known: string[], remains: string[] = []) {
  const calls: RemoveRecordsRequest[] = [];
  const tower = async (request: RemoveRecordsRequest): Promise<RemoveRecordsResponse> => {
    calls.push(request);
    const match = known.find((k) => k === request.workspacePath) ?? null;
    if (request.dryRun) {
      // A name is looked up as Tower does, with the same matcher, over the workspaces it knows.
      const named = request.name === undefined
        ? {}
        : { named: findRegisteredWorkspace(request.name, known.map((workspacePath) => ({ workspacePath, explicitName: null }))) };
      return { ok: true, dryRun: true, check: { workspacePath: match, remains, otherWorkspaces: known.filter((k) => k !== request.workspacePath), ...named } };
    }
    if (match === null) return { ok: false, code: 'NOT_KNOWN', error: 'unknown' };
    if (fs.existsSync(match)) return { ok: false, code: 'DIRECTORY_EXISTS', error: `${match} still exists` };
    return { ok: true, dryRun: false, workspacePath: match, purged: { ...NO_PURGE, registry: 1 } };
  };
  return { tower, calls };
}

function deps(tower: ReturnType<typeof standInTower>['tower'], extra: Record<string, unknown> = {}) {
  return { tower, homeDir: home, agentFarmDir: agentFarm, machineManagerHome, cwd: root, ...extra };
}

describe("Spec 2041 — the argument: a workspace's name or a path (architect's ruling, 2 Dec 2026)", () => {
  /** What the command printed, one entry per console.log call. */
  function capture() {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    return { lines: () => log.mock.calls.map(([line]) => String(line)), clear: () => log.mockClear(), restore: () => log.mockRestore() };
  }

  it('a name, as `afx workspace list` prints it: that workspace from any directory, its full path printed first, dry run and --yes', async () => {
    const ws = cleanWorkspace('alpha');
    const stand = standInTower([ws]);
    const out = capture();
    try {
      const dryRun = await workspaceRemove({ workspace: 'alpha' }, deps(stand.tower, { cwd: home }));
      expect(dryRun.outcome).toBe('dry-run');
      expect(dryRun.report).toMatchObject({ target: ws, resolvedBy: 'name', refusals: [], unsaved: [] });
      expect(out.lines()[0]).toBe(`Workspace "alpha": ${ws}`);
      expect(fs.existsSync(ws)).toBe(true);

      out.clear();
      const removed = await workspaceRemove({ workspace: 'alpha', yes: true }, deps(stand.tower, { cwd: home }));
      expect(removed.outcome).toBe('removed');
      expect(out.lines()[0]).toBe(`Workspace "alpha": ${ws}`);
      expect(fs.existsSync(ws)).toBe(false);
    } finally {
      out.restore();
    }
  });

  it('a path: the directory it leads to, its full path printed first; Tower is asked no name for one with a separator', async () => {
    const ws = cleanWorkspace('alpha');
    const stand = standInTower([ws]);
    const out = capture();
    try {
      const report = (await workspaceRemove({ workspace: path.join('ws', 'alpha') }, deps(stand.tower, { cwd: root }))).report;
      expect(report).toMatchObject({ target: ws, resolvedBy: 'path', refusals: [] });
      expect(out.lines()[0]).toBe(`Path: ${ws}`);
      expect(stand.calls.some((call) => call.name !== undefined)).toBe(false);

      // A name that is also, from here, the path to that same workspace: the two agree.
      const agreeing = await inspectRemoval('alpha', deps(stand.tower, { cwd: path.join(root, 'ws') }));
      expect(agreeing).toMatchObject({ target: ws, resolvedBy: 'path', refusals: [] });
    } finally {
      out.restore();
    }
  });

  it('a name that, from here, is also the path to something else: refused as ambiguous, even with --yes --force; nothing inspected or deleted', async () => {
    const ws = cleanWorkspace('alpha');
    const here = path.join(root, 'elsewhere');
    const other = path.join(here, 'alpha');
    fs.mkdirSync(other, { recursive: true });
    const stand = standInTower([ws]);

    await expect(workspaceRemove({ workspace: 'alpha', yes: true, force: true }, deps(stand.tower, { cwd: here }))).rejects.toThrow(/^Refused: 1 check blocks/);
    const report = await inspectRemoval('alpha', deps(stand.tower, { cwd: here }));
    expect(report.resolvedBy).toBeNull();
    expect(report.refusals).toEqual([
      `"alpha" is ambiguous: it is the name of the workspace ${ws} (see \`afx workspace list\`), and from this directory it is also the path ${other}. `
      + 'Pass the full path of the one you mean.',
    ]);
    expect(formatReport(report, {})[0]).toBe('Refused (no flag overrides these):');
    expect(fs.existsSync(path.join(ws, 'README.md'))).toBe(true);
    expect(fs.existsSync(other)).toBe(true);
    expect(stand.calls.every((call) => call.dryRun === true)).toBe(true);
  });

  it('a name two workspaces answer to: refused, naming both, even where neither is a path from here', async () => {
    const ws = cleanWorkspace('alpha');
    const twin = path.join(root, 'twins', 'alpha');
    fs.mkdirSync(twin, { recursive: true });
    const stand = standInTower([ws, twin]);

    const report = await inspectRemoval('alpha', deps(stand.tower, { cwd: home }));
    expect(report.resolvedBy).toBeNull();
    expect(report.refusals).toHaveLength(1);
    expect(report.refusals[0]).toMatch(/^Workspace 'alpha' is ambiguous: 2 workspaces have that directory name: /);
    expect(report.refusals[0]).toContain(ws);
    expect(report.refusals[0]).toContain(twin);
    expect(report.refusals[0]).toMatch(/Pass the full path of the one you mean\.$/);
    expect(fs.existsSync(path.join(ws, 'README.md'))).toBe(true);
  });

  it('a name that is no workspace and no path: refused as not a workspace Tower knows', async () => {
    const stand = standInTower([cleanWorkspace('alpha')]);
    const report = await inspectRemoval('gamma', deps(stand.tower, { cwd: root }));
    expect(report.resolvedBy).toBe('path');
    expect(report.refusals).toEqual([`${path.join(root, 'gamma')} is not a workspace Tower knows (see \`afx workspace list\` or \`afx machine\`)`]);
  });
});

describe('Spec 2041 — dry run, then --yes', () => {
  it('reports what it would delete, ignored files included, and deletes nothing without --yes', async () => {
    const ws = cleanWorkspace();
    write(path.join(ws, 'node_modules', 'dep', 'index.js'));
    const stand = standInTower([ws]);

    const result = await workspaceRemove({ workspace: ws }, deps(stand.tower));

    expect(result.outcome).toBe('dry-run');
    expect(fs.existsSync(path.join(ws, 'README.md'))).toBe(true);
    expect(stand.calls).toEqual([{ workspacePath: ws, dryRun: true }]);
    expect(result.report.refusals).toEqual([]);
    expect(result.report.unsaved).toEqual([]);
    expect(result.report.ignored).toEqual([{ where: 'the workspace', entries: ['node_modules/'] }]);
    const text = formatReport(result.report, {}).join('\n');
    expect(text).toContain(`Would delete ${ws}, the whole tree:`);
    expect(text).toContain('Ignored by git in the workspace (deleted, not counted as work): node_modules/.');
    expect(text).toContain('judged from local state only: nothing was fetched');
  });

  it('with --yes deletes the tree, then has Tower purge its records', async () => {
    const ws = cleanWorkspace();
    const stand = standInTower([ws]);

    const result = await workspaceRemove({ workspace: ws, yes: true }, deps(stand.tower));

    expect(result.outcome).toBe('removed');
    expect(fs.existsSync(ws)).toBe(false);
    expect(stand.calls).toEqual([{ workspacePath: ws, dryRun: true }, { workspacePath: ws }]);
  });

  it('with --yes checks again and never trusts an earlier dry run', async () => {
    const ws = cleanWorkspace();
    const stand = standInTower([ws]);
    expect((await workspaceRemove({ workspace: ws }, deps(stand.tower))).outcome).toBe('dry-run');

    write(path.join(ws, 'notes.md'));
    await expect(workspaceRemove({ workspace: ws, yes: true }, deps(stand.tower))).rejects.toThrow(/has unsaved work/);
    expect(fs.existsSync(path.join(ws, 'notes.md'))).toBe(true);
    expect(stand.calls.every((call) => call.dryRun === true)).toBe(true);
  });

  it('accepts a path relative to the current directory and resolves it', async () => {
    const ws = cleanWorkspace();
    const report = await inspectRemoval(path.join('ws', 'alpha'), deps(standInTower([ws]).tower));
    expect(report.target).toBe(ws);
    expect(report.refusals).toEqual([]);
  });

  it('removes only the records of a workspace whose directory is already gone', async () => {
    const gone = path.join(root, 'ws', 'gone');
    const stand = standInTower([gone]);
    const result = await workspaceRemove({ workspace: gone, yes: true }, deps(stand.tower));
    expect(result.outcome).toBe('removed');
    expect(result.report.exists).toBe(false);
    expect(result.report.notes).toContain("The directory is already gone; only Tower's records of it remain.");
    expect(stand.calls).toEqual([{ workspacePath: gone, dryRun: true }, { workspacePath: gone }]);
  });
});

describe('Spec 2041 — refused always, whatever the flags', () => {
  async function refusals(target: string, tower = standInTower([target]).tower, extra: Record<string, unknown> = {}): Promise<string[]> {
    return (await inspectRemoval(target, deps(tower, extra))).refusals;
  }

  it('a path Tower does not know, and a builder worktree', async () => {
    const ws = cleanWorkspace();
    expect(await refusals(ws, standInTower([]).tower)).toEqual([`${ws} is not a workspace Tower knows (see \`afx workspace list\` or \`afx machine\`)`]);

    git(ws, 'worktree', 'add', '-q', path.join(ws, '.builders', 'spir-7'), '-b', 'builder/spir-7');
    const worktree = path.join(ws, '.builders', 'spir-7');
    expect((await refusals(worktree, standInTower([ws]).tower))[0]).toMatch(/is a builder worktree, never a workspace: `afx cleanup` removes builder worktrees/);
  });

  it('a running workspace, listing what remains after a stop, and --force does not override it', async () => {
    const ws = cleanWorkspace();
    const stand = standInTower([ws], ['terminal-session record for builder spir-1 (terminal t-9, under x)', 'shellper process 777 running in y']);
    const report = await inspectRemoval(ws, deps(stand.tower));
    expect(report.refusals).toEqual([
      'still running: terminal-session record for builder spir-1 (terminal t-9, under x)',
      'still running: shellper process 777 running in y',
    ]);
    expect(report.notes[0]).toContain(`Stop it first (\`cd ${ws} && afx workspace stop\`)`);
    await expect(workspaceRemove({ workspace: ws, yes: true, force: true }, deps(stand.tower))).rejects.toThrow(/2 checks block removing/);
    expect(fs.existsSync(ws)).toBe(true);
  });

  it('a target that is itself a symbolic link', async () => {
    const ws = cleanWorkspace();
    const link = path.join(root, 'ws', 'alias');
    fs.symlinkSync(ws, link, 'dir');
    expect(await refusals(link, standInTower([ws, link]).tower)).toEqual([`${link} is a symbolic link; give the workspace's own directory`]);
  });

  it('a filesystem root, the home directory and a directory holding it, before asking Tower', async () => {
    const stand = standInTower([]);
    const fsRoot = path.parse(root).root;
    expect((await refusals(fsRoot, stand.tower))[0]).toBe(`${fsRoot} is a filesystem root`);
    expect(await refusals(home, stand.tower)).toContain(`${home} is the home directory`);
    expect(await refusals(root, stand.tower)).toContain(`${root} holds the home directory`);
    expect(stand.calls).toEqual([]);
  });

  it("the Machine Manager's home, the agent-farm directory, and anything inside or holding one", async () => {
    const stand = standInTower([]);
    expect(await refusals(machineManagerHome, stand.tower)).toContain(`${machineManagerHome} is the Machine Manager's home`);
    expect(await refusals(agentFarm, stand.tower)).toContain(`${agentFarm} is the agent-farm directory`);
    const inside = path.join(agentFarm, 'kept');
    fs.mkdirSync(inside);
    expect(await refusals(inside, stand.tower)).toContain(`${inside} lies inside the agent-farm directory (${agentFarm})`);

    const holder = path.join(root, 'ws', 'holder');
    const elsewhere = path.join(holder, 'agent-farm');
    fs.mkdirSync(elsewhere, { recursive: true });
    const held = await refusals(holder, stand.tower, { agentFarmDir: elsewhere, machineManagerHome: path.join(elsewhere, 'site-manager') });
    expect(held).toContain(`${holder} holds the agent-farm directory (${elsewhere})`);
    expect(stand.calls).toEqual([]);
  });

  it('a target holding another workspace, or inside one', async () => {
    const ws = cleanWorkspace();
    const nested = path.join(ws, 'nested');
    fs.mkdirSync(nested);
    const stand = standInTower([ws, nested]);
    expect(await refusals(ws, stand.tower)).toContain(`${ws} holds another workspace, ${nested}`);
    expect(await refusals(nested, stand.tower)).toContain(`${nested} lies inside another workspace, ${ws}`);
  });

  it('a tree holding a mount point, found by its device, and not walked into', async () => {
    const ws = cleanWorkspace();
    const mount = path.join(ws, 'mnt');
    write(path.join(mount, 'on-another-volume.bin'));
    const treeFs = {
      lstat: async (p: string) => {
        const stats = await fsp.lstat(p);
        return p.startsWith(mount)
          ? { isDirectory: () => stats.isDirectory(), isSymbolicLink: () => stats.isSymbolicLink(), dev: stats.dev + 1, size: stats.size }
          : stats;
      },
      readdir: async (p: string) => {
        if (p === mount) throw new Error('the walk entered the mount point');
        return fsp.readdir(p, { withFileTypes: true });
      },
      readlink: (p: string) => fsp.readlink(p),
      realpath: (p: string) => fsp.realpath(p),
    };
    const report = await inspectRemoval(ws, deps(standInTower([ws]).tower, { treeFs }));
    expect(report.refusals).toEqual([`${mount} is a mount point (another file system); deletion never crosses one`]);
  });

  /** The real calls, with `lstat` (and `readlink`) answering differently for one path. */
  function treeFsWith(at: string, change: { linkToLstat?: boolean; readlinkFails?: boolean; linkToListing?: boolean }) {
    return {
      lstat: async (p: string) => {
        const stats = await fsp.lstat(p);
        if (p !== at || change.linkToLstat === undefined) return stats;
        return { isDirectory: () => !change.linkToLstat, isSymbolicLink: () => change.linkToLstat!, dev: stats.dev, size: stats.size };
      },
      readdir: async (p: string) => (await fsp.readdir(p, { withFileTypes: true })).map((entry) => ({
        name: entry.name,
        isSymbolicLink: () => (path.join(p, entry.name) === at && change.linkToListing !== undefined ? change.linkToListing : entry.isSymbolicLink()),
      })),
      readlink: async (p: string) => {
        if (p === at && change.readlinkFails) throw Object.assign(new Error('unknown reparse tag'), { code: 'EINVAL' });
        return fsp.readlink(p);
      },
      realpath: (p: string) => fsp.realpath(p),
    };
  }

  it('an entry whose kind cannot be determined: never guessed, refused, and --force does not override it', async () => {
    const ws = cleanWorkspace();
    const odd = path.join(ws, 'placeholder');
    write(path.join(odd, 'inside.txt'));
    const stand = standInTower([ws]);

    // A reparse point that is not a symlink or junction: the listing says link, lstat a directory.
    const reparse = await inspectRemoval(ws, deps(stand.tower, { treeFs: treeFsWith(odd, { linkToListing: true }) }));
    expect(reparse.refusals).toEqual([
      `${odd} is a reparse point that is not a symlink or junction (its listing says link, lstat does not): its kind cannot be determined, and removal never guesses`,
    ]);
    await expect(workspaceRemove({ workspace: ws, yes: true, force: true }, deps(stand.tower, { treeFs: treeFsWith(odd, { linkToListing: true }) })))
      .rejects.toThrow(/^Refused: 1 check blocks removing/);
    expect(fs.existsSync(path.join(odd, 'inside.txt'))).toBe(true);

    // The other way round.
    const linkOnlyToLstat = await inspectRemoval(ws, deps(stand.tower, { treeFs: treeFsWith(odd, { linkToLstat: true }) }));
    expect(linkOnlyToLstat.refusals).toEqual([`${odd} is a link to lstat but not to its directory listing: its kind cannot be determined, and removal never guesses`]);
  });

  it('a workspace that is a linked worktree: its main checkout is checked, and the note says it is left', async () => {
    const main = cleanWorkspace();
    const linked = path.join(root, 'ws', 'linked');
    git(main, 'worktree', 'add', '-q', '-b', 'side', linked);
    git(linked, 'push', '-q', '-u', 'origin', 'side');
    const report = await inspectRemoval(linked, deps(standInTower([linked]).tower));
    expect(report.refusals).toEqual([]);
    expect(report.unsaved).toEqual([]);
    expect(report.notes).toContain(
      `The workspace is a linked worktree; its repository's main checkout, ${fs.realpathSync(main)}, is not deleted (git keeps a stale `
      + 'worktree record, which `git worktree prune` clears), but it is checked too, so its unsaved work also counts.',
    );
  });

  it("a clean worktree outside the workspace, whose git data the workspace holds: refused, whatever the flags (architect's ruling)", async () => {
    const ws = cleanWorkspace();
    const outside = path.join(root, 'elsewhere', 'side');
    git(ws, 'worktree', 'add', '-q', '-b', 'side', outside);
    const name = fs.realpathSync(outside);
    const stand = standInTower([ws]);

    const report = await inspectRemoval(ws, deps(stand.tower));
    expect(report.refusals).toEqual([
      `${name} is a worktree of the workspace's repository outside the workspace, and the workspace holds the git data it depends on, `
      + `so deleting the workspace would leave it broken. Remove it first with \`git worktree remove ${name}\`.`,
    ]);
    // Clean: nothing unsaved, so only the refusal blocks it, and --force does not override it.
    expect(report.unsaved).toEqual([]);
    await expect(workspaceRemove({ workspace: ws, yes: true, force: true }, deps(stand.tower))).rejects.toThrow(/^Refused: 1 check blocks removing/);
    expect(fs.existsSync(path.join(ws, '.git'))).toBe(true);
    expect(fs.existsSync(path.join(outside, 'README.md'))).toBe(true);
    expect(stand.calls.every((call) => call.dryRun === true)).toBe(true);
  });

  it('an outside worktree that is a workspace Tower knows: refused, saying to remove that workspace first', async () => {
    const ws = cleanWorkspace();
    const outside = path.join(root, 'ws', 'side');
    git(ws, 'worktree', 'add', '-q', '-b', 'side', outside);
    const name = fs.realpathSync(outside);
    const stand = standInTower([ws, name]);

    const report = await inspectRemoval(ws, deps(stand.tower));
    expect(report.refusals).toEqual([
      `${name} is a worktree of the workspace's repository outside the workspace, and the workspace holds the git data it depends on, `
      + `so deleting the workspace would leave it broken. It is a workspace Tower knows: remove it first with \`afx workspace remove ${name}\`.`,
    ]);
    await expect(workspaceRemove({ workspace: ws, yes: true, force: true }, deps(stand.tower))).rejects.toThrow(/^Refused: 1 check blocks removing/);
    expect(fs.existsSync(path.join(ws, '.git'))).toBe(true);
  });

  it('a builder worktree inside the workspace is unaffected: listed, not refused', async () => {
    const ws = cleanWorkspace();
    const builder = path.join(ws, '.builders', 'spir-1');
    git(ws, 'worktree', 'add', '-q', '-b', 'builder/spir-1', builder);
    git(builder, 'push', '-q', '-u', 'origin', 'builder/spir-1');
    const report = await inspectRemoval(ws, deps(standInTower([ws]).tower));
    expect(report.refusals).toEqual([]);
    expect(report.builderWorktrees).toEqual([path.join('.builders', 'spir-1')]);
  });

  it('a worktree whose existence cannot be checked is refused, naming it and the code; only ENOENT and ENOTDIR mean missing', async () => {
    const ws = cleanWorkspace();
    const builder = path.join(ws, '.builders', 'spir-1');
    git(ws, 'worktree', 'add', '-q', '-b', 'builder/spir-1', builder);
    git(builder, 'push', '-q', '-u', 'origin', 'builder/spir-1');
    // Matched as Tower keys a path: git lists a worktree with forward slashes on Windows.
    const key = workspaceKey(fs.realpathSync(builder));
    const probed: string[] = [];
    const presence = (p: string) => {
      if (workspaceKey(path.resolve(p)) !== key) return presenceNoFollow(p);
      probed.push(p);
      return { cannotCheck: 'EACCES' };
    };
    const stand = standInTower([ws]);

    const report = await inspectRemoval(ws, deps(stand.tower, { presence }));
    expect(probed).toHaveLength(1);
    // Named as git lists it.
    expect(report.refusals).toEqual([`${probed[0]}, a worktree of the workspace's repository, cannot be checked (EACCES)`]);
    await expect(workspaceRemove({ workspace: ws, yes: true, force: true }, deps(stand.tower, { presence }))).rejects.toThrow(/^Refused: 1 check blocks removing/);
    expect(fs.existsSync(path.join(builder, 'README.md'))).toBe(true);

    // The probe itself: present, missing (ENOENT), missing (ENOTDIR, a path under a file).
    expect(presenceNoFollow(ws)).toBe('present');
    expect(presenceNoFollow(path.join(ws, 'no-such-entry'))).toBe('missing');
    expect(presenceNoFollow(path.join(ws, 'README.md', 'under-a-file'))).toBe('missing');
  });

  it("a submodule whose .git cannot be checked is refused, never taken for uninitialized", async () => {
    const sub = cleanWorkspace('sub');
    const ws = cleanWorkspace();
    git(ws, 'submodule', 'add', '-q', sub, 'vendor/sub');
    commitAll(ws, 'add submodule');
    git(ws, 'push', '-q');
    const gitEntry = path.join(ws, 'vendor', 'sub', '.git');
    const presence = (p: string) => (p === gitEntry ? { cannotCheck: 'EIO' } : presenceNoFollow(p));
    const report = await inspectRemoval(ws, deps(standInTower([ws]).tower, { presence }));
    expect(report.refusals).toEqual([`${gitEntry} cannot be checked (EIO), so whether the submodule ${path.join('vendor', 'sub')} holds work is not known`]);
  });

  it('a name whose path from here cannot be checked: refused, never resolved to the named workspace', async () => {
    const ws = cleanWorkspace('alpha');
    const here = path.join(root, 'elsewhere');
    fs.mkdirSync(here, { recursive: true });
    const given = path.join(here, 'alpha');
    const presence = (p: string) => (p === given ? { cannotCheck: 'EACCES' } : presenceNoFollow(p));
    const report = await inspectRemoval('alpha', deps(standInTower([ws]).tower, { cwd: here, presence }));
    expect(report.resolvedBy).toBeNull();
    expect(report.refusals).toEqual([
      `"alpha" is the name of the workspace ${ws}, but whether it is also the path ${given} from this directory cannot be checked (EACCES). `
      + 'Pass the full path of the one you mean.',
    ]);
  });

  it('a link whose target cannot be read is refused', async () => {
    const ws = cleanWorkspace();
    const link = path.join(ws, 'unreadable-link');
    fs.symlinkSync(path.join(ws, 'README.md'), link, 'file');
    const report = await inspectRemoval(ws, deps(standInTower([ws]).tower, { treeFs: treeFsWith(link, { readlinkFails: true }) }));
    expect(report.refusals).toEqual([`${link} is a link whose target cannot be read (EINVAL): its kind cannot be determined, and removal never guesses`]);
  });
});

describe('Spec 2041 — links (architect\'s ruling, 2 Dec 2026: removed as links on every platform)', () => {
  /** A directory link: a junction on Windows (what runnable worktrees and pnpm make), else a symlink. */
  function linkDirectory(target: string, link: string): void {
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  }

  it('a link leading out of the tree is listed with its target, removed as a link, and its target is untouched', async () => {
    const ws = cleanWorkspace();
    const outside = path.join(root, 'outside');
    write(path.join(outside, 'keep.txt'));
    const link = path.join(ws, 'node_modules');
    linkDirectory(outside, link);

    const stand = standInTower([ws]);
    const dryRun = await workspaceRemove({ workspace: ws, force: true }, deps(stand.tower));
    expect(dryRun.report.refusals).toEqual([]);
    expect(dryRun.report.tree!.links).toHaveLength(1);
    expect(dryRun.report.tree!.links[0]).toMatchObject({ path: link, outside: true });
    // Real paths: a junction's target can read with a trailing separator or another case on Windows.
    expect(fs.realpathSync.native(dryRun.report.tree!.links[0].target)).toBe(fs.realpathSync.native(outside));
    const text = formatReport(dryRun.report, { force: true }).join('\n');
    expect(text).toContain('1 link leads out of the tree; each is removed as a link, and what it points at is not touched:');
    expect(text).toContain(`    node_modules -> ${dryRun.report.tree!.links[0].target}`);
    expect(fs.existsSync(link)).toBe(true);

    // --force: git sees a link as a file, so the `node_modules/` ignore rule does not cover it.
    const result = await workspaceRemove({ workspace: ws, yes: true, force: true }, deps(stand.tower));
    expect(result.outcome).toBe('removed');
    expect(fs.existsSync(ws)).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('text\n');
  });

  it('links inside the tree are listed up to twenty, then counted', async () => {
    const ws = cleanWorkspace();
    write(path.join(ws, 'pkgs', 'store', 'index.js'));
    fs.mkdirSync(path.join(ws, 'linked'));
    for (let i = 0; i < 25; i++) linkDirectory(path.join(ws, 'pkgs', 'store'), path.join(ws, 'linked', `dep-${String(i).padStart(2, '0')}`));

    const report = await inspectRemoval(ws, deps(standInTower([ws]).tower));
    expect(report.refusals).toEqual([]);
    expect(report.tree!.links.every((link) => !link.outside)).toBe(true);
    const text = formatReport(report, {}).join('\n');
    expect(text).toContain('25 links point inside the tree, removed as links:');
    expect(text).toContain('and 5 more inside the tree');
    expect(text).not.toContain('out of the tree');
  });
});


describe('Spec 2041 — unsaved work: refused unless --force', () => {
  async function unsaved(ws: string): Promise<string[]> {
    return (await inspectRemoval(ws, deps(standInTower([ws]).tower))).unsaved;
  }

  it('uncommitted changes and untracked files', async () => {
    const ws = cleanWorkspace();
    write(path.join(ws, 'README.md'), 'changed\n');
    write(path.join(ws, 'new.md'));
    expect(await unsaved(ws)).toEqual(['the workspace: 2 uncommitted changes or untracked files: README.md, new.md']);
  });

  it('a stash', async () => {
    const ws = cleanWorkspace();
    write(path.join(ws, 'README.md'), 'changed\n');
    git(ws, 'stash', '-q');
    expect(await unsaved(ws)).toEqual(['the workspace: 1 stash entry']);
  });

  it('a repository with no remote: every commit is unsaved', async () => {
    const ws = path.join(root, 'ws', 'local-only');
    fs.mkdirSync(ws, { recursive: true });
    git(ws, 'init', '-q', '-b', 'main');
    write(path.join(ws, 'a.md'));
    commitAll(ws, 'one');
    const report = await inspectRemoval(ws, deps(standInTower([ws]).tower));
    expect(report.unsaved).toEqual(['the workspace: branch main has 1 commit on no remote-tracking ref']);
    expect(report.notes).toContain('The workspace has no remote, so every commit in it counts as unsaved.');
  });

  it('a branch ahead of its remote-tracking ref, and a detached HEAD', async () => {
    const ws = cleanWorkspace();
    write(path.join(ws, 'b.md'));
    commitAll(ws, 'ahead');
    expect(await unsaved(ws)).toEqual(['the workspace: branch main has 1 commit on no remote-tracking ref']);

    git(ws, 'push', '-q', 'origin', 'main');
    git(ws, 'checkout', '-q', '--detach');
    write(path.join(ws, 'c.md'));
    commitAll(ws, 'detached');
    expect(await unsaved(ws)).toEqual(['the workspace: detached HEAD with 1 commit on no remote-tracking ref']);
  });

  it('in a builder worktree', async () => {
    const ws = cleanWorkspace();
    const worktree = path.join(ws, '.builders', 'spir-7');
    git(ws, 'worktree', 'add', '-q', worktree, '-b', 'builder/spir-7');
    write(path.join(worktree, 'draft.md'));
    const report = await inspectRemoval(ws, deps(standInTower([ws]).tower));
    expect(report.unsaved).toEqual([`${path.join('.builders', 'spir-7')}: 1 uncommitted change or untracked file: draft.md`]);
    expect(report.builderWorktrees).toEqual([path.join('.builders', 'spir-7')]);
  });

  it('in a submodule', async () => {
    const subRemote = path.join(root, 'remotes', 'lib.git');
    fs.mkdirSync(subRemote, { recursive: true });
    git(subRemote, 'init', '-q', '--bare', '-b', 'main');
    const subSource = path.join(root, 'lib-src');
    fs.mkdirSync(subSource);
    git(subSource, 'init', '-q', '-b', 'main');
    write(path.join(subSource, 'lib.md'));
    commitAll(subSource, 'lib');
    git(subSource, 'push', '-q', subRemote, 'main');

    const ws = cleanWorkspace();
    git(ws, 'submodule', 'add', '-q', subRemote, 'vendor/lib');
    commitAll(ws, 'add submodule');
    git(ws, 'push', '-q', 'origin', 'main');
    expect(await unsaved(ws)).toEqual([]);

    const sub = path.join(ws, 'vendor', 'lib');
    write(path.join(sub, 'patch.md'));
    commitAll(sub, 'local patch');
    expect(await unsaved(ws)).toContain(`${path.join('vendor', 'lib')}: branch main has 1 commit on no remote-tracking ref`);
  });

  // git lists a submodule's checkout by its git directory, `.git/modules/<path>` (#2076): the
  // inspection must still name the submodule where it is checked out, and find its own
  // submodules there. Looked for under the git directory, a nested one has no `.git` and was
  // skipped as uninitialized, so its stash was deleted without --force.
  it('in a nested submodule, and each named where it is checked out', async () => {
    const inner = path.join(root, 'inner-src');
    fs.mkdirSync(inner);
    git(inner, 'init', '-q', '-b', 'main');
    write(path.join(inner, 'inner.md'));
    commitAll(inner, 'inner');
    const lib = path.join(root, 'lib-src');
    fs.mkdirSync(lib);
    git(lib, 'init', '-q', '-b', 'main');
    git(lib, 'submodule', 'add', '-q', inner, 'nested/inner');
    git(lib, 'commit', '-q', '-m', 'lib');

    const ws = cleanWorkspace();
    git(ws, 'submodule', 'add', '-q', lib, 'vendor/lib');
    git(ws, 'submodule', 'update', '-q', '--init', '--recursive');
    git(ws, 'commit', '-q', '-m', 'add submodule');
    git(ws, 'push', '-q', 'origin', 'main');

    const nested = path.join(ws, 'vendor', 'lib', 'nested', 'inner');
    write(path.join(nested, 'inner.md'), 'changed\n');
    git(nested, 'stash', '-q');
    write(path.join(ws, 'vendor', 'lib', 'draft.md'));
    expect(await unsaved(ws)).toEqual([
      `the workspace: 1 uncommitted change or untracked file: vendor/lib`,
      `${path.join('vendor', 'lib')}: 1 uncommitted change or untracked file: draft.md`,
      `${path.join('vendor', 'lib', 'nested', 'inner')}: 1 stash entry`,
    ]);
  });

  it('a directory that is not a git repository; --force removes it', async () => {
    const plain = path.join(root, 'ws', 'plain');
    write(path.join(plain, 'data.txt'));
    const stand = standInTower([plain]);
    const report = await inspectRemoval(plain, deps(stand.tower));
    expect(report.unsaved).toHaveLength(1);
    expect(report.unsaved[0]).toMatch(/^the workspace: not a git repository, or git failed .*work that cannot be checked counts as unsaved$/);

    await expect(workspaceRemove({ workspace: plain, yes: true }, deps(stand.tower))).rejects.toThrow(/has unsaved work \(1 item\); --force removes it anyway/);
    expect(fs.existsSync(path.join(plain, 'data.txt'))).toBe(true);

    const forced = await workspaceRemove({ workspace: plain, yes: true, force: true }, deps(stand.tower));
    expect(forced.outcome).toBe('removed');
    expect(fs.existsSync(plain)).toBe(false);
  });

  // Every git command the inspection runs, failing alone on an otherwise clean workspace with a
  // branch and a detached worktree inside it, where a builder's sits (so `rev-list` runs for both;
  // one outside it is refused outright): each failure is unsaved work.
  it.each([
    ['rev-parse --show-toplevel', ['rev-parse'], /not a git repository, or git failed \(injected\)/],
    ['remote', ['remote'], /its remotes cannot be listed \(injected\)/],
    ['for-each-ref', ['for-each-ref'], /its branches cannot be listed \(injected\)/],
    ['rev-list', ['rev-list'], /cannot be checked \(injected\)/],
    ['stash list', ['stash'], /its stashes cannot be listed \(injected\)/],
    ['worktree list', ['worktree'], /its worktrees cannot be listed \(injected\)/],
    ['status', ['status'], /its changes cannot be checked \(injected\)/],
    ['ls-files --ignored', ['ls-files', '--others', '--ignored'], /its ignored files cannot be listed \(injected\)/],
    ['ls-files --stage', ['ls-files', '--stage'], /its submodules cannot be listed \(injected\)/],
  ])('git %s failing counts as unsaved, and removal is refused without --force', async (_name, prefix, expected) => {
    const ws = cleanWorkspace();
    git(ws, 'worktree', 'add', '-q', '--detach', path.join(ws, '.builders', 'detached'));
    const stand = standInTower([ws]);
    const clean = await inspectRemoval(ws, deps(stand.tower));
    expect(clean.unsaved).toEqual([]);
    expect(clean.refusals).toEqual([]);
    const failing = async (cwd: string, args: string[]) =>
      prefix.every((word, i) => args[i] === word) ? { ok: false as const, error: 'injected' } : runGit(cwd, args);

    const report = await inspectRemoval(ws, deps(stand.tower, { git: failing }));
    expect(report.unsaved.some((line) => expected.test(line))).toBe(true);
    await expect(workspaceRemove({ workspace: ws, yes: true }, deps(stand.tower, { git: failing }))).rejects.toThrow(/has unsaved work .*; --force removes it anyway/);
    expect(fs.existsSync(path.join(ws, 'README.md'))).toBe(true);
  });
});

describe('Spec 2041 — deletion', () => {
  it('failing part-way exits non-zero, lists what remains and keeps Tower\'s records', async () => {
    const ws = cleanWorkspace();
    write(path.join(ws, 'locked', 'held.txt'));
    git(ws, 'add', '-A');
    git(ws, 'commit', '-q', '-m', 'locked');
    git(ws, 'push', '-q', 'origin', 'main');
    const stand = standInTower([ws]);
    const faulty = {
      lstat: (p: string) => fsp.lstat(p),
      readdir: (p: string) => fsp.readdir(p),
      rmdir: (p: string) => fsp.rmdir(p),
      chmod: (p: string, mode: number) => fsp.chmod(p, mode),
      unlink: async (p: string) => {
        if (p.endsWith('held.txt')) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        return fsp.unlink(p);
      },
    };
    const removeTree = (p: string) => removeWorktreeDirectory(p, { stayOnDevice: true, fs: faulty, retryDelaysMs: [] });

    await expect(workspaceRemove({ workspace: ws, yes: true }, deps(stand.tower, { removeTree }))).rejects.toThrow(
      new RegExp(`Deleting ${escape(ws)} failed part-way: Could not remove .*held\\.txt \\(EACCES\\).*What remains: ${escape(ws)}: .*locked.*Tower's records are kept`),
    );
    expect(fs.existsSync(path.join(ws, 'locked', 'held.txt'))).toBe(true);
    expect(stand.calls).toEqual([{ workspacePath: ws, dryRun: true }]);
  });

  it('never enters a directory on another device', async () => {
    const tree = path.join(root, 'tree');
    write(path.join(tree, 'a.txt'));
    write(path.join(tree, 'mnt', 'b.txt'));
    const onAnotherDevice = {
      lstat: async (p: string) => {
        const stats = await fsp.lstat(p);
        return { isDirectory: () => stats.isDirectory(), isSymbolicLink: () => stats.isSymbolicLink(), dev: p.endsWith('mnt') ? stats.dev + 1 : stats.dev };
      },
      readdir: (p: string) => fsp.readdir(p),
      rmdir: (p: string) => fsp.rmdir(p),
      chmod: (p: string, mode: number) => fsp.chmod(p, mode),
      unlink: (p: string) => fsp.unlink(p),
    };
    await expect(removeWorktreeDirectory(tree, { stayOnDevice: true, fs: onAnotherDevice, retryDelaysMs: [] })).rejects.toMatchObject({
      code: 'EXDEV',
      message: expect.stringContaining('it is on another file system, and removal never crosses into one'),
    });
    expect(fs.existsSync(path.join(tree, 'mnt', 'b.txt'))).toBe(true);
  });

  it('checkKinds: never enters an entry its listing calls a link and lstat does not', async () => {
    const tree = path.join(root, 'tree');
    write(path.join(tree, 'a.txt'));
    write(path.join(tree, 'reparse', 'b.txt'));
    const listingSaysLink = {
      lstat: (p: string) => fsp.lstat(p),
      readdir: (p: string) => fsp.readdir(p),
      readdirTypes: async (p: string) => (await fsp.readdir(p, { withFileTypes: true }))
        .map((entry) => ({ name: entry.name, isSymbolicLink: () => entry.name === 'reparse' || entry.isSymbolicLink() })),
      rmdir: (p: string) => fsp.rmdir(p),
      chmod: (p: string, mode: number) => fsp.chmod(p, mode),
      unlink: (p: string) => fsp.unlink(p),
    };
    await expect(removeWorktreeDirectory(tree, { checkKinds: true, fs: listingSaysLink, retryDelaysMs: [] })).rejects.toMatchObject({
      code: 'EKIND',
      message: expect.stringContaining('its kind is not certain'),
    });
    expect(fs.existsSync(path.join(tree, 'reparse', 'b.txt'))).toBe(true);

    const { readdirTypes: _omitted, ...withoutTypes } = listingSaysLink;
    await expect(removeWorktreeDirectory(tree, { checkKinds: true, fs: withoutTypes })).rejects.toThrow(/checkKinds needs a RemovalFs with readdirTypes/);
  });
});

describe('Spec 2041 — the command line', () => {
  it('refuses a filesystem root before asking Tower, and exits 1', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await expect(runAgentFarm(['workspace', 'remove', path.parse(root).root, '--port', String(await closedPort())])).rejects.toThrow('exit 1');
    } finally {
      exit.mockRestore();
      log.mockRestore();
    }
    expect(vi.mocked(logger.error).mock.calls[0][0]).toMatch(/^Refused: \d+ checks? blocks? removing .*, listed above\. Nothing was deleted\.$/);
  });

  it('fails loudly when Tower does not answer, since nothing can be said about what runs', async () => {
    const ws = cleanWorkspace();
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    try {
      await expect(runAgentFarm(['workspace', 'remove', ws, '--yes', '--port', String(await closedPort())])).rejects.toThrow('exit 1');
    } finally {
      exit.mockRestore();
    }
    expect(vi.mocked(logger.error).mock.calls[0][0]).toMatch(/^Tower is not answering/);
    expect(fs.existsSync(path.join(ws, 'README.md'))).toBe(true);
  });
});

describe('Spec 2041 — reading git', () => {
  it('parses worktree lists, status records and gitlinks', () => {
    expect(parseWorktreeList('worktree /a\nHEAD 1\nbranch refs/heads/main\n\nworktree /a/.builders/x\nHEAD 2\ndetached\n\nworktree /gone\nHEAD 3\nprunable gitdir file points to non-existent location\n')).toEqual([
      { path: '/a', head: '1', detached: false, bare: false, prunable: false },
      { path: '/a/.builders/x', head: '2', detached: true, bare: false, prunable: false },
      { path: '/gone', head: '3', detached: false, bare: false, prunable: true },
    ]);
    expect(parseStatusZ(' M a b.md\x00R  new.md\x00old.md\x00?? c.md\x00')).toEqual(['a b.md', 'new.md', 'c.md']);
    expect(parseGitlinks('100644 abc 0\tREADME.md\x00160000 def 0\tvendor/lib\x00')).toEqual(['vendor/lib']);
  });
});

/** A loopback port nothing listens on: one the OS just gave out and took back. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("Spec 2041 — unsent mail in the report and the result (architect's ruling, 2 Dec 2026)", () => {
  function towerWithUnsent(ws: string, unsent: { peerMessages: number; delayedSends: number } | undefined, inFlight: string[] = []) {
    const stand = standInTower([ws]);
    const tower = async (request: RemoveRecordsRequest): Promise<RemoveRecordsResponse> => {
      const answer = await stand.tower(request);
      if (answer.ok && answer.dryRun) return { ...answer, check: { ...answer.check, ...(unsent ? { unsent } : {}) } };
      if (answer.ok && !answer.dryRun && unsent) {
        return { ...answer, purged: { ...answer.purged, cancelled: { ...unsent, peerMessagesInFlight: inFlight } } };
      }
      return answer;
    };
    return tower;
  }

  it('the dry run says how much is cancelled before --yes', async () => {
    const ws = cleanWorkspace();
    const result = await workspaceRemove({ workspace: ws }, deps(towerWithUnsent(ws, { peerMessages: 2, delayedSends: 1 })));
    expect(result.report.unsent).toEqual({ peerMessages: 2, delayedSends: 1 });
    expect(formatReport(result.report, {})).toContain(
      'Messages its agents sent that have not left yet are cancelled (dismissed, kept as history, never sent): '
      + '2 messages waiting for another Tower and 1 delayed send not yet due.',
    );
  });

  it('says nothing of it when there is none, or when Tower (an older one) does not say', async () => {
    const ws = cleanWorkspace();
    for (const unsent of [{ peerMessages: 0, delayedSends: 0 }, undefined]) {
      const result = await workspaceRemove({ workspace: ws }, deps(towerWithUnsent(ws, unsent)));
      expect(formatReport(result.report, {}).join('\n')).not.toContain('Messages its agents sent');
    }
  });

  it('the result says what was cancelled, and names a message left to its answer', async () => {
    const ws = cleanWorkspace();
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();
    const result = await workspaceRemove(
      { workspace: ws, yes: true },
      deps(towerWithUnsent(ws, { peerMessages: 1, delayedSends: 0 }, ['msg-2'])),
    );
    expect(result.outcome).toBe('removed');
    const info = vi.mocked(logger.info).mock.calls.map((call) => call[0]);
    expect(info).toContain('Unsent messages cancelled: 1 message for another Tower, 0 delayed sends.');
    const warned = vi.mocked(logger.warn).mock.calls.map((call) => call[0]);
    expect(warned).toEqual([
      'Message msg-2 was being sent to another Tower at that moment, so its answer decides it. If it stays held, `afx inbox dismiss msg-2` ends it.',
    ]);
  });
});

describe('Spec 2303 — the Attention history in the report and the result', () => {
  const KEPT = { name: 'my shop', items: 41, requests: 1 };
  const LINE = "Kept: its Attention history, 41 items and 1 request. It is not deleted. Read it with: afx attention history --workspace 'my shop'";

  function towerKeeping(ws: string, kept: typeof KEPT | undefined) {
    const stand = standInTower([ws]);
    return async (request: RemoveRecordsRequest): Promise<RemoveRecordsResponse> => {
      const answer = await stand.tower(request);
      if (!answer.ok || kept === undefined) return answer;
      return answer.dryRun
        ? { ...answer, check: { ...answer.check, attentionKept: kept } }
        : { ...answer, purged: { ...answer.purged, attentionKept: kept } };
    };
  }

  it('says what is kept before --yes, and again once it is done', async () => {
    const ws = cleanWorkspace();
    const preview = await workspaceRemove({ workspace: ws }, deps(towerKeeping(ws, KEPT)));
    expect(formatReport(preview.report, {})).toContain(LINE);
    vi.mocked(logger.info).mockClear();
    const result = await workspaceRemove({ workspace: ws, yes: true }, deps(towerKeeping(ws, KEPT)));
    expect(result.outcome).toBe('removed');
    expect(vi.mocked(logger.info).mock.calls.map((call) => call[0])).toContain(LINE);
  });

  it('with neither an item nor a request to count, says the questions are kept', async () => {
    const ws = cleanWorkspace();
    const { report } = await workspaceRemove({ workspace: ws }, deps(towerKeeping(ws, { ...KEPT, items: 0, requests: 0 })));
    expect(formatReport(report, {})).toContain('Kept: the questions and answers on its Attention items. They are not deleted.');
  });

  it('says nothing of it when there is none, or when Tower (an older one) does not say', async () => {
    const ws = cleanWorkspace();
    const { report } = await workspaceRemove({ workspace: ws }, deps(towerKeeping(ws, undefined)));
    expect(report.attentionKept).toBeNull();
    expect(formatReport(report, {}).join('\n')).not.toContain('Kept:');
  });
});
