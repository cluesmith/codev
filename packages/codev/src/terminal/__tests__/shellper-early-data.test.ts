/**
 * Issue #2131: output a terminal's program prints within milliseconds of its start must
 * reach the terminal.
 *
 * The shellper registers Tower's connection and writes WELCOME and REPLAY in one synchronous
 * HELLO handler, so anything the program prints afterwards leaves the shellper as a live DATA
 * frame. On a fast host those three frames reach Tower in ONE socket read. Tower's
 * creation-time attach (`await client.connect()` → `await client.waitForReplay()` →
 * `attachShellper`) subscribes the session to 'data' only in promise continuations, which run
 * after that whole read has been parsed and dispatched — so the DATA frame was emitted to no
 * listener and lost for good: it is not in the REPLAY (snapshotted at HELLO) and the shellper
 * never sends it again. The terminal stayed empty although the program ran.
 *
 * The mini shellper here writes WELCOME, REPLAY and DATA back to back in a single write, which
 * is the field's failing case made deterministic.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { once } from 'node:events';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FrameType,
  PROTOCOL_VERSION,
  createFrameParser,
  encodeWelcome,
  encodeReplay,
  encodeData,
  encodeExit,
  encodeGap,
  encodePong,
  type ParsedFrame,
} from '../shellper-protocol.js';
import { ShellperClient, HELD_DATA_MAX_BYTES } from '../shellper-client.js';
import { PtySession } from '../pty-session.js';
import { SessionManager, getProcessStartTime } from '../session-manager.js';
import { tmpTestEndpoint } from './shellper-test-endpoint.js';

const READY = 'wrapper ready\r\n';

/**
 * A shellper that answers HELLO with WELCOME, REPLAY and `data` in ONE socket write, closed by a
 * PONG: frames are handled in order, so the client's 'pong' means every DATA frame before it was.
 */
function backToBackShellper(
  socketPath: string, replay: string, data: string[], after: Buffer[] = [], onFrame: (frame: ParsedFrame) => void = () => {},
): net.Server {
  const server = net.createServer((socket) => {
    const parser = createFrameParser();
    socket.pipe(parser);
    parser.on('data', (frame: ParsedFrame) => {
      onFrame(frame);
      if (frame.type !== FrameType.HELLO) return;
      socket.write(Buffer.concat([
        encodeWelcome({ version: PROTOCOL_VERSION, pid: 4242, cols: 80, rows: 24, startTime: Date.now(), alwaysSendsReplay: true }),
        encodeReplay(Buffer.from(replay, 'utf-8')),
        ...data.map((d) => encodeData(d)),
        ...after,
        encodePong(),
      ]));
    });
  });
  server.listen(socketPath);
  return server;
}

/** Run every queued microtask (the hand-over is one). */
function afterMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('Issue #2131: DATA arriving with WELCOME and REPLAY is not lost', () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const fn of cleanups.splice(0)) {
      try { fn(); } catch { /* noop */ }
    }
  });

  function setup(replay: string, data: string[], after: Buffer[] = []): { client: ShellperClient; session: PtySession; logPath: string; handled: Promise<unknown> } {
    const socketPath = tmpTestEndpoint('shellper-early-data-');
    const server = backToBackShellper(socketPath, replay, data, after);
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellper-early-data-log-'));
    const client = new ShellperClient(socketPath);
    // Subscribed before connect: the PONG can arrive in the same read as WELCOME.
    const handled = once(client, 'pong');
    const session = new PtySession({
      id: 'early-data', command: '', args: [], cols: 80, rows: 24, cwd: os.tmpdir(), env: {},
      label: 'early-data', logDir,
    });
    cleanups.push(() => client.disconnect());
    cleanups.push(() => server.close());
    cleanups.push(() => { try { fs.unlinkSync(socketPath); } catch { /* noop */ } });
    cleanups.push(() => { try { fs.rmdirSync(path.dirname(socketPath)); } catch { /* noop */ } });
    cleanups.push(() => fs.rmSync(logDir, { recursive: true, force: true }));
    return { client, session, logPath: path.join(logDir, 'early-data.log'), handled };
  }

  it('reaches the session log, its ring and its viewers through the creation-time attach', async () => {
    const { client, session, logPath, handled } = setup('', [READY]);

    // Tower's creation-time attach, as tower-routes/tower-instances run it.
    await client.connect();
    const replay = await client.waitForReplay();
    session.attachShellper(client, replay, 4242);
    const seen: string[] = [];
    session.addClient({ send: (d) => { seen.push(String(d)); } });
    await handled;
    await afterMicrotasks();

    expect(fs.readFileSync(logPath, 'utf-8')).toBe(READY);
    expect(session.attach({ send: () => {} }).join('')).toContain('wrapper ready');
    expect(seen.join('')).toBe(READY);
  });

  it('Issue #2234: a GAP among the held frames reaches the session once the held DATA is handed over', async () => {
    const { client, session, handled } = setup('', ['one\r\n'], [encodeGap({ droppedBytes: 7, droppedFrames: 1 }), encodeData('two\r\n')]);
    const order: string[] = [];
    client.on('gap', (gap) => order.push(`gap ${gap.droppedBytes}`));

    await client.connect();
    const replay = await client.waitForReplay();
    session.attachShellper(client, replay, 4242); // launched: not armed until the GAP
    client.on('data', (d: Buffer) => order.push(String(d)));
    await handled;
    await afterMicrotasks();

    expect(session.repaintNudgeArmed).toBe(true);
    expect(session.screenRebuilt).toBe(true);
    expect(order).toEqual(['one\r\n', 'two\r\n', 'gap 7']);
  });

  it('keeps the order REPLAY, then every early DATA frame in arrival order', async () => {
    const { client, session, logPath, handled } = setup('before\r\n', ['one\r\n', 'two\r\n', 'three\r\n']);

    await client.connect();
    const replay = await client.waitForReplay();
    session.attachShellper(client, replay, 4242);
    await handled;
    await afterMicrotasks();

    // The disk log holds live output only (the replay seeds the ring, not the log).
    expect(fs.readFileSync(logPath, 'utf-8')).toBe('one\r\ntwo\r\nthree\r\n');
    expect(session.attach({ send: () => {} })).toEqual(['before\r', 'one\r', 'two\r', 'three\r']);
  });

  it('holds output for a subscriber that arrives event-loop turns after connecting', async () => {
    const { client, handled } = setup('', ['early\r\n']);

    await client.connect();
    await handled;
    await afterMicrotasks(); // a full turn passes with no subscriber, as on the reconnect paths
    const got: string[] = [];
    client.on('data', (buf: Buffer) => { got.push(buf.toString()); });
    await afterMicrotasks();
    expect(got).toEqual(['early\r\n']);
  });

  it(`keeps only the most recent ${HELD_DATA_MAX_BYTES} bytes for a client nobody consumes`, async () => {
    const half = HELD_DATA_MAX_BYTES / 2;
    const frames = ['a', 'b', 'c'].map((ch) => ch.repeat(half));
    const { client, handled } = setup('', frames);

    await client.connect();
    await handled;
    const got: string[] = [];
    const gaps: unknown[] = [];
    client.on('gap', (gap) => gaps.push(gap));
    client.on('data', (buf: Buffer) => { got.push(buf.toString()); });
    await afterMicrotasks();
    // 1.5x the bound arrived unconsumed: the oldest frame went, the newest two stayed, in order.
    expect(got.map((s) => [s[0], s.length])).toEqual([['b', half], ['c', half]]);
    // Issue #2234: the frame that went is output lost, and the subscriber is told so.
    expect(gaps).toEqual([{ droppedBytes: half, droppedFrames: 1 }]);
  });

  // Bugfix #2277: the EXIT of a program that ended while nobody was connected follows WELCOME and
  // REPLAY, so it arrives as the DATA above does, and it was lost the same way: after a Tower
  // restart the terminal of a program already gone stayed open.
  const EXIT = { code: 3, signal: null };

  it('Bugfix #2277: an EXIT arriving with WELCOME and REPLAY reaches every listener added later, once', async () => {
    const { client, handled } = setup('', [], [encodeExit(EXIT)]);
    const heard: string[] = [];

    await client.connect();
    client.on('exit', (exit) => heard.push(`first ${exit.code}`));
    await client.waitForReplay().then(() => heard.push('replay'));
    await handled;
    await afterMicrotasks(); // as on the reconnect paths, the terminal subscribes turns later
    client.once('exit', (exit) => heard.push(`later ${exit.code}`));
    const removed = (): void => { heard.push('removed'); };
    client.on('exit', removed);
    client.off('exit', removed);
    await afterMicrotasks();

    // Before the replay's continuation: what awaits the replay asks then whether the program ended.
    expect(heard).toEqual(['first 3', 'replay', 'later 3']);
    expect(client.listenerCount('exit')).toBe(1);
  });

  it('Bugfix #2277: once the program is replaced, a listener added later is not told of the old one\'s exit', async () => {
    const { client, handled } = setup('', [], [encodeExit(EXIT)]);
    await client.connect();
    await handled;
    client.spawn({ command: 'sh', args: [], cwd: '/', env: {} });
    const heard: unknown[] = [];
    client.on('exit', (exit) => heard.push(exit));
    await afterMicrotasks();
    expect(heard).toEqual([]);
  });

  it('Bugfix #2277: the terminal shows what the program printed, then ends', async () => {
    const { client, session, logPath, handled } = setup('', ['bye\r\n'], [encodeExit(EXIT)]);
    const ended: unknown[] = [];
    await client.connect();
    session.attachShellper(client, await client.waitForReplay(), 4242);
    session.on('exit', (code) => ended.push([code, fs.readFileSync(logPath, 'utf-8')]));
    await handled;
    await afterMicrotasks();
    expect(ended).toEqual([[3, 'bye\r\n']]);
  });

  // Admission reads this process's start time, as the POSIX reconnect does; the client under it is the same on Windows.
  it.skipIf(process.platform === 'win32')('Bugfix #2277: a reconnect to a program that ended lets the session go before its replay is read', async () => {
    const socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellper-early-exit-'));
    const socketPath = path.join(socketDir, 'shellper-ended.sock');
    const server = backToBackShellper(socketPath, '', [], [encodeExit(EXIT)]);
    const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent/shellper.js', nodeExecutable: process.execPath });
    cleanups.push(() => manager.shutdown());
    cleanups.push(() => server.close());
    cleanups.push(() => fs.rmSync(socketDir, { recursive: true, force: true }));
    const exits: unknown[] = [];
    manager.on('session-exit', (id, exit) => exits.push([id, exit.code]));

    const client = await manager.reconnectSession('ended', socketPath, process.pid, (await getProcessStartTime(process.pid))!);
    if (!(client instanceof ShellperClient)) throw new Error('expected a connected client');
    await client.waitForReplay();

    expect(exits).toEqual([['ended', 3]]);
    expect(manager.holdsSession('ended')).toBe(false);
  });

  // An architect's session restarts its program when it exits. One that ended while Tower was stopped
  // used to be started again only when its EXIT happened to arrive late enough to be heard.
  it.skipIf(process.platform === 'win32')('Bugfix #2277: a reconnect to a program that ended starts it again when the session restarts its program', async () => {
    const socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellper-early-exit-'));
    const socketPath = path.join(socketDir, 'shellper-ended.sock');
    let started!: (spawn: unknown) => void;
    const spawned = new Promise((resolve) => { started = resolve; });
    const server = backToBackShellper(socketPath, '', [], [encodeExit({ code: 0, signal: null })], (frame) => {
      if (frame.type === FrameType.SPAWN) started(JSON.parse(frame.payload.toString('utf-8')));
    });
    const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent/shellper.js', nodeExecutable: process.execPath });
    cleanups.push(() => manager.shutdown());
    cleanups.push(() => server.close());
    cleanups.push(() => fs.rmSync(socketDir, { recursive: true, force: true }));

    const client = await manager.reconnectSession('ended', socketPath, process.pid, (await getProcessStartTime(process.pid))!, {
      command: 'agent', args: ['--go'], cwd: '/', env: {}, restartDelay: 0,
    });
    if (!(client instanceof ShellperClient)) throw new Error('expected a connected client');

    expect(await spawned).toMatchObject({ command: 'agent', args: ['--go'] });
    expect(manager.holdsSession('ended')).toBe(true);
  });
});
