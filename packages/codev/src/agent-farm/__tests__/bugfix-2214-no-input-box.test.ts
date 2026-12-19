/**
 * Issue #2214 — a message held because Tower finds no input box in its agent's terminal says so,
 * and says what a person does about it.
 *
 * An agent CLI can show a panel in place of its input row (agy's task list, a model picker, a help
 * or quota overlay). While one is open there is nothing to deliver into, so the gate holds
 * `busy:no-composer-marker`, or `busy:no-region-end` when the panel's selected row begins with the
 * marker's glyph, as a picker's does. Every surface used to word that as a drifted profile or a
 * stuck composer (`afx interrupt`). An app that exited to a shell, and one whose look really has
 * changed, read exactly the same, and Tower cannot tell the four apart. So once the hold has lasted
 * the liveness threshold, each surface says only what is true of all of them: no input box found;
 * look; if a panel is open, what it asks (#2286: no key is called safe); if the normal input box shows, Tower is not reading it. The reason
 * is unchanged, and Tower recognises no panel and sends no key.
 *
 * In process: a stand-in session (a real Tower session object fed through a fake session process),
 * the real gate, the real drainer and its run of passes, and the live bindings Tower serves each
 * surface from. What the CLI prints from them is pinned beside each command's other tests:
 * `inbox-cli.test.ts`, `bugfix-2189-status-remedy.test.ts` and `send-hold-warning.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { TerminalManager } from '../../terminal/pty-manager.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';
import type { PtySession } from '../../terminal/pty-session.js';

const holder = vi.hoisted(() => ({ manager: null as unknown }));
let db: Database.Database | null = null;

// The one shared global.db: the registry (state.ts) and the mailbox read the same rows.
vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!db) {
      db = new Database(':memory:');
      db.exec(GLOBAL_SCHEMA);
    }
    return db;
  };
  return { getDb: ensure, getGlobalDb: ensure, closeDb: () => {}, closeGlobalDb: () => {} };
});

// Tower's own terminal manager writes its logs under the agent-farm directory; this one is the
// test's, so nothing reaches a real Tower's files. The workspace registry is the real one.
vi.mock('../servers/tower-terminals.js', async (importActual) => ({
  ...(await importActual<typeof import('../servers/tower-terminals.js')>()),
  getTerminalManager: () => holder.manager,
}));

import { DIALOGS, dialogGateDetail, FIRST_RUN_SCREENS, firstRunGateDetail, NO_INPUT_BOX_SCREEN, NO_INPUT_BOX_SUMMARY, NO_INPUT_BOX_WORDS, OPEN_PANEL_REMEDY, REDRAW_REMEDY } from '@cluesmith/codev-sdk/hold-verdict';
import {
  formatLivenessWarning,
  formatOwnerNoticeBody,
  getMailboxDrainer,
  makeDeliveryPorts,
  noInputBoxFor,
  stopMailboxDrainer,
  withHeldFacts,
} from '../servers/mailbox-wiring.js';
import { applyLiveAgentFacts } from '../servers/live-agents.js';
import { withRecognisedScreen } from '../servers/recognised-screen.js';
import { MAX_SUMMARY_LENGTH } from '../servers/agent-state/route.js';
import { handleInboxList } from '../servers/tower-routes.js';
import { LIVENESS_MIN_MS } from '../servers/mailbox-delivery.js';
import { projectAgents } from '../peer/reads.js';
import { renderMachineAgents } from '../commands/machine-render.js';
import { getWorkspaceTerminals } from '../servers/tower-terminals.js';
import { agentStateStore } from '../servers/agent-state/store.js';
import { setArchitectByName, upsertBuilder } from '../state.js';
import * as mailbox from '../db/mailbox.js';
import { getGlobalDb } from '../db/index.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';
import type { HeldMessage, OverviewBuilder, PeerReadResult } from '@cluesmith/codev-types';
import type { ServerResponse } from 'node:http';

/** The gate's own captures, at the size they were taken. `codex-picker` is a real capture; `claude-picker` is modelled on it. */
const COLS = 110;
const ROWS = 32;
const capture = (name: string): string =>
  fs.readFileSync(fileURLToPath(new URL(`./fixtures/gate/${name}`, import.meta.url)), 'utf8');

/** agy 1.5's composer marker (its colour, not bold), its transcript echo (same colour, bold), its gray hint. */
const MARK = '\x1b[38;2;138;180;248m>\x1b[39m';
const ECHO = '\x1b[1;38;2;138;180;248m>\x1b[22;39m';
const HINT = '\x1b[38;2;154;160;166mAccept-edits mode: shift+tab to cycle\x1b[39m';

/** The stand-in's idle frame: transcript, then its input row between two rules, cursor on it. */
function composerFrame(cols: number, rows: number): string {
  const rule = '─'.repeat(cols);
  return (
    '\x1b[?1049h\x1b[H\x1b[2J' +
    `${ECHO} an earlier message\r\nits reply\r\n` +
    `\x1b[${rows - 3};1H${rule}` +
    `\x1b[${rows - 2};1H\x1b[2K${MARK} ${HINT}` +
    `\x1b[${rows - 1};1H${rule}` +
    `\x1b[${rows};1H\x1b[2K  standin-model   ~/ws` +
    `\x1b[${rows - 2};3H`
  );
}

/**
 * The stand-in's task-list panel, the shape of #2199's masked record: echoes higher up, full-width
 * list rows in one colour, a short count line, a bold hint line, the cursor on the last row at
 * column 1, and no input row.
 */
function panelFrame(cols: number, rows: number): string {
  let frame = '\x1b[H\x1b[2J' + `${ECHO} an earlier message\r\nits reply\r\n\r\n${ECHO} another message\r\nmore reply\r\n`;
  for (let r = rows - 8; r <= rows - 3; r++) frame += `\x1b[${r};1H\x1b[38;2;200;200;200m${'·'.repeat(cols - 1)}\x1b[39m`;
  return frame + `\x1b[${rows - 1};1H6 tasks` + `\x1b[${rows};1H\x1b[1mesc close · ↑↓ move\x1b[22m` + `\x1b[${rows};1H`;
}

/** A frame caught mid-redraw: the screen cleared and only part of the transcript drawn back. */
function tornFrame(): string {
  return '\x1b[H\x1b[2J' + `${ECHO} an earlier message\r\nits re`;
}

/** A frame whose input row is there, in a colour no profile lists (a change of look, as agy 1.5's was, #2015). */
const recoloured = (cols: number, rows: number): string => composerFrame(cols, rows).replace(MARK, '\x1b[38;2;1;2;3m>\x1b[39m');

describe('the words', () => {
  it('claim only that no input box was found; the rest is what to do for each thing it may be', () => {
    expect(NO_INPUT_BOX_WORDS).toMatch(
      /^Tower has found no input box in its terminal for a while\. Look at that terminal before pressing any key there: if a panel or dialog is open [^;]+; if the app shows its normal input box, /,
    );
    expect(NO_INPUT_BOX_WORDS).toContain(OPEN_PANEL_REMEDY);
    expect(NO_INPUT_BOX_WORDS.endsWith(REDRAW_REMEDY)).toBe(true);
    expect(NO_INPUT_BOX_WORDS).not.toMatch(/drift|interrupt/);
  });

  it.each(['no-composer-marker', 'no-region-end'])('the liveness line (%s) carries them, with no drift and no claim of recent output', (detail) => {
    const w = formatLivenessWarning({ workspacePath: '/ws/heron', toAgent: 'b-1', streak: 10, reason: 'busy', detail, noInputBox: true });
    expect(w.log).toBe(`[inbox] LIVENESS: b-1 @ heron held busy:${detail} for 10 consecutive checks: ${NO_INPUT_BOX_WORDS}`);
    expect(w.body).toContain(NO_INPUT_BOX_WORDS);
  });

  // `NeedsInputDetail.summary` is one line of at most 200 characters, and these are twice that.
  it.each([...FIRST_RUN_SCREENS.map(firstRunGateDetail), ...DIALOGS.map(dialogGateDetail), NO_INPUT_BOX_SCREEN])(
    'the summary served for an agent at %s keeps to the limit; its screen id carries the rest', (screen) => {
      const { needsInput } = withRecognisedScreen(null, screen)!;
      expect(needsInput).toMatchObject({ kind: 'dialog', screen });
      expect(needsInput!.summary!.length).toBeGreaterThan(0);
      expect(needsInput!.summary!.length).toBeLessThanOrEqual(MAX_SUMMARY_LENGTH);
      expect(needsInput!.summary).not.toMatch(/[\x00-\x1f\x7f]/);
    });

  it('the owner notice carries them and no interrupt', () => {
    const body = formatOwnerNoticeBody({
      workspacePath: '/ws/heron', toAgent: 'b-1', reason: 'busy', detail: 'no-region-end',
      ageMs: 240_000, heldCount: 2, streak: 120, noInputBox: true,
    });
    expect(body).toContain('(busy:no-region-end');
    expect(body).toContain(NO_INPUT_BOX_WORDS);
    expect(body).not.toMatch(/afx interrupt|CANNOT VERIFY|drifted/);
  });
});

/** The surface of a shellper client that attaching a session and writing to it touch. */
class FakeShellper extends EventEmitter {
  connected = true;
  welcomeCols = COLS;
  welcomeRows = ROWS;
  lastDataAt = 0;
  writes: string[] = [];
  write(data: string | Buffer): boolean {
    this.writes.push(typeof data === 'string' ? data : data.toString('utf-8'));
    return true;
  }
  resize(): boolean {
    return true;
  }
  disconnect(): void {
    this.connected = false;
  }
}

describe('the live path: a stand-in agent whose input box goes, then comes back', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2214-'));
  fs.mkdirSync(path.join(tmp, 'ws'));
  const WS = normalizeWorkspacePath(path.join(tmp, 'ws'));
  const AGENT = 'bugfix-77';
  let manager: TerminalManager;
  let shellper: FakeShellper;
  let session: PtySession;
  const logs: string[] = [];

  /** The stand-in draws `frame`; resolves once the gate's screen copy has parsed it. */
  async function draw(frame: (cols: number, rows: number) => string): Promise<void> {
    shellper.emit('data', Buffer.from(frame(session.cols, session.rows)));
    await session.gateScreen!.read();
  }

  /**
   * Issue #2505: the liveness mark is ten passes AND `LIVENESS_MIN_MS` on the clock, so the test's clock
   * (`Date.now`, real time plus this offset) only moves forward, a ninth of that before every pass.
   */
  let clockOffset = 0;
  const realNow = Date.now.bind(Date);

  /** One drainer pass for the agent, as the backstop or a fast trigger runs it, a backstop interval on. */
  async function pass(): Promise<void> {
    clockOffset += Math.ceil(LIVENESS_MIN_MS / 9);
    await getMailboxDrainer().scheduleDrain(WS, AGENT);
  }

  function enqueue(body: string): string {
    return mailbox.enqueue(getGlobalDb(), {
      workspacePath: WS, toAgent: AGENT, body, formattedMessage: `[main] ${body}`, fromAgent: 'main', fromWorkspace: WS,
    }).id;
  }

  function statusOf(id: string): string | undefined {
    return mailbox.getById(getGlobalDb(), id)?.status;
  }

  /** Passes until `id` is delivered: the gate also waits for a redrawn composer to hold still. */
  async function passUntilDelivered(id: string): Promise<void> {
    await vi.waitFor(async () => {
      await pass();
      expect(statusOf(id)).toBe('delivered');
    }, { timeout: 10_000, interval: 100 });
    // A pass held while the composer settled armed a retry; let it run, so it adds no pass later.
    await vi.waitFor(() => expect(getMailboxDrainer().pendingInputRetries).toEqual([]), { timeout: 10_000 });
  }

  /** What the overview, the dashboard and the machine's agents read serve for the stand-in. */
  function served() {
    const builder = { id: AGENT, roleId: AGENT, blocked: null, blockedSince: null, phase: 'fix' } as unknown as OverviewBuilder;
    applyLiveAgentFacts([builder], getWorkspaceTerminals().get(WS)!, manager, WS);
    return builder.agentState;
  }

  /** The lines `afx machine agents` prints under "Needs a person", from what the peer read carries. */
  function needsAPerson(): string[] {
    const report = {
      generatedAt: new Date().toISOString(),
      workspaces: [{
        path: WS, name: 'ws', running: true, error: null, architects: [],
        builders: [{
          id: AGENT, issueId: '77', protocol: 'bugfix', phase: 'fix', protocolPhase: 'fix', progress: 0, blockedGate: null,
          blockedSince: null, spawnedByArchitect: 'main', pr: null, agentState: served() ?? null,
        }],
      }],
    } as unknown as Parameters<typeof projectAgents>[0];
    const read = projectAgents(report) as Extract<PeerReadResult, { read: 'agents' }>;
    const lines = renderMachineAgents(read.agents);
    return lines.slice(lines.indexOf('Needs a person') + 1, lines.indexOf('Workspaces') - 1);
  }

  /** What `afx inbox` is served for the workspace. */
  function inbox(): HeldMessage[] {
    let body = '';
    const res = { writeHead: () => res, setHeader: () => res, end: (data: string) => { body = data; } } as unknown as ServerResponse;
    handleInboxList(res, new URL('http://localhost/api/inbox'), WS);
    return JSON.parse(body) as HeldMessage[];
  }

  function wordedLogs(): string[] {
    return logs.filter((line) => line.includes(NO_INPUT_BOX_WORDS));
  }

  /** A stand-in session Tower reads as `command`'s app, showing `screen`, with its drainer running. */
  async function standIn(command: string, screen: string, rows = ROWS): Promise<void> {
    const info = manager.createSessionRaw({ label: AGENT, cwd: WS, command, args: [] });
    session = manager.getSession(info.id)!;
    shellper = new FakeShellper();
    shellper.welcomeRows = rows;
    session.attachShellper(shellper as unknown as IShellperClient, Buffer.from(screen), 4242);
    await session.gateScreen!.read();
    getWorkspaceTerminals().set(WS, {
      architects: new Map([['main', 'no-such-terminal']]),
      builders: new Map([[AGENT, info.id]]),
      shells: new Map(),
      fileTabs: new Map(),
    });
    // Only this test's passes run: the backstop timer is made on a fake clock that never advances,
    // and Tower's own start, which also subscribes the fast triggers, is not used.
    vi.useFakeTimers({ toFake: ['setInterval'] });
    getMailboxDrainer().start(makeDeliveryPorts((level, message) => logs.push(`${level} ${message}`)), getGlobalDb());
    vi.useRealTimers();
  }

  /** The owner's held-message notice for the stand-in, through the real binding, as `main` gets it. */
  function notice(held: string): string | undefined {
    const row = mailbox.getById(getGlobalDb(), held)!;
    makeDeliveryPorts(() => {}).escalateHeldToOwner!({
      workspacePath: WS, toAgent: AGENT, reason: row.reason!, detail: row.detail, ageMs: 240_000, heldCount: 1, streak: 12,
    });
    const key = `${mailbox.NOTICE_SUPERSEDE_PREFIX}${AGENT}`;
    return mailbox.listHeld(getGlobalDb(), WS).find((r) => r.supersede_key === key && r.to_agent === 'main')?.body;
  }

  /** The flag `afx status` words its line from. */
  function statusFlag(): true | undefined {
    return withHeldFacts({ [AGENT]: { agent: AGENT, reason: 'busy', escalated: true } }, WS)[AGENT].noInputBox;
  }

  /** The flag `afx inbox` words its line from, for the stand-in's messages. */
  function inboxFlags(): Array<true | undefined> {
    return inbox().filter((row) => row.toAgent === AGENT).map((row) => row.noInputBox);
  }

  function expectNoWords(): void {
    expect(wordedLogs()).toEqual([]);
    expect(inboxFlags().filter(Boolean)).toEqual([]);
    expect(statusFlag()).toBeUndefined();
    expect(served()?.needsInput).toBeUndefined();
    expect(needsAPerson()).toEqual(['  none']);
  }

  /** All five surfaces: Tower's log, `afx inbox`, `afx status`, "Needs a person", and the notice. */
  function expectWordsEverywhere(held: string): void {
    expect(wordedLogs()).toHaveLength(1);
    expectWordsServed(held);
  }

  /** The four of them that are read on request. */
  function expectWordsServed(held: string): void {
    expect(inboxFlags()).toEqual([true]);
    expect(statusFlag()).toBe(true);
    expect(served()).toMatchObject({
      state: 'needs-input',
      needsInput: { kind: 'dialog', screen: NO_INPUT_BOX_SCREEN, summary: NO_INPUT_BOX_SUMMARY },
    });
    expect(needsAPerson()).toHaveLength(1);
    expect(needsAPerson()[0]).toContain(`${AGENT}: ${NO_INPUT_BOX_WORDS}`);
    expect(notice(held)).toContain(NO_INPUT_BOX_WORDS);
    expect(notice(held)).not.toContain('afx interrupt');
  }

  beforeEach(() => {
    clockOffset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
    db?.close();
    db = null;
    logs.length = 0;
    manager = new TerminalManager({ workspaceRoot: tmp, diskLogEnabled: false });
    holder.manager = manager;
    setArchitectByName(WS, 'main', { name: 'main', cmd: 'claude', startedAt: '2026-01-01T00:00:00.000Z' });
    fs.mkdirSync(path.join(WS, '.builders', AGENT), { recursive: true });
    upsertBuilder({
      id: AGENT, name: AGENT, status: 'implementing', phase: 'fix', worktree: path.join(WS, '.builders', AGENT),
      branch: `builder/${AGENT}`, type: 'bugfix', spawnedByArchitect: 'main',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    agentStateStore.drop(WS, AGENT);
    stopMailboxDrainer();
    getWorkspaceTerminals().delete(WS);
    manager.shutdown();
  });

  afterAll(() => {
    db?.close();
    db = null;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // The kinds of screen it may be, which Tower cannot tell apart, and what the gate calls each.
  const MAY_BE: Array<[what: string, command: string, screen: (cols: number, rows: number) => string, detail: string]> = [
    ["a panel with no marker (agy's task list)", 'agy', panelFrame, 'no-composer-marker'],
    ['a picker whose selected row begins with the marker (claude)', 'claude', () => capture('claude-picker.busy.txt'), 'no-region-end'],
    ['a picker whose selected row begins with the marker (codex, a real capture)', 'codex', () => capture('codex-picker.busy.txt'), 'no-region-end'],
    ['an app that exited to a shell', 'agy', () => '\x1b[?1049l\x1b[H\x1b[2JGoodbye.\r\nuser@host ws % ', 'no-composer-marker'],
    ["an app that exited to a shell whose prompt is the app's marker", 'claude', () => '\x1b[H\x1b[2JGoodbye.\r\n~/ws\r\n❯ ', 'no-region-end'],
    ['a real change of look', 'agy', recoloured, 'no-composer-marker'],
    ['a screen the app has not drawn on', 'codex', () => '\x1b[H\x1b[2J', 'no-composer-marker'],
  ];
  it.each(MAY_BE)('%s: nothing before the threshold, the words on every surface after it', async (_what, command, screen, detail) => {
    await standIn(command, screen(COLS, ROWS));
    const held = enqueue('second');
    for (let i = 0; i < 9; i++) await pass();
    // The reason stays the machine-readable one, before and after.
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ status: 'held', reason: 'busy', detail });
    expectNoWords();

    await pass();
    expectWordsEverywhere(held);
    expect(wordedLogs()[0]).toMatch(new RegExp(`^WARN \\[inbox\\] LIVENESS: bugfix-77 @ ws held busy:${detail} for 10 consecutive checks: `));
    expect(inbox().find((row) => row.id === held)).toMatchObject({ reason: 'busy', detail });
    expect(logs.some((line) => line.includes('drifted'))).toBe(false);
    // Tower sent the app no key.
    expect(shellper.writes).toEqual([]);
  }, 30_000);

  // Issue #2310: Claude Code echoes the command above the panel it opens, drawn like a box holding it. Read
  // as typed text, it gave none of these words, and the notice said a person was working on that line.
  it.each(['claude-2.1.346-config-open-110x40.txt', 'claude-2.1.346-config-after-one-esc-110x40.txt', 'claude-2.1.346-rewind-110x40.txt'])(
    "Claude Code's own panel, its command echoed above it or not (%s): the same words on every surface, and no key", async (file) => {
      await standIn('claude', fs.readFileSync(fileURLToPath(new URL(`./fixtures/panels/${file}`, import.meta.url)), 'utf8'), 40);
      const held = enqueue('second');
      for (let i = 0; i < 9; i++) await pass();
      expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ status: 'held', reason: 'busy', detail: 'no-composer-marker' });
      expectNoWords();
      await pass();
      expectWordsEverywhere(held);
      expect(notice(held)).not.toContain('OCCUPIED');
      expect(shellper.writes).toEqual([]);
    }, 30_000);

  it('an agent that reported what it asks keeps its own words: the prompt is what hides its input box (Issue #2310)', async () => {
    const rule = '─'.repeat(COLS);
    const prompt = ['❯ list the folder', '', rule, ' Bash command', '', '   ls', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'];
    await standIn('claude', `\x1b[H\x1b[2J${prompt.join('\r\n')}\x1b[?25l`);
    const agent = { kind: 'builder' as const, worktreePath: path.join(WS, '.builders', AGENT) };
    const needsInput = { kind: 'permission' as const, tool: 'Bash', summary: 'ls' };
    agentStateStore.apply(WS, AGENT, { agent, sessionId: 'a', event: 'needs-input', at: Date.now(), needsInput });
    const held = enqueue('second');
    for (let i = 0; i < 10; i++) await pass();
    expect(served()).toMatchObject({ state: 'needs-input', needsInput });
    // The hold itself is worded as every hold without an input box is.
    expect(inboxFlags()).toEqual([true]);
    expect(notice(held)).toContain(NO_INPUT_BOX_WORDS);

    // An ask that says nothing of a person, or nothing at all, does not stand in the way. Stamped on
    // the real clock, which the store holds (its own `Date.now`), not the test's advanced one.
    const at = realNow();
    for (const [i, says] of [{ needsInput: { kind: 'other' as const } }, {}].entries()) {
      agentStateStore.apply(WS, AGENT, { agent, sessionId: 'a', event: 'turn-ended', at: at + 2 * i + 1 });
      agentStateStore.apply(WS, AGENT, { agent, sessionId: 'a', event: 'needs-input', at: at + 2 * i + 2, ...says });
      expect(served()).toMatchObject({ needsInput: { kind: 'dialog', screen: NO_INPUT_BOX_SCREEN } });
    }
  }, 30_000);

  it.each([
    ["agy's task list", 'agy', panelFrame(COLS, ROWS), composerFrame(COLS, ROWS)],
    ["claude's picker", 'claude', capture('claude-picker.busy.txt'), capture('claude-idle.clean.txt')],
    ["codex's picker", 'codex', capture('codex-picker.busy.txt'), capture('codex-idle.clean.txt')],
  ])('%s: when a person closes it the held message delivers by itself, and the words go', async (_what, command, open, closed) => {
    await standIn(command, open);
    const held = enqueue('second');
    // Idle all the while, as an app waiting on a panel is: the log line is raised all the same.
    clockOffset += 60_000;
    for (let i = 0; i < 10; i++) await pass();
    expectWordsEverywhere(held);
    expect(shellper.writes).toEqual([]);

    logs.length = 0;
    await draw(() => `\x1b[H\x1b[2J${closed}`);
    // Gone as soon as the input box is drawn, before any pass meets it.
    expectNoWords();
    await passUntilDelivered(held);
    expectNoWords();
  }, 30_000);

  it('an app merely mid-redraw for a moment never gets the words', async () => {
    await standIn('agy', composerFrame(COLS, ROWS));
    await passUntilDelivered(enqueue('first'));
    await draw(tornFrame);
    const held = enqueue('second');
    for (let i = 0; i < 3; i++) {
      await pass();
      expectNoWords();
    }
    expect(statusOf(held)).toBe('held');
    await draw(composerFrame);
    await passUntilDelivered(held);
    expectNoWords();
  }, 30_000);

  it("a person's draft held past the threshold lends a torn frame no words; a panel opened under it still gets its own line", async () => {
    const draft = (cols: number, rows: number): string => `${composerFrame(cols, rows)}\x1b[${rows - 2};3H\x1b[0Khalf a thought`;
    await standIn('agy', draft(COLS, ROWS));
    const held = enqueue('second');
    for (let i = 0; i < 12; i++) await pass();
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ reason: 'busy', detail: 'user-text' });
    await draw(tornFrame);
    await pass();
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ detail: 'no-composer-marker' });
    expectNoWords();

    await draw(draft);
    await pass();
    await draw(panelFrame);
    for (let i = 0; i < 9; i++) await pass();
    expectNoWords();
    await pass();
    expectWordsEverywhere(held);
  }, 30_000);

  it('a screen the gate cannot verify, for one reason and then another, counts as one run', async () => {
    // An input row with no rule below it (no-region-end), and a frame with no input row at all.
    const unbounded = (): string => `\x1b[H\x1b[2J${ECHO} an earlier message\r\nits reply\r\n${MARK} `;
    await standIn('agy', unbounded());
    const held = enqueue('second');
    const details: Array<string | null | undefined> = [];
    for (let i = 0; i < 10; i++) {
      expectNoWords();
      await draw(i % 2 === 0 ? unbounded : tornFrame);
      await pass();
      details.push(mailbox.getById(getGlobalDb(), held)?.detail);
    }
    expect([...new Set(details)]).toEqual(['no-region-end', 'no-composer-marker']);
    expectWordsEverywhere(held);
  }, 30_000);

  it.each([false, true])('passes that looked at no screen (no-profile) do not count towards "for a while" (an idle app: %s)', async (idle) => {
    await standIn('agy', panelFrame(COLS, ROWS));
    // An app no profile matches, until Tower is told which it is.
    const command = vi.spyOn(session, 'command', 'get').mockReturnValue('no-such-app');
    const held = enqueue('second');
    // The stand-in has been idle since it was attached, until it draws.
    if (!idle) await draw(panelFrame);
    for (let i = 0; i < 9; i++) await pass();
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ reason: 'no-profile' });
    command.mockRestore();
    // Issue #2505: "recent output" is asked at the crossing (the next pass, the tenth), which now comes
    // once the run has lasted the mark; a producing app is still drawing then.
    if (!idle) await draw(panelFrame);
    for (let i = 0; i < 9; i++) {
      await pass();
      expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ reason: 'busy', detail: 'no-composer-marker' });
      expectNoWords();
    }
    // The alarm counts all ten passes Tower could not verify, as before, for an app with recent
    // output, as before, and claims no more.
    const alarms = idle ? [] : [expect.stringContaining('Tower could not verify its screen on 10 consecutive checks, the last busy:no-composer-marker')];
    expect(logs.filter((line) => line.includes('LIVENESS'))).toEqual(alarms);
    await pass();
    expectWordsServed(held);
    expect(logs.filter((line) => line.includes('LIVENESS'))).toEqual(alarms);
  }, 30_000);

  it('mail dismissed while the panel is open takes the words with it', async () => {
    await standIn('agy', panelFrame(COLS, ROWS));
    const held = enqueue('second');
    for (let i = 0; i < 10; i++) await pass();
    expect(noInputBoxFor(WS, AGENT)).toBe(true);
    mailbox.dismiss(getGlobalDb(), held);
    await getMailboxDrainer().tick();
    expect(noInputBoxFor(WS, AGENT)).toBe(false);
    expect(served()?.needsInput).toBeUndefined();
  }, 30_000);

  it('a Claude Code dialog Tower recognises keeps its own words', async () => {
    await standIn('claude', '\x1b[H\x1b[2JContinue this session?\r\n\r\n❯ 1. Yes, proceed\r\n  2. No, exit\r\n\r\nEnter to confirm · Esc to exit\r\n');
    const held = enqueue('second');
    for (let i = 0; i < 12; i++) await pass();
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ reason: 'busy', detail: 'dialog' });
    expect(noInputBoxFor(WS, AGENT)).toBe(false);
    expect(wordedLogs()).toEqual([]);
    expect(served()?.needsInput?.screen).toBe('dialog');
  }, 30_000);
});
