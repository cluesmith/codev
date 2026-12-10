/**
 * The real-shellper test teardown (#2174), on plain processes so it runs
 * without a built shellper or node-pty. POSIX only, as are its callers.
 */

import { describe, it, expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { descendantsOf, isRunning, stopShellperTree } from './shellper-tree-teardown.js';

/** Like a shellper: carries `marker` in its argv and starts a child in a session of its own. */
const STARTS_SESSION_CHILD = [
  "const { spawn } = require('node:child_process');",
  "const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });",
  "process.stdout.write(String(child.pid) + '\\n');",
  'setInterval(() => {}, 1000);',
].join('\n');

async function firstLine(child: ChildProcess): Promise<string> {
  let out = '';
  for await (const chunk of child.stdout!) {
    out += chunk.toString();
    if (out.includes('\n')) break;
  }
  return out.trim();
}

describe.skipIf(process.platform === 'win32')('stopShellperTree (#2174)', () => {
  it('ends a child in a session of its own, which a signal to the group misses', async () => {
    const marker = `codev-teardown-${randomUUID()}`;
    const root = spawn(process.execPath, ['-e', STARTS_SESSION_CHILD, marker], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const childPid = Number(await firstLine(root));
    try {
      expect(descendantsOf(root.pid!)).toEqual([{ pid: childPid, pgid: childPid }]);

      await stopShellperTree(root.pid!, marker);

      expect(isRunning(root.pid!)).toBe(false);
      expect(isRunning(childPid)).toBe(false);
    } finally {
      if (isRunning(childPid)) process.kill(-childPid, 'SIGKILL');
      if (isRunning(root.pid!)) process.kill(-root.pid!, 'SIGKILL');
    }
  });

  it('refuses, without signalling it, a running process whose command line lacks the marker', async () => {
    const other = spawn('sleep', ['60'], { stdio: 'ignore' });
    try {
      await expect(stopShellperTree(other.pid!, `codev-teardown-${randomUUID()}`))
        .rejects.toThrow(/is not this test's shellper/);
      expect(isRunning(other.pid!)).toBe(true);
    } finally {
      other.kill('SIGKILL');
    }
  });

  it('does nothing for a shellper that already exited', async () => {
    const marker = `codev-teardown-${randomUUID()}`;
    const done = spawn(process.execPath, ['-e', '', marker], { stdio: 'ignore' });
    await once(done, 'exit');

    await expect(stopShellperTree(done.pid!, marker)).resolves.toBeUndefined();
  });
});
