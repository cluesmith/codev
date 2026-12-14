/**
 * Issue #1897: an agent whose session process (shellper) started before Issue #2234's fix held its
 * messages as `busy:no-composer-marker` while its screen showed an input box. Such a process drops
 * its output to Tower from the moment Tower's connection backs up until it drains, and says
 * nothing, so any large draw (the app's own, or its answer to a redraw request) reaches Tower's
 * screen copy without its end, where the input box is. It keeps every byte in its replay first,
 * though. So Tower no longer asks such an app to redraw (the answer is cut the same way): it reads
 * the replay over a second, read-only connection and rebuilds its copy from that.
 *
 * Run against the pre-fix shellper's own code (a frozen copy under
 * `terminal/__tests__/fixtures/pre-2234-shellper/`), with synthetic output: the cut, the re-read,
 * the held message that then delivers with no key and no resize, and what the second connection
 * leaves alone. Then the cases where a re-read must change nothing, through stand-in clients, and
 * the terminal log's length in the gate's log lines.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { ShellperProcess as PreFixShellperProcess } from '../../terminal/__tests__/fixtures/pre-2234-shellper/shellper-process.js';
import { ShellperProcess, type IShellperPty, type PtyOptions } from '../../terminal/shellper-process.js';
import { ShellperClient, type IShellperClient } from '../../terminal/shellper-client.js';
import { PtySession } from '../../terminal/pty-session.js';
import { testEndpointIn } from '../../terminal/__tests__/shellper-test-endpoint.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import { deliverAgentMail, type DeliveryPorts } from '../servers/mailbox-delivery.js';
import { AGY_PROFILE } from '../servers/gate-profiles.js';
import { classifyAgentScreen, composerFingerprintForSession, requestRepaintForSession } from '../servers/mailbox-wiring.js';

const WS = '/ws/heron';
const AGENT = 'main';
const MARK = '\x1b[38;2;138;180;248m>\x1b[39m';
const HINT = '\x1b[38;2;154;160;166mAccept-edits mode: shift+tab to cycle\x1b[39m';
const RULE = '─'.repeat(80);

/** The stand-in app's input rows at 80x24, drawn last, as agy draws them. */
const COMPOSER = `\x1b[21;1H${RULE}\x1b[22;1H\x1b[2K${MARK} ${HINT}\x1b[23;1H${RULE}\x1b[24;1H\x1b[2K  standin-model   ~/ws\x1b[22;3H`;

/** A panel drawn over the whole screen, with no input rows (a dialog waiting for a person). */
const PANEL = '\x1b[H\x1b[2J' + 'Allow this command?\r\n  1. Yes\r\n  2. No\r\n';

/** A whole small frame: a few transcript rows, then the input rows. */
function smallFrame(): string {
  return '\x1b[?1049h\x1b[H\x1b[2J' + 'transcript\r\n'.repeat(19) + COMPOSER;
}

/** A whole-screen redraw large enough to back Tower's connection up: thousands of transcript rows, input rows last. */
function largeFrame(): string {
  let frame = '\x1b[?1049h\x1b[H\x1b[2J';
  for (let i = 0; i < 3_000; i++) frame += `transcript row ${i} `.padEnd(70, '.') + '\r\n';
  return frame + COMPOSER;
}

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** The app inside the session process; records everything Tower sends it. */
class RecordingPty implements IShellperPty {
  pid = 4321;
  writes: string[] = [];
  resizes: Array<{ cols: number; rows: number }> = [];
  private dataCallback: ((data: string) => void) | null = null;
  spawn(_command: string, _args: string[], _options: PtyOptions): void {}
  write(data: string): void { this.writes.push(data); }
  resize(cols: number, rows: number): void { this.resizes.push({ cols, rows }); }
  kill(): void {}
  onData(callback: (data: string) => void): void { this.dataCallback = callback; }
  onExit(): void {}
  /** The app writes `text` in pieces of `size` bytes, as a PTY delivers it. */
  draw(text: string, size = 4096): void {
    for (let i = 0; i < text.length; i += size) this.dataCallback?.(text.slice(i, i + size));
  }
}

interface ShellperConnection { socket: net.Socket; clientType: string; paused: boolean }

/** A Tower session on a running session process of the given build, launched by Tower (fed live). */
async function towerOn(build: 'pre-fix' | 'current', opts: { logDir?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reread-1897-'));
  const socketPath = testEndpointIn(dir, 's.sock');
  const pty = new RecordingPty();
  const shellper = build === 'pre-fix'
    ? new PreFixShellperProcess(() => pty, socketPath, 10_000, () => {})
    : new ShellperProcess(() => pty, socketPath, 10_000, () => {});
  await shellper.start('agy', [], dir, {}, 80, 24);
  const client = new ShellperClient(socketPath);
  await client.connect();
  const replay = await client.waitForReplay();
  const session = new PtySession({
    id: `term-${build}`, command: 'agy', args: [], cols: 80, rows: 24, cwd: dir, env: {}, label: 'Architect',
    logDir: opts.logDir ?? dir, diskLogEnabled: opts.logDir !== undefined,
  });
  session.attachShellper(client, replay, pty.pid, `shellper-${build}`);
  cleanups.push(() => {
    session.detachShellper();
    client.disconnect();
    shellper.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const connections = (): Map<string, ShellperConnection> =>
    (shellper as unknown as { connections: Map<string, ShellperConnection> }).connections;
  return { pty, shellper, client, session, connections };
}

/** Resolves once Tower has stopped receiving output for a moment and its screen copy has parsed it all. */
async function settled(session: PtySession): Promise<void> {
  let last = -1;
  while (session.ringBuffer.bytesWritten !== last) {
    last = session.ringBuffer.bytesWritten;
    await new Promise((r) => setTimeout(r, 50));
  }
  await session.gateScreen?.read();
}

/**
 * Backs Tower's connection up on the pre-fix process for one draw, the way a busy Tower does: its
 * first write reports the socket full, so the process drops everything after it until 'drain'.
 */
async function drawWhileBackedUp(t: Awaited<ReturnType<typeof towerOn>>, frame: string): Promise<void> {
  const [[, tower]] = [...t.connections()].filter(([, c]) => c.clientType === 'tower');
  const write = tower.socket.write.bind(tower.socket) as (chunk: Buffer) => boolean;
  let full = true;
  tower.socket.write = ((chunk: Buffer) => {
    const ok = write(chunk);
    return full ? false : ok;
  }) as typeof tower.socket.write;
  t.pty.draw(frame);
  full = false;
  tower.socket.emit('drain');
  await settled(t.session);
}

const detail = async (session: PtySession) => (await classifyAgentScreen(session, AGY_PROFILE)).detail;

describe('#1897 the pre-fix session process keeps in its replay what it never sent to Tower', () => {
  it('a large draw cut on its way leaves no composer; a re-read rebuilds it, sending the app nothing', async () => {
    const t = await towerOn('pre-fix');
    expect(t.client.reportsGaps).toBe(false);
    expect(t.session.predatesOutputFix).toBe(true);
    expect(t.session.canRereadReplay).toBe(true);

    // A whole frame first: the gate reads the composer.
    t.pty.draw(smallFrame());
    await settled(t.session);
    expect(await detail(t.session)).toBe('empty');

    // Then the app redraws everything while Tower's connection is backed up: the end never arrives.
    const before = t.session.ringBuffer.bytesWritten;
    await drawWhileBackedUp(t, largeFrame());
    expect(t.session.ringBuffer.bytesWritten - before).toBeLessThan(largeFrame().length / 10);
    expect(await detail(t.session)).toBe('no-composer-marker');

    // Re-read: the copy is rebuilt from the replay, and the composer is back.
    expect(await t.session.rereadFromSessionProcess(0)).toBe('reread');
    expect(await detail(t.session)).toBe('empty');
    expect(t.session.lastReread?.bytes).toBeGreaterThan(largeFrame().length / 2);

    // Nothing reached the app: no key, no resize. Tower's own connection is the one it had, and still carries output.
    expect(t.pty.writes).toEqual([]);
    expect(t.pty.resizes).toEqual([]);
    expect([t.session.cols, t.session.rows]).toEqual([80, 24]);
    expect(t.session.clientCount).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect([...t.connections().values()].map((c) => c.clientType)).toEqual(['tower']);
    const ring = t.session.ringBuffer.bytesWritten;
    t.pty.draw('later output');
    await settled(t.session);
    expect(t.session.ringBuffer.bytesWritten).toBe(ring + 'later output'.length);
  }, 20_000);

  it('re-reads again only once the app has drawn since: the same bytes rebuild the same screen', async () => {
    const t = await towerOn('pre-fix');
    t.pty.draw(smallFrame());
    await settled(t.session);
    expect(await t.session.rereadFromSessionProcess(0)).toBe('reread');
    expect(await t.session.rereadFromSessionProcess(0)).toBe('unchanged');
    expect(await t.session.rereadFromSessionProcess(0)).toBe('unchanged');
    t.pty.draw('x');
    await settled(t.session);
    expect(await t.session.rereadFromSessionProcess(60_000)).toBe('drawing'); // within the quiet window
    expect(await t.session.rereadFromSessionProcess(0)).toBe('reread');
  }, 20_000);

  it("the app draws just after the replay is taken while Tower's connection is backed up: the replay is not used", async () => {
    const t = await towerOn('pre-fix');
    t.pty.draw(smallFrame());
    await settled(t.session);
    await drawWhileBackedUp(t, largeFrame());
    expect(await detail(t.session)).toBe('no-composer-marker');

    // Tower's connection is backed up again, so the process drops what the app writes now; and the
    // app writes the moment the second connection has its replay: a panel with no input box.
    const [[, tower]] = [...t.connections()].filter(([, c]) => c.clientType === 'tower');
    tower.paused = true;
    const connections = t.connections();
    const register = connections.set.bind(connections);
    connections.set = (id: string, c: ShellperConnection) => {
      const result = register(id, c);
      if (c.clientType === 'terminal') setImmediate(() => t.pty.draw(PANEL));
      return result;
    };
    const ring = t.session.ringBuffer.bytesWritten;
    expect(await t.session.rereadFromSessionProcess(0)).toBe('drew-during');
    expect(t.session.ringBuffer.bytesWritten).toBe(ring); // Tower never saw the panel
    expect(await detail(t.session)).toBe('no-composer-marker'); // the cut copy stays: never the stale replay's input box

    // Once drained, the next re-read takes the replay with the panel in it: still no input box, so still held.
    connections.set = register;
    tower.paused = false;
    expect(await t.session.rereadFromSessionProcess(0)).toBe('reread');
    expect(await detail(t.session)).not.toBe('empty');
    expect(t.pty.writes).toEqual([]);
    expect(t.pty.resizes).toEqual([]);
  }, 20_000);

  it('a drop always begins with a byte that reaches Tower, so a draw after a re-read is never taken for "unchanged"', async () => {
    // The pre-fix process marks a connection backed up only on a write that was itself queued, and
    // clears the mark at 'drain', which comes before Tower has read what was queued. So after the
    // quiet window Tower's connection is not backed up, and a new drop starts with a frame that arrives.
    const t = await towerOn('pre-fix');
    t.pty.draw(smallFrame());
    await settled(t.session);
    await drawWhileBackedUp(t, largeFrame());
    expect(await t.session.rereadFromSessionProcess(0)).toBe('reread');
    expect(await detail(t.session)).toBe('empty');
    const tower = [...t.connections().values()].find((c) => c.clientType === 'tower')!;
    expect(tower.paused).toBe(false);

    // The app opens a large panel (no input rows) while Tower's connection reports itself full again.
    const ring = t.session.ringBuffer.bytesWritten;
    await drawWhileBackedUp(t, '\x1b[H\x1b[2J' + 'panel row '.repeat(20_000) + PANEL);
    expect(t.session.ringBuffer.bytesWritten).toBeGreaterThan(ring); // the first frame arrived
    expect(await detail(t.session)).not.toBe('empty'); // never the replay's input box
    expect(await t.session.rereadFromSessionProcess(0)).toBe('reread'); // not 'unchanged'
    expect(await detail(t.session)).not.toBe('empty');
    expect(t.pty.writes).toEqual([]);
  }, 20_000);

  it('a session on a current session process is never re-read: its output reaches Tower whole', async () => {
    const t = await towerOn('current');
    expect(t.client.reportsGaps).toBe(true);
    expect(t.session.predatesOutputFix).toBe(false);
    expect(t.session.canRereadReplay).toBe(false);
    expect(await t.session.rereadFromSessionProcess(0)).toBe('unavailable');
  }, 20_000);
});

describe('#1897 a held message to such an agent delivers after the re-read, with no ask and no key', () => {
  let db: Database.Database;
  afterEach(() => db?.close());

  it('the field shape: a good copy cut by the app\'s own draw, then a message', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const t = await towerOn('pre-fix');
    t.pty.draw(smallFrame());
    await settled(t.session);
    await drawWhileBackedUp(t, largeFrame());
    expect(await detail(t.session)).toBe('no-composer-marker');

    const writes: string[] = [];
    const logs: string[] = [];
    const ports: DeliveryPorts = {
      getSessionForAgent: () => t.session,
      resolveProfile: () => AGY_PROFILE,
      classify: (s, p) => classifyAgentScreen(s, p),
      composerFingerprint: (s, p) => composerFingerprintForSession(s, p),
      requestRepaint: (s, p) => requestRepaintForSession(s, (_level, msg) => { logs.push(msg); }, p),
      writeMessage: (_s, msg, _noEnter, precheck) => {
        const abort = precheck();
        if (abort) return { status: 'aborted', abort };
        writes.push(msg);
        return { status: 'written' };
      },
      watchEcho: () => Promise.resolve({ verify: () => Promise.resolve(true) }),
      broadcast: () => {},
      onHeldStateChange: () => {},
      onEscalation: () => {},
      onLiveness: () => {},
      remoteDeliveryAllowed: () => true,
      log: () => {},
      now: () => Date.now(),
    };
    const row = mailbox.enqueue(db, {
      workspacePath: WS, toAgent: AGENT, body: 'status?', formattedMessage: '### [ARCHITECT INSTRUCTION] ###\nstatus?',
    });

    // The app has been quiet past the re-read's window (1.5 s), as an idle one is.
    await new Promise((r) => setTimeout(r, 1_600));
    let outcome = await deliverAgentMail(ports, db, WS, AGENT);
    for (let n = 0; n < 5 && outcome.delivered.length === 0; n++) {
      await new Promise((r) => setTimeout(r, (outcome.retryAfterMs ?? 200) + 20));
      outcome = await deliverAgentMail(ports, db, WS, AGENT);
    }
    expect(outcome.delivered).toEqual([row.id]);
    expect(writes).toHaveLength(1);
    expect(logs[0]).toMatch(
      /^\[inbox\] terminal term-pre-fix: no composer on the screen copy the gate reads \(no terminal log length for it\); its session process predates Issue #2234's fix and can cut a draw short on its way to Tower, so Tower rebuilt the copy from that process's replay instead of asking the app to redraw \(\d+ bytes in \d+ ms, over a second read-only connection: no key, no resize\)$/,
    );
    expect(t.pty.resizes).toEqual([]);
    expect(t.pty.writes).toEqual([]); // the fake port wrote nothing to the app either
    expect(t.session.inputSeq).toBe(0);
  }, 30_000);
});

interface StandInClient extends IShellperClient {
  resizeCalls: Array<{ cols: number; rows: number }>;
  /** What `readReplay` does when called. */
  onRead: () => Promise<Buffer>;
  /** Output the second connection receives after the replay. */
  bytesAfter: number;
}

/** A session process (older than #2234 unless `reportsGaps`) whose replay read is scripted per test. */
function standInClient(reportsGaps = false, connected: () => boolean = () => true): StandInClient {
  const emitter = new EventEmitter() as unknown as StandInClient;
  emitter.resizeCalls = [];
  emitter.onRead = () => Promise.resolve(Buffer.from(smallFrame()));
  emitter.bytesAfter = 0;
  Object.defineProperty(emitter, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(emitter, 'connected', { get: connected });
  Object.defineProperty(emitter, 'welcomeCols', { get: () => null });
  Object.defineProperty(emitter, 'welcomeRows', { get: () => null });
  Object.defineProperty(emitter, 'reportsGaps', { get: () => reportsGaps });
  emitter.write = () => true;
  emitter.resize = (cols: number, rows: number) => { emitter.resizeCalls.push({ cols, rows }); return true; };
  emitter.readReplay = async () => ({ replay: await emitter.onRead(), bytesAfter: emitter.bytesAfter });
  return emitter;
}

/** A launched session on `client`, whose copy shows a cut frame: transcript, no input rows. */
async function cutSession(client: StandInClient, logDir?: string, id = 'term-plover'): Promise<PtySession> {
  const session = new PtySession({
    id, command: 'agy', args: [], cols: 80, rows: 24, cwd: os.tmpdir(), env: {}, label: 'Architect',
    logDir: logDir ?? os.tmpdir(), diskLogEnabled: logDir !== undefined,
  });
  session.attachShellper(client, Buffer.alloc(0), 4242, 'shellper-plover');
  client.emit('data', Buffer.from('\x1b[?1049h\x1b[H\x1b[2J' + 'transcript\r\n'.repeat(23) + 'transcript cut in the mid\x1b[38;2;1'));
  await session.gateScreen!.read();
  cleanups.push(() => session.detachShellper());
  return session;
}

describe('#1897 a re-read changes nothing when it cannot be sure of the replay', () => {
  it.each([
    ['the app drew while the replay was read', 'drew-during', (c: StandInClient) => { c.onRead = async () => { c.emit('data', Buffer.from('more')); return Buffer.from(smallFrame()); }; }],
    ['the app drew after the replay was taken, seen only on the second connection', 'drew-during', (c: StandInClient) => { c.bytesAfter = 12; }],
    ['the process sent no replay', 'empty', (c: StandInClient) => { c.onRead = () => Promise.resolve(Buffer.alloc(0)); }],
    ['the second connection failed', 'failed', (c: StandInClient) => { c.onRead = () => Promise.reject(new Error('no replay from the session process within 5000 ms')); }],
  ] as const)('%s: %s, the copy as it was, and no ask', async (_what, outcome, script) => {
    const client = standInClient();
    const session = await cutSession(client);
    script(client);
    expect(await session.rereadFromSessionProcess(0)).toBe(outcome);
    expect(await detail(session)).toBe('no-composer-marker');
    const logs: Array<[string, string]> = [];
    // Through the gate's binding: it never falls back to asking the app to redraw.
    if (outcome !== 'drew-during') {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2_000); // past the binding's quiet window
      expect(await requestRepaintForSession(session, (level, msg) => logs.push([level, msg]), AGY_PROFILE)).toBe(false);
      clock.mockRestore();
      expect(client.resizeCalls).toEqual([]);
      expect(logs).toHaveLength(1);
      expect(logs[0][0]).toBe('WARN');
      expect(logs[0][1]).toContain(`did not rebuild it from its session process's replay (${outcome})`);
    }
    if (outcome === 'failed') expect(session.lastReread?.error).toBe('no replay from the session process within 5000 ms');
  });

  it("Tower's connection to the session process is down: unavailable, and nothing is read", async () => {
    let up = true;
    const client = standInClient(false, () => up);
    const session = await cutSession(client);
    let reads = 0;
    client.onRead = () => { reads++; return Promise.resolve(Buffer.from(smallFrame())); };
    up = false;
    expect(await session.rereadFromSessionProcess(0)).toBe('unavailable');
    expect(reads).toBe(0);
    expect(await detail(session)).toBe('no-composer-marker');
  });

  it('the session moves to another session process while the replay is read: unavailable, the copy as it was', async () => {
    const client = standInClient();
    const session = await cutSession(client);
    client.onRead = async () => {
      session.detachShellper(); // Tower lets this process go mid-read
      return Buffer.from(smallFrame());
    };
    expect(await session.rereadFromSessionProcess(0)).toBe('unavailable');
    expect(await detail(session)).toBe('no-composer-marker');
  });

  it('a second pass while a re-read is under way reads nothing, until the first has rebuilt the copy', async () => {
    const client = standInClient();
    const session = await cutSession(client);
    let reads = 0;
    let release: (replay: Buffer) => void = () => {};
    client.onRead = () => { reads++; return new Promise<Buffer>((resolve) => { release = resolve; }); };
    const first = session.rereadFromSessionProcess(0);
    expect(await session.rereadFromSessionProcess(0)).toBe('unavailable');
    release(Buffer.from(smallFrame()));
    expect(await first).toBe('reread');
    expect(reads).toBe(1);
    expect(await detail(session)).toBe('empty');
  });

  it("ShellperClient.readReplay gives up on a process that does not answer, and closes its connection", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reread-1897-silent-'));
    const socketPath = testEndpointIn(dir, 's.sock');
    const accepted: net.Socket[] = [];
    let closed = 0;
    const server = net.createServer((socket) => {
      accepted.push(socket);
      socket.resume(); // reads HELLO and answers nothing
      socket.on('close', () => { closed++; });
    });
    await new Promise<void>((r) => server.listen(socketPath, r));
    cleanups.push(() => new Promise<void>((r) => { for (const s of accepted) s.destroy(); server.close(() => r()); fs.rmSync(dir, { recursive: true, force: true }); }));
    await expect(new ShellperClient(socketPath).readReplay(100)).rejects.toThrow('no replay from the session process within 100 ms');
    await new Promise((r) => setTimeout(r, 50));
    expect(accepted).toHaveLength(1);
    expect(closed).toBe(1);
  });
});

describe('#1897 the gate\'s log lines give the terminal log\'s length, so a replay can stop at that moment', () => {
  it('in the line that did not ask, and in the line that re-read (taken before the re-read)', async () => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reread-1897-log-'));
    cleanups.push(() => fs.rmSync(logDir, { recursive: true, force: true }));

    // A session whose process reports dropped output: the gate's nudge path, not armed (Tower launched it).
    const launched = await cutSession(standInClient(true), logDir);
    const size = fs.statSync(path.join(logDir, 'term-plover.log')).size;
    expect(size).toBeGreaterThan(0);
    const logs: string[] = [];
    await requestRepaintForSession(launched, (_l, msg) => logs.push(msg), AGY_PROFILE);
    expect(logs[0]).toContain(`no composer on the screen copy the gate reads (its terminal log stood at byte ${size}); did not ask the app to redraw (not-armed)`);
    launched.detachShellper();

    // A session on an old process: the re-read line, at the length before the re-read.
    const session = await cutSession(standInClient(), logDir, 'term-sandpiper');
    const before = fs.statSync(path.join(logDir, 'term-sandpiper.log')).size;
    // Wait out the quiet window the binding uses.
    await new Promise((r) => setTimeout(r, 1_600));
    logs.length = 0;
    expect(await requestRepaintForSession(session, (_l, msg) => logs.push(msg), AGY_PROFILE)).toBe(true);
    expect(logs[0]).toContain(`(its terminal log stood at byte ${before}); its session process predates Issue #2234's fix`);
  }, 20_000);
});
