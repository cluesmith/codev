/**
 * Bugfix #2049: a failed Gemini (agy) run said "install the CLI and sign in" and dropped agy's own
 * output, whatever the cause. Over 30 days on one machine every one of 178 failures was recorded as
 * `agy exited with code 3`; the real causes were the provider's quota and Codev's own time limit.
 *
 * Pinned here, against a real stub `agy` subprocess (the agy-lane-model.test.ts pattern):
 *   - a run that started and failed says "agy failed", carries agy's output and exit code, and
 *     gives no install advice — and is retried once first;
 *   - a missing binary gets the install advice and no retry;
 *   - a timeout is known from Codev's own clock, not from agy's wording, and names the setting;
 *   - a quota refusal is named as quota, with the provider's reset time, and is not retried;
 *   - timeouts and quota stay skips even on a configured lane (they are environment causes).
 *
 * The timeout and quota stubs replay fixtures/: the timeout is a live capture from agy 1.5.22, the
 * quota refusal is reconstructed from agy's own log (see each fixture's `_source`).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _runAgyConsultation } from '../index.js';
import { parseVerdict, parseLaneSkip } from '../../porch/verdict.js';
import { removeFakeCliTempDir } from './fake-cli-temp-dir.js';
import { writeNodeScript } from '../../../__tests__/helpers/warm-executables.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

const ENV_KEYS = [
  'CODEV_AGY_BIN',
  'CODEV_AGY_AUTH_CACHE_DIR',
  'FAKE_AGY_DIR',
  'FAKE_AGY_MODE',
  'FAKE_AGY_FIXTURE',
  'FAKE_AGY_SLEEP_MS',
  'HOME',
] as const;

/**
 * Fake agy. Each spawn appends to `spawns.log` and records its argv; FAKE_AGY_MODE picks the ending:
 *   fail         — stderr text, exit 3, every time
 *   fail-once    — the first spawn fails like `fail`, the second returns a review
 *   fixture      — replay FAKE_AGY_FIXTURE's stdout/stderr/exit code
 *   slow-exit    — sleep FAKE_AGY_SLEEP_MS, then exit 3 with text that names no timeout at all
 *   partial      — a partial review carrying its own VERDICT line, then exit 3 at once
 */
const FAKE_AGY_SOURCE = `const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_AGY_DIR;
if (process.argv[2] === '--version') { console.log('1.5.22-fake'); process.exit(0); }
fs.appendFileSync(path.join(dir, 'spawns.log'), process.pid + '\\n');
fs.writeFileSync(path.join(dir, 'argv.json'), JSON.stringify(process.argv.slice(2)));
const spawns = fs.readFileSync(path.join(dir, 'spawns.log'), 'utf-8').trim().split('\\n').length;
const mode = process.env.FAKE_AGY_MODE;
const fail = () => {
  process.stderr.write('agy: internal error while generating: stream reset by peer\\n');
  process.exit(3);
};
if (mode === 'fail') fail();
if (mode === 'fail-once') {
  if (spawns === 1) fail();
  process.stdout.write('---\\nVERDICT: APPROVE\\nSUMMARY: second try\\nCONFIDENCE: HIGH\\n---\\n');
  process.exit(0);
}
if (mode === 'fixture') {
  const f = JSON.parse(fs.readFileSync(process.env.FAKE_AGY_FIXTURE, 'utf-8'));
  process.stdout.write(f.stdout);
  process.stderr.write(f.stderr);
  process.exit(f.exitCode);
}
if (mode === 'slow-exit') {
  setTimeout(() => { process.stderr.write('agy: run ended\\n'); process.exit(3); }, Number(process.env.FAKE_AGY_SLEEP_MS));
  return;
}
if (mode === 'partial') {
  process.stdout.write('Partial review.\\n---\\nVERDICT: REQUEST_CHANGES\\nSUMMARY: half\\n---\\n');
  process.stderr.write('[agy] print timeout after 10m with turn in progress; returning partial output\\n');
  process.exit(3);
}
process.exit(9);
`;

/** Install the fake the way the host installs a CLI (see agy-lane-model.test.ts). */
function installFakeAgy(installDir: string): string {
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(installDir, 'agy.cjs'), FAKE_AGY_SOURCE);
    const shim = path.join(installDir, 'agy.cmd');
    fs.writeFileSync(shim, '@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n"%_prog%" "%dp0%\\agy.cjs" %*\r\n');
    return shim;
  }
  const bin = path.join(installDir, 'agy');
  writeNodeScript(bin, FAKE_AGY_SOURCE); // not a new executable: its first run is slow on macOS (#2277)
  return bin;
}

let dir: string;
let outputPath: string;
let savedEnv: Record<string, string | undefined>;

function writeConfig(consult: Record<string, unknown>): void {
  fs.mkdirSync(path.join(dir, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.codev', 'config.json'), JSON.stringify({ consult }));
}

function spawnCount(): number {
  const log = path.join(dir, 'spawns.log');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean).length : 0;
}

function review(): string {
  return fs.readFileSync(outputPath, 'utf-8');
}

function useFixture(name: string): void {
  process.env.FAKE_AGY_MODE = 'fixture';
  process.env.FAKE_AGY_FIXTURE = path.join(FIXTURES, name);
}

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2049-'));
  outputPath = path.join(dir, 'review.txt');
  process.env.CODEV_AGY_BIN = installFakeAgy(dir);
  process.env.CODEV_AGY_AUTH_CACHE_DIR = path.join(dir, 'cache');
  process.env.FAKE_AGY_DIR = dir;
  // A real ~/.codev/config.json would otherwise leak a gemini model or time limit in.
  process.env.HOME = path.join(dir, 'fake-home');

  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
  await removeFakeCliTempDir(dir);
});

describe('a run that started and failed', () => {
  it("carries agy's own output and exit code, says it failed, and gives no install advice", async () => {
    process.env.FAKE_AGY_MODE = 'fail';
    await _runAgyConsultation('q', 'role', dir, outputPath);

    const content = review();
    expect(content).toContain('stream reset by peer');
    expect(content).toContain('agy exit code: 3');
    expect(content).toMatch(/SUMMARY: Gemini lane skipped — agy failed \(exit code 3/);
    expect(content).not.toMatch(/install the CLI|sign in/i);
    expect(parseVerdict(content)).toBe('COMMENT');
  });

  it('is retried once, and the retry fails the same way', async () => {
    process.env.FAKE_AGY_MODE = 'fail';
    await _runAgyConsultation('q', 'role', dir, outputPath);
    expect(spawnCount()).toBe(2);
  });

  it('yields a review when the retry succeeds', async () => {
    process.env.FAKE_AGY_MODE = 'fail-once';
    await _runAgyConsultation('q', 'role', dir, outputPath);

    expect(spawnCount()).toBe(2);
    expect(review()).toContain('SUMMARY: second try');
    expect(parseVerdict(review())).toBe('APPROVE');
    expect(parseLaneSkip(review())).toBeNull();
  });

  it('marks the artifact as a skip porch can count', async () => {
    process.env.FAKE_AGY_MODE = 'fail';
    await _runAgyConsultation('q', 'role', dir, outputPath);
    expect(parseLaneSkip(review())).toMatch(/^agy failed \(exit code 3/);
  });
});

describe('a missing binary', () => {
  it('gets the install advice and is never spawned or retried', async () => {
    process.env.CODEV_AGY_BIN = path.join(dir, 'no-such-agy');
    await _runAgyConsultation('q', 'role', dir, outputPath);

    expect(review()).toMatch(/install the CLI \(https:\/\/antigravity\.google\/cli\/install\.sh\)/);
    expect(spawnCount()).toBe(0);
  });
});

describe('a timeout is known from Codev\'s clock', () => {
  it("is classified by elapsed time even when agy's text names no timeout, and is not retried", async () => {
    writeConfig({ geminiTimeoutMinutes: 0.05 }); // 3s
    process.env.FAKE_AGY_MODE = 'slow-exit';
    process.env.FAKE_AGY_SLEEP_MS = '3000';
    await _runAgyConsultation('q', 'role', dir, outputPath);

    const content = review();
    expect(content).toContain('SUMMARY: Gemini lane skipped — agy stopped at the 3s limit with the review unfinished');
    expect(content).toContain('consult.geminiTimeoutMinutes');
    expect(content).toContain('agy: run ended');
    expect(content).not.toMatch(/install the CLI/);
    expect(spawnCount()).toBe(1);
    // 3s of agy plus a node spawn would crowd vitest's 5s POSIX default under load.
  }, 15_000);

  it('passes the configured limit to agy --print-timeout', async () => {
    writeConfig({ geminiTimeoutMinutes: 0.05 });
    process.env.FAKE_AGY_MODE = 'fail';
    await _runAgyConsultation('q', 'role', dir, outputPath);

    const argv: string[] = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf-8'));
    expect(argv[argv.indexOf('--print-timeout') + 1]).toBe('3s');
  });

  it('defaults to a 10 minute limit', async () => {
    process.env.FAKE_AGY_MODE = 'fail';
    await _runAgyConsultation('q', 'role', dir, outputPath);

    const argv: string[] = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf-8'));
    expect(argv[argv.indexOf('--print-timeout') + 1]).toBe('10m');
  });

  it("also recognises agy 1.5.22's own timeout report (captured), without a retry", async () => {
    useFixture('agy-print-timeout.json');
    await _runAgyConsultation('q', 'role', dir, outputPath);

    const content = review();
    expect(content).toContain('agy stopped at the 10m limit with the review unfinished');
    expect(content).toContain('DEADLINE_EXCEEDED');
    expect(spawnCount()).toBe(1);
  });

  it("stays a skip on a configured lane — the model was not rejected, the clock ran out", async () => {
    writeConfig({ models: { gemini: 'gemini-3-pro' } });
    useFixture('agy-print-timeout.json');

    await expect(_runAgyConsultation('q', 'role', dir, outputPath)).resolves.toBeUndefined();
    expect(review()).toContain('agy stopped at the 10m limit');
    expect(review()).toContain('This lane ran the model gemini-3-pro');
  });

  it("quotes a partial review's VERDICT so porch still reads the skip's COMMENT", async () => {
    process.env.FAKE_AGY_MODE = 'partial';
    await _runAgyConsultation('q', 'role', dir, outputPath);

    expect(review()).toContain('> VERDICT: REQUEST_CHANGES');
    expect(parseVerdict(review())).toBe('COMMENT');
  });
});

describe('a quota refusal', () => {
  it("is named as quota with the provider's reset time, without install advice or a retry", async () => {
    useFixture('agy-quota-refusal.json');
    await _runAgyConsultation('q', 'role', dir, outputPath);

    const content = review();
    expect(content).toContain(
      "SUMMARY: Gemini lane skipped — Gemini quota reached (resets in 116h44m59s, by the provider's message)",
    );
    expect(content).toContain('Individual quota reached');
    expect(content).not.toMatch(/install the CLI|sign in/i);
    expect(spawnCount()).toBe(1);
  });

  it('stays a skip on a configured lane', async () => {
    writeConfig({ models: { gemini: 'gemini-3-pro' } });
    useFixture('agy-quota-refusal.json');

    await expect(_runAgyConsultation('q', 'role', dir, outputPath)).resolves.toBeUndefined();
    expect(review()).toContain('Gemini quota reached');
  });
});

describe('consult.geminiTimeoutMinutes', () => {
  it.each([0, -1, '10', true])('fails the lane before agy runs on a bad value: %j', async (value) => {
    writeConfig({ geminiTimeoutMinutes: value });
    process.env.FAKE_AGY_MODE = 'fail';

    await expect(_runAgyConsultation('q', 'role', dir, outputPath)).rejects.toThrow(
      `Invalid consult.geminiTimeoutMinutes in Codev config: expected a positive number of minutes, got ${JSON.stringify(value)}.`,
    );
    expect(spawnCount()).toBe(0);
  });
});

describe('which model ran', () => {
  it("an unconfigured lane says agy chose its own default, and how to pin one", async () => {
    process.env.FAKE_AGY_MODE = 'fail';
    await _runAgyConsultation('q', 'role', dir, outputPath);

    expect(review()).toContain("agy ran its own default model");
    expect(review()).toContain('consult.models.gemini');
  });
});
