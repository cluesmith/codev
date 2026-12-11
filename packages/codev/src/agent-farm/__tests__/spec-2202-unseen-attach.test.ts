/**
 * Spec 2202 (rule 9) on a real PtySession behind the real socket handler: a window nobody sees (a
 * hidden tab, a terminal another view covers) attaches while Tower cannot give it a snapshot. The
 * process must see no resize at all for it: the redraw that replaces its raw replay lines is a
 * resize, which makes the app draw again for every window, and ends the conversation view's live
 * card on every page (Spec 2136, R2.6). It comes once, when the window is seen.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type http from 'node:http';
import os from 'node:os';

vi.mock('../servers/tower-terminals.js', () => ({
  getTerminalManager: () => ({ getSession: () => undefined }),
  isStartupReconcileSettled: () => true,
  whenStartupReconcileSettled: () => Promise.resolve(),
  logTerminal: vi.fn(),
}));

import { handleTerminalWebSocket } from '../servers/tower-websocket.js';
import { PtySession } from '../../terminal/pty-session.js';
import type { SessionScreen } from '../../terminal/session-screen.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';
import { AgentStateStore } from '../servers/agent-state/store.js';
import { createConversationCounters } from '../servers/conversation/counters.js';
import { LiveCards, type LiveEvent } from '../servers/conversation/live/tracker.js';
import { claudeAgent, report, settingStore } from '../servers/conversation/live/__tests__/harness.js';
import { COLS, ROWS, draw, turnScreen } from '../servers/conversation/live/__tests__/screens.js';

const FRAME_CONTROL = 0x00;

interface FakeClient extends IShellperClient {
  resizeCalls: Array<[number, number]>;
}

/** A session process that draws a frame whenever its size really changes, as a full-screen app does. */
function makeClient(cols: number, rows: number): FakeClient {
  const client = new EventEmitter() as unknown as FakeClient;
  let size: [number, number] = [cols, rows];
  client.resizeCalls = [];
  Object.defineProperty(client, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(client, 'connected', { get: () => true });
  Object.defineProperty(client, 'welcomeCols', { get: () => cols });
  Object.defineProperty(client, 'welcomeRows', { get: () => rows });
  client.write = () => true;
  client.resize = (nextCols: number, nextRows: number) => {
    client.resizeCalls.push([nextCols, nextRows]);
    const changed = size[0] !== nextCols || size[1] !== nextRows;
    size = [nextCols, nextRows];
    if (changed) setTimeout(() => client.emit('data', Buffer.from(`frame at ${nextCols}x${nextRows}\r\n`)), 5);
    return true;
  };
  return client;
}

interface FakeSocket extends EventEmitter {
  readyState: number;
  send: ReturnType<typeof vi.fn>;
}

function makeSocket(): FakeSocket {
  const ws = new EventEmitter() as FakeSocket;
  ws.readyState = 1; // OPEN
  ws.send = vi.fn();
  return ws;
}

function control(type: string, payload: Record<string, unknown>): Buffer {
  return Buffer.concat([Buffer.from([FRAME_CONTROL]), Buffer.from(JSON.stringify({ type, payload }))]);
}

const sockets: FakeSocket[] = [];

/**
 * A window attaching while all three snapshot attempts are overtaken by output, as for a streaming
 * agent. The output is `overtaking`, which each reading of the mirror finds just written.
 */
async function attachWithoutSnapshot(session: PtySession, client: FakeClient, overtaking = 'streaming '): Promise<FakeSocket> {
  const screen = session.gateScreen!;
  const realRead = screen.read.bind(screen);
  const read = vi.spyOn(screen, 'read').mockImplementation(async () => {
    client.emit('data', Buffer.from(overtaking));
    return realRead();
  });
  const snapshot = vi.spyOn(session, 'replaySnapshot');
  const ws = makeSocket();
  sockets.push(ws);
  const req = { headers: { 'user-agent': 'test' }, url: '/?kind=dashboard' } as unknown as http.IncomingMessage;
  await handleTerminalWebSocket(ws as never, session, req);
  expect(await snapshot.mock.results[0].value).toEqual({ ok: false, reason: 'flush-timeout' });
  read.mockRestore();
  return ws;
}

function makeSession(cols = 100, rows = 30): { session: PtySession; client: FakeClient } {
  const session = new PtySession({
    id: 'sess-unseen', command: '', args: [], cols, rows,
    cwd: os.tmpdir(), env: {}, label: 'test', logDir: os.tmpdir(), diskLogEnabled: false,
  });
  const client = makeClient(cols, rows);
  session.attachShellper(client, Buffer.alloc(0), 1);
  client.emit('data', Buffer.from('the app has drawn\r\n'));
  return { session, client };
}

afterEach(() => {
  for (const ws of sockets.splice(0)) ws.emit('close');
  vi.restoreAllMocks();
});

describe('a window nobody sees attaching without a snapshot (Spec 2202, rule 9)', () => {
  it('causes no resize at all; seen, it causes one redraw, which ends at the same size', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { session, client } = makeSession();
    const redraws = vi.spyOn(session, 'redrawForViewer');

    const ws = await attachWithoutSnapshot(session, client);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.resizeCalls).toEqual([]);

    // Shown: it says what it fits, the size the terminal has.
    ws.emit('message', control('resize', { cols: 100, rows: 30 }));
    const redraw = [[100, 30], [100, 29], [100, 30]]; // its size, then the shrink and the restore
    await vi.waitFor(() => expect(client.resizeCalls).toEqual(redraw), { timeout: 4_000 });
    expect(session.info).toMatchObject({ cols: 100, rows: 30 });

    // Once: saying it again, and using the window, ask for no more, with that redraw finished.
    expect(await redraws.mock.results[0].value).toBe('drew');
    ws.emit('message', control('resize', { cols: 100, rows: 30 }));
    ws.emit('message', control('take', { cols: 100, rows: 30, reason: 'focused' }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.resizeCalls).toEqual(redraw);
    expect(redraws).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('seen at another size while nobody holds it, its own resize is the redraw', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { session, client } = makeSession();
    const ws = await attachWithoutSnapshot(session, client);
    ws.emit('message', control('resize', { cols: 47, rows: 53 }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.resizeCalls).toEqual([[47, 53]]);
    expect(session.info).toMatchObject({ cols: 47, rows: 53 });
  });
});

describe('a page reading the conversation attaches without a snapshot (Spec 2136, R2.6)', () => {
  it('the live card goes on on every page; the terminal shown, the redraw comes once', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { session, client } = makeSession(COLS, ROWS);
    const redraws = vi.spyOn(session, 'redrawForViewer');
    // Claude Code drawing in the session: the rows reach Tower's mirror as its output does.
    const claude = { rows: ROWS, feed: (data: string) => client.emit('data', Buffer.from(data)) } as unknown as SessionScreen;
    const { setting, close } = settingStore('on');
    const store = new AgentStateStore(() => Date.now());
    const live = new LiveCards({
      setting, store, agents: { findByStateKey: () => claudeAgent() }, screenOf: () => session.gateScreen,
      counters: createConversationCounters(), log: () => {}, extraction: true, readMs: 20,
    });
    try {
      // Another page, reading the reply as it is written.
      const events: LiveEvent[] = [];
      live.attach(claudeAgent(), (event) => events.push(event)).ready();
      draw(claude, turnScreen(['✻ Pondering… (1s · ↓ 20 tokens · thinking)']));
      report(store, 'turn-started');
      await new Promise((resolve) => setTimeout(resolve, 100));
      draw(claude, turnScreen(['⏺ The sea covers most of the planet.']));
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'live', mode: 'text', text: 'The sea covers most of the planet.' }), { timeout: 4_000 });
      const { id } = events.at(-1)!;
      const before = events.length;

      // This page attaches, its terminal under the conversation: it says no size.
      const ws = await attachWithoutSnapshot(session, client, '\x1b[0m');
      await new Promise((resolve) => setTimeout(resolve, 100));
      draw(claude, turnScreen(['⏺ The sea covers most of the planet.', '', '  Its tides rise and fall.']));
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ text: 'The sea covers most of the planet.\n\nIts tides rise and fall.' }), { timeout: 4_000 });
      for (const event of events.slice(before)) expect(event).toMatchObject({ type: 'live', id, mode: 'text' });
      expect(client.resizeCalls).toEqual([]);
      expect(session.info.resizeCount).toBe(0);

      // Its terminal shown: the redraw, once.
      ws.emit('message', control('resize', { cols: COLS, rows: ROWS }));
      ws.emit('message', control('resize', { cols: COLS, rows: ROWS }));
      expect(await redraws.mock.results[0].value).toBe('drew');
      expect(redraws).toHaveBeenCalledTimes(1);
      expect(client.resizeCalls).toEqual([[COLS, ROWS], [COLS, ROWS - 1], [COLS, ROWS]]);
      expect(session.info.resizeCount).toBe(3);
    } finally {
      live.stop();
      close();
    }
  }, 15_000);
});
