/**
 * Spec 2136: the screen mirror's optional scrollback, and the two counters the live card's turn mark
 * checks: `seedGeneration`, advanced when `attachShellper` seeds the mirror from a reconnect's replay,
 * and `redrawGeneration`, advanced by an erase of the screen or its scrollback, a reset or a resize.
 */

import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { PtySession, type PtySessionConfig } from '../pty-session.js';
import { SCREEN_SCROLLBACK, SessionScreen } from '../session-screen.js';
import type { IShellperClient } from '../shellper-client.js';

function shellperClient(): IShellperClient {
  const emitter = new EventEmitter() as unknown as IShellperClient;
  Object.defineProperty(emitter, 'lastDataAt', { get: () => Date.now() });
  Object.defineProperty(emitter, 'connected', { get: () => true });
  emitter.write = () => true;
  emitter.resize = () => true;
  return emitter;
}

function session(): PtySession {
  const config: PtySessionConfig = {
    id: 'generations-1',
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
  return new PtySession(config);
}

async function bufferLength(screen: SessionScreen): Promise<number> {
  return (await screen.read()).term.buffer.active.length;
}

describe('SessionScreen scrollback', () => {
  it(`keeps ${SCREEN_SCROLLBACK} rows above the screen by default, and as many as asked otherwise`, async () => {
    const lines = Array.from({ length: 1_200 }, (_, i) => `line ${i}`).join('\r\n');
    const standard = new SessionScreen(80, 24);
    standard.feed(lines);
    expect(await bufferLength(standard)).toBe(24 + SCREEN_SCROLLBACK);
    const short = new SessionScreen(80, 24, 100);
    short.feed(lines);
    expect(await bufferLength(short)).toBe(24 + 100);
  });
});

describe('SessionScreen generations', () => {
  it('a seed from attachShellper advances seedGeneration; an empty one does not', async () => {
    const seeded = session();
    seeded.attachShellper(shellperClient(), Buffer.from('replayed history\r\n'), 1234);
    expect(seeded.gateScreen?.seedGeneration).toBe(1);
    const fresh = session();
    fresh.attachShellper(shellperClient(), Buffer.alloc(0), 1234);
    expect(fresh.gateScreen?.seedGeneration ?? 0).toBe(0);
  });

  it('an erase of the screen or scrollback (selective too), a reset and a resize advance redrawGeneration; drawing does not', async () => {
    const screen = new SessionScreen(80, 24);
    screen.feed('text\r\n\x1b[2K\x1b[J\x1b[1J\x1b[5;1H\x1b[K');
    await screen.read();
    expect(screen.redrawGeneration).toBe(0);
    screen.feed('\x1b[2J');
    await screen.read();
    expect(screen.redrawGeneration).toBe(1);
    screen.feed('\x1b[3J');
    await screen.read();
    expect(screen.redrawGeneration).toBe(2);
    screen.feed('\x1bc');
    await screen.read();
    expect(screen.redrawGeneration).toBe(3);
    screen.feed('\x1b[?2J');
    await screen.read();
    expect(screen.redrawGeneration).toBe(4);
    screen.feed('\x1b[?1J\x1b[?K');
    await screen.read();
    expect(screen.redrawGeneration).toBe(4);
    screen.resize(80, 24);
    expect(screen.redrawGeneration).toBe(4);
    screen.resize(100, 24);
    expect(screen.redrawGeneration).toBe(5);
  });

  it('the erase and reset still do what they did', async () => {
    const screen = new SessionScreen(20, 4);
    screen.feed('one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix');
    screen.feed('\x1b[3J\x1b[2J\x1b[H');
    const view = await screen.read();
    const buffer = view.term.buffer.active;
    expect(buffer.length).toBe(4);
    for (let i = 0; i < 4; i += 1) expect(buffer.getLine(i)?.translateToString(true).trim()).toBe('');
  });
});
