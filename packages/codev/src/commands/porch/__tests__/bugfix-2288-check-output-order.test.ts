/**
 * Regression tests for issue #2288: a check's stdout and stderr are two pipes, and porch can read
 * all of one before any of the other. The printed tail was cut from the order porch read them in, so
 * a summary on stdout fell outside it whenever it was read ahead of 30 or more lines of stderr.
 *
 * Which pipe a real child's output arrives on first is up to the operating system, so the child here
 * is a stand-in whose chunks are delivered one by one in the order each test names.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter, once } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { runPhaseChecks, formatCheckResults, OUTPUT_TAIL_LINES, type CheckEnv } from '../checks.js';

type Read = ['stdout' | 'stderr', string | Buffer];

const child = vi.hoisted(() => ({ reads: [] as unknown[] }));

vi.mock('../../../lib/platform/command-launch.js', () => ({
  commandLaunch: () => ({
    spawnShellString: () => {
      const proc = Object.assign(new EventEmitter(), {
        stdout: new Readable({ read() {} }),
        stderr: new Readable({ read() {} }),
      });
      void (async () => {
        for (const [stream, chunk] of child.reads as Read[]) {
          const delivered = once(proc[stream], 'data');
          proc[stream].push(chunk);
          await delivered;
        }
        proc.emit('close', 1, null);
      })();
      return proc;
    },
  }),
}));

const env: CheckEnv = { PROJECT_ID: '2288', PROJECT_TITLE: 'check-output-order' };

const BANNER = '> vitest run\n';
const FAILURE = 'FAIL src/thing.test.ts > thing > the named failing test';
const SUMMARY = 'Tests 1 failed | 41 passed (42)';
const numbered = (text: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${text} ${i + 1}\n`).join('');
const WARNINGS = numbered('npm warn Unknown env config', 50);

describe('bugfix #2288: the printed tail keeps the end of both streams, whichever was read first', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(tmpdir(), 'porch-2288-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function failingCheck(reads: Read[]) {
    child.reads = reads;
    const target = { dir: path.join(root, 'checks'), phase: 'fix' };
    const [result] = await runPhaseChecks({ tests: 'npm test' }, root, env, undefined, undefined, undefined, target);
    return { result, printed: formatCheckResults([result]).split('\n').map(line => line.trim()) };
  }

  it('all of stdout read before any of stderr: the summary is printed, and so is the failure', async () => {
    const { result, printed } = await failingCheck([
      ['stdout', `${BANNER}${SUMMARY}\n`],
      ['stderr', `${WARNINGS}${FAILURE}\n`],
    ]);

    expect(printed).toContain(SUMMARY);
    expect(printed).toContain(FAILURE);
    // The end of stderr is 29 warnings and the failure; the 21 before them are counted, not printed.
    expect(printed).toContain('npm warn Unknown env config 22');
    expect(printed).not.toContain('npm warn Unknown env config 21');
    expect(printed).toContain('... (21 earlier lines)');
    expect(fs.readFileSync(result.log_path!, 'utf-8')).toContain(`${BANNER}${SUMMARY}\n${WARNINGS}${FAILURE}\n`);
  });

  it('all of stderr read before any of stdout: the failure is printed, and so is the summary', async () => {
    const { printed } = await failingCheck([
      ['stderr', `${WARNINGS}${FAILURE}\n`],
      ['stdout', `${numbered('passed test', 50)}${SUMMARY}\n`],
    ]);

    expect(printed).toContain(FAILURE);
    expect(printed).toContain(SUMMARY);
  });

  it('each stream is cut to its own last lines, in the order porch read them', async () => {
    const { printed } = await failingCheck([
      ['stdout', numbered('out', 40)],
      ['stderr', numbered('err', 40)],
    ]);

    const last = (text: string) => Array.from({ length: OUTPUT_TAIL_LINES }, (_, i) => `${text} ${i + 11}`);
    expect(printed.slice(2, -1)).toEqual([
      '... (10 earlier lines)', ...last('out'),
      '... (10 earlier lines)', ...last('err'),
    ]);
  });

  it('a character split between two reads is not garbled', async () => {
    const line = Buffer.from('a ✗ named failing test\n');
    const { result } = await failingCheck([
      ['stdout', line.subarray(0, 3)],
      ['stdout', line.subarray(3)],
    ]);

    expect(result.transcript).toBe('a ✗ named failing test\n');
  });
});
