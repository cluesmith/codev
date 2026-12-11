/**
 * attachWithReplay routing (PIR #1354) — the shared attach-site decision:
 * snapshot for fresh attaches and alt-screen resumes, delta lines for
 * normal-buffer resumes, raw-ring fallback (with the detection log line) when
 * the snapshot cannot be produced.
 */

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { attachWithReplay } from '../attach-replay.js';
import { PtySession, type PtySessionConfig } from '../pty-session.js';
import type { IShellperClient } from '../shellper-client.js';

function makeSession(): { session: PtySession; feed: (data: string) => void } {
  const config: PtySessionConfig = {
    id: 'route-1',
    command: '',
    args: [],
    cols: 80,
    rows: 24,
    cwd: '/tmp',
    env: {},
    label: 'test',
    logDir: '/tmp',
    diskLogEnabled: false,
  };
  const session = new PtySession(config);
  const emitter = new EventEmitter() as unknown as IShellperClient;
  Object.defineProperty(emitter, 'lastDataAt', { get: () => Date.now() });
  Object.defineProperty(emitter, 'connected', { get: () => true });
  emitter.write = () => true;
  emitter.resize = () => true;
  session.attachShellper(emitter, Buffer.alloc(0), 1234);
  const feed = (data: string): void => {
    (emitter as unknown as EventEmitter).emit('data', Buffer.from(data, 'utf-8'));
  };
  return { session, feed };
}

const nullClient = { send: (): void => undefined };

describe('attachWithReplay (PIR #1354)', () => {
  it('fresh attach serves the snapshot and attaches the client', async () => {
    const { session, feed } = makeSession();
    feed('hello world\r\n');
    const logs: string[] = [];
    const replay = await attachWithReplay(session, nullClient, null, (level, msg) => logs.push(`${level} ${msg}`));
    expect(replay.kind).toBe('snapshot');
    // A snapshot paints the whole terminal: a client holding a screen clears it first (#2123).
    expect(replay.repaint).toBe(true);
    expect(session.clientCount).toBe(1);
    expect(logs.some((l) => l.startsWith('INFO replay-snapshot session=route-1'))).toBe(true);
  });

  it('normal-buffer resume keeps the delta-lines path (no snapshot)', async () => {
    const { session, feed } = makeSession();
    feed('line one\nline two\nline three\n');
    await session.gateScreen!.read();
    const replaySpy = vi.spyOn(session, 'replaySnapshot');
    const replay = await attachWithReplay(session, nullClient, session.ringBuffer.currentSeq - 1, undefined);
    expect(replay).toEqual({ kind: 'lines', lines: ['line three'], repaint: false });
    expect(replaySpy).not.toHaveBeenCalled();
    expect(session.clientCount).toBe(1);
  });

  it('resume routed correctly even when the alt-screen enter is fed but not yet parsed (Codex iter-1 regression)', async () => {
    const { session, feed } = makeSession();
    // Feed the alt-screen enter and DO NOT flush: the unparsed mirror still
    // reads 'normal'. Routing must flush before deciding, or this resume takes
    // the delta path and re-creates the nudge dependence.
    feed('\x1b[?1049h\x1b[2J\x1b[1;1HJUST ENTERED TUI');
    const replay = await attachWithReplay(session, nullClient, session.ringBuffer.currentSeq, undefined);
    expect(replay.kind).toBe('snapshot');
    if (replay.kind !== 'snapshot') return;
    expect(replay.data).toContain('JUST ENTERED TUI');
  });

  it('flush-timeout fallback logs the bounded attempt count', async () => {
    const { session, feed } = makeSession();
    feed('content\r\n');
    const screen = session.gateScreen!;
    const realRead = screen.read.bind(screen);
    vi.spyOn(screen, 'read').mockImplementation(async () => {
      feed('drift');
      return realRead();
    });
    const logs: string[] = [];
    const replay = await attachWithReplay(session, nullClient, null, (level, msg) => logs.push(`${level} ${msg}`));
    expect(replay.kind).toBe('lines');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^WARN replay-snapshot-fallback session=route-1 reason=flush-timeout bytesWritten=\d+ attempts=3$/);
  });

  it('alternate-buffer resume serves the snapshot (the nudge-dependent case)', async () => {
    const { session, feed } = makeSession();
    feed('shell\r\n\x1b[?1049h\x1b[2J\x1b[1;1HTUI SCREEN');
    await session.gateScreen!.read();
    expect(session.screenBufferType).toBe('alternate');
    const replay = await attachWithReplay(session, nullClient, session.ringBuffer.currentSeq, undefined);
    expect(replay.kind).toBe('snapshot');
    // A resume answered with a snapshot repaints too: it carries the scrollback the client holds (#2123).
    expect(replay.repaint).toBe(true);
    if (replay.kind !== 'snapshot') return;
    expect(replay.data).toContain('TUI SCREEN');
  });

  it('no-mirror falls back to raw attach at INFO (routine, not a desync)', async () => {
    const config: PtySessionConfig = {
      id: 'route-idle', command: '', args: [], cols: 80, rows: 24,
      cwd: '/tmp', env: {}, label: 'test', logDir: '/tmp', diskLogEnabled: false,
    };
    const session = new PtySession(config);
    const logs: string[] = [];
    const replay = await attachWithReplay(session, nullClient, null, (level, msg) => logs.push(`${level} ${msg}`));
    expect(replay).toEqual({ kind: 'lines', lines: [], repaint: true });
    expect(logs).toEqual(['INFO replay-snapshot-fallback session=route-idle reason=no-mirror bytesWritten=0']);
  });

  it('no-mirror on a session that has drawn (mirror torn down) is a fallback Tower must redraw for (Spec 2202)', async () => {
    const { session, feed } = makeSession();
    feed('history\r\n');
    vi.spyOn(session, 'replaySnapshot').mockResolvedValue({ ok: false, reason: 'no-mirror' });
    const replay = await attachWithReplay(session, nullClient, null, undefined);
    expect(replay).toMatchObject({ kind: 'lines', fallback: true });
  });

  it('serialize-error falls back to the raw ring replay with a WARN detection line', async () => {
    const { session, feed } = makeSession();
    feed('recoverable content\n');
    vi.spyOn(session.gateScreen!, 'serialize').mockImplementation(() => {
      throw new Error('desync');
    });
    const logs: string[] = [];
    const replay = await attachWithReplay(session, nullClient, null, (level, msg) => logs.push(`${level} ${msg}`));
    expect(replay.kind).toBe('lines');
    // Every ring line of a fresh attach: a repaint as well (#2123).
    expect(replay.repaint).toBe(true);
    if (replay.kind !== 'lines') return;
    expect(replay.lines).toEqual(['recoverable content']);
    expect(session.clientCount).toBe(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toBe(
      `WARN replay-snapshot-fallback session=route-1 reason=serialize-error bytesWritten=${session.bytesWritten} err=desync`,
    );
  });

  it('fallback on an alt-screen resume degrades to the delta path (todays behavior)', async () => {
    const { session, feed } = makeSession();
    feed('\x1b[?1049h\x1b[2J\x1b[1;1Halt content no newlines');
    await session.gateScreen!.read();
    vi.spyOn(session.gateScreen!, 'serialize').mockImplementation(() => {
      throw new Error('desync');
    });
    const replay = await attachWithReplay(session, nullClient, session.ringBuffer.currentSeq, undefined);
    // getSince for a caught-up alt-screen client returns just the partial — exactly today.
    expect(replay.kind).toBe('lines');
    expect(replay.repaint).toBe(false);
  });
});
