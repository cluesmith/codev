/**
 * Issue #2340: reproduce two open live cards at once, on a real `haiku` session on a scratch Tower
 * (`lib/scratch-claude-tower.mts`: its own port, HOME, state and socket folders; never 4100; the model on
 * the command line, never `/model`).
 *
 * It follows the architect's conversation stream as the page does and keeps every event with when it
 * arrived. After each `live`, `live-end`, `state` and `session` it applies the page's own rules (as they
 * stood before this fix, without its guard, so that what it counts is what Tower sent) for its
 * cards (`apps/web/src/conversation/streams.ts`: a card added for an id not held, dropped on
 * `live-end recorded`, a fallback dropped on `not-recorded`, a text card frozen; on a reconnect the cards
 * not sent again go at the first `state`), and logs every moment two or more cards are open (not frozen),
 * with the state line's turn start. A project hook appends each hook's name and time to the run folder,
 * so the lifecycle reports Tower was given sit beside the stream.
 *
 * Scenarios (`--only a,b`), each a turn or two on the same session:
 *   - `bg`: a background command; the turn ends while it runs; its notification comes back later.
 *   - `bg-prompt`: a background command, then a prompt for a long reply typed at once, the command
 *     finishing while the reply is written.
 *   - `queued`: a line typed while a long reply is written.
 *   - `quick`: a prompt typed within the 5 s after the previous turn ended.
 *   - `compact-auto`, `compact-next`, `compact-manual`: the context filled until Claude Code compacts it
 *     (only where auto-compact is on), and `/compact` typed at an empty prompt.
 *   - `bg-mid`: a background command finishing while a foreground one runs.
 *   - `queued-tool`: a line typed while a command runs.
 *   - `reconnect`: a page of its own that leaves mid-turn and comes back by cursor, the only stream open.
 *   - `compact-queued`: `/compact` typed while a command runs, so it goes in at the turn's end while the
 *     turn's last card waits for its reply; then the next prompt. This one left two cards open: the
 *     compaction's `SessionStart` (same session) dropped the waiting card with no `live-end`.
 *   - `web-tools`: five web searches and a fetch in one turn (these reach the web, on neutral public
 *     subjects). `other-tools`: other built-in tools, each once. Both keep every bullet row drawn.
 *
 * Writes `<run folder>/bugfix-2340-trace.json` (stream events, card text cut to 60 characters, and the
 * hook log) and prints the overlaps. The run folder is kept for reading; remove it afterwards.
 *
 * `--shots <dir>` also opens the view in a browser at phone width (390×844) and saves screenshots there
 * at the scenario's moments (`compact-queued`: the next prompt's card open, and the turn over), with how
 * many live cards the page draws and every console warning it gave (the page says when it drops a card
 * Tower never ended).
 *
 * Usage (from packages/codev, after `pnpm build`):
 *   pnpm exec tsx scripts/bugfix-2340-two-cards-harness.mts [--port 14340] [--only bg,queued] [--shots <dir>]
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { PHONE, rememberFlipped } from '../../../apps/web/playwright/conversation/driver.js';
import { readModelKey, checkModelKeyUnchanged, startScratchClaudeTower, type ScratchClaudeTower } from './lib/scratch-claude-tower.mts';
import { ClaudeSession, composerHolds, idle, sleep, startUp, waitForArchitect } from './lib/claude-session.mts';

const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const PORT = Number(arg('--port') ?? 14340);
const ONLY = arg('--only')?.split(',') ?? ['bg', 'bg-prompt', 'queued', 'quick'];
const SHOTS = arg('--shots');
/** `--env KEY=VALUE` (repeatable): more environment for Tower, which its agents inherit (Claude Code's switches). */
const ENV: Record<string, string> = Object.fromEntries(args.flatMap((value, i) => (args[i - 1] === '--env' ? [value.split(/=(.*)/s).slice(0, 2)] : [])));
const T0 = Date.now();
const log = (message: string): void => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s] ${message}`);

const SLOW = (seconds: number) => `#!/bin/sh\n# Waits, then says so.\nsleep ${seconds}\necho waited\n`;
const ALLOWED = ['Bash(sh:*)', 'Bash(echo:*)', 'Bash(true)', 'Read', 'WebSearch', 'WebFetch', 'Glob', 'Grep', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'NotebookEdit', 'ToolSearch', 'ListMcpResourcesTool'];

/** Four invented notes files of about 8,000 words each, for filling the context (the compaction scenario). */
const NOTES: Record<string, string> = Object.fromEntries([1, 2, 3, 4].map(n => [`notes${n}.txt`, Array.from({ length: 800 }, (_, i) =>
  `Note ${n}.${i}: the keeper climbed the stair at dusk, trimmed the wick, wound the clockwork, and logged the weather by hand.`).join('\n')]));

// ---------------------------------------------------------------- the page's cards

interface PageCard { id: string; mode: string; elapsedMs: number; tokens?: number; receivedAt: number; frozen: boolean }

class PageModel {
  cards: PageCard[] = [];
  state: { activity: unknown; turnStart: unknown; since: unknown } | null = null;
  private unconfirmed: Set<string> | null = null;
  private sessionId: string | null = null;
  readonly overlaps: Array<{ t: number; cards: PageCard[]; state: PageModel['state']; after: string }> = [];

  apply(t: number, event: Record<string, unknown>): void {
    const id = event.id as string;
    switch (event.type) {
      case 'hello':
        this.unconfirmed = new Set(this.cards.filter(card => !card.frozen).map(card => card.id));
        return;
      case 'session':
        if (this.sessionId !== null && event.sessionId !== this.sessionId) this.cards = [];
        this.sessionId = event.sessionId as string | null;
        return;
      case 'state': {
        this.state = { activity: event.activity, turnStart: event.turnStart, since: event.since };
        if (this.unconfirmed !== null) {
          const gone = this.unconfirmed;
          this.unconfirmed = null;
          this.cards = this.cards.filter(card => !gone.has(card.id));
        }
        break;
      }
      case 'live': {
        this.unconfirmed?.delete(id);
        if (this.cards.some(card => card.id === id && card.frozen)) return;
        const card: PageCard = { id, mode: event.mode as string, elapsedMs: event.elapsedMs as number, tokens: event.tokens as number | undefined, receivedAt: t, frozen: false };
        this.cards = this.cards.some(held => held.id === id) ? this.cards.map(held => (held.id === id ? card : held)) : [...this.cards, card];
        break;
      }
      case 'live-end': {
        this.unconfirmed?.delete(id);
        const held = this.cards.find(card => card.id === id);
        if (held === undefined) break;
        if (event.reason === 'recorded' || held.mode === 'fallback') this.cards = this.cards.filter(card => card.id !== id);
        else held.frozen = true;
        break;
      }
      default:
        return;
    }
    const open = this.cards.filter(card => !card.frozen);
    if (open.length >= 2) this.overlaps.push({ t, cards: open.map(card => ({ ...card })), state: this.state, after: `${event.type}${event.id === undefined ? '' : ` ${String(event.id).slice(0, 8)}`}` });
  }
}

/**
 * A page's own stream, which leaves and comes back as a page does: by cursor (`?after=`), with the cards it
 * held kept (the page's feed outlives its stream).
 */
class PageStream {
  readonly model = new PageModel();
  private cursor: string | null = null;
  private abort: AbortController | null = null;
  constructor(private readonly tower: ScratchClaudeTower, private readonly terminalId: string, readonly name: string) {}
  open(): void {
    const abort = new AbortController();
    this.abort = abort;
    const query = this.cursor === null ? '' : `?after=${encodeURIComponent(this.cursor)}`;
    const url = `${this.tower.base}/workspace/${this.tower.encodedWorkspace}/api/conversation/${this.terminalId}/stream${query}`;
    void (async () => {
      try {
        const res = await fetch(url, { headers: this.tower.headers(), signal: abort.signal });
        if (!res.ok || res.body === null) throw new Error(`HTTP ${res.status}`);
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let cut: number;
          while ((cut = buffer.indexOf('\n\n')) !== -1) {
            const data = buffer.slice(0, cut).split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
            buffer = buffer.slice(cut + 2);
            if (!data) continue;
            const event = JSON.parse(data) as Record<string, unknown>;
            if (event.type === 'entries' && typeof event.cursor === 'string') this.cursor = event.cursor;
            this.model.apply(Date.now(), event);
          }
        }
      } catch (err) {
        if (!abort.signal.aborted) log(`${this.name}: the stream failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    })();
  }
  close(): void {
    this.abort?.abort();
  }
  held(): string {
    return this.model.cards.map(card => `${card.id.slice(0, 8)} ${card.mode}${card.frozen ? ' frozen' : ''}`).join(' | ') || 'none';
  }
}

let TOWER: ScratchClaudeTower | null = null;
const PAGES: PageStream[] = [];

/** The browser's view at phone width (`--shots`), the screenshots taken, and its console warnings. */
let VIEW: Page | null = null;
const SHOT_LOG: Array<{ name: string; t: number; liveCards: number; statuses: string[] }> = [];
const WARNINGS: string[] = [];

async function shot(name: string): Promise<void> {
  if (VIEW === null || SHOTS === undefined) return;
  const cards = VIEW.locator('.cv-list > article[data-kind="live"]');
  const statuses = await cards.locator('.cv-live-status').allTextContents();
  const liveCards = await cards.count();
  await VIEW.screenshot({ path: join(SHOTS, `bugfix-2340-${name}-phone-390.png`) });
  SHOT_LOG.push({ name, t: Date.now(), liveCards, statuses });
  log(`screenshot ${name}: ${liveCards} live card(s) drawn${statuses.length > 0 ? ` (${statuses.join(' | ')})` : ''}`);
}

async function openView(browser: Browser, tower: ScratchClaudeTower): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: PHONE.width, height: PHONE.height }, isMobile: true, hasTouch: true });
  const pageUrl = `${tower.base}/workspace/${tower.encodedWorkspace}/`;
  await rememberFlipped(context, pageUrl, ['architect']);
  const page = await context.newPage();
  page.on('console', message => {
    if (message.type() === 'warning') WARNINGS.push(message.text());
  });
  await page.goto(pageUrl);
  await page.getByRole('tab').filter({ has: page.locator('.tab-label').getByText('Architect', { exact: true }) }).click();
  await page.locator('.cv-view').first().waitFor({ state: 'visible' });
  return page;
}

// ---------------------------------------------------------------- driving

async function waitIdle(session: ClaudeSession, what: string, ms = 180_000): Promise<void> {
  await session.waitFor(what, ms, () => session.quietFor(1500) && idle(session, session.screen.view()));
}

async function type(session: ClaudeSession, name: string, prompt: string): Promise<number> {
  log(`${name}: typing`);
  session.send(prompt);
  await session.waitFor(`${name}: the prompt on the composer`, 8_000, () => composerHolds(session.screen.view(), prompt.split('\n')[0]));
  await sleep(300);
  session.send('\r');
  log(`${name}: Enter`);
  return Date.now();
}

/** Wait until the served state is idle and has been for `quietMs`. */
async function servedIdle(session: ClaudeSession, what: string, quietMs: number, ms = 240_000): Promise<void> {
  await session.waitFor(what, ms, () => {
    const last = session.states.at(-1);
    return last?.activity === 'idle' && Date.now() - last.t > quietMs && idle(session, session.screen.view());
  });
}

const LONG = 'Do not use any tools. Write about 500 words of plain prose in paragraphs (no headings, no lists) about the history of lighthouses.';

/** Each distinct row Claude Code drew with a bullet (or a tool's label blinked off), when first seen, and the row under it. */
const BULLETS: Array<{ t: number; row: string; under: string }> = [];

/** Keep every bullet row the screen shows while `run` goes on. */
async function watchingBullets(session: ClaudeSession, run: () => Promise<void>): Promise<void> {
  const seen = new Set<string>();
  const timer = setInterval(() => {
    const rows = session.screen.view();
    rows.forEach((row, i) => {
      if (!/^[⏺●] \S/.test(row) && !/^ {2}[A-Z][\w -]*\(/.test(row)) return;
      if (seen.has(row.trimEnd())) return;
      seen.add(row.trimEnd());
      BULLETS.push({ t: Date.now(), row: row.trimEnd(), under: (rows[i + 1] ?? '').trimEnd() });
    });
  }, 50);
  try {
    await run();
  } finally {
    clearInterval(timer);
  }
}

const SCENARIOS: Record<string, (session: ClaudeSession) => Promise<void>> = {
  /** Several web searches and a fetch in one turn: how their labels are drawn, and what cards they leave. */
  async 'web-tools'(session) {
    await waitIdle(session, 'web-tools: the empty composer');
    await watchingBullets(session, async () => {
      await type(session, 'web-tools', 'Use the WebSearch tool five times, one search at a time, for: how deep is the Atlantic Ocean on average; who invented the Fresnel lens for lighthouses; how long is the river Danube from source to sea; which lighthouse is the tallest in the world; how fast does sound travel in sea water. Then use the WebFetch tool on https://example.com to read its title. Then reply with one short sentence.');
      await session.waitFor('web-tools: three searches drawn', 120_000, () => session.screen.view().filter(row => /^[⏺●] Web Search\(/.test(row)).length >= 3);
      await sleep(1_000);
      await shot('web-search-during');
      await sleep(15_000);
      await servedIdle(session, 'web-tools: idle at the end', 8_000, 400_000);
      await shot('web-search-turn-over');
    });
  },
  /** The other built-in tools, each once: which names this version draws with a space in them. */
  async 'other-tools'(session) {
    await waitIdle(session, 'other-tools: the empty composer');
    await watchingBullets(session, async () => {
      await type(session, 'other-tools', 'This is a test of your tools. Call each of these once, one at a time, skipping any you do not have: Glob for *.sh; Grep for "sleep" in slow15.sh; the to-do or task list tool to add one item named "check the lamp", then to mark it done; Bash with run_in_background set to true for `sh slow20.sh`; the tool that reads a background command\'s output; the tool that stops a background command; the tool that lists MCP resources; ToolSearch for "notebook". Then reply with one short sentence.');
      await sleep(20_000);
      await servedIdle(session, 'other-tools: idle at the end', 8_000, 400_000);
    });
  },
  async bg(session) {
    await waitIdle(session, 'bg: the empty composer');
    await type(session, 'bg', 'Use the Bash tool with run_in_background set to true to run the command `sh slow20.sh` (exactly that, nothing else), then reply with only the word started.');
    // The turn ends with the command still running; its notification comes back about 20 s later.
    await sleep(60_000);
    await servedIdle(session, 'bg: idle after the notification', 5_000);
  },
  async 'bg-prompt'(session) {
    await waitIdle(session, 'bg-prompt: the empty composer');
    await type(session, 'bg-prompt', 'Use the Bash tool with run_in_background set to true to run the command `sh slow15.sh` (exactly that, nothing else), then reply with only the word started.');
    await session.waitFor('bg-prompt: the first turn over', 60_000, () => session.quietFor(800) && idle(session, session.screen.view()) && session.states.at(-1)?.activity !== undefined);
    await sleep(1_000);
    await type(session, 'bg-prompt (long)', LONG);
    await sleep(60_000);
    await servedIdle(session, 'bg-prompt: idle at the end', 8_000);
  },
  async queued(session) {
    await waitIdle(session, 'queued: the empty composer');
    const from = session.events.length;
    await type(session, 'queued', LONG);
    await session.waitFor('queued: text on a live card', 90_000, () => session.events.slice(from).some(({ event }) => event.type === 'live' && event.mode === 'text'));
    await sleep(1_500);
    log('queued: typing a line while it writes');
    session.send('Then add one sentence about the sea.');
    await sleep(500);
    session.send('\r');
    await sleep(20_000);
    await servedIdle(session, 'queued: idle at the end', 8_000);
  },
  /** Run with a low auto-compact threshold (`--env CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=…`): compaction comes mid-turn. */
  async 'compact-auto'(session) {
    await waitIdle(session, 'compact-auto: the empty composer');
    await type(session, 'compact-auto', 'Use the Read tool to read notes1.txt, then notes2.txt, then notes3.txt, then notes4.txt, one at a time. Then use the Bash tool to run `sh slow20.sh` (not in the background). Then reply with one short sentence.');
    await sleep(20_000);
    await servedIdle(session, 'compact-auto: idle at the end', 8_000, 400_000);
  },
  /**
   * A page that leaves mid-turn and comes back by cursor, the only stream open (the session's own is
   * closed first): back after the turn ended and its 5 s ran out; then back during the next turn.
   */
  async reconnect(session) {
    (session as unknown as { streamAbort: AbortController }).streamAbort.abort();
    const page = new PageStream(TOWER!, session.terminalId, 'reconnect page');
    PAGES.push(page);
    page.open();
    const prompt = 'Use the Bash tool to run the command `sh slow20.sh` (not in the background), then reply with one short sentence.';
    await waitIdle(session, 'reconnect: the empty composer');
    await type(session, 'reconnect 1', prompt);
    await sleep(6_000);
    log(`reconnect: the page leaves, holding ${page.held()}`);
    page.close();
    await sleep(35_000);
    await waitIdle(session, 'reconnect 1: over');
    await sleep(8_000);
    page.open();
    await sleep(4_000);
    log(`reconnect: the page is back after the turn, holding ${page.held()}`);
    await type(session, 'reconnect 2', prompt);
    await sleep(6_000);
    log(`reconnect: the page leaves again, holding ${page.held()}`);
    page.close();
    await sleep(25_000);
    await waitIdle(session, 'reconnect 2: over');
    await type(session, 'reconnect 3', prompt);
    await sleep(4_000);
    page.open();
    await sleep(4_000);
    log(`reconnect: the page is back during the next turn, holding ${page.held()}`);
    await sleep(25_000);
    await waitIdle(session, 'reconnect 3: over');
    await sleep(8_000);
    log(`reconnect: at the end the page holds ${page.held()}`);
  },
  /**
   * `/compact` typed while a command runs, so it goes in as soon as the turn ends, while the turn's last
   * card (the fallback) still waits for its reply; then the next prompt's turn.
   */
  async 'compact-queued'(session) {
    await waitIdle(session, 'compact-queued: the empty composer');
    await type(session, 'compact-queued (fill)', 'Do not use any tools. Reply with three sentences about harbours.');
    await waitIdle(session, 'compact-queued: the first turn over', 60_000);
    await type(session, 'compact-queued', 'Reply with the single word ok, then use the Bash tool to run the command `sh slow20.sh` (not in the background). When it finishes, end your turn at once without writing anything else.');
    await sleep(8_000);
    log('compact-queued: typing /compact while the command runs');
    session.send('/compact');
    await sleep(800);
    session.send('\r');
    await sleep(45_000);
    await waitIdle(session, 'compact-queued: idle after compacting', 120_000);
    await shot('compact-queued-compacted');
    await type(session, 'compact-queued (next)', 'Use the Bash tool to run the command `sh slow15.sh` (not in the background), then reply with one short sentence.');
    await sleep(8_000);
    await shot('compact-queued-next-turn');
    await sleep(17_000);
    await waitIdle(session, 'compact-queued: idle at the end', 120_000);
    await sleep(3_000);
    await shot('compact-queued-turn-over');
  },
  /** A background command that finishes while the next turn runs a foreground one. */
  async 'bg-mid'(session) {
    await waitIdle(session, 'bg-mid: the empty composer');
    await type(session, 'bg-mid', 'Use the Bash tool with run_in_background set to true to run the command `sh slow15.sh` (exactly that, nothing else), then reply with only the word started.');
    await session.waitFor('bg-mid: the first turn over', 60_000, () => session.quietFor(800) && idle(session, session.screen.view()));
    await type(session, 'bg-mid (foreground)', 'Use the Bash tool to run the command `sh slow20.sh` (not in the background), then reply with one short sentence.');
    await sleep(45_000);
    await servedIdle(session, 'bg-mid: idle at the end', 8_000);
  },
  /** A line typed while a foreground command runs. */
  async 'queued-tool'(session) {
    await waitIdle(session, 'queued-tool: the empty composer');
    await type(session, 'queued-tool', 'Use the Bash tool to run the command `sh slow20.sh` (not in the background), then reply with one short sentence.');
    await sleep(6_000);
    log('queued-tool: typing a line while the command runs');
    session.send('Then use the Bash tool to run `sh slow15.sh` (not in the background) and reply with the word two.');
    await sleep(500);
    session.send('\r');
    await sleep(50_000);
    await servedIdle(session, 'queued-tool: idle at the end', 8_000);
  },
  /** After `compact-auto` filled the context: the next prompt's turn starts, and Claude Code compacts before answering it. */
  async 'compact-next'(session) {
    await waitIdle(session, 'compact-next: the empty composer');
    await type(session, 'compact-next', 'Use the Bash tool to run `sh slow20.sh` (not in the background), then reply with one short sentence.');
    await sleep(20_000);
    await servedIdle(session, 'compact-next: idle at the end', 8_000, 400_000);
  },
  async 'compact-manual'(session) {
    await waitIdle(session, 'compact-manual: the empty composer');
    await type(session, 'compact-manual', '/compact');
    await sleep(5_000);
    await waitIdle(session, 'compact-manual: idle after compacting', 120_000);
    await sleep(3_000);
  },
  async quick(session) {
    await waitIdle(session, 'quick: the empty composer');
    await type(session, 'quick 1', 'Do not use any tools. Reply with two sentences about rivers.');
    await session.waitFor('quick: the first turn over', 60_000, () => session.states.at(-1)?.activity === 'idle' && idle(session, session.screen.view()));
    await sleep(500);
    await type(session, 'quick 2', LONG);
    await sleep(10_000);
    await servedIdle(session, 'quick: idle at the end', 8_000);
  },
};

// ---------------------------------------------------------------- the run

async function setViewOn(tower: ScratchClaudeTower): Promise<void> {
  const res = await fetch(`${tower.base}/api/conversation-view/setting`, { method: 'PUT', headers: tower.headers(), body: JSON.stringify({ conversationView: 'on' }) });
  if (res.status !== 200) throw new Error(`setting the view on: HTTP ${res.status}`);
}

function hookLog(runDir: string): Array<Record<string, unknown>> {
  const path = join(runDir, 'hooks.log');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => {
    const [at, ...rest] = line.split(' ');
    try {
      const input = JSON.parse(rest.join(' ')) as Record<string, unknown>;
      const tasks = input.background_tasks;
      return { t: Number(at), hook: input.hook_event_name, source: input.source, notification: input.notification_type, tool: input.tool_name, backgroundTasks: Array.isArray(tasks) ? tasks.length : undefined };
    } catch {
      return { t: Number(at), unparsed: true };
    }
  });
}

async function main(): Promise<void> {
  const modelKey = readModelKey();
  const hookCommand = (runDirGuess: string) => `printf '%s ' "$(node -e 'process.stdout.write(String(Date.now()))')" >> ${runDirGuess}/hooks.log; tr -d '\\n' >> ${runDirGuess}/hooks.log; echo >> ${runDirGuess}/hooks.log`;
  const runDir = `/tmp/c2136-${PORT}`;
  const hook = { hooks: [{ type: 'command', command: hookCommand(runDir) }] };
  const tower = await startScratchClaudeTower({
    port: PORT,
    model: 'haiku',
    thinking: false,
    log,
    projectSettings: {
      permissions: { allow: ALLOWED },
      hooks: Object.fromEntries(['UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PostToolUse', 'SubagentStop', 'SessionStart'].map(name => [name, [hook]])),
    },
    files: { 'slow20.sh': SLOW(20), 'slow15.sh': SLOW(15), ...NOTES },
    towerEnv: ENV,
  });
  TOWER = tower;
  const page = new PageModel();
  let session: ClaudeSession | null = null;
  let browser: Browser | null = null;
  let failure: unknown = null;
  try {
    await setViewOn(tower);
    session = new ClaudeSession(tower, await waitForArchitect(tower), 110, 40, { misfit: 'keep' });
    const events = session.events;
    const push = events.push.bind(events);
    events.push = (...items) => {
      for (const item of items) page.apply(item.t, item.event);
      return push(...items);
    };
    await session.connect();
    await startUp(session, tower, { log, mask: () => '[screen hidden]' });
    if (SHOTS !== undefined) {
      mkdirSync(SHOTS, { recursive: true });
      browser = await chromium.launch();
      VIEW = await openView(browser, tower);
      log(`the view is open at phone width; screenshots to ${SHOTS}`);
    }
    for (const name of ONLY) {
      const scenario = SCENARIOS[name];
      if (scenario === undefined) throw new Error(`no scenario ${name}`);
      const before = page.overlaps.length + PAGES.reduce((sum, p) => sum + p.model.overlaps.length, 0);
      await scenario(session);
      const after = page.overlaps.length + PAGES.reduce((sum, p) => sum + p.model.overlaps.length, 0);
      log(`${name}: done; ${after - before} moments with two or more open cards`);
    }
  } catch (err) {
    failure = err;
    log(`stopped: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    const trace = {
      t0: T0,
      events: (session?.events ?? [])
        .filter(({ event }) => ['hello', 'session', 'state', 'live', 'live-end'].includes(String(event.type)) || event.type === 'entries')
        .map(({ t, event }) => event.type === 'entries'
          ? { t, type: 'entries', initial: event.initial, entries: (event.entries as Array<Record<string, unknown>>).map(entry => ({ uuid: entry.uuid, type: entry.type, timestamp: entry.timestamp, sidechain: entry.isSidechain === true, blocks: ((entry.message as { content?: Array<{ type: string }> })?.content ?? []).map(block => block.type) })) }
          : { t, ...event, ...(typeof event.text === 'string' ? { text: String(event.text).slice(0, 60) } : {}) }),
      hooks: hookLog(tower.runDir),
      overlaps: [...page.overlaps, ...PAGES.flatMap(p => p.model.overlaps)],
      shots: SHOT_LOG,
      warnings: WARNINGS,
      bullets: BULLETS,
    };
    for (const p of PAGES) p.close();
    writeFileSync(join(tower.runDir, 'bugfix-2340-trace.json'), `${JSON.stringify(trace, null, 2)}\n`);
    log(`trace: ${join(tower.runDir, 'bugfix-2340-trace.json')}`);
    for (const overlap of trace.overlaps) {
      log(`OVERLAP at ${((overlap.t - T0) / 1000).toFixed(1)}s after ${overlap.after}: ${overlap.cards.map(card => `${card.id.slice(0, 8)} ${card.mode} ${Math.round(card.elapsedMs / 1000)}s ${card.tokens ?? '-'}tok`).join(' | ')}; state ${String(overlap.state?.activity)} turnStart ${overlap.state?.turnStart === null || overlap.state?.turnStart === undefined ? '-' : `${((overlap.t - Number(overlap.state.turnStart)) / 1000).toFixed(0)}s ago`}`);
    }
    for (const bullet of BULLETS) log(`row at ${((bullet.t - T0) / 1000).toFixed(1)}s: ${bullet.row}  /  ${bullet.under}`);
    if (SHOTS !== undefined) log(`the page's console warnings: ${WARNINGS.length === 0 ? 'none' : WARNINGS.join(' / ')}`);
    await browser?.close();
    session?.close();
    await tower.stop({ clean: false });
    checkModelKeyUnchanged(modelKey);
    log(`run folder kept for reading: ${tower.runDir}`);
  }
  if (failure !== null) process.exitCode = 1;
}

await main();
