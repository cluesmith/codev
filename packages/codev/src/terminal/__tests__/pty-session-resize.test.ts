/**
 * Issue #1482 — resize truth: Tower must not believe a geometry the process never adopted.
 *
 * The render gate classifies a headless mirror of the session's screen, and its verdict is
 * only meaningful if that mirror wraps the way the real TUI does. `PtySession.resize()` used to
 * assign `this.cols`/`this.rows` and resize the mirror on ENTRY, before finding out whether the
 * resize could reach the process — and every caller discarded the boolean that said it could
 * not. A dropped shellper write therefore moved Tower's dimensions and the classification
 * mirror while the kernel winsize, and with it the app's own layout, stayed put. The composer's
 * bounding rule then lands on a different row of the re-wrapped mirror, `findRegionEnd` returns
 * -1, and every message to that agent holds `busy`/`no-region-end` indefinitely.
 *
 * These tests pin the corrected contract:
 *   - applied dimensions move ONLY on a resize that landed;
 *   - the request is not lost when it does not land (spawn and re-attach still honour it);
 *   - the gate mirror never sits at a geometry the process did not take;
 *   - a shellper's WELCOME geometry — the one real measurement available — is adopted on attach.
 */

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PtySession, type PtySessionConfig } from '../pty-session.js';
import type { IShellperClient } from '../shellper-client.js';

interface FakeClient extends IShellperClient {
  connectedState: boolean;
  /** Whether `resize()` reports the frame as sent — the #1198 drop signal. */
  resizeLands: boolean;
  /** Every geometry the session asked this client to apply, landed or not. */
  resizeCalls: Array<{ cols: number; rows: number }>;
  setWelcomeGeometry(cols: number | null, rows: number | null): void;
}

function makeFakeClient(): FakeClient {
  const emitter = new EventEmitter() as unknown as FakeClient;
  let welcomeCols: number | null = null;
  let welcomeRows: number | null = null;
  emitter.connectedState = true;
  emitter.resizeLands = true;
  emitter.resizeCalls = [];
  Object.defineProperty(emitter, 'lastDataAt', { get: () => Date.now() });
  Object.defineProperty(emitter, 'connected', { get: () => emitter.connectedState });
  Object.defineProperty(emitter, 'welcomeCols', { get: () => welcomeCols });
  Object.defineProperty(emitter, 'welcomeRows', { get: () => welcomeRows });
  emitter.setWelcomeGeometry = (c, r) => {
    welcomeCols = c;
    welcomeRows = r;
  };
  emitter.write = () => emitter.connectedState;
  emitter.resize = (cols: number, rows: number) => {
    emitter.resizeCalls.push({ cols, rows });
    return emitter.resizeLands;
  };
  return emitter;
}

function makeSession(cols = 80, rows = 24, clock?: () => number): PtySession {
  const config: PtySessionConfig = {
    id: 'sess-resize',
    command: '',
    args: [],
    cols,
    rows,
    cwd: '/tmp',
    env: {},
    label: 'test',
    logDir: '/tmp',
    diskLogEnabled: false, // avoid touching the filesystem
    clock,
  };
  return new PtySession(config);
}

/** Attach a client and give the session an output byte, which is what creates the gate mirror. */
function attachWithOutput(session: PtySession, client: FakeClient, seed = 'hello\n'): void {
  session.attachShellper(client, Buffer.from(seed), 4242);
}

describe('PtySession.resize commits only what landed (Issue #1482)', () => {
  it('a landed resize moves the applied dimensions and the gate mirror', () => {
    const session = makeSession();
    const client = makeFakeClient();
    attachWithOutput(session, client);

    expect(session.resize(139, 63)).toBe(true);

    expect(session.info.cols).toBe(139);
    expect(session.info.rows).toBe(63);
    expect(session.gateScreen?.cols).toBe(139);
    expect(session.gateScreen?.rows).toBe(63);
  });

  it('a DROPPED resize leaves both the dimensions and the gate mirror untouched', () => {
    // The defect in one test. A dead shellper socket reports the frame as dropped; before
    // #1482 the session had already assigned the new geometry and re-wrapped the mirror,
    // and the gate then classified a screen the app never drew.
    const session = makeSession();
    const client = makeFakeClient();
    attachWithOutput(session, client);
    session.resize(139, 63); // establish a known-applied geometry
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    client.resizeLands = false;
    expect(session.resize(100, 40)).toBe(false);

    expect(session.info.cols).toBe(139);
    expect(session.info.rows).toBe(63);
    expect(session.gateScreen?.cols).toBe(139);
    expect(session.gateScreen?.rows).toBe(63);
    warn.mockRestore();
  });

  it('a resize with no live client is dropped, not committed', () => {
    // No shellper and no node-pty: `status === 'running'` is true but there is nothing to
    // resize. The old code committed anyway.
    const session = makeSession();
    expect(session.resize(120, 50)).toBe(false);
    expect(session.info.cols).toBe(80);
    expect(session.info.rows).toBe(24);
  });

  it('a dropped resize is still REMEMBERED and re-applied once a connection exists', () => {
    // Declining to commit must not mean discarding the request — that would trade one silent
    // wrong geometry for a silently ignored viewer.
    const session = makeSession();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Nothing attached yet: the request is recorded but cannot land.
    expect(session.resize(139, 63)).toBe(false);
    expect(session.info.cols).toBe(80);

    // A shellper connects, reporting the geometry it currently has.
    const client = makeFakeClient();
    client.setWelcomeGeometry(80, 24);
    attachWithOutput(session, client);

    // The pending request was re-sent on attach and, having landed, is now applied.
    expect(client.resizeCalls).toContainEqual({ cols: 139, rows: 63 });
    expect(session.info.cols).toBe(139);
    expect(session.info.rows).toBe(63);
    expect(session.gateScreen?.cols).toBe(139);
    warn.mockRestore();
  });
});

describe('PtySession adopts the shellper WELCOME geometry on attach (Issue #1482)', () => {
  it('adopts the reported geometry over its own belief and warns', () => {
    // The post-restart case: Tower's dimensions come back from the database, the shellper's
    // come from the kernel. A measurement beats a memory.
    const session = makeSession(104, 101);
    const client = makeFakeClient();
    client.setWelcomeGeometry(139, 63);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    attachWithOutput(session, client);

    expect(session.info.cols).toBe(139);
    expect(session.info.rows).toBe(63);
    // The mirror is seeded AFTER the adoption, so it renders the replay at the real geometry.
    expect(session.gateScreen?.cols).toBe(139);
    expect(session.gateScreen?.rows).toBe(63);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('dimension divergence on attach'));
    warn.mockRestore();
  });

  it('keeps its own geometry when the shellper reports none (older shellper)', () => {
    const session = makeSession(104, 101);
    const client = makeFakeClient();
    client.setWelcomeGeometry(null, null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    attachWithOutput(session, client);

    expect(session.info.cols).toBe(104);
    expect(session.info.rows).toBe(101);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('dimension divergence'));
    warn.mockRestore();
  });

  it('says nothing when the shellper agrees with us', () => {
    const session = makeSession(139, 63);
    const client = makeFakeClient();
    client.setWelcomeGeometry(139, 63);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    attachWithOutput(session, client);

    expect(session.info.cols).toBe(139);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("A session's teardown ends an `afx attach` hold's lapse (Spec 2202)", () => {
  /** Take the size as an attach run, tear the session down, then let ten minutes pass. */
  async function lapseAfter(teardown: (session: PtySession, client: FakeClient) => unknown): Promise<string | undefined> {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const session = makeSession();
      const client = makeFakeClient();
      attachWithOutput(session, client);
      session.sizes.attachTake('4242-ab12', 120, 40);
      await teardown(session, client);
      vi.advanceTimersByTime(10 * 60 * 1000);
      return session.sizes.viewersReport().setBy?.how;
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  }

  it('a live session lapses the hold ten minutes after the take', async () => {
    expect(await lapseAfter(() => {})).toBe('lapsed');
  });

  it('detaching the shellper (Tower shutting down) ends it', async () => {
    expect(await lapseAfter((session) => session.detachShellper())).toBe('asked');
  });

  it('the session exiting ends it', async () => {
    expect(await lapseAfter((_session, client) => client.emit('exit', { code: 0, signal: null }))).toBe('asked');
  });

  it('killing a session without a shellper ends it', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const session = makeSession();
      session.sizes.attachTake('4242-ab12', 120, 40);
      await session.kill();
      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(session.sizes.viewersReport().setBy?.how).toBe('asked');
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

describe('PtySession counts the resizes it commits (Spec 2136, SC1.3)', () => {
  it('starts at zero, and adopting a shellper geometry on attach is not a resize', () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    client.setWelcomeGeometry(139, 63);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(session.info.resizeCount).toBe(0);
    attachWithOutput(session, client);
    expect(session.info.resizeCount).toBe(0);
    warn.mockRestore();
  });

  it('counts every landed resize, a same-size one included, and no dropped one', () => {
    const session = makeSession();
    const client = makeFakeClient();
    client.setWelcomeGeometry(80, 24);
    attachWithOutput(session, client);

    expect(session.resize(120, 40)).toBe(true);
    expect(session.resize(120, 40)).toBe(true);
    expect(session.info.resizeCount).toBe(2);

    client.resizeLands = false;
    expect(session.resize(100, 30)).toBe(false);
    expect(session.info.resizeCount).toBe(2);
  });

  it('counts the re-assertion of a dropped resize when it lands on re-attach', () => {
    const session = makeSession();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(session.resize(139, 63)).toBe(false);
    expect(session.info.resizeCount).toBe(0);

    const client = makeFakeClient();
    client.setWelcomeGeometry(80, 24);
    attachWithOutput(session, client);

    expect(session.info.resizeCount).toBe(1);
    warn.mockRestore();
  });
});

describe('PtySession.lastResizeAt and the input a resize\'s quiet holds (Spec 2414, R4.4)', () => {
  /** A session on a clock that reads `now.at`, attached at 80×24 with output (so it has its mirror). */
  function attached(): { session: PtySession; client: FakeClient; now: { at: number } } {
    const now = { at: 1_000 };
    const session = makeSession(80, 24, () => now.at);
    const client = makeFakeClient();
    client.setWelcomeGeometry(80, 24);
    attachWithOutput(session, client);
    return { session, client, now };
  }

  it('0 until a resize; set on the session\'s clock by each resize that changes the size, not by a same-size or dropped one', () => {
    const { session, client, now } = attached();
    expect(session.lastResizeAt).toBe(0);
    now.at = 2_000;
    expect(session.resize(120, 40)).toBe(true);
    expect(session.lastResizeAt).toBe(2_000);
    now.at = 3_000;
    expect(session.resize(120, 40)).toBe(true);
    expect(session.lastResizeAt).toBe(2_000);
    client.resizeLands = false;
    now.at = 4_000;
    expect(session.resize(100, 30)).toBe(false);
    expect(session.lastResizeAt).toBe(2_000);
  });

  it('set when a dropped resize is re-applied on re-attach, at that moment', () => {
    const now = { at: 1_000 };
    const session = makeSession(80, 24, () => now.at);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(session.resize(139, 63)).toBe(false);
    expect(session.lastResizeAt).toBe(0);
    now.at = 5_000;
    const client = makeFakeClient();
    client.setWelcomeGeometry(80, 24);
    attachWithOutput(session, client);
    expect(session.lastResizeAt).toBe(5_000);
    warn.mockRestore();
  });

  it('a person\'s keys or a message written before the app draws after a resize keep the mirror from counting its next frame; a terminal\'s reply does not', async () => {
    for (const [data, origin, held] of [
      ['typed', 'external', true],
      ['a message', 'delivery', true],
      ['\x1b[12;3R', 'external', false],
    ] as const) {
      const { session, client } = attached();
      expect(session.resize(40, 24)).toBe(true);
      session.write(data, origin);
      client.emit('data', Buffer.from('\x1b[?25lframe at 40\x1b[?25h'));
      await session.gateScreen!.read();
      expect({ data, drawn: session.gateScreen!.drawnSinceResize }).toEqual({ data, drawn: !held });
    }
  });
});
