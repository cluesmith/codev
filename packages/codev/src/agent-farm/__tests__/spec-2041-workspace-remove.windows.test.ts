/**
 * Spec 2041, `afx workspace remove` on native Windows: the architect's ruling of 2 Dec 2026 (links
 * are removed as links on Windows as on POSIX), under its condition that this runs for real in the
 * Windows workflow's unit job. It skips everywhere else.
 *
 * A junction and a directory symlink lead OUT of the workspace, at a folder holding a marker file,
 * beside a junction inside it (what runnable worktrees and pnpm make). The dry run lists all three
 * with their targets and refuses nothing; `--yes` removes the workspace, the links as links, and
 * the folder outside and its marker are untouched.
 *
 * It also pins what the walk's kind check rests on, on the real platform: for a junction and a
 * directory symlink, the directory listing and `lstat` both say "link" (a disagreement would be
 * refused as a reparse point of another kind, so a wrong assumption fails safe, and fails here).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RemoveRecordsRequest, RemoveRecordsResponse } from '../lib/workspace-removal-contract.js';
import { formatReport, workspaceRemove } from '../commands/workspace-remove.js';
import { removeWorktreeDirectory } from '../lib/worktree-links.js';

const onWindows = process.platform === 'win32';

describe.skipIf(!onWindows)('Spec 2041: workspace removal on native Windows, links leading out of the tree', () => {
  let workDir: string;

  beforeAll(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-remove-links-'));
  });

  afterAll(async () => {
    // Link-safe, should a failed run leave the links behind.
    await removeWorktreeDirectory(workDir);
  });

  it('lists a junction and a directory symlink with their targets, removes them as links, and leaves the folder they point at untouched', async () => {
    const outside = path.join(workDir, 'outside');
    fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'marker.txt'), 'keep me');
    fs.writeFileSync(path.join(outside, 'sub', 'also.txt'), 'and me');
    const outsideBefore = fs.readdirSync(outside).sort();

    const ws = path.join(workDir, 'ws');
    fs.mkdirSync(path.join(ws, 'data'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'data', 'file.txt'), 'in the tree');
    fs.symlinkSync(path.join(ws, 'data'), path.join(ws, 'inner-junction'), 'junction');
    fs.symlinkSync(outside, path.join(ws, 'junction-out'), 'junction');
    try {
      fs.symlinkSync(outside, path.join(ws, 'dirlink-out'), 'dir');
    } catch (err) {
      throw new Error(
        `This runner cannot create a directory symlink (${(err as NodeJS.ErrnoException).code}), `
          + 'so the test the architect required cannot run here: keep the refusal and say so.',
      );
    }

    // What the walk's kind check rests on: listing and lstat agree that each is a link.
    const listing = new Map(fs.readdirSync(ws, { withFileTypes: true }).map((entry) => [entry.name, entry.isSymbolicLink()]));
    for (const name of ['inner-junction', 'junction-out', 'dirlink-out']) {
      expect({ name, listedAsLink: listing.get(name), lstatLink: fs.lstatSync(path.join(ws, name)).isSymbolicLink() })
        .toEqual({ name, listedAsLink: true, lstatLink: true });
    }

    // Tower knows the workspace by the path its first check was asked about (the runner's temp
    // directory can be an 8.3 short name, so compare real paths while the directory exists).
    const calls: RemoveRecordsRequest[] = [];
    let knownAs: string | null = null;
    const real = (p: string) => fs.realpathSync.native(p).toLowerCase();
    const tower = async (request: RemoveRecordsRequest): Promise<RemoveRecordsResponse> => {
      calls.push(request);
      if (knownAs === null && real(request.workspacePath) === real(ws)) knownAs = request.workspacePath;
      const match = request.workspacePath === knownAs ? knownAs : null;
      if (request.dryRun) return { ok: true, dryRun: true, check: { workspacePath: match, remains: [], otherWorkspaces: [] } };
      if (match === null) return { ok: false, code: 'NOT_KNOWN', error: 'unknown' };
      return {
        ok: true,
        dryRun: false,
        workspacePath: match,
        purged: { registry: 1, architects: 0, builders: 0, terminalSessions: 0, fileTabs: 0, cronTasks: 0, peerGrants: 0, heldMailDismissed: 0 },
      };
    };
    const deps = {
      tower,
      homeDir: path.join(workDir, 'home'),
      agentFarmDir: path.join(workDir, 'agent-farm'),
      machineManagerHome: path.join(workDir, 'agent-farm', 'site-manager'),
      cwd: workDir,
    };

    // Not a git repository: unsaved, so --force; it overrides no refusal.
    const dryRun = await workspaceRemove({ workspace: ws, force: true }, deps);
    expect(dryRun.outcome).toBe('dry-run');
    expect(dryRun.report.refusals).toEqual([]);
    const links = new Map(dryRun.report.tree!.links.map((link) => [path.basename(link.path), link]));
    expect([...links.keys()].sort()).toEqual(['dirlink-out', 'inner-junction', 'junction-out']);
    for (const name of ['junction-out', 'dirlink-out']) {
      expect(links.get(name)!.outside).toBe(true);
      expect(real(links.get(name)!.target)).toBe(real(outside));
    }
    expect(links.get('inner-junction')!.outside).toBe(false);
    const text = formatReport(dryRun.report, { force: true }).join('\n');
    expect(text).toContain('2 links lead out of the tree; each is removed as a link, and what it points at is not touched:');
    expect(text).toContain(`    junction-out -> ${links.get('junction-out')!.target}`);
    expect(text).toContain(`    dirlink-out -> ${links.get('dirlink-out')!.target}`);
    expect(text).toContain('1 link points inside the tree, removed as links:');
    expect(fs.existsSync(path.join(ws, 'junction-out'))).toBe(true);

    const removed = await workspaceRemove({ workspace: ws, yes: true, force: true }, deps);
    expect(removed.outcome).toBe('removed');
    expect(fs.existsSync(ws)).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'marker.txt'), 'utf8')).toBe('keep me');
    expect(fs.readFileSync(path.join(outside, 'sub', 'also.txt'), 'utf8')).toBe('and me');
    expect(fs.readdirSync(outside).sort()).toEqual(outsideBefore);
    expect(calls.map((call) => call.dryRun === true)).toEqual([true, true, false]);
  });
});
