#!/usr/bin/env node
/**
 * temp-leftovers (#2293): fail when a job's test runs leave entries in the temp directory.
 *
 *   node scripts/ci/temp-leftovers.mjs record    before the first test step
 *   node scripts/ci/temp-leftovers.mjs check     after the last one
 *
 * Every suite runs inside one folder that its main process removes (scripts/test-run-temp.mjs), so
 * after a run the temp directory holds what it held before. This sees what that cannot: a process
 * started without the run's TMPDIR, a path written straight into /tmp, a folder made again after the
 * run. It is for a CI runner, where little else writes there; on a developer machine other programs'
 * entries would be counted too.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Kept on purpose, one per machine however many runs there are: caches, and the unit job's own log. */
const KEPT = [/^tsx-\d+$/, /^node-compile-cache$/, /^vitest-output\.txt$/];

/**
 * The machine's own, not a run's: the runner's systemd gives a service that starts during the job (such
 * as systemd-timedated) a private temp folder, systemd-private-<boot id>-<unit>-<random>. No test makes
 * one, and the job cannot stop one appearing.
 */
const MACHINE = [/^systemd-private-[0-9a-f]{32}-.+\.[a-z]+-[A-Za-z0-9]+$/];

export function newEntries(before, after) {
  const known = new Set(before);
  const ignored = [...KEPT, ...MACHINE];
  return after.filter((name) => !known.has(name) && !ignored.some((pattern) => pattern.test(name))).sort();
}

function main([mode]) {
  const snapshot = path.join(process.env.RUNNER_TEMP ?? '', 'temp-before-tests.json');
  if (!process.env.RUNNER_TEMP) throw new Error('RUNNER_TEMP is not set: this runs in a CI job.');
  const entries = readdirSync(tmpdir());
  if (mode === 'record') {
    writeFileSync(snapshot, JSON.stringify(entries));
    console.log(`${entries.length} entries in ${tmpdir()} before the tests.`);
    return 0;
  }
  if (mode !== 'check') throw new Error('usage: temp-leftovers.mjs record|check');
  const left = newEntries(JSON.parse(readFileSync(snapshot, 'utf-8')), entries);
  if (left.length === 0) {
    console.log(`The test runs left nothing in ${tmpdir()}.`);
    return 0;
  }
  console.log(`::error::The test runs left ${left.length} entries in ${tmpdir()}. A test run must leave none (scripts/test-run-temp.mjs).`);
  for (const name of left) console.log(`  ${name}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
