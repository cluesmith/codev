/**
 * Issue #2293: a test run left one temp folder per test file, and every folder a test did not remove
 * itself, because the hook meant to remove them ran in workers vitest ends with SIGTERM.
 *
 * Real vitest runs here, each with the unit suite's own setup file, end every way a run can end; the
 * run's folder (`scripts/test-run-temp.mjs`) must be gone each time.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const REPO_ROOT = resolve(PACKAGE_ROOT, '../..');
const VITEST = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const PROBE_CONFIG = join(PACKAGE_ROOT, 'src/__tests__/fixtures/run-temp/vitest.probe.config.ts');

/** The repository's own files under these folders: no dependencies, no build output. */
function tracked(...folders: string[]): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', ...folders], { cwd: REPO_ROOT, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter((file) => file !== '').map((file) => join(REPO_ROOT, file));
}

interface Probe { runTemp: string; left: string; sandbox: string }

let scratch: string;
beforeAll(() => { scratch = mkdtempSync(join(tmpdir(), 'run-temp-probe-')); });
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Start a probe run of its own: nothing of this run's vitest or temp folder reaches it. */
function startRun(ending: string): { run: ChildProcess; exited: Promise<number | null>; probe(): Promise<Probe> } {
  const record = join(mkdtempSync(join(scratch, 'record-')), 'probe.json');
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('VITEST') && key !== 'CODEV_TEST_RUN_TEMP') env[key] = value;
  }
  const run = spawn(process.execPath, [VITEST, 'run', '--config', PROBE_CONFIG], {
    cwd: PACKAGE_ROOT,
    env: { ...env, CODEV_PROBE_RECORD: record, CODEV_PROBE_ENDING: ending },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  run.stdout!.on('data', (chunk: Buffer) => { output += chunk; });
  run.stderr!.on('data', (chunk: Buffer) => { output += chunk; });
  const exited = new Promise<number | null>((done) => run.once('close', (code) => done(code)));
  return {
    run,
    exited,
    async probe() {
      while (!existsSync(record)) {
        if (run.exitCode !== null || run.signalCode !== null) throw new Error(`the probe run ended before its test ran:\n${output}`);
        await new Promise((next) => setTimeout(next, 50));
      }
      return JSON.parse(readFileSync(record, 'utf-8')) as Probe;
    },
  };
}

describe('a test run removes its temp folder', { timeout: 90_000 }, () => {
  it.each(['pass', 'fail', 'worker killed', 'test times out'])('when it ends with: %s', async (ending) => {
    const { run, exited, probe } = startRun(ending);
    const { runTemp, left, sandbox } = await probe();
    const code = await exited;

    expect(ending === 'pass' ? code === 0 : code !== 0, `exit code ${code}`).toBe(true);
    // One folder holds all of it, named after the run's main process.
    expect(basename(runTemp)).toMatch(new RegExp(`^codev-run-${run.pid}-`));
    expect(dirname(left)).toBe(runTemp);
    expect(dirname(sandbox)).toBe(runTemp);
    expect(existsSync(runTemp)).toBe(false);
  });

  // Windows delivers no signal: kill() there ends the process outright, which is the case below.
  it.skipIf(process.platform === 'win32').each(['SIGINT', 'SIGTERM'] as const)('when %s interrupts it', async (signal) => {
    const { run, exited, probe } = startRun('interrupted');
    const { runTemp } = await probe();
    run.kill(signal);
    await exited;
    expect(existsSync(runTemp)).toBe(false);
  });

  it('a run killed outright is cleaned up by the next one, which leaves a live run alone', async () => {
    const killed = startRun('interrupted');
    const { runTemp: abandoned } = await killed.probe();
    killed.run.kill('SIGKILL');
    await killed.exited;
    expect(existsSync(abandoned)).toBe(true);

    const next = startRun('pass');
    const { runTemp } = await next.probe();
    await next.exited;
    expect(existsSync(abandoned)).toBe(false);
    expect(existsSync(runTemp)).toBe(false);
    // This run's own folder, whose process is alive.
    expect(existsSync(process.env.CODEV_TEST_RUN_TEMP!)).toBe(true);
  });
});

describe('every suite runs inside a run folder', () => {
  it('this one does', () => {
    expect(tmpdir()).toBe(process.env.CODEV_TEST_RUN_TEMP);
    expect(basename(tmpdir())).toMatch(/^codev-run-\d+-/);
  });

  it('every vitest and Playwright config starts by loading it', () => {
    const configs = tracked('apps', 'packages').filter((file) => /^(vitest|playwright)(\..+)?\.config\.[cm]?[jt]s$/.test(basename(file)));
    expect(configs.length).toBeGreaterThan(10);

    const imports = (file: string): string[] => [...readFileSync(file, 'utf-8').matchAll(/^import [^;]*?'([^']+)'/gm)].map((m) => m[1]);
    const loads = (file: string): boolean => {
      const [first] = imports(file);
      if (first?.endsWith('/scripts/test-run-temp.mjs')) return true;
      // A config built on this package's base config loads it through that, before anything of its own.
      const own = imports(file).find((from) => from.startsWith('.'));
      return own === './playwright.config.js' && loads(join(dirname(file), 'playwright.config.ts'));
    };
    expect(configs.filter((file) => !loads(file)).map((file) => relative(REPO_ROOT, file))).toEqual([]);
  });

  it('every socket directory made in it leaves room for the socket', () => {
    const prefixes = tracked('packages/codev/src').filter((file) => file.endsWith('.ts'))
      .flatMap((file) => [...readFileSync(file, 'utf-8').matchAll(/socketTempRoot\(\),\s*['"`]([^'"`]+)/g)].map((m) => m[1]));
    expect(prefixes.length).toBeGreaterThan(10);

    // macOS: 104 bytes with the closing NUL, and a pid of up to five digits.
    const socket = (prefix: string): string => `/tmp/codev-run-99999-XXXXXX/${prefix}XXXXXX/shellper-${randomUUID()}.sock`;
    expect(prefixes.filter((prefix) => socket(prefix).length > 103)).toEqual([]);
  });
});
