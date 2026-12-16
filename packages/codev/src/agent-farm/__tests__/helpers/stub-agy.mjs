#!/usr/bin/env node
/**
 * Spec 2093: a stand-in for the Antigravity CLI (`agy`), for the Gemini quota reader's tests and the
 * Overview's Playwright Tower. Never the real CLI: it makes no model call and opens nothing.
 *
 *   node stub-agy.mjs <state dir> <agy arguments…>
 *
 * Each run appends `{ args, cwd }` to `<state dir>/invocations.jsonl`, so a test can tell whether it
 * ran at all. It answers with `<state dir>/answer.json` (`{ stdout, stderr, exitCode }`) when there is
 * one, else with `agy usage --json`'s recorded shape and made-up figures, its reset times a few hours
 * and a few days from now. An answer's `holdMs` holds the run that long before anything, its
 * invocation line included, as a stub slow to start on a loaded machine (#2394).
 */

import fs from 'node:fs';
import path from 'node:path';

const [stateDir, ...args] = process.argv.slice(2);
let named = {};
try {
  named = JSON.parse(fs.readFileSync(path.join(stateDir, 'answer.json'), 'utf-8'));
} catch {
  // No answer named: the recorded shape.
}
if (named.holdMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, named.holdMs);
fs.appendFileSync(path.join(stateDir, 'invocations.jsonl'), `${JSON.stringify({ args, cwd: process.cwd() })}\n`);

const HOUR = 60 * 60 * 1000;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const usage = {
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 0.65, reset_time: at(80 * HOUR) },
            { id: 'gemini-5h', name: '5 hours', window: '5h', remaining_fraction: 0.9, reset_time: at(3 * HOUR) },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 0.88, reset_time: at(80 * HOUR) },
            { id: '3p-5h', name: '5 hours', window: '5h', remaining_fraction: 1, reset_time: at(3 * HOUR) },
          ],
        },
      ],
    },
  },
};

const answer = { stdout: `${JSON.stringify(usage)}\n`, stderr: '', exitCode: 0, ...named };
process.stdout.write(answer.stdout);
process.stderr.write(answer.stderr);
process.exitCode = answer.exitCode;
