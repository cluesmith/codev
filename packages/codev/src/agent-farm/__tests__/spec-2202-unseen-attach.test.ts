/**
 * Spec 2202 (rule 9) on a real PtySession behind the real socket handler: a window nobody sees (a
 * hidden tab, a terminal another view covers) attaches while Tower cannot give it a snapshot. The
 * process must see no resize at all for it: the redraw that replaces its raw replay lines is a
 * resize, which makes the app draw again for every window, and drops what the gate mirror knows.
 * It comes once, when the window is seen.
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
import { PtySession, REPLAY_FLUSH_ATTEMPTS } from '../../terminal/pty-session.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';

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

/** A window attaching while every snapshot attempt is overtaken by output, as for a streaming agent. */
async function attachWithoutSnapshot(session: PtySession, client: FakeClient): Promise<FakeSocket> {
  const screen = session.gateScreen!;
  const realRead = screen.read.bind(screen);
  const read = vi.spyOn(screen, 'read').mockImplementation(async () => {
    client.emit('data', Buffer.from('streaming '));
    return realRead();
  });
  const ws = makeSocket();
  sockets.push(ws);
  const req = { headers: { 'user-agent': 'test' }, url: '/?kind=dashboard' } as unknown as http.IncomingMessage;
  await handleTerminalWebSocket(ws as never, session, req);
  expect(read).toHaveBeenCalledTimes(REPLAY_FLUSH_ATTEMPTS);
  read.mockRestore();
  return ws;
}

function makeSession(): { session: PtySession; client: FakeClient } {
  const session = new PtySession({
    id: 'sess-unseen', command: '', args: [], cols: 100, rows: 30,
    cwd: os.tmpdir(), env: {}, label: 'test', logDir: os.tmpdir(), diskLogEnabled: false,
  });
  const client = makeClient(100, 30);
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
