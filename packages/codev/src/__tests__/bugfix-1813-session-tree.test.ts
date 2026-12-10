/**
 * Bugfix #1813: on POSIX, `killSessionTree` reaches every process under the root, not only the
 * root's process group. node-pty starts a session's PTY child in a session of its own, and any
 * descendant may set a group of its own, so a signal to the root's group alone left them running,
 * reparented to launchd with their cwd in a removed worktree.
 *
 * Real processes throughout. Each root is a detached node process, so it leads its own group as a
 * shellper does. POSIX only: Windows has its own teardown (process-tree.windows.test.ts).
 */

import { describe, it, expect, afterEach } from 'vitest';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { killSessionTree, waitForTreeExit } from '../lib/process-tree.js';
import { descendantsOf, isRunning, killProcessAndGroup } from '../terminal/__tests__/shellper-tree-teardown.js';

const NODE_PTY = createRequire(import.meta.url).resolve('node-pty');

/** Every pid a test started, ended in `afterEach` if the test left it running. */
const started = new Set<number>();

afterEach(() => {
  for (const pid of started) if (isRunning(pid)) killProcessAndGroup(pid);
  started.clear();
});

/**
 * Start `script` as a detached node process (the root, leading its own group). The script prints
 * one line of pids, space-separated, once the processes under it are ready.
 */
async function startRoot(script: string, ...args: string[]): Promise<{ root: ChildProcess; pids: number[] }> {
  const root = spawn(process.execPath, ['-e', script, ...args], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
  started.add(root.pid!);
  let out = '';
  for await (const chunk of root.stdout!) {
    out += chunk.toString();
    if (out.includes('\n')) break;
  }
  const pids = out.trim().split(/\s+/).map(Number);
  for (const pid of pids) started.add(pid);
  return { root, pids };
}

/** One `ps` field of `pid`. */
function psField(pid: number, field: string): string {
  return execFileSync('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' }).trim();
}

async function until(condition: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Tear the tree down as a stop does, and confirm every pid is gone. */
async function tearDownAndConfirm(rootPid: number, pids: number[]): Promise<void> {
  const { signaled, snapshot } = await killSessionTree(rootPid);
  expect(signaled).toBe(true);
  expect(await waitForTreeExit(rootPid, snapshot, 5_000)).toBe(true);
  await until(() => !isRunning(rootPid) && pids.every((pid) => !isRunning(pid)), `the tree of ${rootPid} to exit`);
  for (const pid of pids) expect(snapshot.members.map((m) => m.pid)).toContain(pid);
}

describe.skipIf(process.platform === 'win32')('killSessionTree on POSIX reaches what the process group misses (#1813)', () => {
  it('ends a PTY child in a session of its own that the hangup cannot end', async () => {
    // The PTY child ignores SIGHUP, standing in for any child the closing PTY does not end.
    const { root, pids: [ptyChild] } = await startRoot(
      [
        'const pty = require(process.argv[1]);',
        `const child = pty.spawn('/bin/sh', ['-c', "trap '' HUP; exec sleep 600"], {});`,
        "process.stdout.write(child.pid + '\\n');",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      NODE_PTY,
    );
    await until(() => psField(ptyChild, 'args').startsWith('sleep'), 'the PTY child to ignore SIGHUP and sleep');
    expect(descendantsOf(root.pid!)).toContainEqual({ pid: ptyChild, pgid: ptyChild });

    await tearDownAndConfirm(root.pid!, [ptyChild]);
   }, 15_000);

  // Only macOS's node-pty starts the PTY child through spawn-helper, which opens its terminal
  // itself after it starts; Linux's forkpty sets the terminal up before the exec.
  it.skipIf(process.platform !== 'darwin')('ends a spawn-helper stopped before it opens its terminal', async () => {
    // The SIGSTOP races the helper's own open() and exec; a run that loses the race tests
    // nothing, so the setup is tried again (it won 20 of 20 measured runs).
    const caught = (pid: number) => psField(pid, 'args').includes('spawn-helper') && psField(pid, 'tty') === '??';
    let tree: { root: ChildProcess; pids: number[] } | null = null;
    for (let attempt = 0; attempt < 3 && tree === null; attempt++) {
      const started = await startRoot(
        [
          'const pty = require(process.argv[1]);',
          "const child = pty.spawn('/bin/sleep', ['600'], {});",
          "process.kill(child.pid, 'SIGSTOP');",
          "process.stdout.write(child.pid + '\\n');",
          'setInterval(() => {}, 1000);',
        ].join('\n'),
        NODE_PTY,
      );
      if (caught(started.pids[0])) tree = started;
      else for (const pid of [started.root.pid!, ...started.pids]) killProcessAndGroup(pid);
    }
    if (tree === null) throw new Error('the SIGSTOP never caught spawn-helper before its open() in 3 tries');
    const { root, pids: [helper] } = tree;
    // Caught before its open(): still spawn-helper, with no controlling terminal. Left alone it
    // never gets one, and once continued it waits in open() for ever.
    expect(psField(helper, 'stat')).toMatch(/^T/);

    await tearDownAndConfirm(root.pid!, [helper]);
  }, 15_000);

  it('ends descendants that set a group or a session of their own', async () => {
    const { root, pids } = await startRoot(
      [
        "const { spawn } = require('node:child_process');",
        "const ownGroup = spawn('perl', ['-e', '$| = 1; setpgrp(0, 0); print \"$$\\\\n\"; sleep 600'], { stdio: ['ignore', 'pipe', 'ignore'] });",
        "const ownSession = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });",
        "ownGroup.stdout.once('data', () => process.stdout.write(ownGroup.pid + ' ' + ownSession.pid + '\\n'));",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    const [ownGroup, ownSession] = pids;
    expect(descendantsOf(root.pid!)).toEqual(expect.arrayContaining([
      { pid: ownGroup, pgid: ownGroup },
      { pid: ownSession, pgid: ownSession },
    ]));

    await tearDownAndConfirm(root.pid!, pids);
   }, 15_000);

  it('leaves alone a process holding a pid the process table showed as a descendant', async () => {
    const root = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
    started.add(root.pid!);
    let other: ChildProcess | undefined;
    // The table read sees a descendant; by the time the start times are read, an unrelated process
    // holds its pid. Start times are whole seconds on macOS, so the unrelated process starts more
    // than a second after the read.
    const groupTable = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      other = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
      started.add(other.pid!);
      await until(() => isRunning(other!.pid!), 'the unrelated process to start');
      return [
        { pid: root.pid!, ppid: process.pid, pgid: root.pid! },
        { pid: other.pid!, ppid: root.pid!, pgid: other.pid! },
      ];
    };

    const { snapshot } = await killSessionTree(root.pid!, { groupTable });

    await until(() => !isRunning(root.pid!), 'the root to exit');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(isRunning(other!.pid!)).toBe(true);
    expect(snapshot.members).toEqual([]);
  });
});
