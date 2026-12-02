#!/usr/bin/env node
/**
 * Spec 2041: a stub Site Manager harness for the e2e tests, run as
 * `CODEV_TOWER_SITE_MANAGER_COMMAND="<node> <this file>"`. Tower detects no harness from that
 * command, so it gives the stub claude's arguments (`--session-id <id>` and the role on a fresh
 * launch, `--resume <id>` on a resume), and the stub stands in for claude:
 *
 * - each run appends `{pid, args, cwd, siteManager, architect, towerPort}` as a line to
 *   `stub-runs.jsonl` in its working directory (the Site Manager's home);
 * - on `--session-id <id>` it writes the transcript claude would, under
 *   `$HOME/.claude/projects/<encoded cwd>/<id>.jsonl`, so Tower can resume the conversation;
 * - it prints a prompt and stays up;
 * - `stub-command` in its home, written by a test, makes it leave: `exit` with code 0, `crash`
 *   with code 1 (the file is removed first); `screen:<name>` makes it draw that screen;
 * - `stub-mode` in its home holding `crash-resume` makes every resumed run exit 1 at once;
 * - `stub-screen` in its home names the screen each run draws first (`trust`, `ready` or
 *   `unreadable`, from `site-manager-stub-screens.mjs`) in place of its plain prompt.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STUB_SCREENS } from './site-manager-stub-screens.mjs';

const args = process.argv.slice(2);
const cwd = process.cwd();

fs.appendFileSync(
  path.join(cwd, 'stub-runs.jsonl'),
  `${JSON.stringify({
    pid: process.pid,
    args,
    cwd,
    siteManager: process.env.CODEV_SITE_MANAGER ?? null,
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

const sessionFlag = args.indexOf('--session-id');
if (sessionFlag !== -1) {
  const encoded = process.platform === 'win32' ? cwd.replace(/[^A-Za-z0-9]/g, '-') : cwd.replace(/[/.]/g, '-');
  const store = path.join(os.homedir(), '.claude', 'projects', encoded);
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, `${args[sessionFlag + 1]}.jsonl`), '{"type":"stub"}\n');
}

function draw(name) {
  const screen = STUB_SCREENS[name];
  if (screen === undefined) throw new Error(`stub: no screen named ${JSON.stringify(name)}`);
  process.stdout.write(screen);
}

const bootScreen = readFile('stub-screen');
if (bootScreen === '') process.stdout.write(`stub site manager ${process.pid}\r\n> `);
else draw(bootScreen);

setInterval(() => {
  const command = readFile('stub-command');
  if (command === '') return;
  fs.rmSync(path.join(cwd, 'stub-command'), { force: true });
  if (command === 'exit') process.exit(0);
  if (command === 'crash') process.exit(1);
  if (command.startsWith('screen:')) draw(command.slice('screen:'.length));
}, 100);
