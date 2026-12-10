/**
 * Bugfix #1813: after a normal stop of a builder's session, cleanup's re-check before removal
 * (`readWorktreeUsers`, the check that names "process N … running from it" and "shellper N still
 * running from it after its session was stopped") finds nothing left in the worktree.
 *
 * Real shellper (built `dist`), real processes. The session's PTY child leaves a descendant with
 * its cwd in the worktree that ignores the hangup, as anything a builder started may. A stop
 * that signalled the shellper's process group alone (or the shellper alone) left that
 * descendant running, reparented to launchd, and the re-check kept the worktree for it.
 *
 * POSIX, and not in CI, whose unit job does not build `dist` (as session-manager.test.ts).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '../../terminal/session-manager.js';
import { isRunning, killProcessAndGroup, stopShellperTrees as stopTestShellpers } from '../../terminal/__tests__/shellper-tree-teardown.js';
import { stopShellperTrees, SESSION_EXIT_LIMIT_MS } from '../commands/cleanup.js';
import { readWorktreeUsers, type VerdictDeps } from '../lib/cleanup-verdict.js';
import type { WorktreeTarget } from '../lib/cleanup-target.js';
import { waitForTreeExit } from '../../lib/process-tree.js';
import { START_TIME_PRECISION_MS } from '../../lib/platform/posix/processes.js';

const SHELLPER_SCRIPT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../dist/terminal/shellper-main.js');
const skip = !!process.env.CI || process.platform === 'win32';

describe.skipIf(skip)("cleanup's re-check finds nothing after a normal stop (#1813)", () => {
  let worktree: string;
  let socketDir: string;
  const shellpers = new Set<number>();
  const strays = new Set<number>();

  beforeEach(() => {
    worktree = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-1813-wt-')));
    socketDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-1813-sock-')));
  });

  afterEach(async () => {
    try {
      await stopTestShellpers(shellpers, socketDir);
    } finally {
      for (const pid of strays) if (isRunning(pid)) killProcessAndGroup(pid);
      strays.clear();
      fs.rmSync(worktree, { recursive: true, force: true });
      fs.rmSync(socketDir, { recursive: true, force: true });
    }
  });

  const target = (): WorktreeTarget => ({
    kind: 'worktree', row: null, key: path.basename(worktree), worktree, present: true, listed: true,
    prunable: false, branch: 'builder/bugfix-1813-test', head: '0'.repeat(40), locked: null, mainRoot: os.tmpdir(),
  });

  // The real process reads; Tower's list is empty and nothing is recorded, so no live Tower or
  // database is read. The shellper is this test process's child, so the self-exclusion is
  // pointed at a pid no process has.
  const deps: Partial<VerdictDeps> = {
    towerTerminals: async () => ({ ok: true, terminals: [] }),
    recordedShellperPid: () => null,
    cwd: () => os.tmpdir(),
    selfPid: -1,
  };

  /** A builder-like session in the worktree whose PTY child leaves a descendant there that ignores the hangup. */
  async function startSession(manager: SessionManager, sessionId: string): Promise<{ shellper: number; descendant: number }> {
    const pidFile = path.join(socketDir, `${sessionId}.pid`);
    await manager.createSession({
      sessionId,
      command: '/bin/sh',
      args: ['-c', `trap '' HUP; sleep 600 & echo $! > ${pidFile}; wait`],
      cwd: worktree,
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
      cols: 80,
      rows: 24,
    });
    const shellper = manager.getSessionInfo(sessionId)!.pid;
    shellpers.add(shellper);
    const deadline = Date.now() + 5_000;
    while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, 'utf8').trim() === '') {
      if (Date.now() > deadline) throw new Error('the PTY child never started its descendant');
      await new Promise((r) => setTimeout(r, 25));
    }
    const descendant = Number(fs.readFileSync(pidFile, 'utf8').trim());
    strays.add(descendant);

    // The re-check sees the running session: its shellper is one cleanup stops itself.
    const before = await readWorktreeUsers(target(), deps);
    expect(before.part.ok).toBe(true);
    expect(before.stop.map((e) => e.pid)).toContain(shellper);
    // A real session is older than a start time's precision; a younger descendant is signalled
    // only through its group.
    await new Promise((r) => setTimeout(r, START_TIME_PRECISION_MS + 100));
    return { shellper, descendant };
  }

  async function expectNothingLeft(descendant: number): Promise<void> {
    const after = await readWorktreeUsers(target(), deps);
    expect(after.part).toEqual({ ok: true, blockers: [] });
    expect(after.stop).toEqual([]);
    expect(isRunning(descendant)).toBe(false);
  }

  it("after cleanup's own stop of the shellper (Tower not holding it)", async () => {
    const manager = new SessionManager({ socketDir, shellperScript: SHELLPER_SCRIPT, nodeExecutable: process.execPath });
    const { descendant } = await startSession(manager, 'cleanup-stop-1813');
    const { stop } = await readWorktreeUsers(target(), deps);

    // As cleanup's stopShellpers: stop the shellpers the verdict named, wait for each tree.
    const trees = await stopShellperTrees(worktree, { only: stop });
    expect(trees.map((t) => t.pid)).toEqual(stop.map((e) => e.pid));
    for (const tree of trees) expect(await waitForTreeExit(tree.pid, tree.snapshot, SESSION_EXIT_LIMIT_MS)).toBe(true);

    await expectNothingLeft(descendant);
  }, 30_000);

  it("after Tower's stop of the session (killSession)", async () => {
    const manager = new SessionManager({ socketDir, shellperScript: SHELLPER_SCRIPT, nodeExecutable: process.execPath });
    const { descendant } = await startSession(manager, 'tower-stop-1813');

    expect(await manager.killSession('tower-stop-1813')).toBe(true);

    await expectNothingLeft(descendant);
  }, 30_000);
});
