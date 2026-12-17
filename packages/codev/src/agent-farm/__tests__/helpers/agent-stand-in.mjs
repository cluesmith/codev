#!/usr/bin/env node
/**
 * Spec 2178: a stand-in for an agent program (`agy`, `codex`, `claude`), run in place of the real one
 * by the launch-profile e2e suites. Never the real CLI: it makes no model call and opens nothing.
 *
 *   node agent-stand-in.mjs <state dir> <name> <arguments…>
 *
 * - Each run appends `{ name, argv, cwd, pid, architect }` to `<state dir>/runs.jsonl`
 *   (`architect` is `CODEV_ARCHITECT_NAME`, null outside an architect terminal).
 * - `--version` answers and exits 0. A non-interactive subcommand (`exec`, `auth`, `login`, `usage`)
 *   exits 1 with nothing on stdout, so a sign-in or quota check reads it as not checked.
 * - `features list`, after any `-c key=value` options, answers and exits 0, as Codex does: Codev's
 *   update-check probe (`-c check_for_update_on_startup=false features list`, issue #2417) reads
 *   that as Codex taking the key.
 * - Otherwise it draws the program's empty composer, so the mailbox's render gate sees an empty
 *   prompt (agy's as its screen profile reads it: a palette-12 `>` with the cursor on its row,
 *   between rule lines; claude's: a `❯` with a dim placeholder, between rule lines), and reads its
 *   terminal raw, without echo.
 * - Each submitted line (ended by Enter) is appended to `<state dir>/input.jsonl` as
 *   `{ name, architect, text }`, and the composer is drawn again, empty.
 * - A line `/exit-clean` exits 0 and a line `/crash` exits 1, which drive Tower's clean-exit rerun
 *   and crash relaunch. The same two words written to `<state dir>/command-<architect>` act at once
 *   (the file is removed), for a test that cannot type into the terminal.
 */

import fs from 'node:fs';
import path from 'node:path';

const [stateDir, name, ...argv] = process.argv.slice(2);
const architect = process.env.CODEV_ARCHITECT_NAME ?? null;

function append(file, record) {
  fs.appendFileSync(path.join(stateDir, file), `${JSON.stringify(record)}\n`);
}

append('runs.jsonl', { name, argv, cwd: process.cwd(), pid: process.pid, architect });

if (argv[0] === '--version') {
  process.stdout.write(`${name} stand-in 0.0.0\n`);
  process.exit(0);
}
if (['exec', 'auth', 'login', 'usage'].includes(argv[0])) {
  process.exit(1);
}
let subcommand = 0;
while (argv[subcommand] === '-c' && subcommand + 1 < argv.length) subcommand += 2;
if (argv[subcommand] === 'features' && argv[subcommand + 1] === 'list') {
  process.stdout.write(`${name} stand-in: no features\n`);
  process.exit(0);
}

const RULE = '─'.repeat(60);
const GRAY = '\x1b[90m';
const RESET = '\x1b[m';

/** The empty composer, the cursor left where the program's own TUI leaves it. */
function drawComposer() {
  if (name === 'agy') {
    // Rows: 1 banner, 2 blank, 3 rule, 4 composer, 5 rule, 6 hint. The cursor rests on row 4, col 3.
    process.stdout.write(
      '\x1b[2J\x1b[H'
      + `  ${GRAY}agy stand-in${RESET}\r\n`
      + '\r\n'
      + `${GRAY}${RULE}${RESET}\r\n`
      + `\x1b[94m>${RESET} ${GRAY}Accept-edits mode: stand-in${RESET}\r\n`
      + `${GRAY}${RULE}${RESET}\r\n`
      + `${GRAY}? for shortcuts${RESET}`
      + '\x1b[4;3H',
    );
    return;
  }
  if (name === 'claude') {
    // Rows: 1 banner, 2 rule, 3 composer, 4 rule. The cursor rests on row 3, col 3.
    process.stdout.write(`\x1b[2J\x1b[H${name} stand-in\r\n${RULE}\r\n❯ \x1b[2mTry "hello"\x1b[22m\r\n${RULE}\x1b[3;3H`);
    return;
  }
  process.stdout.write(`\x1b[2J\x1b[H${name} stand-in\r\n> `);
}

function leave(word) {
  process.exit(word === '/crash' ? 1 : 0);
}

drawComposer();

if (process.stdin.isTTY) process.stdin.setRawMode(true);
let pending = '';
process.stdin.on('data', (chunk) => {
  pending += chunk.toString('utf8');
  let end;
  while ((end = pending.search(/[\r\n]/)) !== -1) {
    // Bracketed-paste markers are the terminal's, not the text's.
    const text = pending.slice(0, end).replace(/\x1b\[20[01]~/g, '');
    pending = pending.slice(end + 1);
    if (text === '') continue;
    append('input.jsonl', { name, architect, text });
    if (text.trim() === '/crash' || text.trim() === '/exit-clean') leave(text.trim());
    drawComposer();
  }
});
process.stdin.on('end', () => process.exit(0));

const commandFile = path.join(stateDir, `command-${architect ?? name}`);
setInterval(() => {
  let word;
  try {
    word = fs.readFileSync(commandFile, 'utf8').trim();
  } catch {
    return;
  }
  fs.rmSync(commandFile, { force: true });
  if (word === '/crash' || word === '/exit-clean') leave(word);
}, 100);
