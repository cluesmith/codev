/**
 * Issue #2214 — a message held because a panel is open in the agent's app says so, and says how to
 * close it.
 *
 * An agent CLI can show a panel in place of its input row (agy's task list, a model picker, a help
 * or quota overlay). While one is open there is nothing to deliver into, so the gate holds
 * `busy:no-composer-marker`, correctly. Every surface used to word that hold as a drifted profile
 * or a stuck composer (`afx interrupt`). Now, once the hold has lasted the liveness threshold and
 * the screen copy shows the app's own drawing with no input row, each one says: a panel or dialog
 * is open in the app; press Esc in its terminal to close it; delivery resumes by itself.
 * `busy:no-composer-marker` stays the reason. Tower recognises no panel and sends no key.
 *
 * The detector is pinned on headless screens. The live path runs in process: a stand-in session
 * with agy's look (a real Tower session object fed through a fake session process), the real gate,
 * the real drainer and its streak, and the live bindings Tower serves each surface from. What the
 * CLI prints from them is pinned beside each command's other tests: `inbox-cli.test.ts`,
 * `bugfix-2189-status-remedy.test.ts` and `send-hold-warning.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import xtermHeadless from '@xterm/headless';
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

import { PANEL_OPEN_SCREEN, PANEL_OPEN_WORDS } from '@cluesmith/codev-sdk/hold-verdict';
import { classifyBuffer, showsAppWithoutInputRow } from '../servers/render-gate.js';
import { AGY_PROFILE, CLAUDE_PROFILE } from '../servers/gate-profiles.js';
import {
  formatLivenessWarning,
  formatOwnerNoticeBody,
  getMailboxDrainer,
  makeDeliveryPorts,
  panelOpenFor,
  stopMailboxDrainer,
  withHeldFacts,
} from '../servers/mailbox-wiring.js';
import { applyLiveAgentFacts } from '../servers/live-agents.js';
import { handleInboxList } from '../servers/tower-routes.js';
import { projectAgents } from '../peer/reads.js';
import { renderMachineAgents } from '../commands/machine-render.js';
import { getWorkspaceTerminals } from '../servers/tower-terminals.js';
import { setArchitectByName, upsertBuilder } from '../state.js';
import * as mailbox from '../db/mailbox.js';
import { getGlobalDb } from '../db/index.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';
import type { HeldMessage, OverviewBuilder, PeerReadResult } from '@cluesmith/codev-types';
import type { ServerResponse } from 'node:http';

const { Terminal } = xtermHeadless;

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

async function screenOf(frame: string, cols = 60, rows = 20): Promise<InstanceType<typeof Terminal>> {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 100 });
  await new Promise<void>((resolve) => term.write(frame, resolve));
  return term;
}

describe('showsAppWithoutInputRow: the app drew something, and no row is an input row', () => {
  it("agy's task-list panel (#2199's masked record): true, and the gate still holds no-composer-marker", async () => {
    const term = await screenOf(panelFrame(60, 20));
    expect(classifyBuffer(term, 60, 20, AGY_PROFILE)).toEqual({ clean: false, reason: 'busy', detail: 'no-composer-marker' });
    expect(showsAppWithoutInputRow(term, 20, AGY_PROFILE)).toBe(true);
  });

  it('a clean composer: false', async () => {
    const term = await screenOf(composerFrame(60, 20));
    expect(classifyBuffer(term, 60, 20, AGY_PROFILE).clean).toBe(true);
    expect(showsAppWithoutInputRow(term, 20, AGY_PROFILE)).toBe(false);
  });

  it('an input row whose marker is in a colour no profile entry lists (a re-theme, #2015): false, it is a drift', async () => {
    const frame = composerFrame(60, 20).replace(MARK, '\x1b[38;2;1;2;3m>\x1b[39m');
    const term = await screenOf(frame);
    expect(classifyBuffer(term, 60, 20, AGY_PROFILE).detail).toBe('no-composer-marker');
    expect(showsAppWithoutInputRow(term, 20, AGY_PROFILE)).toBe(false);
  });

  it('a blank screen: false, the app has drawn nothing', async () => {
    const term = await screenOf('\x1b[?1049h\x1b[H\x1b[2J');
    expect(showsAppWithoutInputRow(term, 20, AGY_PROFILE)).toBe(false);
  });

  it('a Claude Code dialog it names: false, that screen has its own words', async () => {
    const term = await screenOf(
      'Continue this session?\r\n\r\n❯ 1. Yes, proceed\r\n  2. No, exit\r\n\r\nEnter to confirm · Esc to exit\r\n',
    );
    expect(classifyBuffer(term, 60, 20, CLAUDE_PROFILE).detail).toBe('dialog');
    expect(showsAppWithoutInputRow(term, 20, CLAUDE_PROFILE)).toBe(false);
  });

  it('claude with output and no marker anywhere: true', async () => {
    const term = await screenOf('  Select a model\r\n  1. Default\r\n  2. Opus\r\n');
    expect(classifyBuffer(term, 60, 20, CLAUDE_PROFILE).detail).toBe('no-composer-marker');
    expect(showsAppWithoutInputRow(term, 20, CLAUDE_PROFILE)).toBe(true);
  });
});

describe('the wording, given the fact', () => {
  it('the liveness line names the panel, not a drift, and claims no recent output', () => {
    const w = formatLivenessWarning({ workspacePath: '/ws/heron', toAgent: 'b-1', streak: 10, reason: 'busy', detail: 'no-composer-marker', panelOpen: true });
    expect(w.log).toContain('held busy:no-composer-marker for 10 consecutive checks');
    expect(w.log).toContain(PANEL_OPEN_WORDS);
    expect(w.log).not.toMatch(/drift|recent output/);
    expect(w.body).toContain(PANEL_OPEN_WORDS);
  });

  it('the owner notice names the panel and no interrupt', () => {
    const body = formatOwnerNoticeBody({
      workspacePath: '/ws/heron', toAgent: 'b-1', reason: 'busy', detail: 'no-composer-marker',
      ageMs: 240_000, heldCount: 2, streak: 120, panelOpen: true,
    });
    expect(body).toContain('(busy:no-composer-marker');
    expect(body).toContain(PANEL_OPEN_WORDS);
    expect(body).not.toMatch(/afx interrupt|CANNOT VERIFY|drifted/);
  });
});

/** The surface of a shellper client that attaching a session and writing to it touch. */
class FakeShellper extends EventEmitter {
  connected = true;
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

describe('the live path: a stand-in agy agent opens its task list, then closes it', () => {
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

  /** One drainer pass for the agent, as the backstop or a fast trigger runs it. */
  async function pass(): Promise<void> {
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

  function panelLogs(): string[] {
    return logs.filter((line) => line.includes(PANEL_OPEN_WORDS));
  }

  beforeEach(async () => {
    db?.close();
    db = null;
    logs.length = 0;
    manager = new TerminalManager({ workspaceRoot: tmp, diskLogEnabled: false });
    holder.manager = manager;
    const info = manager.createSessionRaw({ label: AGENT, cwd: WS, command: 'agy', args: [] });
    session = manager.getSession(info.id)!;
    shellper = new FakeShellper();
    session.attachShellper(shellper as unknown as IShellperClient, Buffer.from(composerFrame(session.cols, session.rows)), 4242);
    await session.gateScreen!.read();
    getWorkspaceTerminals().set(WS, {
      architects: new Map([['main', 'no-such-terminal']]),
      builders: new Map([[AGENT, info.id]]),
      shells: new Map(),
      fileTabs: new Map(),
    });
    setArchitectByName(WS, 'main', { name: 'main', cmd: 'claude', startedAt: '2026-01-01T00:00:00.000Z' });
    fs.mkdirSync(path.join(WS, '.builders', AGENT), { recursive: true });
    upsertBuilder({
      id: AGENT, name: AGENT, status: 'implementing', phase: 'fix', worktree: path.join(WS, '.builders', AGENT),
      branch: `builder/${AGENT}`, type: 'bugfix', spawnedByArchitect: 'main',
    });
    // Only this test's passes run: the backstop timer is made on a fake clock that never advances,
    // and Tower's own start, which also subscribes the fast triggers, is not used.
    vi.useFakeTimers({ toFake: ['setInterval'] });
    getMailboxDrainer().start(makeDeliveryPorts((level, message) => logs.push(`${level} ${message}`)), getGlobalDb());
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    stopMailboxDrainer();
    getWorkspaceTerminals().delete(WS);
    manager.shutdown();
  });

  afterAll(() => {
    db?.close();
    db = null;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('every surface names the panel once the hold lasts the threshold, and the words go when it closes', async () => {
    // The gate reads the stand-in's composer: a first message delivers.
    await passUntilDelivered(enqueue('first'));

    // A click opens its task list. The next message is held no-composer-marker.
    const writesBefore = shellper.writes.length;
    await draw(panelFrame);
    const held = enqueue('second');
    for (let i = 0; i < 9; i++) await pass();
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ status: 'held', reason: 'busy', detail: 'no-composer-marker' });
    // Short of the threshold: no surface says it yet.
    expect(panelOpenFor(WS, AGENT)).toBe(false);
    expect(panelLogs()).toEqual([]);
    expect(inbox()).toMatchObject([{ id: held, reason: 'busy', detail: 'no-composer-marker' }]);
    expect(inbox()[0].panelOpen).toBeUndefined();
    expect(withHeldFacts({ [AGENT]: { agent: AGENT, reason: 'busy', escalated: true } }, WS)[AGENT].panelOpen).toBeUndefined();
    expect(served()?.needsInput).toBeUndefined();

    // The tenth held pass crosses the liveness threshold. The stand-in has drawn nothing for a
    // while (an idle app with a panel open), and the line is raised all the same.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    await pass();
    vi.restoreAllMocks();

    // Tower's log: the escalation line names the panel, and no drift.
    expect(panelLogs()).toHaveLength(1);
    expect(panelLogs()[0]).toMatch(/^WARN \[inbox\] LIVENESS: bugfix-77 @ ws held busy:no-composer-marker for 10 consecutive checks/);
    expect(logs.some((line) => line.includes('likely drifted'))).toBe(false);

    // The reason stays the machine-readable one.
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ reason: 'busy', detail: 'no-composer-marker' });

    // `afx inbox` is served the fact beside the reason.
    expect(inbox()).toMatchObject([{ id: held, reason: 'busy', detail: 'no-composer-marker', panelOpen: true }]);

    // `afx status` reads this off the overview's held reasons.
    expect(panelOpenFor(WS, AGENT)).toBe(true);
    expect(withHeldFacts({ [AGENT]: { agent: AGENT, reason: 'busy', escalated: true } }, WS)[AGENT].panelOpen).toBe(true);

    // `afx machine agents` lists it under "Needs a person": served needs-input, by its screen id.
    expect(served()).toMatchObject({
      state: 'needs-input',
      needsInput: { kind: 'dialog', screen: PANEL_OPEN_SCREEN, summary: PANEL_OPEN_WORDS },
    });
    expect(needsAPerson()).toHaveLength(1);
    expect(needsAPerson()[0]).toContain(`${AGENT}: ${PANEL_OPEN_WORDS}`);

    // The held-message notice: the real binding, to the builder's architect.
    const told = makeDeliveryPorts(() => {}).escalateHeldToOwner!({
      workspacePath: WS, toAgent: AGENT, reason: 'busy', detail: 'no-composer-marker', ageMs: 240_000, heldCount: 1, streak: 12,
    });
    expect(told).toBe(true);
    const notice = mailbox.listHeld(getGlobalDb(), WS).find((r) => r.supersede_key === `${mailbox.NOTICE_SUPERSEDE_PREFIX}${AGENT}`);
    expect(notice?.to_agent).toBe('main');
    expect(notice?.body).toContain(PANEL_OPEN_WORDS);
    expect(notice?.body).not.toContain('afx interrupt');

    // Tower sent the app no key: nothing was written to it the whole time the panel was open.
    expect(shellper.writes.length).toBe(writesBefore);

    // A person presses Esc: the stand-in closes its panel and draws its input row. The held
    // message delivers by itself, and the words are gone.
    await draw(composerFrame);
    await passUntilDelivered(held);
    expect(panelOpenFor(WS, AGENT)).toBe(false);
    expect(inbox().filter((row) => row.toAgent === AGENT || row.panelOpen === true)).toEqual([]);
    expect(needsAPerson()).toEqual(['  none']);
    expect(withHeldFacts({ [AGENT]: { agent: AGENT, reason: 'busy', escalated: true } }, WS)[AGENT].panelOpen).toBeUndefined();
    expect(served()?.needsInput).toBeUndefined();
  }, 30_000);

  it('an app merely mid-redraw for a moment never gets the words', async () => {
    await passUntilDelivered(enqueue('first'));
    await draw(tornFrame);
    const held = enqueue('second');
    for (let i = 0; i < 3; i++) {
      await pass();
      expect(panelOpenFor(WS, AGENT)).toBe(false);
      expect(served()?.needsInput).toBeUndefined();
    }
    expect(statusOf(held)).toBe('held');
    await draw(composerFrame);
    await passUntilDelivered(held);
    expect(panelLogs()).toEqual([]);
  }, 30_000);

  it('a person\'s draft held past the threshold lends a torn frame no words; a panel opened under it still gets its own line', async () => {
    const draft = (cols: number, rows: number): string => `${composerFrame(cols, rows)}\x1b[${rows - 2};3H\x1b[0Khalf a thought`;
    await draw(draft);
    const held = enqueue('second');
    for (let i = 0; i < 12; i++) await pass();
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ reason: 'busy', detail: 'user-text' });
    await draw(tornFrame);
    await pass();
    expect(mailbox.getById(getGlobalDb(), held)).toMatchObject({ detail: 'no-composer-marker' });
    expect(panelOpenFor(WS, AGENT)).toBe(false);
    expect(served()?.needsInput).toBeUndefined();

    await draw(draft);
    await pass();
    await draw(panelFrame);
    for (let i = 0; i < 9; i++) await pass();
    expect(panelLogs()).toEqual([]);
    await pass();
    expect(panelLogs()).toHaveLength(1);
    expect(panelOpenFor(WS, AGENT)).toBe(true);
  }, 30_000);

  it('a screen the gate cannot verify for changing reasons still raises the liveness line', async () => {
    // An input row with no rule below it (no-region-end), and a frame with no input row at all.
    const unbounded = (): string => `\x1b[H\x1b[2J${ECHO} an earlier message\r\nits reply\r\n${MARK} `;
    await draw(unbounded);
    const held = enqueue('second');
    const details: Array<string | null | undefined> = [];
    for (let i = 0; i < 10; i++) {
      await draw(i % 2 === 0 ? unbounded : tornFrame);
      await pass();
      details.push(mailbox.getById(getGlobalDb(), held)?.detail);
    }
    expect([...new Set(details)]).toEqual(['no-region-end', 'no-composer-marker']);
    expect(logs.filter((line) => line.includes('LIVENESS'))).toHaveLength(1);
    expect(panelLogs()).toEqual([]);
  }, 30_000);

  it('mail dismissed while the panel is open takes the words with it', async () => {
    await draw(panelFrame);
    const held = enqueue('second');
    for (let i = 0; i < 10; i++) await pass();
    expect(panelOpenFor(WS, AGENT)).toBe(true);
    mailbox.dismiss(getGlobalDb(), held);
    await getMailboxDrainer().tick();
    expect(panelOpenFor(WS, AGENT)).toBe(false);
    expect(served()?.needsInput).toBeUndefined();
  }, 30_000);

  it('a held input row in an unmeasured colour keeps the drift wording past the threshold', async () => {
    await draw((cols, rows) => composerFrame(cols, rows).replace(MARK, '\x1b[38;2;1;2;3m>\x1b[39m'));
    enqueue('second');
    for (let i = 0; i < 10; i++) await pass();
    expect(panelOpenFor(WS, AGENT)).toBe(false);
    expect(panelLogs()).toEqual([]);
    expect(logs.some((line) => line.includes('likely drifted'))).toBe(true);
  }, 30_000);
});
