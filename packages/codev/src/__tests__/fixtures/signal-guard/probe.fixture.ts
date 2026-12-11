/**
 * Probe tests run by `signal-guard.test.ts` in a vitest of their own. `CODEV_PROBE_FOREIGN_PID` is
 * a process the outer test started, so it is not this run's to signal. Each name says whether the
 * guard must fail it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';

const foreign = Number(process.env.CODEV_PROBE_FOREIGN_PID);
const SLEEP = 'setTimeout(() => {}, 60_000)';

async function ended(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
}

it('FAILS: signals a process it did not start', () => {
  process.kill(foreign, 'SIGTERM');
});

it('FAILS: signals one with no signal named, and swallows the error', () => {
  try {
    process.kill(foreign);
  } catch { /* as production code does */ }
});

it('PASSES: probes a process it did not start', () => {
  expect(process.kill(foreign, 0)).toBe(true);
});

it('PASSES: signals its own child', async () => {
  const child = spawn(process.execPath, ['-e', SLEEP], { stdio: 'ignore' });
  process.kill(child.pid!, 'SIGTERM');
  await ended(child);
});

it('PASSES: signals a process its own child started', async () => {
  const child = spawn(process.execPath, ['-e',
    `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(SLEEP)}], { stdio: 'ignore' }); console.log(c.pid); c.on('exit', () => {});`,
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
  const [out] = await once(child.stdout!, 'data');
  process.kill(Number(String(out).trim()), 'SIGTERM');
  await ended(child);
});

it('PASSES: signals its own child, already gone', async () => {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await ended(child);
  expect(() => process.kill(child.pid!, 'SIGTERM')).toThrow('ESRCH');
});
