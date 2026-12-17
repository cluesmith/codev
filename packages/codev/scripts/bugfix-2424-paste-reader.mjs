#!/usr/bin/env node
/**
 * Issue #2424 — a stand-in reader for a long `afx send`, in place of Claude Code.
 *
 * Run by `bugfix-2424-long-paste-harness.mts` in a terminal of a throwaway Tower, through a
 * wrapper named `claude` so Tower's render gate reads it with Claude Code's profile. It:
 *
 *   - turns bracketed paste on (`ESC[?2004h`), as Claude Code does;
 *   - draws a clean Claude Code input box, so the gate lets a message through; on SIGUSR1, an
 *     occupied box for `--busy-ms`, then a clean one (the send is held `busy`, then delivered);
 *   - reads its input SLOWLY: one read, then `--read-delay-ms` before the next, so the
 *     pseudo-terminal's input queue fills and the writer behind it has to wait;
 *   - appends every byte it reads to `<out>.raw`, and one line per read to `<out>.reads.jsonl`
 *     (time and size), for the harness to compare byte for byte;
 *   - draws a paste's placard when the paste closes, and the frame's first line when Enter
 *     submits it, so Tower's echo check has what Claude Code would show.
 *
 * It parses nothing it does not need: the harness does the comparison, from the raw file.
 */

import { openSync, read, writeFileSync, writeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const OUT = arg('out', '');
if (!OUT) {
  process.stderr.write('bugfix-2424-paste-reader: --out <file prefix> is required\n');
  process.exit(2);
}
const READ_DELAY_MS = Number(arg('read-delay-ms', '0'));
const READ_BYTES = Number(arg('read-bytes', '65536'));
const BUSY_MS = Number(arg('busy-ms', '0'));

const ESC = '\x1b';
const RULE = '─'.repeat(60);
const CLEAR = `${ESC}[2J${ESC}[H`;
/** A clean Claude Code box: the marker and a dim placeholder only (what the gate reads as empty). */
const CLEAN_BOX = `❯ ${ESC}[2mTry "fix the flaky test"${ESC}[0m\r\n${RULE}\r\n`;
/** An occupied box: a half-typed draft at normal intensity (the gate holds `busy`). */
const DRAFT_BOX = `❯ ${ESC}[0mhalf a draft here\r\n${RULE}\r\n${ESC}[1;20H`;

const raw = openSync(`${OUT}.raw`, 'a');
const reads = openSync(`${OUT}.reads.jsonl`, 'a');

const out = (s) => writeSync(1, s);

// Raw mode on the terminal itself, without opening a Node TTY stream: a stream reads ahead into
// its own buffer, so pausing it would not make the reader slow where the writer can feel it.
const stty = spawnSync('stty', ['raw', '-echo'], { stdio: ['inherit', 'ignore', 'inherit'] });
if (stty.status !== 0) {
  process.stderr.write('bugfix-2424-paste-reader: stty raw -echo failed\n');
  process.exit(2);
}

out(`${ESC}[?2004h`);
let transcript = '';
const draw = (box) => out(`${CLEAR}${transcript}${box}`);

draw(CLEAN_BOX);
writeFileSync(`${OUT}.pid`, String(process.pid));

// SIGUSR1: an occupied box for --busy-ms, then a clean one again (a delivery that finds it is
// held `busy`, then goes in once the box is clean, as in the field).
process.on('SIGUSR1', () => {
  draw(DRAFT_BOX);
  setTimeout(() => draw(CLEAN_BOX), BUSY_MS);
});

// Just enough of the input's shape to draw what Claude Code draws: inside a paste or not, the
// paste's first line, and how many pastes there have been.
let pending = '';
let inPaste = false;
let pastes = 0;
let firstLine = null;
let lines = 0;

function take(text) {
  pending += text;
  for (;;) {
    if (inPaste) {
      const end = pending.indexOf(`${ESC}[201~`);
      const body = end === -1 ? pending : pending.slice(0, end);
      if (firstLine === null) {
        const cr = body.indexOf('\r');
        if (cr !== -1) firstLine = body.slice(0, cr);
      }
      if (end === -1) {
        // Keep a possible marker's start for the next read.
        lines += (pending.slice(0, Math.max(0, pending.length - 6)).match(/\r/g) ?? []).length;
        pending = pending.slice(Math.max(0, pending.length - 6));
        return;
      }
      lines += (body.match(/\r/g) ?? []).length;
      if (firstLine === null) firstLine = body;
      pending = pending.slice(end + 6);
      inPaste = false;
      pastes++;
      draw(`❯ [Pasted text #${pastes} +${lines} lines]\r\n${RULE}\r\n`);
      continue;
    }
    const begin = pending.indexOf(`${ESC}[200~`);
    const enter = pending.indexOf('\r');
    if (enter !== -1 && (begin === -1 || enter < begin)) {
      // Enter outside a paste submits the box.
      if (firstLine !== null) transcript = `> ${Buffer.from(firstLine.slice(0, 100), 'latin1').toString('utf8')}\r\n\r\n`;
      firstLine = null;
      lines = 0;
      pending = pending.slice(enter + 1);
      draw(CLEAN_BOX);
      continue;
    }
    if (begin === -1) {
      pending = pending.slice(Math.max(0, pending.length - 6));
      return;
    }
    pending = pending.slice(begin + 6);
    inPaste = true;
  }
}

// One read at a time, off the event loop (so SIGUSR1 and the timers still run), then
// --read-delay-ms before the next: the pseudo-terminal's input queue fills meanwhile.
const buf = Buffer.alloc(READ_BYTES);
function readNext() {
  read(0, buf, 0, buf.length, null, (err, n) => {
    if (err) {
      if (err.code === 'EAGAIN') { setTimeout(readNext, 1); return; }
      process.exit(0); // EIO: the terminal closed
    }
    if (n === 0) process.exit(0);
    writeSync(raw, buf, 0, n);
    writeSync(reads, `${JSON.stringify({ t: Date.now(), n })}\n`);
    take(buf.subarray(0, n).toString('latin1'));
    if (READ_DELAY_MS > 0) setTimeout(readNext, READ_DELAY_MS);
    else setImmediate(readNext);
  });
}
readNext();
