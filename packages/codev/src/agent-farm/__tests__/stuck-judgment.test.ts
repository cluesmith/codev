/**
 * Spec 2294, plan phase 1: the one judgment of whether a terminal is stuck, and its three readers.
 *
 * SC8's table drives every cause and every exclusion of the spec's section 1, for an architect, a
 * builder, a shell and the Machine Manager, through the served state Tower's lists carry, the owner
 * notice the real drainer sends and the Stuck items, and holds each to the four rules that keep them in
 * step. Then what the table cannot show: how one item changes cause, how old a screen is (SC16),
 * Claude Code's own events for a turn that ended (SC13), and a prompt answered in its terminal, which
 * Claude Code does not report (SC4, #1851).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

vi.mock('../db/index.js', async () => (await import('./helpers/stuck-fakes.js')).dbModule());
vi.mock('../servers/agent-state/liveness.js', async (importActual) =>
  (await import('./helpers/stuck-fakes.js')).livenessModule(importActual));
vi.mock('../servers/tower-terminals.js', async (importActual) =>
  (await import('./helpers/stuck-fakes.js')).terminalsModule(importActual));

import { isStuckId, type AgentLifecycleEvent } from '@cluesmith/codev-types';
import { AT_GATE, redrawn, SCREENS, START, StuckStage, WHOLE_FRAME, type Screen } from './helpers/stuck-stage.js';
import { getGlobalDb } from '../db/index.js';
import * as mailbox from '../db/mailbox.js';
import { MACHINE_SCOPE_KEY, machineManagerAgentState } from '../servers/agent-state/machine-scope.js';
import { parseLifecycleEvent } from '../servers/agent-state/route.js';
import { startStuckRead } from '../servers/stuck-terminals.js';
import { loadCapture } from '../servers/conversation/live/__tests__/harness.js';
import { LIFECYCLE_REPORTER_SCRIPT } from '../utils/lifecycle-reporter.js';

const MINUTE = 60_000;
/** Passes after which Tower says it finds no input box (the liveness threshold). */
const CHECKS = 10;
/** Sent long enough ago to be past the reporting time (3 minutes) at the stage's start. */
const LONG_AGO = START - 4 * MINUTE;

let stage: StuckStage;
let ws: string;

beforeEach(() => {
  stage = new StuckStage();
  ws = stage.workspace('heron');
});

afterEach(() => stage.close());

const ask = { event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } } as const;
const B = 'builder-bugfix-7';

interface Row {
  what: string;
  /** The agent the row is about; a builder by default. */
  agent?: string;
  set: () => Promise<unknown>;
  /** The served state word, or null for none. */
  state: string | null;
  /** Whether a notice that says STUCK is sent. */
  notice: boolean;
  cause: string | null;
  /** A finished builder: its record makes no item. */
  finished?: true;
}

const builder = (screen: Screen, more: { status?: string[]; command?: string } = {}) => stage.builder(ws, 'bugfix-7', { screen, ...more });
/** Claude Code at an empty input box, and at one with "esc to interrupt" under it, its frame whole. */
const AT_BOX: Screen = { ...SCREENS.emptyBox, raw: `${SCREENS.emptyBox.raw}${WHOLE_FRAME}` };
/** The agent reports `event`, and Tower reads its screen twice, once the prompt has had its time to be drawn. */
const askedAndRead = (event: Pick<AgentLifecycleEvent, 'event'> & Partial<AgentLifecycleEvent> = ask) => {
  stage.report(ws, B, event);
  stage.at(5_000);
  stage.served(ws, B);
  stage.at(6_000);
};
const heldLong = (agent = B) => stage.hold(ws, agent, { at: LONG_AGO });

const ROWS: Row[] = [
  // -- a screen Tower recognises -----------------------------------------------------------------
  { what: 'a builder at the account dialog', state: 'needs-input', notice: false, cause: 'screen', set: () => builder(SCREENS.accountDialog) },
  { what: 'the account dialog with a line under it', state: 'needs-input', notice: false, cause: 'screen', set: () => builder(SCREENS.accountDialogWithTrailingLine) },
  { what: 'a builder at folder trust', state: 'needs-input', notice: false, cause: 'screen', set: () => builder(SCREENS.folderTrust) },
  { what: 'a builder at sign-in', state: 'needs-input', notice: false, cause: 'screen', set: () => builder(SCREENS.signIn) },
  { what: 'a dialog, with messages held long', state: 'needs-input', notice: true, cause: 'screen', set: async () => { await builder(SCREENS.accountDialog); heldLong(); await stage.pass(); } },
  { what: 'a dialog quoted in a transcript', state: null, notice: false, cause: null, set: () => builder(SCREENS.quotedDialog) },
  // -- no input box ------------------------------------------------------------------------------
  { what: 'no input box for ten checks, a message just held', state: 'needs-input', notice: false, cause: 'no-input-box', set: async () => { await builder(SCREENS.picker); stage.hold(ws, B); await stage.pass(CHECKS); } },
  { what: 'no input box for nine checks', state: null, notice: false, cause: null, set: async () => { await builder(SCREENS.picker); stage.hold(ws, B); await stage.pass(CHECKS - 1); } },
  { what: 'no input box, with nothing waiting (a stated limit)', state: null, notice: false, cause: null, set: async () => { await builder(SCREENS.picker); await stage.pass(CHECKS); } },
  { what: 'no input box, messages held long', state: 'needs-input', notice: true, cause: 'no-input-box', set: async () => { await builder(SCREENS.picker); heldLong(); await stage.pass(CHECKS); } },
  // -- a reported ask ----------------------------------------------------------------------------
  { what: 'a permission prompt', state: 'needs-input', notice: false, cause: 'asks', set: async () => { await builder(SCREENS.picker); stage.report(ws, B, ask); } },
  { what: 'a prompt refused: back at its empty box (#1851)', state: 'idle', notice: false, cause: null, set: async () => { await builder(AT_BOX); askedAndRead(); } },
  { what: 'a prompt refused, and messages held long by the draft typed since', state: 'working', notice: true, cause: 'messages-held', set: async () => { await builder({ ...SCREENS.draft, raw: `${SCREENS.draft.raw}${WHOLE_FRAME}` }); askedAndRead(); heldLong(); await stage.pass(); } },
  { what: 'the same screen at an app that is not Claude Code: its ask stays', state: 'needs-input', notice: false, cause: 'asks', set: async () => { await builder(AT_BOX, { command: 'codex' }); askedAndRead(); } },
  { what: 'an unspecified ask at an empty box: its word stays', state: 'needs-input', notice: false, cause: null, set: async () => { await builder(AT_BOX); askedAndRead({ event: 'needs-input', needsInput: { kind: 'other' } }); } },
  { what: 'a question', state: 'needs-input', notice: false, cause: 'asks', set: async () => { await builder(SCREENS.picker); stage.report(ws, B, { event: 'needs-input', needsInput: { kind: 'question' } }); } },
  { what: "Claude Code's permission notification, which carries no detail", state: 'needs-input', notice: false, cause: 'asks', set: async () => { await builder(SCREENS.picker); stage.report(ws, B, { event: 'needs-input' }); } },
  { what: 'an unspecified ask: its word stays, and it is no record', state: 'needs-input', notice: false, cause: null, set: async () => { await builder(SCREENS.picker); stage.report(ws, B, { event: 'needs-input', needsInput: { kind: 'other' } }); } },
  { what: 'a finished turn, at an empty input box', state: 'idle', notice: false, cause: null, set: async () => { await builder(SCREENS.emptyBox); stage.report(ws, B, { event: 'turn-ended' }); } },
  { what: 'a running turn', state: 'working', notice: false, cause: null, set: async () => { await builder(SCREENS.emptyBox); stage.report(ws, B, { event: 'turn-started' }); } },
  // -- an ask, whose prompt is also what hides the input box: the agent's own words name it ------
  { what: 'a permission prompt, and no input box for ten checks', state: 'needs-input', notice: false, cause: 'asks', set: async () => { await builder(SCREENS.picker); stage.report(ws, B, ask); stage.hold(ws, B); await stage.pass(CHECKS); } },
  { what: 'a permission prompt, and messages held long with no input box', state: 'needs-input', notice: true, cause: 'asks', set: async () => { await builder(SCREENS.picker); stage.report(ws, B, ask); heldLong(); await stage.pass(CHECKS); } },
  { what: 'an unspecified ask, and no input box for ten checks', state: 'needs-input', notice: false, cause: 'no-input-box', set: async () => { await builder(SCREENS.picker); stage.report(ws, B, { event: 'needs-input', needsInput: { kind: 'other' } }); stage.hold(ws, B); await stage.pass(CHECKS); } },
  { what: "Claude Code's permission notification, with no detail, and no input box for ten checks (#2310's rule)", state: 'needs-input', notice: false, cause: 'no-input-box', set: async () => { await builder(SCREENS.picker); stage.report(ws, B, { event: 'needs-input' }); stage.hold(ws, B); await stage.pass(CHECKS); } },
  { what: 'an ask at a recognised dialog: the dialog names it', state: 'needs-input', notice: false, cause: 'screen', set: async () => { await builder(SCREENS.accountDialog); stage.report(ws, B, ask); } },
  // -- messages held -----------------------------------------------------------------------------
  { what: "a builder's draft over messages held long", state: null, notice: true, cause: 'messages-held', set: async () => { await builder(SCREENS.draft); heldLong(); await stage.pass(); } },
  { what: "a builder's draft over a message just held", state: null, notice: false, cause: null, set: async () => { await builder(SCREENS.draft); stage.hold(ws, B); await stage.pass(); } },
  { what: 'an app no profile matches, messages held long', state: null, notice: true, cause: 'messages-held', set: async () => { await builder(SCREENS.emptyBox, { command: 'mystery-agent' }); heldLong(); await stage.pass(); } },
  { what: 'a message for later, sent long ago', state: null, notice: false, cause: null, set: async () => { await builder(SCREENS.draft); stage.hold(ws, B, { at: LONG_AGO, notBefore: START + MINUTE }); await stage.pass(); } },
  { what: 'a message a person holds for release', state: null, notice: false, cause: null, set: async () => { await builder(SCREENS.draft); const id = heldLong(); getGlobalDb().prepare('UPDATE mailbox SET release_hold = 1 WHERE id = ?').run(id); await stage.pass(); } },
  { what: 'a builder whose session ended without being stopped', state: null, notice: true, cause: 'messages-held', set: async () => { stage.builderOnDisk(ws, 'bugfix-7'); stage.entry(ws).builders.set(B, 'gone'); heldLong(); await stage.pass(); } },
  { what: 'a stopped builder', state: null, notice: false, cause: null, set: async () => { stage.builderOnDisk(ws, 'bugfix-7'); heldLong(); await stage.pass(); } },
  // -- at a gate, exited, finished ---------------------------------------------------------------
  { what: 'at a gate', state: 'blocked', notice: false, cause: null, set: () => builder(SCREENS.emptyBox, { status: AT_GATE }) },
  { what: 'at a gate, with an ask reported', state: 'blocked', notice: false, cause: null, set: async () => { await builder(SCREENS.picker, { status: AT_GATE }); stage.report(ws, B, ask); } },
  { what: 'at a gate and at a dialog', state: 'needs-input', notice: false, cause: 'screen', set: () => builder(SCREENS.accountDialog, { status: AT_GATE }) },
  { what: 'at a gate with no input box', state: 'needs-input', notice: false, cause: 'no-input-box', set: async () => { await builder(SCREENS.picker, { status: AT_GATE }); stage.hold(ws, B); await stage.pass(CHECKS); } },
  { what: 'at a gate, with an ask reported and no input box', state: 'needs-input', notice: false, cause: 'no-input-box', set: async () => { await builder(SCREENS.picker, { status: AT_GATE }); stage.report(ws, B, ask); stage.hold(ws, B); await stage.pass(CHECKS); } },
  { what: 'at a gate, its messages held long by a draft', state: 'blocked', notice: true, cause: 'messages-held', set: async () => { await builder(SCREENS.draft, { status: AT_GATE }); heldLong(); await stage.pass(); } },
  { what: 'exited, its last screen a dialog', state: 'dead', notice: false, cause: null, set: async () => { await builder(SCREENS.accountDialog); stage.exited(ws, B); } },
  { what: 'exited at a gate, its last screen a dialog', state: 'blocked', notice: false, cause: null, set: async () => { await builder(SCREENS.accountDialog, { status: AT_GATE }); stage.exited(ws, B); } },
  { what: 'exited with an ask as its last report', state: 'dead', notice: false, cause: null, set: async () => { await builder(SCREENS.picker); stage.report(ws, B, ask); stage.exited(ws, B); } },
  { what: 'exited, its last screen a dialog, messages held long', state: 'dead', notice: true, cause: 'messages-held', set: async () => { await builder(SCREENS.accountDialog); stage.exited(ws, B); heldLong(); await stage.pass(); } },
  { what: 'a finished builder at a dialog (SC17)', state: 'needs-input', notice: false, cause: 'screen', finished: true, set: () => builder(SCREENS.accountDialog, { status: ['phase: verified'] }) },
  { what: 'a finished builder with messages held long', state: null, notice: true, cause: 'messages-held', finished: true, set: async () => { await builder(SCREENS.draft, { status: ['phase: complete'] }); heldLong(); await stage.pass(); } },
  // -- architects --------------------------------------------------------------------------------
  { what: 'an architect at a dialog, messages held long', agent: 'review', state: 'needs-input', notice: true, cause: 'screen', set: async () => { await stage.architect(ws, 'review', { screen: SCREENS.accountDialog }); heldLong('review'); await stage.pass(); } },
  { what: 'the front-door architect at a dialog: an item, and nobody to tell', agent: 'main', state: 'needs-input', notice: false, cause: 'screen', set: async () => { await stage.architect(ws, 'main', { screen: SCREENS.accountDialog }); heldLong('main'); await stage.pass(); } },
  { what: 'an architect with no input box', agent: 'review', state: 'needs-input', notice: true, cause: 'no-input-box', set: async () => { await stage.architect(ws, 'review', { screen: SCREENS.picker }); heldLong('review'); await stage.pass(CHECKS); } },
  { what: 'the front-door architect with no input box', agent: 'main', state: 'needs-input', notice: false, cause: 'no-input-box', set: async () => { await stage.architect(ws, 'main', { screen: SCREENS.picker }); heldLong('main'); await stage.pass(CHECKS); } },
  { what: 'an architect whose screen cannot be verified, before the tenth check', agent: 'review', state: null, notice: true, cause: 'messages-held', set: async () => { await stage.architect(ws, 'review', { screen: SCREENS.picker }); heldLong('review'); await stage.pass(); } },
  { what: "an architect's ask", agent: 'review', state: 'needs-input', notice: false, cause: 'asks', set: async () => { await stage.architect(ws, 'review', { screen: SCREENS.picker }); stage.report(ws, 'review', ask); } },
  { what: "an architect's draft over messages held long", agent: 'review', state: null, notice: false, cause: null, set: async () => { await stage.architect(ws, 'review', { screen: SCREENS.draft }); heldLong('review'); await stage.pass(); } },
  { what: 'an architect with no session, messages held long', agent: 'review', state: null, notice: false, cause: null, set: async () => { stage.absentArchitect(ws, 'review'); heldLong('review'); await stage.pass(); } },
  // -- shells: messages alone --------------------------------------------------------------------
  { what: 'a shell with messages held long', agent: 'shell-1', state: null, notice: true, cause: 'messages-held', set: async () => { await stage.shell(ws, 'shell-1'); heldLong('shell-1'); await stage.pass(); } },
  { what: 'a shell showing a dialog, with nothing held', agent: 'shell-1', state: null, notice: false, cause: null, set: async () => { const shell = await stage.shell(ws, 'shell-1'); await shell.show(SCREENS.folderTrust); } },
  { what: 'a shell that has gone, messages held long', agent: 'shell-1', state: null, notice: false, cause: null, set: async () => { stage.entry(ws).shells.set('shell-1', 'gone'); heldLong('shell-1'); await stage.pass(); } },
];

describe('SC8: the state word, the notice and the item are one judgment', () => {
  it.each(ROWS)('$what', async ({ agent = B, set, state, notice, cause, finished }) => {
    stage.absentArchitect(ws, 'main');
    await set();

    const served = stage.served(ws, agent);
    const told = stage.noticeAbout(ws, agent);
    const judged = startStuckRead(stage.sources()).judge(ws, stage.entry(ws)).find(({ record }) => record.agent === agent);
    const item = await stage.item(ws, agent);

    expect(served?.state ?? null).toBe(state);
    expect(told?.includes('STUCK') ?? false).toBe(notice);
    expect(judged?.record.cause ?? null).toBe(cause);
    expect(judged?.finished ?? false).toBe(finished === true);

    // The four rules, on what was read and not on what the row expects.
    const stateCause = judged !== undefined && ['screen', 'no-input-box', 'asks'].includes(judged.record.cause);
    const needsInput = served?.state === 'needs-input' && served.needsInput?.kind !== 'other';
    expect(needsInput).toBe(stateCause);
    if (told?.includes('STUCK')) expect(judged).toBeDefined();
    expect(item).toEqual(judged === undefined || judged.finished ? undefined : judged.record);
    // The state word gives the same time.
    if (stateCause) expect(served!.since).toBe(judged.record.since);
  });

  it('the Machine Manager: every cause but held messages, and its senders are never told STUCK', async () => {
    const manager = await stage.machineManager({ screen: SCREENS.folderTrust });
    const record = async () => (await stage.read()).machineManager;
    expect(await record()).toMatchObject({
      id: 'stuck.manager', kind: 'machine-manager', agent: 'manager', cause: 'screen', tabId: null, terminalId: manager.terminalId, heldMessages: 0,
    });

    await manager.show(SCREENS.picker);
    stage.at(2_000);
    await record();
    stage.at(4_000);
    expect(await record()).toBeNull();
    stage.report(null, 'manager', ask);
    expect(await record()).toMatchObject({ cause: 'asks', why: 'At a permission prompt: Bash ls' });
    stage.report(null, 'manager', { event: 'turn-ended' });
    expect(await record()).toBeNull();

    stage.hold(null, 'manager', { at: LONG_AGO });
    await stage.pass(CHECKS);
    expect(await record()).toMatchObject({ cause: 'no-input-box', heldMessages: 1 });

    // Messages merely held, by a draft: its senders are told, and it is no item.
    await manager.show(SCREENS.draft);
    await stage.pass();
    stage.at(6_000);
    expect(await record()).toBeNull();
    const told = getGlobalDb().prepare("SELECT body FROM mailbox WHERE supersede_key LIKE ?").all(`${mailbox.NOTICE_SUPERSEDE_PREFIX}%`) as Array<{ body: string }>;
    expect(told.map(({ body }) => body).join('\n')).not.toContain('STUCK');
  });

  it('a Machine Manager that is not running has no record, whatever is held for it', async () => {
    stage.hold(null, 'manager', { at: LONG_AGO });
    expect((await stage.read()).machineManager).toBeNull();
  });

  it('a stopped workspace has no items', async () => {
    const stopped = stage.workspace('wren', false);
    await stage.builder(stopped, 'bugfix-8', { screen: SCREENS.accountDialog });
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog });
    const { workspaces } = await stage.read();
    expect(workspaces.map(({ name, stuck }) => [name, stuck.map(({ agent }) => agent)])).toEqual([['heron', [B]]]);
  });
});

describe('the record', () => {
  it('names the terminal, its tab and what it runs; oldest first', async () => {
    const review = await stage.architect(ws, 'review', { screen: SCREENS.accountDialog, drawnAt: START - 2 * MINUTE });
    const main = await stage.architect(ws, 'main', { screen: SCREENS.accountDialog, drawnAt: START - MINUTE });
    const spir = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - 3 * MINUTE });
    const items = await stage.items(ws);
    expect(items.map(({ id, kind, tabId, terminalId, harness }) => ({ id, kind, tabId, terminalId, harness }))).toEqual([
      { id: `stuck.builder.${B}`, kind: 'builder', tabId: B, terminalId: spir.terminalId, harness: 'claude' },
      { id: 'stuck.architect.review', kind: 'architect', tabId: 'architect:review', terminalId: review.terminalId, harness: 'claude' },
      { id: 'stuck.architect.main', kind: 'architect', tabId: 'architect', terminalId: main.terminalId, harness: 'claude' },
    ]);
    expect(items.every(({ id }) => isStuckId(id))).toBe(true);
  });

  it('a terminal that takes no keys has no terminal to open', async () => {
    const standIn = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog });
    standIn.shellper.connected = false;
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'screen', tabId: B, terminalId: null });
  });

  it('a builder whose session ended without being stopped: its resume command, and no terminal (scenario 7)', async () => {
    stage.absentArchitect(ws, 'main');
    stage.builderOnDisk(ws, 'bugfix-7');
    stage.entry(ws).builders.set(B, 'gone');
    heldLong();
    await stage.pass();
    const item = await stage.item(ws, B);
    expect(item).toMatchObject({ cause: 'messages-held', terminalId: null, harness: null, heldMessages: 1 });
    expect(item!.action).toContain(`afx spawn ${B} --resume`);
  });

  it('a builder whose worktree cannot be read keeps its item', async () => {
    const standIn = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, status: ['phase: verified'] });
    expect(await stage.item(ws, B)).toBeUndefined();
    fs.rmSync(path.join(ws, '.builders'), { recursive: true });
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'screen', terminalId: standIn.terminalId });
  });

  it("a merged builder is finished once its process has exited, by the overview's held PR states", async () => {
    stage.absentArchitect(ws, 'main');
    const status = ['phase: review', 'pr_history:', '  - phase: review', '    pr_number: 301', '    branch: builder/bugfix-7'];
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.draft, status });
    stage.prStates.set(ws, new Map([[301, { state: 'merged', mergedAt: '2026-11-30T09:00:00Z' }]]));
    heldLong();
    await stage.pass();
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'messages-held' });
    stage.exited(ws, B);
    expect(await stage.item(ws, B)).toBeUndefined();
  });
});

describe('one item throughout, whatever names it (scenario 9)', () => {
  it('a dialog opens over held messages, then is answered: the same id, the words and time of the cause that names it', async () => {
    stage.absentArchitect(ws, 'main');
    const agent = await builder(SCREENS.draft);
    heldLong();
    await stage.pass();
    const before = await stage.item(ws, B);
    expect(before).toMatchObject({ cause: 'messages-held', since: new Date(LONG_AGO).toISOString(), heldMessages: 1 });

    stage.at(MINUTE);
    await agent.show(SCREENS.accountDialog);
    const dialog = await stage.item(ws, B);
    expect(dialog).toMatchObject({ id: before!.id, cause: 'screen', since: new Date(START + MINUTE).toISOString(), heldMessages: 1 });
    expect(dialog!.why).toContain('which account this session continues under');

    stage.at(2 * MINUTE);
    await agent.show(SCREENS.draft);
    await stage.item(ws, B);
    stage.at(2 * MINUTE + 1_000);
    expect(await stage.item(ws, B)).toEqual(before);
  });

  it('a screen comes before an ask, and the ask is there when the screen goes', async () => {
    const agent = await builder(SCREENS.folderTrust);
    stage.report(ws, B, ask);
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'screen' });
    await agent.show(SCREENS.picker);
    await stage.item(ws, B);
    stage.at(1_000);
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'asks', since: new Date(START).toISOString() });
  });

  it('stuck again later: the same id, a later time', async () => {
    const agent = await builder(SCREENS.accountDialog);
    const first = await stage.item(ws, B);
    stage.at(MINUTE);
    await agent.show(SCREENS.emptyBox, WHOLE_FRAME);
    expect(await stage.item(ws, B)).toBeUndefined();
    stage.at(5 * MINUTE);
    await agent.show(SCREENS.accountDialog);
    expect(await stage.item(ws, B)).toEqual({ ...first, since: new Date(START + 5 * MINUTE).toISOString() });
  });
});

describe('SC16: how old a screen is', () => {
  const HOUR = 60 * MINUTE;
  const drawn = new Date(START - HOUR).toISOString();
  const since = async () => (await stage.item(ws, B))?.since;

  it('a dialog drawn an hour before the first reading is an hour old, to the item and to the state word', async () => {
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - HOUR });
    expect(await since()).toBe(drawn);
    expect(stage.served(ws, B)!.since).toBe(drawn);
  });

  it('redrawn whole, redrawn in pieces read part-way, and resized: still an hour', async () => {
    const agent = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - HOUR });
    await stage.read();

    stage.at(MINUTE);
    await agent.show(SCREENS.accountDialog);
    expect(await since()).toBe(drawn);

    // Half a redraw: the dialog is not on the screen, the cursor is hidden, and more is coming.
    const whole = redrawn(SCREENS.accountDialog);
    await agent.draw(`\x1b[?25l${whole.slice(0, 900)}`);
    expect(await since()).toBe(drawn);
    stage.at(MINUTE + 500);
    expect(await since()).toBe(drawn);
    await agent.draw(whole);
    expect(await since()).toBe(drawn);
    stage.at(MINUTE + 5_000);
    expect(await since()).toBe(drawn);

    // A person opens it in a wider window: the terminal is resized and the app draws again.
    agent.session.resize(120, 50);
    await agent.draw(redrawn(SCREENS.accountDialog));
    expect(await since()).toBe(drawn);
  });

  it('while output is unparsed the remembered screen stands', async () => {
    const agent = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - HOUR });
    await stage.read();
    agent.feed(redrawn(SCREENS.emptyBox));
    expect(agent.session.gateScreen!.peek()).toBeNull();
    stage.at(10 * MINUTE);
    expect(await since()).toBe(drawn);
    await agent.parsed();
  });

  it('it ends at one whole frame without it, or at two readings a second apart', async () => {
    const agent = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog });
    await stage.read();
    await agent.show(SCREENS.emptyBox, WHOLE_FRAME);
    expect(await since()).toBeUndefined();

    await agent.draw(`\x1b[?25l${redrawn(SCREENS.accountDialog)}`);
    await stage.read();
    await agent.draw(`\x1b[?25l${redrawn(SCREENS.emptyBox)}`);
    expect(await since()).toBeDefined();
    stage.at(999);
    expect(await since()).toBeDefined();
    stage.at(1_000);
    expect(await since()).toBeUndefined();
  });

  it('another dialog has its own time', async () => {
    const agent = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - HOUR });
    await stage.read();
    stage.at(MINUTE);
    await agent.show(SCREENS.folderTrust);
    const item = await stage.item(ws, B);
    expect(item!.since).toBe(new Date(START + MINUTE).toISOString());
    expect(item!.why).toContain('trust');
  });

  it("an agent that exits and runs again in the same terminal does not keep the old screen's time", async () => {
    const agent = await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - HOUR });
    await stage.read();
    stage.exited(ws, B);
    expect(await since()).toBeUndefined();
    stage.at(MINUTE);
    stage.exited(ws, B, 0);
    const { fakes } = await import('./helpers/stuck-fakes.js');
    fakes.liveness.clear();
    await agent.show(SCREENS.accountDialog);
    expect(await since()).toBe(new Date(START + MINUTE).toISOString());
  });

  it('"no input box" ends at once when nothing is held any more', async () => {
    await builder(SCREENS.picker);
    const held = stage.hold(ws, B);
    await stage.pass(CHECKS);
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'no-input-box', heldMessages: 1 });
    mailbox.dismiss(getGlobalDb(), held);
    await stage.pass();
    expect(await stage.item(ws, B)).toBeUndefined();
  });

  it("an ask keeps its words and its time when Tower then finds no input box, which names it once the ask is over", async () => {
    await builder(SCREENS.picker);
    stage.report(ws, B, ask);
    const before = await stage.item(ws, B);
    expect(before).toMatchObject({ cause: 'asks', why: 'At a permission prompt: Bash ls', heldMessages: 0 });
    stage.hold(ws, B);
    await stage.pass(CHECKS);
    expect(await stage.item(ws, B)).toEqual({ ...before, heldMessages: 1 });
    stage.report(ws, B, { event: 'turn-ended' });
    expect(await stage.item(ws, B)).toMatchObject({ id: before!.id, cause: 'no-input-box', heldMessages: 1 });
  });

  it('a closed terminal leaves nothing: one in its place starts its own time', async () => {
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - HOUR });
    expect(await since()).toBe(drawn);
    stage.entry(ws).builders.delete(B);
    expect(await since()).toBeUndefined();
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog, drawnAt: START - MINUTE });
    expect(await since()).toBe(new Date(START - MINUTE).toISOString());
  });
});

describe("SC13: an architect's finished turn, through Claude Code's own events and the real reporter", () => {
  /** What the reporter script posts for `payload`, parsed by the route's own parser. */
  async function reported(payload: Record<string, unknown>): Promise<AgentLifecycleEvent | null> {
    const bodies: string[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => { bodies.push(body); res.writeHead(204).end(); });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const script = path.join(stage.dir, 'reporter.cjs');
    fs.writeFileSync(script, LIFECYCLE_REPORTER_SCRIPT);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(process.execPath, [script], {
          env: {
            PATH: process.env.PATH, HOME: stage.dir, CODEV_TOWER_KEY: 'k', CODEV_TOWER_PORT: String((server.address() as AddressInfo).port),
            CODEV_ARCHITECT_WORKSPACE: ws, CODEV_ARCHITECT_NAME: 'main',
          },
        }, (err) => (err ? reject(err) : resolve()));
        child.stdin!.end(JSON.stringify({ session_id: 's-1', cwd: ws, ...payload }));
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    return bodies.length === 0 ? null : parseLifecycleEvent(JSON.parse(bodies[0]));
  }

  it('its Stop, and the idle reminder a minute later, are no item; a permission prompt between them is', async () => {
    const architect = await stage.architect(ws, 'main', { screen: SCREENS.emptyBox });
    const apply = async (at: number, payload: Record<string, unknown>) => {
      const event = await reported(payload);
      expect(event).not.toBeNull();
      stage.at(at);
      stage.report(ws, 'main', { ...event!, at: START + at });
    };

    await apply(0, { hook_event_name: 'Stop', stop_hook_active: false });
    expect(await stage.item(ws, 'main')).toBeUndefined();
    expect(stage.served(ws, 'main')).toMatchObject({ state: 'idle' });

    await apply(MINUTE, { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    expect(await stage.item(ws, 'main')).toBeUndefined();
    expect(stage.served(ws, 'main')).toMatchObject({ state: 'idle' });

    await architect.show(SCREENS.picker);
    await apply(2 * MINUTE, { hook_event_name: 'UserPromptSubmit', prompt: 'x' });
    await apply(3 * MINUTE, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(await stage.item(ws, 'main')).toMatchObject({ cause: 'asks', why: 'At a permission prompt: Bash ls' });

    await architect.show(SCREENS.emptyBox);
    await apply(4 * MINUTE, { hook_event_name: 'Stop', stop_hook_active: false });
    expect(await stage.item(ws, 'main')).toBeUndefined();
  });
});

describe('SC4, #1851: a prompt answered in its terminal, which Claude Code does not report', () => {
  /** A builder that shows a recorded turn up to `until`, its prompt reported at the stage's start. */
  async function recorded(name: string, until: number): Promise<void> {
    const { cols, rows, prelude, frames } = loadCapture(name);
    const agent = await builder({ raw: prelude, cols, rows });
    stage.report(ws, B, ask);
    await agent.draw(frames.filter(({ t }) => t <= until).map(({ d }) => d).join(''));
  }
  /** The prompt up, and the approved command started: times in the recording `permission`. */
  const PROMPT_UP = 2_241;
  const APPROVED = 2_300;

  it.each([2_000, 5_000])('approved, the command still running: gone at the second read after its five seconds, %i ms apart', async (apart) => {
    await recorded('permission', APPROVED);
    stage.at(4_000);
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'asks' });
    stage.at(5_000);
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'asks' });
    stage.at(5_000 + apart);
    expect(await stage.item(ws, B)).toBeUndefined();
    expect(stage.served(ws, B)).toMatchObject({ state: 'working', since: new Date(START + 5_000).toISOString() });
    // However long the command runs.
    stage.at(60 * MINUTE);
    expect(await stage.item(ws, B)).toBeUndefined();
    expect(stage.served(ws, B)).toMatchObject({ state: 'working' });
  });

  it('refused: the same, and idle', async () => {
    await recorded('permission-refused', Number.POSITIVE_INFINITY);
    stage.at(5_000);
    expect(await stage.item(ws, B)).toMatchObject({ cause: 'asks' });
    stage.at(7_000);
    expect(await stage.item(ws, B)).toBeUndefined();
    expect(stage.served(ws, B)).toMatchObject({ state: 'idle' });
  });

  it('left open: kept, however often and however late it is read', async () => {
    await recorded('permission', PROMPT_UP);
    for (const ms of [5_000, 7_000, 12_000, 10 * MINUTE, 60 * MINUTE]) {
      stage.at(ms);
      expect(await stage.item(ws, B)).toMatchObject({ cause: 'asks', since: new Date(START).toISOString() });
    }
  });

  it('the Machine Manager: the same, from its own reports', async () => {
    await stage.machineManager({ screen: AT_BOX });
    stage.report(null, 'manager', ask);
    stage.at(5_000);
    expect((await stage.read()).machineManager).toMatchObject({ cause: 'asks' });
    stage.at(7_000);
    expect((await stage.read()).machineManager).toBeNull();
    expect(machineManagerAgentState().store.get(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY)?.pastAsk?.served).toMatchObject({ activity: 'idle' });
  });
});
