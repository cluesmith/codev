/**
 * The unit suite's guard on signals (Issue #2221): whose process a target is, and the guard
 * failing real tests in a real vitest run.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { foreignSignalMessage, ownerOf, ownershipCheck, refreshOwn, type OwnProcesses, type ProcessRow } from './helpers/signal-guard.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The test process is 500, under the runner 400; 600 leads a group of its own with 610 in it. */
const TABLE: ProcessRow[] = [
  { pid: 1, ppid: 0, pgid: 1, started: 0 },
  { pid: 400, ppid: 1, pgid: 400, started: 100_000 },
  { pid: 610, ppid: 600, pgid: 600, started: 400_000 },
  { pid: 500, ppid: 400, pgid: 400, started: 200_000 },
  { pid: 600, ppid: 500, pgid: 600, started: 300_000 },
  { pid: 510, ppid: 500, pgid: 400, started: 300_000 },
  { pid: 900, ppid: 1, pgid: 900, started: 250_000 },
];

describe('whose process a signal names', () => {
  const own: OwnProcesses = new Map();
  beforeEach(() => {
    own.clear();
    refreshOwn(own, TABLE, 500);
  });

  it('the test process\'s descendants are its own; it, its runner and everything else are not', () => {
    expect([...own.keys()].sort()).toEqual([510, 600, 610]);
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
    refreshOwn(own, later, 500);
    expect(ownerOf(610, own, later)).toBe('own');
    expect(ownerOf(-600, own, later)).toBe('own');
  });

  it('an id of the test\'s that another process has since taken is not the test\'s', () => {
    const reused = TABLE.map((row) => (row.pid === 510 || row.pid === 600 ? { ...row, ppid: 1, pgid: row.pid, started: 500_000 } : row));
    refreshOwn(own, reused, 500);
    for (const target of [510, -510, 600, -600]) expect(ownerOf(target, own, reused)).toBe('foreign');

    const gone = TABLE.filter((row) => row.pid !== 510);
    refreshOwn(own, gone, 500);
    expect(ownerOf(510, own, gone)).toBe('none');
  });

  it('a process older than the one its parent id now names is not that one\'s child', () => {
    // Windows: 700's parent exited long ago, and the test's process has since been given its id.
    const table = [...TABLE, { pid: 700, ppid: 510, pgid: 0, started: 150_000 }];
    refreshOwn(own, table, 500);
    expect(ownerOf(700, own, table)).toBe('foreign');
  });

  it('every process, and the caller\'s own group, are never the test\'s', () => {
    for (const target of [0, -1, NaN]) expect(ownerOf(target, own, TABLE)).toBe('foreign');
  });

  it('an id no process has is nobody\'s', () => {
    expect(ownerOf(12345, own, TABLE)).toBe('none');
    expect(ownerOf(-12345, own, TABLE)).toBe('none');
  });

  it('an id reused between one signal and the next is refused: every signal reads the table again', () => {
    let table = TABLE;
    let reads = 0;
    const whose = ownershipCheck(500, () => { reads++; return table; });
    expect(whose(510)).toBe('own');
    expect(whose(510)).toBe('own');
    expect(reads).toBe(2);
    table = TABLE.map((row) => (row.pid === 510 ? { ...row, ppid: 1, pgid: 510, started: 500_000 } : row));
    expect(whose(510)).toBe('foreign');
    expect(whose(-510)).toBe('foreign');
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
      [join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs'), 'run', '--reporter=json', '--config', join(PACKAGE_ROOT, 'src', '__tests__', 'fixtures', 'signal-guard', 'vitest.probe.config.ts')],
      { cwd: PACKAGE_ROOT, env, encoding: 'utf8', timeout: 110_000 },
    );

    expect(run.stdout, run.error?.message ?? run.stderr).toContain('"testResults"');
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
