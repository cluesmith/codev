#!/usr/bin/env node
// Spec 2320: a stand-in for Claude Code at its "This session belongs to another account" dialog, so no
// real dialog is ever answered by a test. Run under a command named `claude`, so Tower reads its screen
// as Claude Code's. It moves its mark and takes Enter and Esc as the dialog does, "Exit Claude Code"
// included: taken, it leaves. It draws again whenever its terminal's size changes. All accounts are
// invented. With `after:confirm` (or STAND_IN_AFTER=confirm) the last choice leads to the confirming screen
// Claude Code 2.1.348 draws (Issue #2382), its mark on "Go Back"; "Continue" there leads to `STAND_IN_AFTER_CONFIRM`
// (`box` by default), "Go Back" and Esc back to the dialog.
//
// Its folder (`STAND_IN_DIR`, else the working directory) holds, per run:
//   keys.jsonl   one line per input it was given: {t, data, mark, cols, shown}
//   command      written by a test, taken and removed: `dialog`, `box`, `after:<dialog|box|other>` (what
//                the last choice leads to), `account:<address>` (the one logged in), `lag:<ms>` (how long
//                it takes to draw after a key), `screen:<rows as a JSON array>` (drawn as they are).
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.STAND_IN_DIR || process.cwd();
const out = process.stdout;
const STARTED_AS = 'dana@example.org';
let loggedInAs = process.env.STAND_IN_ACCOUNT || 'robin@example.com';
let shown = process.env.STAND_IN_SHOWS || 'dialog';
let after = process.env.STAND_IN_AFTER || 'box';
const afterConfirm = process.env.STAND_IN_AFTER_CONFIRM || 'box';
let lag = 0;
let mark = 0;
let typed = '';
let custom = [];

function wrap(row) {
  const lines = [];
  let line = row;
  while (line.length > out.columns) {
    const at = line.lastIndexOf(' ', out.columns);
    if (at <= 4) break;
    lines.push(line.slice(0, at));
    line = `    ${line.slice(at + 1)}`;
  }
  return [...lines, line];
}

/** Words wrapped to the width two columns in, as Claude Code lays out a dialog's words. */
function paragraph(text) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && 2 + line.length + 1 + word.length > out.columns) {
      lines.push(`  ${line}`);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  return [...lines, `  ${line}`];
}

function rows() {
  const rule = '─'.repeat(out.columns);
  if (shown === 'screen') return custom;
  if (shown === 'confirm') {
    return [
      '⏺ All checks passed.', '', rule,
      ...paragraph(`Continue this session as ${loggedInAs}?`), '',
      ...paragraph(
        'Continuing this conversation in a new account shares its history, including the files that Claude read, with that ' +
        `account. You won't be asked again about sessions started as ${STARTED_AS} while you're logged in as ${loggedInAs}.`,
      ),
      '',
      ...['Continue', 'Go Back'].map((words, i) => `  ${i === mark ? '❯' : ' '} ${words}`),
      '', '', '  enter to confirm · esc to cancel',
    ];
  }
  if (shown === 'box') return ['⏺ All checks passed.', '', rule, `❯ ${typed}`, rule, '  ? for shortcuts'];
  if (shown === 'other') return ['⏺ Something the test does not name.', ''];
  const choices = [
    'Exit Claude Code',
    'Change login',
    `Copy to ${loggedInAs} and continue`,
    `Continue, and don't ask again for ${STARTED_AS} → ${loggedInAs}`,
  ];
  return [
    '⏺ All checks passed.', '', rule,
    '  This session belongs to another account', '',
    `  Started as    ${STARTED_AS}`, `  Logged in as  ${loggedInAs}`, '',
    ...choices.map((words, i) => `  ${i === mark ? '❯' : ' '} ${words}`),
    '', '', '  enter to confirm · esc to exit', '',
  ];
}

function draw() {
  const caret = shown === 'box' ? `\x1b[2A\x1b[${3 + typed.length}G\x1b[?25h` : '\x1b[?25l';
  out.write(`\x1b[H\x1b[2J${rows().flatMap(wrap).join('\r\n')}${caret}`);
}

function take(data) {
  fs.appendFileSync(path.join(dir, 'keys.jsonl'), `${JSON.stringify({ t: Date.now(), data, mark, cols: out.columns, shown })}\n`);
  if (shown === 'box') {
    typed = data.includes('\r') ? '' : typed + data.replace(/\x1b\[20[01]~/g, '');
  } else if (shown === 'dialog') {
    if (data === '\x1b[B') mark = (mark + 1) % 4;
    else if (data === '\x1b[A') mark = (mark + 3) % 4;
    else if (data === '\x1b' || (data === '\r' && mark === 0)) process.exit(0);
    else if (data === '\r') [shown, mark] = mark === 3 ? [after, after === 'confirm' ? 1 : mark] : ['other', mark];
  } else if (shown === 'confirm') {
    if (data === '\x1b[A' || data === '\x1b[B') mark = (mark + 1) % 2;
    else if (data === '\x1b') [shown, mark] = ['dialog', 0];
    else if (data === '\r') [shown, mark] = mark === 0 ? [afterConfirm, 0] : ['dialog', 0];
  }
  setTimeout(draw, lag);
}

function command() {
  const file = path.join(dir, 'command');
  let what;
  try {
    what = fs.readFileSync(file, 'utf8').trim();
  } catch {
    return;
  }
  if (what === '') return;
  fs.rmSync(file, { force: true });
  const [name, value] = [what.split(':')[0], what.slice(what.indexOf(':') + 1)];
  if (name === 'after') after = value;
  else if (name === 'account') loggedInAs = value;
  else if (name === 'lag') lag = Number(value);
  else if (name === 'screen') [shown, custom] = ['screen', JSON.parse(value)];
  else [shown, mark, typed] = [name, 0, ''];
  draw();
}

process.stdin.setRawMode?.(true);
process.stdin.on('data', (chunk) => take(chunk.toString('utf8')));
out.on('resize', draw);
setInterval(command, 50);
setTimeout(() => process.exit(0), 300_000).unref();
draw();
