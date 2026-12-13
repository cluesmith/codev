#!/usr/bin/env node
/**
 * Spec 2041: a stub Machine Manager harness for the e2e tests, run as
 * `CODEV_TOWER_MACHINE_MANAGER_COMMAND="<node> <this file>"`. Tower detects no harness from that
 * command, so it gives the stub claude's arguments (`--session-id <id>` and the role on a fresh
 * launch, `--resume <id>` on a resume), and the stub stands in for claude:
 *
 * - each run appends `{pid, args, cwd, machineManager, architect, towerPort}` as a line to
 *   `stub-runs.jsonl` in its working directory (the Machine Manager's home);
 * - on `--session-id <id>` it writes the transcript claude would, under
 *   `$HOME/.claude/projects/<encoded cwd>/<id>.jsonl`, so Tower can resume the conversation;
 * - it prints a prompt and stays up;
 * - `stub-command` in its home, written by a test, makes it leave: `exit` with code 0, `crash`
 *   with code 1 (the file is removed first); `screen:<name>` makes it draw that screen;
 * - `stub-mode` in its home holding `crash-resume` makes every resumed run exit 1 at once; holding
 *   `no-record`, a `--session-id` run writes no transcript (a conversation not written yet);
 * - `switch:<id>` as a `stub-command` writes `<id>`'s transcript: the harness has moved to that
 *   conversation while running, as a `/clear` or an in-session resume moves claude (Issue #2252);
 * - `stub-screen` in its home names the screen each run draws first (`trust`, `ready` or
 *   `unreadable`, from `machine-manager-stub-screens.mjs`) in place of its plain prompt;
 * - `afx:<JSON array of arguments>` as a `stub-command` runs the built `afx` with exactly those
 *   arguments in this terminal, as an agent would (no `--port` is added), under
 *   `port-recorder.mjs`, and writes `{status, stdout, stderr, error, towerPort, ports}` to
 *   `stub-afx.json` in its home, `ports` being every TCP port the command connected to.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STUB_SCREENS } from './machine-manager-stub-screens.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The built `afx` (`pnpm build`), as an agent's PATH would give it. */
const AFX = path.resolve(HERE, '../../../../bin/afx.js');
const PORT_RECORDER = pathToFileURL(path.join(HERE, 'port-recorder.mjs')).href;

const args = process.argv.slice(2);
const cwd = process.cwd();

fs.appendFileSync(
  path.join(cwd, 'stub-runs.jsonl'),
  `${JSON.stringify({
    pid: process.pid,
    args,
    cwd,
    machineManager: process.env.CODEV_MACHINE_MANAGER ?? null,
    architect: process.env.CODEV_ARCHITECT_NAME ?? null,
    towerPort: process.env.CODEV_TOWER_PORT ?? null,
  })}\n`,
);

function readFile(name) {
  try {
    return fs.readFileSync(path.join(cwd, name), 'utf8').trim();
  } catch {
    return '';
  }
}

if (readFile('stub-mode') === 'crash-resume' && args.includes('--resume')) {
  process.stdout.write('stub: cannot resume\r\n');
  process.exit(1);
}

function writeTranscript(sessionId) {
  const encoded = process.platform === 'win32' ? cwd.replace(/[^A-Za-z0-9]/g, '-') : cwd.replace(/[/.]/g, '-');
  const store = path.join(os.homedir(), '.claude', 'projects', encoded);
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, `${sessionId}.jsonl`), '{"type":"stub"}\n');
}

const sessionFlag = args.indexOf('--session-id');
if (sessionFlag !== -1 && readFile('stub-mode') !== 'no-record') writeTranscript(args[sessionFlag + 1]);

function draw(name) {
  const screen = STUB_SCREENS[name];
  if (screen === undefined) throw new Error(`stub: no screen named ${JSON.stringify(name)}`);
  process.stdout.write(screen);
}

const bootScreen = readFile('stub-screen');
if (bootScreen === '') process.stdout.write(`stub machine manager ${process.pid}\r\n> `);
else draw(bootScreen);

setInterval(() => {
  const command = readFile('stub-command');
  if (command === '') return;
  fs.rmSync(path.join(cwd, 'stub-command'), { force: true });
  if (command === 'exit') process.exit(0);
  if (command === 'crash') process.exit(1);
  if (command.startsWith('screen:')) draw(command.slice('screen:'.length));
  if (command.startsWith('switch:')) writeTranscript(command.slice('switch:'.length));
  if (command.startsWith('afx:')) runAfx(JSON.parse(command.slice('afx:'.length)));
}, 100);

function runAfx(args) {
  const portLog = path.join(cwd, 'stub-afx-ports.log');
  fs.rmSync(portLog, { force: true });
  fs.writeFileSync(portLog, '');
  const run = spawnSync(process.execPath, ['--import', PORT_RECORDER, AFX, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, CODEV_TEST_PORT_LOG: portLog, FORCE_COLOR: '0' },
  });
  const result = {
    status: run.status,
    stdout: run.stdout ?? '',
    stderr: run.stderr ?? '',
    error: run.error ? run.error.message : null,
    towerPort: process.env.CODEV_TOWER_PORT ?? null,
    ports: fs.readFileSync(portLog, 'utf8').split('\n').filter((line) => line !== ''),
  };
  // Whole or not at all: the test reads it as soon as it exists.
  const out = path.join(cwd, 'stub-afx.json');
  fs.writeFileSync(`${out}.tmp`, JSON.stringify(result));
  fs.renameSync(`${out}.tmp`, out);
}
