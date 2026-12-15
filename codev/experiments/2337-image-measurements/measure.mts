/**
 * Spec 2337: how an image and a line reach Claude Code as ONE prompt, measured on a real session, not
 * assumed from the terminal view's paste. One session of real Claude Code on a scratch Tower
 * (`packages/codev/scripts/lib/scratch-claude-tower.mts`: its own HOME, state directory, shellper socket
 * directory and port, never 4100; the Machine Manager off).
 *
 * - The model is `haiku`, by `--model` on Claude Code's command line; `~/.claude/settings.json`'s `model`
 *   key is checked unchanged. Normal permission mode; every prompt asks for no tools.
 * - Images are made here (two small PNGs drawn pixel by pixel, nothing downloaded) and uploaded through
 *   the scratch Tower's own `POST api/paste-image`, the route the terminal view uses. Its answer, a path,
 *   is written into the terminal the way the terminal view writes it: one bracketed paste holding the
 *   path alone.
 * - Keys go only to a screen identified first: the empty composer, the folder-trust question for this
 *   run's own folder, and a box this run wrote into. Anything else (a usage limit, an account dialog, a
 *   sign-in, a dialog no turn asked for): no key, stop.
 * - Results are kinds, counts, times, the invented prompts and the model's short replies; upload paths
 *   are written as `<upload>`. `results.json` in the run folder.
 *
 * Usage, from packages/codev after `pnpm build`:
 *   pnpm exec tsx ../../codev/experiments/2337-image-measurements/measure.mts --port 14337 [--skip a,b]
 */

import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = resolve(HERE, '../../../packages/codev');
const { checkModelKeyUnchanged, readModelKey, startScratchClaudeTower } = await import(`${LIB}/scripts/lib/scratch-claude-tower.mts`);
const { ClaudeSession, DIALOG_FOOTER, Stopped, composerEmpty, composerHoldsText, idle, joined, sleep, startUp, waitForArchitect, working } = await import(`${LIB}/scripts/lib/claude-session.mts`);
const { encodeClaudeProjectDir } = await import(`${LIB}/dist/agent-farm/utils/claude-session-discovery.js`);

const portAt = process.argv.indexOf('--port');
if (portAt === -1) throw new Error('--port is required');
const PORT = Number(process.argv[portAt + 1]);
const skipAt = process.argv.indexOf('--skip');
const SKIP = new Set(skipAt === -1 ? [] : process.argv[skipAt + 1].split(','));
const MODEL = 'haiku';

const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...parts);
const results: Array<Record<string, unknown>> = [];
const result = (name: string, facts: Record<string, unknown>) => { results.push({ name, ...facts }); log('RESULT', name, JSON.stringify(facts)); };

const ESC = '\x1b';
const ENTER = '\r';
const PASTE = (text: string) => `\x1b[200~${text}\x1b[201~`;

// ---------------------------------------------------------------- images, drawn here

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
const WHITE: [number, number, number] = [255, 255, 255];
const RED_SQUARE = png(200, 200, (x, y) => (x >= 50 && x < 150 && y >= 50 && y < 150 ? [220, 20, 20] : WHITE));
const BLUE_TRIANGLE = png(200, 200, (x, y) => (y >= 40 && y < 160 && Math.abs(x - 100) <= (y - 40) * 0.6 ? [20, 40, 220] : WHITE));

// ---------------------------------------------------------------- the run

const PERSON_ONLY = /usage limit reached|limit reached|extra usage|\/upgrade|\/login|log in again|session belongs|another account/i;
function screenKind(rows: string[]): string {
  const text = joined(rows);
  const kinds = [
    [/bypass permissions/i, 'the bypass-permissions warning'],
    [/usage limit|limit reached|rate limit/i, 'a usage limit'],
    [/account|log ?in|sign ?in/i, 'an account or sign-in screen'],
    [/update/i, 'an update notice'],
    [/Do you want to/i, 'a permission dialog'],
  ].filter(([pattern]) => (pattern as RegExp).test(text)).map(([, kind]) => kind);
  return `[screen hidden; it mentions: ${kinds.length > 0 ? kinds.join(', ') : 'nothing known'}]`;
}
function refuseIfPersonOnly(rows: string[], name: string): void {
  if (PERSON_ONLY.test(joined(rows.slice(-15)))) throw new Stopped(`${name}: ${screenKind(rows)}; no key sent`);
}

const modelBefore = readModelKey();
const tower = await startScratchClaudeTower({ port: PORT, model: MODEL, thinking: false, log });
let session: InstanceType<typeof ClaudeSession> | null = null;

/** Every upload path this run made, so none is printed. */
const uploads: string[] = [];
const scrub = (text: string): string => uploads.reduce((out, path) => out.split(path).join('<upload>'), text).replace(/\/(?:private\/)?(?:tmp|var\/folders)\/[^\s\]"')]*/g, '<path>');

async function upload(bytes: Buffer, type = 'image/png'): Promise<string> {
  const res = await fetch(`${tower.base}/workspace/${tower.encodedWorkspace}/api/paste-image`, {
    method: 'POST',
    headers: { 'content-type': type, 'codev-tower-key': tower.key },
    body: bytes,
  });
  if (!res.ok) throw new Error(`upload: HTTP ${res.status}`);
  const { path } = (await res.json()) as { path: string };
  uploads.push(path);
  return path;
}

function record(): Array<Record<string, any>> {
  const id = [...session!.events].reverse().map(({ event }) => event).find(event => event.type === 'session' && event.sessionId)?.sessionId;
  if (typeof id !== 'string') return [];
  const path = join(tower.claudeHome, 'projects', encodeClaudeProjectDir(tower.workspace), `${id}.jsonl`);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
}

/** A block as recorded, with its bytes left out. */
function blockShape(block: any): Record<string, unknown> {
  if (typeof block === 'string') return { type: 'string', text: scrub(block) };
  if (block.type === 'text') return { type: 'text', text: scrub(block.text) };
  if (block.type === 'image') return { type: 'image', source: block.source?.type, mediaType: block.source?.media_type, dataChars: String(block.source?.data ?? '').length };
  return { type: block.type };
}
function contentShape(content: unknown): unknown {
  if (typeof content === 'string') return scrub(content);
  if (Array.isArray(content)) return content.map(blockShape);
  return content === undefined ? undefined : typeof content;
}
const textOf = (content: unknown): string => typeof content === 'string' ? content : Array.isArray(content) ? content.map((block: any) => (typeof block === 'string' ? block : block.text ?? '')).join('\n') : '';

/** How the record holds the prompt carrying `marker`, the entries around it, and the reply after it. */
function recorded(marker: string): Record<string, unknown> {
  const entries = record();
  const at = entries.findIndex(entry => (entry.type === 'user' && !entry.isMeta && textOf(entry.message?.content).includes(marker))
    || (entry.type === 'attachment' && textOf(entry.attachment?.prompt).includes(marker)));
  if (at === -1) return { found: false };
  const entry = entries[at]!;
  const around = entries.slice(Math.max(0, at - 4), at + 4)
    .filter(other => other !== entry && (other.type === 'user' || other.type === 'attachment' || other.type === 'queue-operation'))
    .map(other => ({
      type: other.type,
      isMeta: other.isMeta === true || undefined,
      attachment: other.attachment?.type,
      operation: other.operation,
      content: contentShape(other.type === 'attachment' ? other.attachment?.prompt ?? other.attachment?.content : other.message?.content ?? other.content),
    }));
  const reply = entries.slice(at + 1).find(other => other.type === 'assistant' && Array.isArray(other.message?.content) && other.message.content.some((block: any) => block.type === 'text'));
  return {
    found: true,
    entry: entry.type,
    attachment: entry.attachment?.type,
    content: contentShape(entry.type === 'attachment' ? entry.attachment?.prompt : entry.message?.content),
    otherKeys: Object.keys(entry).filter(key => !['type', 'uuid', 'parentUuid', 'timestamp', 'message', 'cwd', 'gitBranch', 'version', 'sessionId', 'userType', 'isSidechain', 'attachment'].includes(key)),
    around,
    reply: reply === undefined ? null : scrub(textOf(reply.message.content)).slice(0, 300),
  };
}

/** The text in Claude Code's input box as drawn: the marker row and the rows under it, to its lower rule. */
function boxText(rows: string[]): string | null {
  let at = -1;
  for (let row = rows.length - 1; row >= 0; row -= 1) {
    if (/^[❯>]/u.test(rows[row]!)) { at = row; break; }
  }
  if (at === -1) return null;
  const out = [rows[at]!.replace(/^[❯>][\s ]?/u, '')];
  for (let row = at + 1; row < rows.length && !/^[─━]{8,}/u.test(rows[row]!); row += 1) out.push(rows[row]!.replace(/^ {1,2}/u, ''));
  return out.join('\n').trimEnd();
}
const imagesIn = (text: string | null) => (text ?? '').match(/\[Image #\d+\]/g)?.length ?? 0;

/** Wait for the box to show `count` image placeholders: how long it took, or null (and what it showed). */
async function placeholders(count: number, ms = 15_000): Promise<{ ms: number | null; box: string | null }> {
  const s = session!;
  const from = Date.now();
  for (;;) {
    const rows = await s.settled();
    const box = boxText(rows);
    if (imagesIn(box) >= count) return { ms: Date.now() - from, box: box === null ? null : scrub(box) };
    if (Date.now() - from > ms) return { ms: null, box: box === null ? null : scrub(box) };
    await sleep(20);
  }
}

/** Type text the way Tower types a line (detail 11 of Spec 2141): 100-byte pieces 15 ms apart. */
async function type(text: string): Promise<void> {
  for (const piece of text.match(/[\s\S]{1,100}/g) ?? []) {
    session!.send(piece);
    await sleep(15);
  }
}

async function emptyComposer(name: string): Promise<void> {
  const s = session!;
  await s.waitFor(`${name}: the empty composer`, 90_000, () => s.quietFor(1500) && idle(s, s.screen.view()));
  refuseIfPersonOnly(await s.settled(), name);
}

/** After Enter: wait until the turn has run and the screen is idle again. Stops on any dialog. */
async function untilIdle(name: string, enterAt: number, during?: (rows: string[]) => Promise<void> | void, maxMs = 120_000): Promise<void> {
  const s = session!;
  let started = false;
  const deadline = Date.now() + maxMs;
  for (;;) {
    s.checkStream();
    if (Date.now() > deadline) throw new Stopped(`${name}: did not end in time`);
    const rows = await s.settled();
    if (/Do you want to/.test(joined(rows)) || DIALOG_FOOTER.test(joined(rows))) throw new Stopped(`${name}: a dialog no turn asked for; no key sent`);
    refuseIfPersonOnly(rows, name);
    if (working(rows)) started = true;
    await during?.(rows);
    if ((started || Date.now() - enterAt > 8000) && s.quietFor(2500) && !working(rows)) return;
    await sleep(50);
  }
}

/** Empty Claude Code's input box the way Tower's Clear it does: Ctrl+U, then Backspace and Ctrl+U. */
async function clearBox(): Promise<{ presses: number; emptied: boolean }> {
  const s = session!;
  let presses = 0;
  await sleep(500);
  while (!composerEmpty(s) && presses < 12) {
    const rows = await s.settled();
    if (DIALOG_FOOTER.test(joined(rows))) throw new Stopped('clearing the box: a dialog is on screen; no key sent');
    if (!composerHoldsText(s)) throw new Stopped(`clearing the box: not a box holding text (${screenKind(rows)}); no key sent`);
    s.send(presses === 0 ? '\x15' : '\x7f\x15');
    presses += 1;
    await sleep(300);
    await s.settled();
  }
  return { presses, emptied: composerEmpty(s) };
}

/**
 * One prompt with images: each path pasted alone (waiting for its placeholder unless `noWait`), then the
 * text typed, then Enter. `before`/`after` run around the Enter.
 */
async function imageTurn(name: string, marker: string, paths: string[], text: string, options: { noWait?: boolean; beforeEnter?: () => void; afterEnter?: () => void } = {}): Promise<void> {
  if (SKIP.has(name)) return;
  await emptyComposer(name);
  log(name);
  const s = session!;
  const waits: Array<number | null> = [];
  for (const [index, path] of paths.entries()) {
    s.send(PASTE(path));
    if (options.noWait) await sleep(15);
    else waits.push((await placeholders(index + 1)).ms);
  }
  if (text !== '') await type(text);
  await sleep(options.noWait ? 50 : 400);
  const boxBeforeEnter = boxText(await s.settled());
  options.beforeEnter?.();
  const enterAt = Date.now();
  s.send(ENTER);
  options.afterEnter?.();
  await untilIdle(name, enterAt);
  await sleep(1500);
  result(name, {
    placeholderMs: waits,
    boxBeforeEnter: boxBeforeEnter === null ? null : scrub(boxBeforeEnter),
    imagesInBoxBeforeEnter: imagesIn(boxBeforeEnter),
    boxEmptyAfter: composerEmpty(s),
    recorded: recorded(marker),
  });
  if (!composerEmpty(s)) result(`${name}: cleared`, await clearBox());
}

/** A path pasted that is not an attachable image: what the box shows; no Enter; cleared. */
async function pasteOnly(name: string, path: string): Promise<void> {
  if (SKIP.has(name)) return;
  await emptyComposer(name);
  log(name);
  session!.send(PASTE(path));
  const seen = await placeholders(1, 2500);
  result(name, { attachedMs: seen.ms, box: seen.box });
  result(`${name}: cleared`, await clearBox());
}

const LONG_TOPIC = 'Do not use any tools. Write about 400 words of plain prose in paragraphs about how windmills grind grain.';
const replyRows = (rows: string[]) => rows.filter(row => /^ {2}[a-z]/i.test(row)).length;
const NO_TOOLS = 'Do not use any tools.';

let failure: unknown = null;
try {
  const on = await fetch(`${tower.base}/api/conversation-view/setting`, { method: 'PUT', headers: tower.headers(), body: JSON.stringify({ conversationView: 'on' }) });
  if (!on.ok) throw new Error(`setting the view on: HTTP ${on.status}`);
  session = new ClaudeSession(tower, await waitForArchitect(tower), 110, 40, { misfit: 'keep' });
  await session.connect();
  await startUp(session, tower, { log, mask: screenKind });
  const s = session;
  log(`Claude Code ${s.version ?? '(version not yet reported)'}`);

  // 1. One image, its placeholder awaited, then the line: the terminal view's way, as one prompt.
  await imageTurn('one-image', 'marker-a', [await upload(RED_SQUARE)],
    `marker-a ${NO_TOOLS} In at most five words: what shape and colour is in the image?`);

  // 2. The same with no wait: the line typed 15 ms after the paste.
  await imageTurn('one-image-no-wait', 'marker-b', [await upload(RED_SQUARE)],
    `marker-b ${NO_TOOLS} In at most five words: what shape and colour is in the image?`, { noWait: true });

  // 3. Two images, each placeholder awaited: both in one prompt, in order?
  await imageTurn('two-images', 'marker-c', [await upload(RED_SQUARE), await upload(BLUE_TRIANGLE)],
    `marker-c ${NO_TOOLS} Two images. For each, in order, give its shape and colour in at most four words.`);

  // 4. Two images pasted back to back, no waits.
  await imageTurn('two-images-no-wait', 'marker-d', [await upload(BLUE_TRIANGLE), await upload(RED_SQUARE)],
    `marker-d ${NO_TOOLS} Two images. For each, in order, give its shape and colour in at most four words.`, { noWait: true });

  // 5. An image and no text: does Enter send it?
  if (!SKIP.has('image-only')) {
    const before = record().length;
    await imageTurn('image-only', 'marker-never', [await upload(BLUE_TRIANGLE)], '');
    const added = record().slice(before).filter(entry => entry.type === 'user' || entry.type === 'assistant');
    result('image-only: record', {
      entries: added.slice(0, 4).map(entry => ({ type: entry.type, isMeta: entry.isMeta === true || undefined, content: contentShape(entry.message?.content) })),
    });
  }

  // 6. The file removed after its placeholder showed, before Enter: read at paste time, or at Enter?
  {
    const path = await upload(RED_SQUARE);
    await imageTurn('file-removed-before-enter', 'marker-e', [path],
      `marker-e ${NO_TOOLS} In at most five words: what shape and colour is in the image?`, { beforeEnter: () => unlinkSync(path) });
  }

  // 7. A line with an image queued while Claude Code works; its file removed right after Enter.
  if (!SKIP.has('queued')) {
    await emptyComposer('queued');
    log('queued');
    const path = await upload(BLUE_TRIANGLE);
    let queued = false;
    let queuedBox: string | null = null;
    let wait: number | null = null;
    s.send(LONG_TOPIC);
    await sleep(400);
    const enterAt = Date.now();
    s.send(ENTER);
    await untilIdle('queued', enterAt, async rows => {
      if (queued || replyRows(rows) < 3) return;
      queued = true;
      s.send(PASTE(path));
      wait = (await placeholders(1, 3000)).ms;
      await type(`marker-f ${NO_TOOLS} In at most five words: what shape and colour is in the image?`);
      await sleep(400);
      queuedBox = boxText(await s.settled());
      s.send(ENTER);
      unlinkSync(path);
    }, 180_000);
    await sleep(1500);
    const ops = record().filter(entry => entry.type === 'queue-operation').slice(-4).map(entry => ({ operation: entry.operation, content: contentShape(entry.content) }));
    result('queued', { placeholderMs: wait, boxBeforeEnter: queuedBox === null ? null : scrub(queuedBox), queueOperations: ops, recorded: recorded('marker-f') });
    if (!composerEmpty(s)) result('queued: cleared', await clearBox());
  }

  // 8. Stop right after sending a line with an image: what comes back to the box, and Clear it.
  if (!SKIP.has('stop-hand-back')) {
    await emptyComposer('stop-hand-back');
    log('stop-hand-back');
    s.send(PASTE(await upload(RED_SQUARE)));
    const wait = (await placeholders(1)).ms;
    await type(`marker-g ${LONG_TOPIC}`);
    await sleep(400);
    s.send(ENTER);
    await sleep(250);
    s.send(ESC);
    await sleep(2500);
    const box = boxText(await s.settled());
    result('stop-hand-back', { placeholderMs: wait, boxAfterStop: box === null ? null : scrub(box), imagesInBox: imagesIn(box), recorded: recorded('marker-g') });
    result('stop-hand-back: cleared', await clearBox());
    // What a later paste is numbered: does Clear it forget the earlier image?
    await emptyComposer('after-clear');
    s.send(PASTE(await upload(BLUE_TRIANGLE)));
    const next = await placeholders(1);
    result('after-clear: next placeholder', { box: next.box });
    result('after-clear: cleared', await clearBox());
  }

  // 9. Paths that are not an attachable image: a missing file, and a file that is not an image.
  if (!SKIP.has('missing-file')) await pasteOnly('missing-file', `${dirname(await upload(RED_SQUARE))}/paste-00000000-0000-0000-0000-000000000000.png`);
  if (!SKIP.has('not-an-image')) await pasteOnly('not-an-image', await upload(Buffer.from('This file is plain text, not an image.\n'), 'image/png'));

  // 10. A large image, just under the 10 MiB limit (noise, so PNG cannot shrink it): how long until
  // Claude Code shows it attached, and what it records.
  if (!SKIP.has('large-image')) {
    const noise = png(1800, 1800, () => [Math.floor(Math.random() * 256), Math.floor(Math.random() * 256), Math.floor(Math.random() * 256)]);
    log(`large image: ${noise.length} bytes`);
    await imageTurn('large-image', 'marker-h', [await upload(noise)],
      `marker-h ${NO_TOOLS} In at most five words: what does the image look like?`);
  }
} catch (err) {
  failure = err;
} finally {
  session?.close();
  await tower.stop();
  checkModelKeyUnchanged(modelBefore);
  for (const path of uploads) { try { unlinkSync(path); } catch { /* gone */ } }
}
writeFileSync(join(tower.runDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
log(`results: ${join(tower.runDir, 'results.json')}; model key unchanged; uploads removed`);
if (failure !== null) {
  log(`stopped: ${scrub((failure as Error).message)}`);
  process.exitCode = 1;
}
