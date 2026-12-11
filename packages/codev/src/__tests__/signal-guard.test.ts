/**
 * The unit suite's guard on signals (Issue #2221): whose process a target is, and the guard
 * failing real tests in a real vitest run.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDescendants, foreignSignalMessage, ownerOf, type ProcessRow } from './helpers/signal-guard.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The test process is 500, under the runner 400; 600 leads a group of its own with 610 in it. */
const TABLE: ProcessRow[] = [
  { pid: 1, ppid: 0, pgid: 1 },
  { pid: 400, ppid: 1, pgid: 400 },
  { pid: 610, ppid: 600, pgid: 600 },
  { pid: 500, ppid: 400, pgid: 400 },
  { pid: 600, ppid: 500, pgid: 600 },
  { pid: 510, ppid: 500, pgid: 400 },
  { pid: 900, ppid: 1, pgid: 900 },
];

describe('whose process a signal names', () => {
  const own = new Set<number>();
  beforeEach(() => {
    own.clear();
    addDescendants(own, TABLE, 500);
  });

  it('the test process\'s descendants are its own; it, its runner and everything else are not', () => {
    expect([...own].sort()).toEqual([510, 600, 610]);
    expect(ownerOf(510, own, TABLE)).toBe('own');
    expect(ownerOf(610, own, TABLE)).toBe('own');
    for (const pid of [1, 400, 500, 900]) expect(ownerOf(pid, own, TABLE)).toBe('foreign');
  });

  it('a group is the test\'s when it leads it or every member is its own', () => {
    expect(ownerOf(-600, own, TABLE)).toBe('own');
    expect(ownerOf(-400, own, TABLE)).toBe('foreign'); // the runner's group, though 510 is in it
    expect(ownerOf(-900, own, TABLE)).toBe('foreign');
  });

  it('a descendant seen before its parent exited stays the test\'s', () => {
    const later = TABLE.filter((row) => row.pid !== 600).map((row) => (row.pid === 610 ? { ...row, ppid: 1 } : row));
    addDescendants(own, later, 500);
    expect(ownerOf(610, own, later)).toBe('own');
    expect(ownerOf(-600, own, later)).toBe('own');
  });

  it('every process, and the caller\'s own group, are never the test\'s', () => {
    for (const target of [0, -1, NaN]) expect(ownerOf(target, own, TABLE)).toBe('foreign');
  });

  it('an id no process has is nobody\'s', () => {
    expect(ownerOf(12345, own, TABLE)).toBe('none');
    expect(ownerOf(-12345, own, TABLE)).toBe('none');
  });

  it('the message names the target, the signal and the way out', () => {
    expect(foreignSignalMessage(900, undefined, '    at x')).toContain('tried to signal process 900 (SIGTERM), which is not a process the test started');
    expect(foreignSignalMessage(-900, 'SIGKILL', '')).toContain('process group 900 (SIGKILL)');
    expect(foreignSignalMessage(900, 'SIGKILL', '')).toContain('Stub process.kill');
  });
});

describe('the guard in a real run', { timeout: 120_000 }, () => {
  let sleeper: ChildProcess;
  beforeEach(() => {
    sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120_000)'], { stdio: 'ignore' });
  });
  afterEach(() => {
    sleeper.kill('SIGKILL');
  });

  it('fails each test that signals a process it did not start, and sends nothing', () => {
    const env: NodeJS.ProcessEnv = { CODEV_PROBE_FOREIGN_PID: String(sleeper.pid), NO_COLOR: '1', FORCE_COLOR: '0' };
    for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('VITEST') && !(key in env)) env[key] = value;
    const run = spawnSync(
      process.execPath,
      [join(PACKAGE_ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=json', '--config', join(PACKAGE_ROOT, 'src', '__tests__', 'fixtures', 'signal-guard', 'vitest.probe.config.ts')],
      { cwd: PACKAGE_ROOT, env, encoding: 'utf8', timeout: 110_000 },
    );

    const report = JSON.parse(run.stdout.slice(run.stdout.indexOf('{'))) as {
      testResults: Array<{ assertionResults: Array<{ title: string; status: string; failureMessages: string[] }> }>;
    };
    const results = report.testResults[0].assertionResults;
    expect(results).toHaveLength(6);
    for (const { title, status, failureMessages } of results) {
      expect(`${title}: ${status}`).toBe(`${title}: ${title.startsWith('FAILS') ? 'failed' : 'passed'}`);
      if (status === 'failed') {
        expect(failureMessages.join('\n')).toContain(`tried to signal process ${sleeper.pid} (SIGTERM), which is not a process the test started`);
      }
    }
    expect(run.status).not.toBe(0);
    // Nothing was sent: the process is still running.
    expect(sleeper.exitCode).toBeNull();
    expect(sleeper.signalCode).toBeNull();
    expect(process.kill(sleeper.pid!, 0)).toBe(true);
  });
});
