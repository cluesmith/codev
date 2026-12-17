#!/usr/bin/env node
/**
 * Issue #2427: a stand-in for codex's input line, run under a real pty by
 * `bugfix-2427-standin-delivery.test.ts`. It draws codex's screen shape (the `›` input box, dim
 * placeholder, an indented `gpt-` status line under it, a `Working (… esc to interrupt)` line while a
 * turn runs) and reads input the way a terminal app does: raw bytes, bracketed paste, Enter, Esc.
 *
 * One mode per way a message Tower wrote can be left on the line:
 *
 *   --mode drop-enter     takes the text and ignores every Enter: the message stays on the line.
 *   --mode queue-restore  starts with a turn running. An Enter mid-turn moves the line's text to a
 *                         queue shown above the box and empties the box; Esc ends the turn and
 *                         puts the queued text back on the line (what codex does with messages it
 *                         had not yet run when a turn is interrupted, and did not resubmit).
 *   --mode burst          codex's paste-burst rule: an Enter that comes within 120 ms of plain
 *                         text arriving fast is a newline, not a submit. A bracketed paste ends the
 *                         window, and a submitted line goes into the transcript.
 *
 *   --ctrl-c keep         Ctrl+C leaves the line's text where it is (by default it clears the line,
 *                         as codex's does on a line with text): for an interrupt whose Ctrl+C did not
 *                         clear the box.
 *
 * No dependencies, no files, no network: it only reads stdin and draws on stdout.
 */

const mode = process.argv[process.argv.indexOf('--mode') + 1];
if (!['drop-enter', 'queue-restore', 'burst'].includes(mode)) {
  process.stderr.write(`unknown --mode ${mode}\n`);
  process.exit(2);
}

const BURST_WINDOW_MS = 120;
const ctrlCKeeps = process.argv.includes('--ctrl-c') && process.argv[process.argv.indexOf('--ctrl-c') + 1] === 'keep';
const transcript = ['Stand-in for issue #2427 (' + mode + ')'];
let box = '';
let queued = [];
let turnRunning = mode === 'queue-restore';
let lastPlainAt = 0;
let pasting = false;
let pending = '';

function draw() {
  const rows = process.stdout.rows || 24;
  const out = [];
  for (const line of transcript.slice(-(rows - 12))) out.push(line);
  out.push('');
  for (const q of queued) out.push(`  ↳ queued: ${q.split('\n', 1)[0]}`);
  if (turnRunning) out.push('• Working (3s • esc to interrupt)');
  out.push('');
  const boxLines = box === '' ? [] : box.split('\n');
  if (boxLines.length === 0) out.push('› \x1b[2mAsk the stand-in to do anything\x1b[22m');
  else boxLines.forEach((line, i) => out.push(`${i === 0 ? '› ' : '  '}${line}`));
  out.push('');
  out.push('  gpt-standin low · ~/standin');
  let frame = '\x1b[?25l\x1b[H\x1b[2J';
  const start = Math.max(1, rows - out.length + 1);
  out.forEach((line, i) => { frame += `\x1b[${start + i};1H${line}`; });
  // The cursor, shown, at the end of the box's text, as codex leaves it.
  // The box's last row sits above the blank row and the status line.
  const lastBoxRow = start + out.length - 3;
  const lastText = boxLines.length === 0 ? '' : boxLines[boxLines.length - 1];
  frame += `\x1b[${lastBoxRow};${3 + lastText.length}H\x1b[?25h`;
  process.stdout.write(frame);
}

function submit() {
  if (box === '') return;
  if (mode === 'drop-enter') return;
  if (mode === 'burst' && Date.now() - lastPlainAt < BURST_WINDOW_MS) {
    box += '\n';
    return;
  }
  if (turnRunning) {
    queued.push(box);
  } else {
    transcript.push(`› ${box.split('\n', 1)[0]}`, '• (submitted)');
  }
  box = '';
}

function escape() {
  if (!turnRunning) return;
  turnRunning = false;
  transcript.push('■ Conversation interrupted');
  if (queued.length > 0) {
    box = [...queued, box].filter((t) => t !== '').join('\n');
    queued = [];
  }
}

function feed(chunk) {
  pending += chunk;
  while (pending.length > 0) {
    if (pasting) {
      const end = pending.indexOf('\x1b[201~');
      if (end === -1) { box += pending.replace(/\r/g, '\n'); pending = ''; break; }
      box += pending.slice(0, end).replace(/\r/g, '\n');
      pending = pending.slice(end + 6);
      pasting = false;
      lastPlainAt = 0;
      continue;
    }
    if (pending.startsWith('\x1b[200~')) { pasting = true; pending = pending.slice(6); continue; }
    if (pending === '\x1b') { escape(); pending = ''; break; }
    if (pending.startsWith('\x1b')) {
      if (pending.length < 6 && '\x1b[200~'.startsWith(pending)) break; // a paste marker split across reads
      pending = pending.slice(1);
      continue;
    }
    const ch = pending[0];
    pending = pending.slice(1);
    if (ch === '\r') submit();
    else if (ch === '\x03') { if (!ctrlCKeeps) box = ''; }
    else if (ch === '\n') box += '\n';
    else if (ch >= ' ') { box += ch; lastPlainAt = Date.now(); }
  }
  draw();
}

process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', feed);
process.stdout.on('resize', draw);
draw();
