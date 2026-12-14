// Unit tests for temp-leftovers (#2293): node --test 'scripts/ci/*.test.mjs'
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newEntries } from './temp-leftovers.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'temp-leftovers.mjs');

describe('temp-leftovers', () => {
  let scratch;
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), 'temp-leftovers-'));
    for (const name of ['temp', 'runner']) mkdirSync(path.join(scratch, name));
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  const temp = (name) => path.join(scratch, 'temp', name);
  const run = (mode) => spawnSync(process.execPath, [SCRIPT, mode], {
    encoding: 'utf-8',
    env: { ...process.env, RUNNER_TEMP: path.join(scratch, 'runner'), TMPDIR: temp(''), TEMP: temp(''), TMP: temp('') },
  });

  it('passes when the runs left only what was there before, and the kept caches', () => {
    mkdirSync(temp('before'));
    assert.equal(run('record').status, 0);
    mkdirSync(temp('tsx-501'));
    const check = run('check');
    assert.equal(check.status, 0, check.stdout + check.stderr);
  });

  it('fails and names each entry a run left', () => {
    assert.equal(run('record').status, 0);
    mkdirSync(temp('spawn-roles-ws-AbCdEf'));
    mkdirSync(temp('codev-run-123-AbCdEf'));
    const check = run('check');
    assert.equal(check.status, 1);
    assert.match(check.stdout, /left 2 entries/);
    assert.match(check.stdout, /codev-run-123-AbCdEf\n\s+spawn-roles-ws-AbCdEf/);
  });

  it('keeps only the exact cache names', () => {
    assert.deepEqual(newEntries([], ['tsx-1001', 'tsx-fixture-a', 'vitest-output.txt', 'node-compile-cache']), ['tsx-fixture-a']);
  });
});
