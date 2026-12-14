/**
 * Spec 2178 (R1, finding 5): a profile's command means the same for a builder and an architect.
 *
 * An architect's command is argv, run with no shell; a builder's is written into a bash launch
 * script. A profile whose words carry a space, quotes, `;`, a glob, a tilde, a tab, an empty word
 * and a backslash is resolved once for each role: the builder's launch script (generated as `afx
 * spawn --worktree` generates it) is run under bash, the architect's argv (as Tower's resolver
 * returns it) is run with no shell, and both processes receive the same arguments.
 *
 * A default `shell.builder` is still a shell line: `$HOME` in it expands, as it always has, and the
 * record keeps the text before expansion.
 *
 * The program is a stand-in named `codex` that appends the argv it receives to a log and exits 0;
 * the generated script's loop then reads EOF from stdin and exits.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../lib/config.js';
import { buildWorktreeLaunchScript } from '../commands/spawn-worktree.js';
import { architectLaunchFor } from '../servers/architect-launch.js';
import { builderLaunchOf, scriptCommandFor } from '../utils/builder-launch-record.js';
import { defaultLaunchRecord, resolveLaunchChoice } from '../utils/launch-profiles.js';
import { writeShScript } from '../../__tests__/helpers/warm-executables.js';

/** Words that each mean something to bash unquoted, or would be split or dropped. */
const WORDS = ['a b', "it's", 'x;y', '"q"', '*', '~/x', '', 'tab\there', 'back\\slash', '|&>', '-m', 'plain'];

let root: string;
let ws: string;
let worktree: string;
let codex: string;
let argvLog: string;
let originalHome: string | undefined;
let originalStub: string | undefined;

/** Every argv the stand-in received, oldest first. */
function received(): string[][] {
  return readFileSync(argvLog, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as string[]);
}

beforeEach(() => {
  originalHome = process.env.HOME;
  originalStub = process.env.TOWER_ARCHITECT_CMD;
  delete process.env.TOWER_ARCHITECT_CMD;
  root = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2178-words-')));
  ws = join(root, 'ws');
  worktree = join(ws, '.builders', 'task-AbCd');
  mkdirSync(join(ws, '.codev'), { recursive: true });
  mkdirSync(worktree, { recursive: true });
  argvLog = join(root, 'argv.jsonl');
  const printer = join(root, 'print-argv.mjs');
  writeFileSync(printer, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
  mkdirSync(join(root, 'bin'));
  codex = join(root, 'bin', 'codex');
  writeShScript(codex, `#!/bin/sh\nexec "${process.execPath}" "${printer}" "$@"\n`);
  // Isolate HOME: no machine config layer, and a known value for `$HOME`.
  process.env.HOME = root;
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalStub === undefined) delete process.env.TOWER_ARCHITECT_CMD;
  else process.env.TOWER_ARCHITECT_CMD = originalStub;
  rmSync(root, { recursive: true, force: true });
});


describe.skipIf(process.platform === 'win32')('Spec 2178 — a profile\'s words reach a builder and an architect identically', () => {
  it('the builder\'s launch script and the architect\'s argv hand the program the same arguments', () => {
    writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({
      profiles: { words: { command: [codex, ...WORDS], harness: 'codex' } },
    }));
    const config = loadConfig(ws);

    // The builder: resolved as `afx spawn --profile words` resolves it, its script generated and run.
    const resolution = resolveLaunchChoice('builder', { kind: 'profile', name: 'words' }, config, { approved: false });
    if (!resolution.ok) throw new Error(resolution.message);
    const launch = builderLaunchOf(resolution.record, resolution.provider);
    const script = buildWorktreeLaunchScript(worktree, launch.scriptCommand, null, ws, launch);
    expect(script).toContain(`\n  ${launch.scriptCommand}\n`);
    const scriptPath = join(worktree, '.builder-start.sh');
    writeFileSync(scriptPath, script);
    execFileSync('/bin/bash', [scriptPath], { stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, TERM: 'dumb' } });

    // The architect: its argv as Tower's resolver returns it, run with no shell.
    const architect = architectLaunchFor(ws, 'design', {
      mode: 'start',
      row: null,
      choice: { choice: { kind: 'profile', name: 'words' }, approved: false },
    });
    expect(architect.argv[0]).toBe(codex);
    execFileSync(architect.argv[0], architect.argv.slice(1), { stdio: 'ignore' });

    const [builderArgv, architectArgv] = received();
    expect(builderArgv).toEqual(WORDS);
    expect(architectArgv).toEqual(WORDS);
  });

  it('a default shell.builder with $HOME still expands, and the record keeps the text before expansion', () => {
    writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({ shell: { builder: `${codex} $HOME/x --y` } }));
    const record = defaultLaunchRecord('builder', loadConfig(ws));
    expect(record).toEqual({ profile: 'default', command: `${codex} $HOME/x --y`, harness: 'codex' });
    expect(scriptCommandFor(record)).toBe(`${codex} ${root}/x --y`);

    const resolution = resolveLaunchChoice('builder', { kind: 'default' }, loadConfig(ws), { approved: false });
    if (!resolution.ok) throw new Error(resolution.message);
    const launch = builderLaunchOf(resolution.record, resolution.provider);
    const scriptPath = join(worktree, '.builder-start.sh');
    writeFileSync(scriptPath, buildWorktreeLaunchScript(worktree, launch.scriptCommand, null, ws, launch));
    execFileSync('/bin/bash', [scriptPath], { stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, TERM: 'dumb' } });
    expect(received()).toEqual([[`${root}/x`, '--y']]);
  });

  it('a default whose program is an environment variable resolves its harness after expansion, as spawn always has', () => {
    process.env.SPEC_2178_CODEX_BIN = codex;
    try {
      writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({ shell: { builder: '$SPEC_2178_CODEX_BIN -m m1' } }));
      expect(defaultLaunchRecord('builder', loadConfig(ws)).harness).toBe('codex');
    } finally {
      delete process.env.SPEC_2178_CODEX_BIN;
    }
  });
});
