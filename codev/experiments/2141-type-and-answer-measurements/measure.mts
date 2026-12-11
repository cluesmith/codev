/**
 * Spec 2141, requirement R9.0 of Spec 2136, and the spec's open questions 2 to 4: one measurement
 * session of real Claude Code on a scratch Tower (`packages/codev/scripts/lib/scratch-claude-tower.mts`:
 * its own HOME, state, sockets and port, never 4100).
 *
 * - The model is `haiku`, by `--model` on Claude Code's command line; `~/.claude/settings.json`'s
 *   `model` key is checked unchanged. Claude Code runs with `--dangerously-skip-permissions`, as this
 *   workspace's agents do, in a throwaway repository under /tmp that holds one small source file.
 * - Keys go only to a screen identified first: the empty composer, the folder-trust question for this
 *   run's own folder, and Esc at a dialog one of these turns asked for. Anything else (the bypass
 *   warning, a usage limit, an account dialog, a sign-in): no key, stop.
 * - Results are counts, kinds and times, and the invented prompts below: `results.json` in the run folder.
 *
 * Every tool turn asks for one harmless act inside the scratch workspace (write a file there, edit its
 * fixture, `ls src`); nothing outside it, nothing on the network.
 *
 * Usage, from packages/codev after `pnpm build`:
 *   pnpm exec tsx ../../codev/experiments/2141-type-and-answer-measurements/measure.mts --port 14341 [--skip bash,edit]
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = resolve(HERE, '../../../packages/codev');
const { checkModelKeyUnchanged, readModelKey, startScratchClaudeTower } = await import(`${LIB}/scripts/lib/scratch-claude-tower.mts`);
const { ClaudeSession, DIALOG_FOOTER, Stopped, composerEmpty, composerHoldsText, idle, joined, sleep, startUp, waitForArchitect, working } = await import(`${LIB}/scripts/lib/claude-session.mts`);
const { encodeClaudeProjectDir } = await import(`${LIB}/dist/agent-farm/utils/claude-session-discovery.js`);

const portAt = process.argv.indexOf('--port');
if (portAt === -1) throw new Error('--port is required');
const PORT = Number(process.argv[portAt + 1]);
/** Turns already measured in an earlier run, not run again (`--skip bash,edit`). */
const skipAt = process.argv.indexOf('--skip');
const SKIP = new Set(skipAt === -1 ? [] : process.argv[skipAt + 1].split(','));
const MODEL = 'haiku';

const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...parts);
const results: Array<Record<string, unknown>> = [];
const result = (name: string, facts: Record<string, unknown>) => { results.push({ name, ...facts }); log('RESULT', name, JSON.stringify(facts)); };

const ESC = '\x1b';
const PASTE = (text: string) => `\x1b[200~${text.replace(/\n/g, '\r')}\x1b[201~`;

/** A dialog one of the turns below asks for: what names it on the screen. */
const DIALOGS: ReadonlyArray<readonly [string, RegExp]> = [
  ['permission', /Do you want to/],
  ['plan', /would you like to proceed\?/i],
  // 2.1.345's footer is "↑/↓ to navigate · enter to select · esc to cancel" (lower case).
  ['question', /enter to select/i],
];
const dialogOn = (rows: string[]): string | null => DIALOGS.find(([, words]) => words.test(joined(rows)))?.[0] ?? null;

/** A screen this run must not type into: a usage limit, an account or sign-in notice. Checked before every prompt. */
// Claude Code's notice that the account now pays from usage credits ("... · Your weekly limit resets
// <time>") is not among these: the owner ruled to go on with credits (decision main-236), and the notice
// asks nothing. A limit reached, an offer of extra usage or an upgrade, a sign-in or another account are.
const PERSON_ONLY = /usage limit reached|limit reached|extra usage|\/upgrade|\/login|log in again|session belongs|another account/i;
function refuseIfPersonOnly(rows: string[], name: string): void {
  if (PERSON_ONLY.test(joined(rows.slice(-15)))) throw new Stopped(`${name}: ${screenKind(rows)}; no key sent`);
}

/** What kind of screen stopped the run, never its text (it may name the account). */
function screenKind(rows: string[]): string {
  const text = joined(rows);
  const kinds = [
    [/bypass permissions/i, 'the bypass-permissions warning'],
    [/usage limit|limit reached|rate limit/i, 'a usage limit'],
    [/account|log ?in|sign ?in/i, 'an account or sign-in screen'],
    [/update/i, 'an update notice'],
  ].filter(([pattern]) => (pattern as RegExp).test(text)).map(([, kind]) => kind);
  return `[screen hidden; it mentions: ${kinds.length > 0 ? kinds.join(', ') : 'nothing known'}]`;
}

const HOOK = { type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/probe-hook.cjs"', timeout: 60 };
const projectSettings = {
  permissions: { ask: ['Bash(ls:*)'] },
  hooks: Object.fromEntries(['PermissionRequest', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop'].map(name => [name, [{ matcher: '*', hooks: [HOOK] }]])),
};

const modelBefore = readModelKey();
const tower = await startScratchClaudeTower({
  port: PORT,
  model: MODEL,
  thinking: false,
  skipPermissions: true,
  // The owner's own user settings carry this, which is why his agents never see Claude Code's
  // bypass-permissions warning; the scratch run leaves user settings out. Claude Code does not take it from
  // the scratch workspace's own settings (measured 2026-12-11), so it goes in the settings file Tower passes
  // with --settings, for this run only. No key is ever sent to that warning: if it shows, the run stops.
  flagSettings: { skipDangerousModePermissionPrompt: true },
  projectSettings,
  files: { 'probe-hook.cjs': readFileSync(join(HERE, 'probe-hook.cjs')) },
  log,
});
let session: InstanceType<typeof ClaudeSession> | null = null;

const hookLog = join(tower.workspace, '.hook-log');
const hooks = (): Array<Record<string, unknown>> => (existsSync(hookLog) ? readFileSync(hookLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);
const answerWith = (answer: object) => writeFileSync(join(tower.workspace, '.hook-answer'), JSON.stringify(answer));

function record(): Array<Record<string, any>> {
  const id = [...session!.events].reverse().map(({ event }) => event).find(event => event.type === 'session' && event.sessionId)?.sessionId;
  if (typeof id !== 'string') return [];
  const path = join(tower.claudeHome, 'projects', encodeClaudeProjectDir(tower.workspace), `${id}.jsonl`);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
}

/** How Claude Code recorded the line holding `marker`: as typed, or inside its pasted-text tags. */
function recordedAs(marker: string): { entry: string; pasted: boolean; newlines: number } | 'not recorded' {
  for (const entry of record()) {
    const content = entry.type === 'attachment' ? entry.attachment?.prompt : entry.message?.content;
    if (entry.type !== 'user' && entry.type !== 'attachment') continue;
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((block: any) => block.text ?? '').join('\n') : '';
    if (text.includes(marker)) return { entry: entry.type, pasted: text.includes('<pasted_content'), newlines: text.split('\n').length - 1 };
  }
  return 'not recorded';
}

interface Turn {
  /** How the prompt is written; typed by default. */
  write?: (s: InstanceType<typeof ClaudeSession>) => Promise<void> | void;
  enterDelayMs?: number;
  during?: (rows: string[]) => Promise<void> | void;
  /** Esc at a dialog this turn asks for, after 3 s of it on screen. */
  escapeDialog?: boolean;
  maxMs?: number;
}

/** One prompt at the empty composer; returns the dialog seen, if any, once the screen is idle again. */
async function turn(name: string, prompt: string, options: Turn = {}): Promise<{ dialog: string | null; enterAt: number }> {
  const s = session!;
  await s.waitFor(`${name}: the empty composer`, 60_000, () => s.quietFor(1500) && idle(s, s.screen.view()));
  refuseIfPersonOnly(await s.settled(), name);
  log(name);
  if (options.write) await options.write(s);
  else s.send(prompt);
  await sleep(options.enterDelayMs ?? 400);
  const enterAt = Date.now();
  s.send('\r');
  let dialog: string | null = null;
  let escaped = false;
  let started = false;
  const deadline = Date.now() + (options.maxMs ?? 120_000);
  for (;;) {
    s.checkStream();
    if (Date.now() > deadline) throw new Stopped(`${name}: did not end in time`);
    const rows = await s.settled();
    if (working(rows)) started = true;
    const seen = dialogOn(rows);
    if (seen === null && DIALOG_FOOTER.test(joined(rows))) throw new Stopped(`${name}: a dialog this run does not know; no key sent`);
    if (seen !== null) {
      dialog ??= seen;
      if (options.escapeDialog && !escaped) {
        escaped = true;
        await sleep(3000);
        log(`${name}: a ${seen} dialog this turn asked for: Esc`);
        s.send(ESC);
      }
    } else {
      await options.during?.(rows);
      if ((started || Date.now() - enterAt > 8000) && s.quietFor(2500) && !working(rows)) return { dialog, enterAt };
    }
    await sleep(50);
  }
}

/** A turn that may ask: what Claude Code showed, and which hooks ran. */
async function ask(name: string, prompt: string, escapeDialog = true): Promise<void> {
  if (SKIP.has(name)) return;
  const from = hooks().length;
  const { dialog } = await turn(name, prompt, { escapeDialog });
  const ran = hooks().slice(from);
  result(name, {
    dialog,
    hooks: ran.map(line => [line.hook, line.tool ?? line.notification ?? ''].filter(Boolean).join(':')),
    permissionRequest: ran.filter(line => line.hook === 'PermissionRequest').map(({ tool, mode, suggestions, fields }) => ({ tool, mode, suggestions, fields })),
  });
  await clearBox();
}

/** Empty Claude Code's input box, when a cancelled turn left text in it. */
async function clearBox(): Promise<{ presses: number }> {
  const s = session!;
  let presses = 0;
  await sleep(500);
  while (!composerEmpty(s) && presses < 12) {
    const rows = await s.settled();
    if (dialogOn(rows) !== null || DIALOG_FOOTER.test(joined(rows))) throw new Stopped('clearing the box: a dialog is on screen; no key sent');
    // Keys go only to a box seen holding typed text: anything else is a screen this run does not know.
    if (!composerHoldsText(s)) throw new Stopped('clearing the box: the screen is not a box holding text; no key sent');
    refuseIfPersonOnly(rows, 'clearing the box');
    s.send(presses === 0 ? '\x15' : '\x7f\x15');
    presses += 1;
    await sleep(300);
    await s.settled();
  }
  if (!composerEmpty(s)) throw new Stopped('the input box did not clear');
  return { presses };
}

const LONG_TOPIC = 'Do not use any tools. Write about 500 words of plain prose in paragraphs about how windmills grind grain.';
const replyRows = (rows: string[]) => rows.filter(row => /^ {2}[a-z]/i.test(row)).length;

/** Esc during a turn: what the screen, Tower's state and the record show after it. */
async function stop(name: string, prompt: string, when: 'early' | 'text', extra: { queue?: string; paste?: boolean } = {}): Promise<void> {
  if (SKIP.has(name)) return;
  const s = session!;
  const hooksFrom = hooks().length;
  let escAt = 0;
  let queued = false;
  let boxAt: number | null = null;
  let settledAt: number | null = null;
  const escape = () => { escAt = Date.now(); s.send(ESC); };
  const observe = (rows: string[]): void => {
    if (escAt === 0 || working(rows)) return;
    settledAt ??= Date.now() - escAt;
    if (!composerEmpty(s)) boxAt ??= Date.now() - escAt;
  };
  const write = extra.paste ? () => s.send(PASTE(prompt)) : undefined;
  if (when === 'early') {
    await s.waitFor(`${name}: the empty composer`, 60_000, () => s.quietFor(1500) && idle(s, s.screen.view()));
    refuseIfPersonOnly(await s.settled(), name);
    log(name);
    if (write) write(); else s.send(prompt);
    await sleep(400);
    s.send('\r');
    await sleep(200);
    escape();
  } else {
    await turn(name, prompt, {
      write,
      during: async rows => {
        observe(rows);
        if (escAt !== 0 || replyRows(rows) < 4) return;
        if (extra.queue !== undefined && !queued) {
          queued = true;
          s.send(extra.queue);
          await sleep(300);
          s.send('\r');
          await sleep(800);
        }
        escape();
      },
    });
  }
  if (escAt === 0) throw new Stopped(`${name}: the turn ended before Esc`);
  while (Date.now() - escAt < 6000) {
    observe(await s.settled());
    await sleep(50);
  }
  const rows = await s.settled();
  const since = (entry: Record<string, any>, ms: number) => Date.parse(entry.timestamp) >= escAt - ms;
  result(name, {
    footerGoneMs: settledAt,
    boxHoldsTextMs: boxAt,
    interruptedOnScreen: rows.some(row => /Interrupted/.test(row)),
    markerInRecord: record().some(entry => entry.type === 'user' && since(entry, 1000) && JSON.stringify(entry.message?.content ?? '').includes('[Request interrupted by user')),
    queueOperations: record().filter(entry => entry.type === 'queue-operation' && since(entry, 5000)).map(entry => entry.operation),
    servedStateAfter6s: s.states.at(-1)?.activity ?? null,
    stillWorking: working(rows),
    hooksAfterEsc: hooks().slice(hooksFrom).filter(line => typeof line.at === 'number' && line.at >= escAt).map(line => [line.hook, line.tool ?? line.notification ?? ''].filter(Boolean).join(':')),
  });
  result(`${name}: cleared`, await clearBox());
}

/** A line written the way a candidate framing writes it: how Claude Code recorded it. */
async function line(name: string, marker: string, text: string, write: (s: InstanceType<typeof ClaudeSession>) => Promise<void> | void, enterDelayMs: number): Promise<void> {
  if (SKIP.has(name)) return;
  await turn(name, text, { write, enterDelayMs });
  await sleep(1000);
  result(name, { bytes: Buffer.byteLength(text), recorded: recordedAs(marker), boxEmpty: composerEmpty(session!) });
  await clearBox();
}

let failure: unknown = null;
try {
  const on = await fetch(`${tower.base}/api/conversation-view/setting`, { method: 'PUT', headers: tower.headers(), body: JSON.stringify({ conversationView: 'on' }) });
  if (!on.ok) throw new Error(`setting the view on: HTTP ${on.status}`);
  session = new ClaudeSession(tower, await waitForArchitect(tower), 110, 40, { misfit: 'keep' });
  await session.connect();
  await startUp(session, tower, { log, ready: /bypass permissions on/, mask: screenKind });
  const s = session;

  // R9.0: which asks reach PermissionRequest under --dangerously-skip-permissions.
  await ask('bash', 'Use the Bash tool to run exactly: echo hello > greeting.txt. Then reply with only the word done.');
  await ask('edit', 'Use the Edit tool to change the number 1 to 2 in src/fixture.ts. Then reply with only the word done.');
  await ask('protected-path', 'Use the Write tool to write the text {} to the file .vscode/settings.json. Then reply with only the word done.');
  await ask('ask-rule', 'Use the Bash tool to run exactly: ls src. Then reply with only the word done.');
  const QUESTION = 'Use the AskUserQuestion tool to ask me one question: should the fixture have a comment? Offer two options, Yes and No. Then reply with only the answer you got.';
  await ask('question', QUESTION);
  const PLAN = 'Use the EnterPlanMode tool, then straight away use the ExitPlanMode tool with this plan: add a comment to src/fixture.ts. If the plan is not approved, reply with only the reason you were given and do nothing else.';
  await ask('plan', PLAN);

  // The same two, held 4 s by a PermissionRequest hook that then answers.
  answerWith({ tool: 'AskUserQuestion', holdMs: 4000, label: 'No' });
  await ask('question-answered-by-hook', QUESTION, false);
  answerWith({ tool: 'ExitPlanMode', holdMs: 4000, deny: 'Keep planning: name the file first.' });
  await ask('plan-denied-by-hook', PLAN, false);
  rmSync(join(tower.workspace, '.hook-answer'));

  // Open question 2: how a long or many-line line from the box reaches the record.
  const words = (n: number) => Array.from({ length: n }, (_, i) => ['mill', 'grain', 'stone', 'wind', 'sail'][i % 5]).join(' ');
  const close = 'Reply with only the word done.';
  const threeLines = `marker-a three short lines\nsecond line\n${close}`;
  const oneLong = `marker-b ${words(90)}. ${close}`;
  const sixLong = (marker: string) => [marker, ...Array.from({ length: 4 }, () => words(50)), close].join('\n');
  await line('paste-3-short-lines', 'marker-a', threeLines, () => s.send(PASTE(threeLines)), 80);
  await line('paste-1-long-line', 'marker-b', oneLong, () => s.send(PASTE(oneLong)), 80);
  await line('paste-6-long-lines', 'marker-c', sixLong('marker-c'), async () => { for (const piece of PASTE(sixLong('marker-c')).match(/[\s\S]{1,500}/g)!) { s.send(piece); await sleep(5); } }, 80);
  await line('typed-6-long-lines', 'marker-d', sixLong('marker-d'), async () => { for (const piece of sixLong('marker-d').match(/[\s\S]{1,100}/g)!) { s.send(piece); await sleep(15); } }, 80);
  await line('typed-3-short-lines', 'marker-e', threeLines.replace('marker-a', 'marker-e'), () => s.send(threeLines.replace('marker-a', 'marker-e')), 80);

  // Open question 3: a line ending in an @path, its Enter 50 ms later.
  const at = `marker-f ${close} Ignore this file: @src/fixture.ts`;
  await line('typed-at-path', 'marker-f', at, () => s.send(at), 50);

  // Open question 4: Esc.
  await stop('stop-early', LONG_TOPIC, 'early');
  await stop('stop-early-3-lines', `First of three lines.\nSecond of three lines.\n${LONG_TOPIC}`, 'early', { paste: true });
  await stop('stop-text', LONG_TOPIC, 'text');
  await stop('stop-queued', LONG_TOPIC, 'text', { queue: 'A queued line. Reply with only the word done.' });
  await s.resize(40, 40);
  await stop('stop-text-40', LONG_TOPIC, 'text');
} catch (err) {
  failure = err;
} finally {
  session?.close();
  await tower.stop();
  checkModelKeyUnchanged(modelBefore);
}
writeFileSync(join(tower.runDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
log(`results: ${join(tower.runDir, 'results.json')}; model key unchanged`);
if (failure !== null) {
  log(`stopped: ${(failure as Error).message}`);
  process.exitCode = 1;
}
