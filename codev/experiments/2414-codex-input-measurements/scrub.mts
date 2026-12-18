/**
 * Spec 2414: turn `measure.mts`'s local output into the results this folder commits, with nothing of the
 * machine, the account or other sessions in them.
 *
 * Takes:  --run <dir> (the box, turn and approval sessions), --edges <dir> (the session with the popup), any
 *         number of --session <name>=<dir> (one session each, written under <name>), and --out <dir>.
 * Writes: raw-<session>.jsonl.gz (the bytes both ways, as recorded), screens.json (every snapshot),
 *         records.json (each session's record cut to its timeline and the texts this experiment wrote).
 *
 * Scrubbed, at the same length so the replayed screens keep their layout: the per-user part of the OS temp
 * folder, the user name in a home path, and every UUID (session and turn ids). Cut whole: the frames of
 * Codex's `@` popup, which lists the account's other sessions with their folders, and the rows above the box
 * in the two snapshots that show it. Records keep no developer or environment message, no settings, no
 * tool list: only each event's kind and time, and the user and agent texts.
 *
 * Fails, writing nothing, if anything scrubbed is still found in what it would write.
 *
 * Run: node --experimental-strip-types scrub.mts --run <dir> --edges <dir> \
 *        --session extra=<dir> --session images=<dir> --session early=<dir> \
 *        --session slash-1=<dir> --session slash-2=<dir> --out <dir>
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/** The headless terminal codev's own screen mirror uses, from its package. */
const LIB = resolvePath(dirname(fileURLToPath(import.meta.url)), '../../../packages/codev');
const { Terminal } = createRequire(join(LIB, 'package.json'))('@xterm/headless') as typeof import('@xterm/headless');

function arg(name: string): string {
  const at = process.argv.indexOf(`--${name}`);
  const value = at >= 0 ? process.argv[at + 1] : undefined;
  if (value === undefined) throw new Error(`--${name} <dir> is required`);
  return value;
}

const RUN = arg('run');
const EDGES = arg('edges');
const OUT = arg('out');

/** Each `--session <name>=<dir>`: a directory `measure.mts` wrote for one session, and the name it is kept under. */
const MORE: Array<{ name: string; dir: string }> = [];
process.argv.forEach((value, at) => {
  if (value !== '--session') return;
  const pair = process.argv[at + 1] ?? '';
  const eq = pair.indexOf('=');
  if (eq <= 0) throw new Error(`--session wants <name>=<dir>, got "${pair}"`);
  MORE.push({ name: pair.slice(0, eq), dir: pair.slice(eq + 1) });
});

// --- what is scrubbed ---

/** The per-user folder of macOS's temp path (`/var/folders/<2>/<this>/T`). */
const tempParts = realpathSync(tmpdir()).split('/');
const foldersAt = tempParts.indexOf('folders');
if (foldersAt < 0 || tempParts.length < foldersAt + 3) throw new Error(`unexpected temp folder: ${tmpdir()}`);
const TEMP_USER = tempParts[foldersAt + 2];
const USER = userInfo().username;
const HOST = hostname().replace(/\.local$/u, '');
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu;

/**
 * Every piece of the temp folder's per-user part of 6 characters or more, longest first: Codex's renderer
 * redraws only the cells that changed, so a path can reach the terminal in parts.
 */
const TEMP_RUNS: string[] = [];
for (let length = TEMP_USER.length; length >= 6; length -= 1) {
  for (let i = 0; i + length <= TEMP_USER.length; i += 1) TEMP_RUNS.push(TEMP_USER.slice(i, i + length));
}

function scrub(text: string): string {
  let out = text;
  for (const run of TEMP_RUNS) if (out.includes(run)) out = out.split(run).join('x'.repeat(run.length));
  return out
    .split(`/Users/${USER}`).join(`/Users/${'x'.repeat(USER.length)}`)
    .replace(UUID, id => id.replace(/[0-9a-f]/gu, '0'));
}

/** Every 8-character piece of the temp folder's per-user part, any of which would identify it. */
const TEMP_PIECES = Array.from({ length: TEMP_USER.length - 7 }, (_, i) => TEMP_USER.slice(i, i + 8));

function leaks(text: string, extra: readonly string[]): string[] {
  const found: string[] = [];
  for (const piece of TEMP_PIECES) if (text.includes(piece)) found.push(`temp folder piece ${piece}`);
  if (text.includes(`/Users/${USER}`)) found.push('home path');
  if (HOST.length >= 4 && text.toLowerCase().includes(HOST.toLowerCase())) found.push('host name');
  if (new RegExp(UUID.source, 'u').test(text)) found.push('a UUID');
  for (const words of extra) if (words.length >= 6 && text.includes(words)) found.push(`other session: ${words}`);
  return found;
}

// --- raw logs ---

interface RawEvent {
  t: number;
  o?: string;
  i?: string;
  who?: string;
  key?: string;
  mark?: string;
  start?: unknown;
  end?: unknown;
  resize?: unknown;
  cut?: string;
}

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as T);
}

/** Bytes as a string of the same length, one char per byte: ASCII edits keep every other byte as it was. */
const bytesOf = (data: string): string => Buffer.from(data, 'base64').toString('latin1');
const fromBytes = (bytes: string): string => Buffer.from(bytes, 'latin1').toString('base64');
const unb64 = (data: string): string => Buffer.from(data, 'base64').toString('utf8');

/** A terminal byte stream in tokens: OSC, CSI, other escapes, one control byte, or a run of printable bytes. */
const TOKEN = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?:<>=]*[ -/]*[@-~]|\x1b[@-_]|[\x00-\x1f\x7f]|[^\x00-\x1f\x1b\x7f]+/gu;

/** A printable run waiting for its frame to end, when what its cells became can be read off the screen. */
interface PendingRun {
  tokens: string[];
  index: number;
  row: number;
  /** For each byte of the run, its cell's column, or -1 for a UTF-8 continuation byte. */
  columns: number[];
}

/**
 * The output of one session with every cell that shows the temp folder's per-user part written as `x`.
 * Codex's renderer redraws only the cells that changed, so the path reaches the terminal whole at first and
 * in fragments after: the output is replayed through a headless terminal, and at each frame's end the cells
 * the screen shows the path in are known, and so are the bytes that wrote them.
 */
async function scrubOutput(events: RawEvent[], cols: number, rows: number): Promise<Map<RawEvent, string>> {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
  const written = (data: string): Promise<void> => new Promise(done => term.write(Buffer.from(data, 'latin1'), done));
  const out = new Map<RawEvent, string[]>();
  let pending: PendingRun[] = [];
  let syncOpen = false;
  const resolve = (): void => {
    const buffer = term.buffer.active;
    for (const run of pending) {
      const text = buffer.getLine(buffer.viewportY + run.row)?.translateToString(false) ?? '';
      const shown = new Set<number>();
      for (let at = text.indexOf(TEMP_USER); at >= 0; at = text.indexOf(TEMP_USER, at + 1)) {
        for (let col = at; col < at + TEMP_USER.length; col += 1) shown.add(col);
      }
      if (shown.size === 0) continue;
      const bytes = [...run.tokens[run.index]];
      run.columns.forEach((col, i) => {
        if (col >= 0 && shown.has(col) && bytes[i] < '\x80') bytes[i] = 'x';
      });
      run.tokens[run.index] = bytes.join('');
    }
    pending = [];
  };
  for (const event of events) {
    if (event.resize !== undefined) {
      const size = event.resize as { cols: number; rows: number };
      term.resize(size.cols, size.rows);
    }
    if (event.o === undefined) continue;
    const tokens = bytesOf(event.o).match(TOKEN) ?? [];
    out.set(event, tokens);
    let queued = '';
    for (const [index, token] of tokens.entries()) {
      const printable = !token.startsWith('\x1b') && !(token.length === 1 && (token < ' ' || token === '\x7f'));
      if (!printable) {
        queued += token;
        if (token === '\x1b[?2026h') syncOpen = true;
        if (token === '\x1b[?2026l') {
          await written(queued);
          queued = '';
          syncOpen = false;
          resolve();
        }
        continue;
      }
      await written(queued);
      queued = '';
      const buffer = term.buffer.active;
      let col = buffer.cursorX;
      const columns = [...token].map(byte => (byte >= '\x80' && byte < '\xc0' ? -1 : col++));
      pending.push({ tokens, index, row: buffer.cursorY, columns });
      queued = token;
    }
    await written(queued);
    if (!syncOpen) resolve();
  }
  resolve();
  term.dispose();
  return new Map([...out].map(([event, tokens]) => [event, fromBytes(scrub(tokens.join('')))]));
}

/** One raw log scrubbed; output between `cut.from` and `cut.to` is dropped, kept as one `cut` event. */
async function scrubRaw(events: RawEvent[], cut: { from: number; to: number; why: string } | null): Promise<RawEvent[]> {
  const start = events.find(e => e.start !== undefined)?.start as { cols: number; rows: number } | undefined;
  if (start === undefined) throw new Error('a raw log with no start');
  const kept = events.filter(e => !(cut !== null && e.o !== undefined && e.t >= cut.from && e.t <= cut.to));
  const output = await scrubOutput(kept, start.cols, start.rows);
  const out: RawEvent[] = [];
  let cutWritten = false;
  for (const event of events) {
    if (!kept.includes(event)) {
      if (!cutWritten && cut !== null) out.push({ t: event.t, cut: cut.why });
      cutWritten = true;
      continue;
    }
    const copy: RawEvent = { ...event };
    if (copy.o !== undefined) copy.o = output.get(event);
    if (copy.i !== undefined) copy.i = fromBytes(scrub(bytesOf(copy.i)));
    if (copy.start !== undefined) copy.start = JSON.parse(scrub(JSON.stringify(copy.start)));
    out.push(copy);
  }
  return out;
}

function rawText(events: RawEvent[]): string {
  return events.map(e => (e.o !== undefined ? unb64(e.o) : '') + (e.i !== undefined ? unb64(e.i) : '') + JSON.stringify({ ...e, o: undefined, i: undefined })).join('\n');
}

// --- snapshots ---

interface Snap {
  session: string;
  step: string;
  lines: string[];
  [key: string]: unknown;
}

const POPUP_STEPS = new Set(['at-word-pasted', 'at-word-before-ctrl-u-1']);
const POPUP_WHY = "Codex's @ popup was open here: it lists the account's other sessions and their folders, so its frames are left out";

/**
 * The words of the at-word snapshots above the box's top rule that the screen before the popup did not show:
 * the popup's, which must not appear anywhere.
 */
function popupWords(snaps: Snap[]): string[] {
  const before = snaps.find(s => s.step === 'startup-idle')?.lines.join('\n');
  if (before === undefined) throw new Error('no startup snapshot in the edges session');
  const words = new Set<string>();
  for (const snap of snaps.filter(s => POPUP_STEPS.has(s.step))) {
    const rule = snap.lines.findLastIndex((line, i) => /^─{20,}/u.test(line) && i < snap.lines.findLastIndex(l => l.startsWith('› ')));
    for (const line of snap.lines.slice(0, Math.max(rule, 0))) {
      for (const part of line.split(/\s{2,}/u)) {
        const text = part.trim();
        if (text.length >= 6 && !before.includes(text)) words.add(text);
      }
    }
  }
  return [...words];
}

function scrubSnap(snap: Snap): Snap {
  const copy = JSON.parse(scrub(JSON.stringify(snap))) as Snap;
  // Trailing blanks carry nothing: each row and its dim mask end at their last mark.
  copy.lines = copy.lines.map(line => line.trimEnd());
  // A dim mask row with no dim cell says nothing either: kept empty.
  if (Array.isArray(copy.dims)) copy.dims = (copy.dims as string[]).map(row => (row.includes('d') ? row.trimEnd() : ''));
  if (!POPUP_STEPS.has(snap.step)) return copy;
  const rule = copy.lines.findLastIndex((line, i) => /^─{20,}/u.test(line) && i < copy.lines.findLastIndex(l => l.startsWith('› ')));
  copy.lines = copy.lines.map((line, i) => (i < rule ? '' : line));
  copy.cut = POPUP_WHY.replace('its frames are', 'the rows above the box are');
  return copy;
}

// --- records ---

interface RecordLine {
  timestamp?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

/** A record cut to its timeline: each line's kind and ms from the first, and the user and agent texts. */
function timeline(path: string): unknown[] {
  const lines = readJsonl<RecordLine>(path);
  const first = Date.parse(lines.find(l => l.timestamp)?.timestamp ?? '');
  const turns = new Map<string, string>();
  const turnName = (id: unknown): string | undefined => {
    if (typeof id !== 'string') return undefined;
    if (!turns.has(id)) turns.set(id, `turn ${turns.size + 1}`);
    return turns.get(id);
  };
  return lines.map(line => {
    const payload = line.payload ?? {};
    const kind = typeof payload.type === 'string' ? payload.type : undefined;
    const at = line.timestamp ? Date.parse(line.timestamp) - first : undefined;
    const entry: Record<string, unknown> = { at, type: line.type, kind };
    const turn = turnName(payload.turn_id);
    if (turn) entry.turn = turn;
    if (typeof payload.reason === 'string') entry.reason = payload.reason;
    if (line.type === 'event_msg' && kind === 'item_completed') {
      const item = (payload.item ?? {}) as Record<string, unknown>;
      entry.item = item.type;
      if (item.type === 'UserMessage' || item.type === 'AgentMessage') {
        entry.content = (item.content as Record<string, unknown>[]).map(part =>
          part.type === 'local_image' ? { type: 'local_image', path: '(a copy Codex made of the pasted image)' } : { type: part.type, text: part.text, text_elements: part.text_elements },
        );
      }
    }
    if (line.type === 'response_item' && kind === 'message') {
      entry.role = payload.role;
      if (payload.role !== 'user' && payload.role !== 'assistant') return entry;
      const parts = (payload.content as Record<string, unknown>[] | undefined) ?? [];
      const texts = parts.map(part => (typeof part.text === 'string' ? part.text : `(${String(part.type)})`));
      // Codex's own context messages (environment, instructions) are user-role too: kept by kind only.
      if (texts.some(text => text.startsWith('<'))) return { ...entry, text: '(context Codex adds: left out)' };
      entry.text = texts.join('');
    }
    return entry;
  });
}

// --- write ---

interface Results {
  summary: { sessions: string[] };
  snaps: Snap[];
}
const results = (dir: string): Results => JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8')) as Results;
const lines = (events: RawEvent[]): string => events.map(e => JSON.stringify(e)).join('\n') + '\n';

const runSnaps = results(RUN).snaps;
const edgeSnaps = results(EDGES).snaps;
const popup = popupWords(edgeSnaps);
if (popup.length === 0) throw new Error('found no popup rows to keep out: refusing to guess');

const edgesRaw = readJsonl<RawEvent>(join(EDGES, 'raw-edges.jsonl'));
const atPaste = edgesRaw.find(e => e.who === 'tower' && e.i !== undefined && unb64(e.i).includes('@READ'));
const atClosed = edgesRaw.find(e => e.mark === 'at-word-before-ctrl-u-2');
if (!atPaste || !atClosed) throw new Error('could not find the @ popup in the edges log');

const files = new Map<string, string>();
const snaps: Snap[] = [...runSnaps, ...edgeSnaps];
const records: Record<string, unknown> = {};
for (const session of ['box', 'turn', 'approval']) {
  files.set(`raw-${session}.jsonl`, lines(await scrubRaw(readJsonl<RawEvent>(join(RUN, `raw-${session}.jsonl`)), null)));
  records[session] = timeline(join(RUN, `record-${session}.jsonl`));
}
files.set('raw-edges.jsonl', lines(await scrubRaw(edgesRaw, { from: atPaste.t, to: atClosed.t, why: POPUP_WHY })));
for (const { name, dir } of MORE) {
  const found = results(dir);
  const session = found.summary.sessions[0];
  if (found.summary.sessions.length !== 1 || session === undefined) throw new Error(`${dir}: one session per --session`);
  files.set(`raw-${name}.jsonl`, lines(await scrubRaw(readJsonl<RawEvent>(join(dir, `raw-${session}.jsonl`)), null)));
  snaps.push(...found.snaps.map(snap => ({ ...snap, session: name })));
  if (existsSync(join(dir, `record-${session}.jsonl`))) records[name] = timeline(join(dir, `record-${session}.jsonl`));
}
// One snapshot per line: a diff of a re-run reads snapshot by snapshot.
files.set('screens.json', `{"snaps": [\n${snaps.map(scrubSnap).map(s => JSON.stringify(s)).join(',\n')}\n]}\n`);
files.set('records.json', JSON.stringify(records, null, 1) + '\n');

const problems: string[] = [];
for (const [name, text] of files) {
  const decoded = name.startsWith('raw-') ? rawText(text.split('\n').filter(Boolean).map(l => JSON.parse(l) as RawEvent)) : text;
  for (const leak of leaks(decoded, popup)) problems.push(`${name}: ${leak}`);
}
if (problems.length > 0) throw new Error(`not written, still found:\n  ${problems.join('\n  ')}`);

mkdirSync(OUT, { recursive: true });
for (const [name, text] of files) {
  if (name.startsWith('raw-')) writeFileSync(join(OUT, `${name}.gz`), gzipSync(text, { level: 9 }));
  else writeFileSync(join(OUT, name), text);
}
console.log(`written to ${OUT}: ${[...files.keys()].map(n => (n.startsWith('raw-') ? `${n}.gz` : n)).join(', ')}`);
