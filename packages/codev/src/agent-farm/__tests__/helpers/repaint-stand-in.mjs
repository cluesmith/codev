// Issue #2210: a stand-in for a program that repaints its screen in place (the shape of an agent
// CLI), so no real agent is ever launched by a test. It draws ONLY when it starts and when its
// terminal's size really changes (Node raises `resize` only then), so nothing but a real redraw
// puts its picture right. Arguments:
//   normal | alt   the normal buffer, erasing the lines it drew last time as Ink does, or the
//                  alternate screen, drawing its panel at fixed rows and touching no others;
//   <file>         where it writes one line per resize it sees, "COLSxROWS".
// The key `g` leaves rows of an "earlier frame" on the screen, as a picture rebuilt from old output
// shows; `q` or 180 seconds end it.
import { appendFileSync } from 'node:fs';

const [mode, log] = process.argv.slice(2);
const out = process.stdout;
const TEXT =
  'The harbour master reads the tide table twice and writes the same four numbers in two books, ' +
  'because the first book went overboard one spring and nobody has trusted a single copy since. ' +
  'The ferry leaves when the second book is dry.';
let drawnLines = 0;

function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

function panel() {
  const cols = out.columns, inner = Math.max(4, cols - 4);
  const row = (text) => `│ ${text.padEnd(inner)} │`;
  return [
    `╭${'─'.repeat(cols - 2)}╮`,
    ...wrap(TEXT, inner).map(row),
    row(`drawn for ${cols}x${out.rows}`),
    `╰${'─'.repeat(cols - 2)}╯`,
    '> ready',
  ];
}

function draw() {
  const lines = panel();
  if (mode === 'alt') {
    out.write(`\x1b[4;1H${lines.join('\r\n')}`);
    return;
  }
  let erase = '';
  for (let i = 0; i < drawnLines; i++) erase += `\x1b[2K${i < drawnLines - 1 ? '\x1b[1A' : '\x1b[G'}`;
  drawnLines = lines.length;
  out.write(erase + lines.join('\n'));
}

function garble() {
  let stale = '\x1b7';
  for (const row of [1, 2, 3, 6]) stale += `\x1b[${row};1H│ a row of an earlier frame ${'~'.repeat(12)} │`;
  out.write(`${stale}\x1b8`);
}

function quit() {
  if (mode === 'alt') out.write('\x1b[?1049l');
  process.exit(0);
}

process.stdin.setRawMode(true);
process.stdin.on('data', (keys) => {
  for (const key of keys.toString()) if (key === 'g') garble(); else if (key === 'q') quit();
});
out.on('resize', () => { appendFileSync(log, `${out.columns}x${out.rows}\n`); draw(); });
if (mode === 'alt') out.write('\x1b[?1049h');
draw();
setTimeout(quit, 180_000);
