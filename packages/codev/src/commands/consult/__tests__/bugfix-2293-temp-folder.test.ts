/**
 * Issue #2293: every `consult` run left its private folder in the temp directory, and a PR review left
 * the PR's whole diff in it.
 *
 * Here `consult` reviews a stand-in PR in a process of its own (from source, as the CLI runs it), with
 * a stand-in reviewer on each lane that reads the diff and then ends as told. Whatever the ending, no
 * folder is left. A run that is interrupted stops its reviewer first: the stand-in takes half a second
 * to stop, and looks for the diff at the end of it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { npmCmdShim } from '../../../__tests__/helpers/npm-cmd-shim.js';
import { readClaudeFixture, STUB_LOGGED_IN_STATUS } from '../../../__tests__/helpers/stub-claude.js';
import { writeNodeScript, writeShScript } from '../../../__tests__/helpers/warm-executables.js';

/** Loaded into consult's own process: the `tsx` command is a second process, which keeps SIGHUP to itself. */
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const INDEX_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../index.ts');
const DIFF = 'diff --git a/secret.ts b/secret.ts\n+const unreleased = true;';

/** The PR, as the GitHub forge scripts ask `gh` for it. */
const GH = `#!/bin/sh
case "$*" in
  *'pr list'*) echo '[{"number":7,"headRefName":"topic","baseRefName":"main"}]' ;;
  *'pr diff'*) echo '${DIFF}' ;;
  *) echo '{"title":"A stand-in PR"}' ;;
esac
`;

type Ending = 'review' | 'fail' | 'wait';

/** Reads `reviewer.json` beside it, so it needs nothing from the environment a lane gives it. */
const REVIEWER = `const fs = require('node:fs');
const path = require('node:path');
const { temp, ending, claudeAuth, claudeStream } = JSON.parse(fs.readFileSync(path.join(__dirname, 'reviewer.json'), 'utf-8'));
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.326 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') { console.log(claudeAuth); process.exit(0); }
if (args.includes('mcp')) { console.log('[]'); process.exit(0); }

const note = (name, value) => {
  fs.writeFileSync(path.join(__dirname, name + '.part'), JSON.stringify(value));
  fs.renameSync(path.join(__dirname, name + '.part'), path.join(__dirname, name));
};
const [folder] = fs.readdirSync(temp).filter((name) => name.startsWith('codev-consult-'));
const diff = path.join(temp, folder, 'pr-7.diff');
if (ending === 'wait') {
  process.on('SIGTERM', () => setTimeout(() => {
    note('stopped.json', { diffStillThere: fs.existsSync(diff) });
    process.exit(0);
  }, 500));
  setTimeout(() => process.exit(1), 60_000); // if consult leaves it running, it still ends
}
note('started.json', { pid: process.pid, diff: fs.readFileSync(diff, 'utf-8') });
if (ending === 'fail') { console.error('the stand-in reviewer fails'); process.exit(9); }
if (ending === 'review') process.stdout.write(args.includes('--system-prompt-file') ? claudeStream : 'VERDICT: APPROVE');
`;

let scratch: string;
let temp: string;
let bin: string;
let running: ChildProcess | undefined;

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consult-temp-')));
  [temp, bin] = ['temp', 'bin'].map((name) => path.join(scratch, name));
  for (const dir of [temp, bin, path.join(scratch, 'home'), path.join(scratch, 'ws', '.codev')]) fs.mkdirSync(dir, { recursive: true });
});

afterEach(() => {
  running?.kill('SIGKILL');
  running = undefined;
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function readNote<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(bin, name), 'utf-8')) as T;
}

/** `consult -m <model> --protocol bugfix --type pr --issue 7` against the stand-ins, in its own process. */
function startConsult(model: string, ending: Ending): { consult: ChildProcess; exited: Promise<number | null>; output(): string } {
  const ws = path.join(scratch, 'ws');
  execFileSync('git', ['init', '-q'], { cwd: ws });

  const windows = process.platform === 'win32';
  if (windows) {
    fs.writeFileSync(path.join(bin, 'reviewer.cjs'), REVIEWER);
    fs.writeFileSync(path.join(bin, 'claude.cmd'), npmCmdShim('reviewer.cjs'));
  } else {
    for (const name of ['agy', 'claude', 'codex', 'hermes']) writeNodeScript(path.join(bin, name), REVIEWER);
  }
  fs.writeFileSync(path.join(bin, 'reviewer.json'), JSON.stringify({
    temp, ending, claudeAuth: JSON.stringify(STUB_LOGGED_IN_STATUS), claudeStream: readClaudeFixture('claude-stream-success.jsonl'),
  }));

  writeShScript(path.join(bin, 'gh'), GH);
  fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({
    consult: windows ? {} : { codexPath: path.join(bin, 'codex') },
  }));

  const driver = path.join(scratch, 'driver.mts');
  fs.writeFileSync(driver, [
    `import { pathToFileURL } from 'node:url';`,
    `const { consult } = await import(pathToFileURL(${JSON.stringify(INDEX_SRC)}).href);`,
    `consult(${JSON.stringify({ model, type: 'pr', protocol: 'bugfix', issue: '7', output: path.join(scratch, 'review.md') })})`,
    `  .catch((err) => { console.error(err.message); process.exit(1); });`,
  ].join('\n'));

  const consult = spawn(process.execPath, ['--import', TSX, driver], {
    cwd: ws,
    env: {
      ...process.env,
      HOME: path.join(scratch, 'home'),
      TMPDIR: temp, TEMP: temp, TMP: temp,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      CODEV_AGY_BIN: path.join(bin, 'agy'),
      CODEV_CLAUDE_BIN: path.join(bin, windows ? 'claude.cmd' : 'claude'),
      CODEV_AGY_AUTH_CACHE_DIR: path.join(scratch, 'agy-auth'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running = consult;
  let output = '';
  consult.stdout!.on('data', (chunk: Buffer) => { output += chunk; });
  consult.stderr!.on('data', (chunk: Buffer) => { output += chunk; });
  return { consult, exited: new Promise((done) => consult.once('close', (code) => done(code))), output: () => output };
}

/** What consult left in its temp directory. (tsx, which only this test runs it with, keeps a cache there.) */
const leftBehind = (): string[] => fs.readdirSync(temp).filter((name) => !name.startsWith('tsx-'));

describe('consult leaves nothing in the temp directory', { timeout: 60_000 }, () => {
  // Windows runs the claude lane's stand-in through its npm shim; the others have none.
  it.each([
    ['claude', 'review', 0],
    ['claude', 'fail', 1],
    ...(process.platform === 'win32' ? [] : [
      ['gemini', 'review', 0],
      ['gemini', 'fail', 0], // a failed agy is retried once, then skipped
      ['hermes', 'review', 0],
      ['codex', 'fail', 1],
    ] as const),
  ] as const)('%s, when the reviewer ends with: %s', async (model, ending, exitCode) => {
    const { exited, output } = startConsult(model, ending);
    expect(await exited, output()).toBe(exitCode);
    expect(readNote<{ diff: string }>('started.json').diff, output()).toBe(DIFF);
    expect(leftBehind()).toEqual([]);
  });

  // Windows delivers no signal: kill() there ends the process outright, and nothing in it runs.
  it.skipIf(process.platform === 'win32').each([
    ['gemini', 'SIGTERM', 143],
    ['claude', 'SIGHUP', 129],
    ['codex', 'SIGINT', 130],
    ['hermes', 'SIGTERM', 143],
  ] as const)('%s, when %s interrupts it, and not before the reviewer has stopped', async (model, signal, exitCode) => {
    const { consult, exited, output } = startConsult(model, 'wait');
    const started = path.join(bin, 'started.json');
    while (!fs.existsSync(started)) {
      if (consult.exitCode !== null) throw new Error(`consult ended before its reviewer started:\n${output()}`);
      await new Promise((next) => setTimeout(next, 50));
    }

    consult.kill(signal);

    expect(await exited, output()).toBe(exitCode);
    expect(output()).toContain(`[${model.toUpperCase()}] ${signal} received: stopping the review`);
    expect(readNote('stopped.json')).toEqual({ diffStillThere: true });
    expect(leftBehind()).toEqual([]);
  });
});
