// Spec 2202: a stand-in for an Ink-style full-screen agent (the shape of agy, claude, codex), so no
// real agent is ever launched by a test. It draws a frame as wide as the terminal in the NORMAL
// buffer and redraws it in place by erasing the lines it drew last time (cursor up one line at a
// time, as Ink's eraseLines does), on a timer and on SIGWINCH. It reads its size from the PTY, as
// such an app does, and says the size it drew for. A link sits on its own line, for click tests.
// Exits after `secs` seconds (first argument, default 120).
const secs = Number(process.argv[2] || 120);
const text =
  'The quick brown fox jumps over the lazy dog while seven agents argue about whose window ' +
  'gets to decide the size of the terminal they all share and nobody wins the argument cleanly.';
const LINK = 'https://example.invalid/spec-2202-link';
let prevLines = 0;
let tick = 0;

function wrap(s, width) {
  const out = [];
  let line = '';
  for (const word of s.split(' ')) {
    if (line && (line + ' ' + word).length > width) { out.push(line); line = word; }
    else line = line ? line + ' ' + word : word;
  }
  if (line) out.push(line);
  return out;
}

function frame() {
  const cols = process.stdout.columns || 80;
  const rows = process.stdout.rows || 24;
  const inner = Math.max(4, cols - 4);
  const lines = [];
  lines.push('╭' + '─'.repeat(cols - 2) + '╮');
  for (const l of wrap(text, inner)) lines.push('│ ' + l.padEnd(inner) + ' │');
  lines.push('│ ' + `drawn for ${cols}x${rows} tick ${tick}`.padEnd(inner) + ' │');
  lines.push('╰' + '─'.repeat(cols - 2) + '╯');
  lines.push(LINK);
  lines.push('> ' + '-'.repeat(tick % 10));
  let out = '';
  for (let i = 0; i < prevLines; i++) out += '\x1b[2K' + (i < prevLines - 1 ? '\x1b[1A' : '');
  if (prevLines) out += '\x1b[G';
  out += lines.join('\n');
  prevLines = lines.length;
  process.stdout.write(out);
  tick++;
}

frame();
const timer = setInterval(frame, 400);
process.on('SIGWINCH', frame);
setTimeout(() => { clearInterval(timer); process.stdout.write('\n'); process.exit(0); }, secs * 1000);
