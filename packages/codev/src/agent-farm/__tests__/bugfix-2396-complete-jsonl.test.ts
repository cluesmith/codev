/**
 * Issue #2396: a test reading a JSON-lines log that another process is still appending to must not
 * parse the line being written. The agent stand-in's reader did, and a read at that moment threw
 * `Unterminated string in JSON` inside a wait, which ended the wait instead of trying again.
 *
 * Only lines ended by a newline are read; a complete line that is not JSON still throws. The test
 * helpers that read a log another process appends to read it this way.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readCompleteJsonl } from '../../__tests__/helpers/complete-jsonl.js';
import { installAgentStandIns } from './helpers/agent-stand-in.js';
import { createStubAgy } from './helpers/stub-agy.js';
import { createStubClaude } from '../../__tests__/helpers/stub-claude.js';
import { readRuns } from './helpers/machine-manager-test-tower.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2396-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const first = { n: 1, text: 'one' };
// Long, as a run's argv with a prompt in it is: the CI failure broke off at position 2697.
const second = { n: 2, text: 'x'.repeat(3_000) };
const line = (record: object): string => `${JSON.stringify(record)}\n`;
const halfOf = (record: object): string => line(record).slice(0, 2_697);

describe('readCompleteJsonl (#2396)', () => {
  it('a missing file holds no lines', () => {
    expect(readCompleteJsonl(path.join(dir, 'none.jsonl'))).toEqual([]);
  });

  it('a last line half written is left for the next read; completed, it is read', () => {
    const file = path.join(dir, 'log.jsonl');
    fs.writeFileSync(file, line(first) + halfOf(second));
    expect(readCompleteJsonl(file)).toEqual([first]);
    fs.writeFileSync(file, line(first) + line(second));
    expect(readCompleteJsonl(file)).toEqual([first, second]);
  });

  it('a complete line that is not JSON throws, naming the file', () => {
    const file = path.join(dir, 'log.jsonl');
    fs.writeFileSync(file, `${line(first)}not json\n`);
    expect(() => readCompleteJsonl(file)).toThrow(`${file}: a complete line is not JSON`);
  });
});

describe('the helpers that read a log another process appends to (#2396)', () => {
  it("the agent stand-ins' runs and inputs", () => {
    const standIns = installAgentStandIns();
    try {
      fs.writeFileSync(path.join(standIns.dir, 'runs.jsonl'), line(first) + halfOf(second));
      fs.writeFileSync(path.join(standIns.dir, 'input.jsonl'), line(first) + halfOf(second));
      expect(standIns.runs()).toEqual([first]);
      expect(standIns.inputs()).toEqual([first]);
    } finally {
      fs.rmSync(standIns.dir, { recursive: true, force: true });
    }
  });

  it("the stub agy's invocations", () => {
    const stub = createStubAgy(path.join(dir, 'agy'));
    fs.writeFileSync(path.join(stub.dir, 'invocations.jsonl'), line(first) + halfOf(second));
    expect(stub.invocations()).toEqual([first]);
  });

  it("the stub claude's invocations", () => {
    const stub = createStubClaude();
    try {
      fs.writeFileSync(path.join(stub.dir, 'invocations.jsonl'), line(first) + halfOf(second));
      expect(stub.invocations()).toEqual([first]);
    } finally {
      stub.cleanup();
    }
  });

  it("the stub Machine Manager's runs: half a line no longer hides the whole log", () => {
    fs.writeFileSync(path.join(dir, 'stub-runs.jsonl'), line(first) + halfOf(second));
    expect(readRuns(dir)).toEqual([first]);
  });
});
