/**
 * Issue #2199 — after a Tower restart an idle agent stayed held `busy:no-composer-marker`, and the
 * #2164 repaint nudge never ran: Tower's log had no "asked the app to redraw" line.
 *
 * #2164 armed the nudge when Tower adopted a running session from its replay, and spent the arm on
 * the first byte the app wrote after that. An idle app that writes something small (a status tick,
 * a title, its cursor) without redrawing its prompt row spends the arm while the gate's screen copy
 * still shows no composer, so the hold never clears and nothing says why. The arm is now spent by
 * what the nudge exists to fix, a composer the gate has read on that copy, or by the nudge itself;
 * every adoption arms it, whether or not a separate mirror seed is passed; and a hold that is not
 * nudged says why in Tower's log, once per hold.
 *
 * The real-PTY tests run the pieces #2164's do (a real session process, a stand-in full-screen app
 * with agy's composer look, Tower's adopt, the real render gate and delivery pass) with a 200-line
 * replay so the app's last full frame is evicted. POSIX only; the arm's contract and the log are
 * also pinned below with a fake session process, which the Windows workflow runs.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { ShellperProcess, type IShellperPty, type PtyOptions } from '../../terminal/shellper-process.js';
import { ShellperClient, type IShellperClient } from '../../terminal/shellper-client.js';
import { PtySession, type RepaintNudgeTiming } from '../../terminal/pty-session.js';
import { loadNodePty } from '../../terminal/node-pty-loader.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import { deliverAgentMail, type DeliveryPorts } from '../servers/mailbox-delivery.js';
import { AGY_PROFILE } from '../servers/gate-profiles.js';
import { classifyAgentScreen, composerFingerprintForSession, requestRepaintForSession } from '../servers/mailbox-wiring.js';

const WS = '/ws/heron';
const AGENT = 'main';
const REPLAY_LINES = 200;
const STREAM_FRAMES = 60; // 60 redraws x 19 CRLFs: the full frame is long gone from a 200-line replay

/** agy's composer look, as the agy gate profile reads it (marker colour, rules, gray hint). */
const MARK = '\x1b[38;2;138;180;248m>\x1b[39m';
const HINT = '\x1b[38;2;154;160;166mAccept-edits mode: shift+tab to cycle\x1b[39m';

/**
 * The stand-in: paints agy's composer, streams a reply that redraws only the transcript rows, then
 * idles. Redraws its whole frame on `resize` (fired only on a real change) unless
 * STANDIN_IGNORE_RESIZE is set. Once the reply is done:
 *   STANDIN_TICK_MS        rewrites its status row and title every N ms (never the prompt row);
 *   STANDIN_STREAM_FOREVER keeps streaming transcript frames.
 * On SIGUSR1 it draws what the file STANDIN_CMD names: `full` (its whole frame, composer
 * included) or `pager` (a cleared screen with no composer).
 */
const STANDIN = String.raw`
const fs = require('node:fs');
const MARK = ${JSON.stringify(MARK)};
const HINT = ${JSON.stringify(HINT)};
const out = process.stdout;
let cols = out.columns, rows = out.rows;
const transcript = ['standin ready'];
const tail = () => {
  const n = rows - 4;
  const lines = transcript.slice(-n).map((l) => l.slice(0, cols));
  while (lines.length < n) lines.unshift('');
  return lines;
};
const park = () => '\x1b[' + (rows - 2) + ';3H';
const full = () => {
  const rule = '─'.repeat(cols);
  return '\x1b[?1049h\x1b[H\x1b[2J' + tail().join('\r\n') +
    '\x1b[' + (rows - 3) + ';1H' + rule +
    '\x1b[' + (rows - 2) + ';1H\x1b[2K' + MARK + ' ' + HINT +
    '\x1b[' + (rows - 1) + ';1H' + rule +
    '\x1b[' + rows + ';1H\x1b[2K  standin-model   ~/ws' + park();
};
const transcriptFrame = () => '\x1b[1;1H' + tail().map((l) => '\x1b[2K' + l).join('\r\n') + park();
let ticks = 0;
const tick = () => {
  ticks += 1;
  return '\x1b]0;standin ' + ticks + '\x07\x1b7\x1b[' + rows + ';1H\x1b[2K  standin-model   ~/ws   tick ' + ticks + '\x1b8';
};
process.stdin.setRawMode(true);
process.stdin.resume();
fs.writeFileSync(process.env.STANDIN_PID, String(process.pid));
process.on('SIGUSR1', () => {
  const cmd = fs.readFileSync(process.env.STANDIN_CMD, 'utf-8').trim();
  if (cmd === 'full') out.write(full());
  if (cmd === 'pager') out.write('\x1b[H\x1b[2J(a pager, no prompt)');
});
out.on('resize', () => {
  cols = out.columns; rows = out.rows;
  if (!process.env.STANDIN_IGNORE_RESIZE) out.write(full());
});
out.write(full());
let i = 0;
const frames = Number(process.env.STANDIN_FRAMES);
const streamed = () => {
  i += 1;
  transcript.push('[' + String(i).padStart(5, '0') + '] streamed reply: lorem ipsum dolor sit amet');
  return transcriptFrame();
};
const step = () => {
  if (i >= frames) {
    transcript.push('(reply done)');
    out.write(transcriptFrame(), () => fs.writeFileSync(process.env.STANDIN_DONE, 'done'));
    const every = Number(process.env.STANDIN_TICK_MS || 0);
    if (every > 0) setInterval(() => out.write(tick()), every);
    if (process.env.STANDIN_STREAM_FOREVER) setInterval(() => out.write(streamed()), 20);
    return;
  }
  out.write(streamed(), () => setTimeout(step, 2));
};
setTimeout(step, 20);
`;

/** The production PTY adapter, minus Windows: node-pty through the one loader. */
function realPty(): IShellperPty {
  let pty: import('node-pty').IPty | null = null;
  let onData: ((d: string) => void) | null = null;
  let onExit: ((e: { exitCode: number; signal?: number }) => void) | null = null;
  return {
    spawn(command: string, args: string[], o: PtyOptions) {
      pty = loadNodePty().spawn(command, args, { name: 'xterm-256color', cols: o.cols, rows: o.rows, cwd: o.cwd, env: o.env });
      pty.onData((d) => onData?.(d));
      pty.onExit((e) => onExit?.(e));
    },
    write: (d) => pty?.write(d),
    resize: (c, r) => pty?.resize(c, r),
    kill: (sig) => { try { if (pty) process.kill(pty.pid, sig ?? 15); } catch { /* gone */ } },
    onData: (cb) => { onData = cb; },
    onExit: (cb) => { onExit = cb; },
    get pid() { return pty?.pid ?? -1; },
  };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) {
    try { cleanups.pop()!(); } catch { /* best effort */ }
  }
});

async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface RigOptions {
  /** Pass the replay to the mirror as a separate seed, as Tower's adoption paths do. */
  mirrorSeed: boolean;
  tickMs?: number;
  streamForever?: boolean;
  ignoreResize?: boolean;
}

interface Rig {
  session: PtySession;
  resizes: Array<{ cols: number; rows: number }>;
  /** Have the stand-in draw `full` (its composer) or `pager` (no composer); resolves once it has. */
  draw: (cmd: 'full' | 'pager') => Promise<void>;
}

/**
 * Start the stand-in under a real session process, let it stream until its full frame has left
 * the replay, then do what Tower does after a restart: connect, take the replay, and adopt.
 */
async function adoptAfterRestart(opts: RigOptions): Promise<Rig> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b2199-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'standin.cjs');
  fs.writeFileSync(app, STANDIN);
  const done = path.join(dir, 'done');
  const pidFile = path.join(dir, 'pid');
  const cmdFile = path.join(dir, 'cmd');
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    TERM: 'xterm-256color',
    STANDIN_FRAMES: String(STREAM_FRAMES),
    STANDIN_DONE: done,
    STANDIN_PID: pidFile,
    STANDIN_CMD: cmdFile,
    ...(opts.tickMs ? { STANDIN_TICK_MS: String(opts.tickMs) } : {}),
    ...(opts.streamForever ? { STANDIN_STREAM_FOREVER: '1' } : {}),
    ...(opts.ignoreResize ? { STANDIN_IGNORE_RESIZE: '1' } : {}),
  };
  const socket = path.join(dir, 's.sock');
  const shellper = new ShellperProcess(realPty, socket, REPLAY_LINES);
  await shellper.start(process.execPath, [app], dir, env, 80, 24);
  cleanups.push(() => shellper.shutdown());
  await until(() => fs.existsSync(done), 15_000, 'the stand-in to finish streaming');

  // Tower restarts: a new client connects and receives the replay.
  const client = new ShellperClient(socket);
  cleanups.push(() => client.disconnect());
  const welcome = await client.connect();
  const replay = await client.waitForReplay();
  expect(replay.toString('utf-8')).not.toContain('─────'); // the composer's rules are evicted
  const resizes: Array<{ cols: number; rows: number }> = [];
  const send = client.resize.bind(client);
  client.resize = (c: number, r: number) => {
    resizes.push({ cols: c, rows: r });
    return send(c, r);
  };

  const session = new PtySession({
    id: 'term-heron', command: 'agy', args: [], cols: 80, rows: 24,
    cwd: dir, env: {}, label: 'Architect', logDir: dir, diskLogEnabled: false,
  });
  session.attachShellper(client, replay, welcome.pid, 'shellper-heron', {
    adopted: true,
    ...(opts.mirrorSeed ? { mirrorSeed: replay } : {}),
  });
  const draw = async (cmd: 'full' | 'pager') => {
    fs.writeFileSync(cmdFile, cmd);
    const before = session.bytesWritten;
    process.kill(Number(fs.readFileSync(pidFile, 'utf-8')), 'SIGUSR1');
    await until(() => session.bytesWritten > before, 5_000, `the stand-in to draw ${cmd}`);
    await session.gateScreen!.read();
  };
  return { session, resizes, draw };
}

function ports(session: PtySession, writes: string[], logs: string[]): DeliveryPorts {
  return {
    getSessionForAgent: () => session,
    resolveProfile: () => AGY_PROFILE,
    classify: (s, p) => classifyAgentScreen(s, p),
    composerFingerprint: (s, p) => composerFingerprintForSession(s, p),
    requestRepaint: (s) => requestRepaintForSession(s, (_level, msg) => { logs.push(msg); }),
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
}

/** Run delivery passes the way the drainer would, honouring each pass's re-drain delay. */
async function drain(p: DeliveryPorts, db: Database.Database, passes: number) {
  let last = await deliverAgentMail(p, db, WS, AGENT);
  for (let n = 1; n < passes && last.delivered.length === 0; n++) {
    await new Promise((r) => setTimeout(r, (last.retryAfterMs ?? 200) + 20));
    last = await deliverAgentMail(p, db, WS, AGENT);
  }
  return last;
}

function enqueue(db: Database.Database) {
  return mailbox.enqueue(db, {
    workspacePath: WS,
    toAgent: AGENT,
    body: 'status?',
    formattedMessage: '### [ARCHITECT INSTRUCTION] ###\nstatus?',
  });
}

/** The gate mirror's visible rows, as text. */
async function screenText(session: PtySession): Promise<string> {
  const { term, rows } = await session.gateScreen!.read();
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let y = 0; y < rows; y++) lines.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
  return lines.join('\n');
}

const ASKED = /asked the app to redraw/;

describe.skipIf(process.platform === 'win32')('#2199 a held message on an adopted session delivers without a person', () => {
  let db: Database.Database;
  afterEach(() => db?.close());

  it.each([
    ['(a) the app is silent since the attach', { mirrorSeed: true }],
    ['(b) the app ticks its status row after the attach, never its prompt row', { mirrorSeed: true, tickMs: 300 }],
    ['(c) the adopt passes no separate mirror seed', { mirrorSeed: false }],
  ] as const)('%s', async (_label, opts) => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const rig = await adoptAfterRestart(opts);
    // The mirror is the replay's rebuild, whichever seed it came from.
    expect(await screenText(rig.session)).toContain('(reply done)');
    if ('tickMs' in opts) {
      const before = rig.session.bytesWritten;
      await until(() => rig.session.bytesWritten > before, 5_000, 'a status tick after the attach');
      expect(rig.session.repaintNudgeArmed).toBe(true); // output alone keeps the arm
    }
    const row = enqueue(db);
    const writes: string[] = [];
    const logs: string[] = [];

    const outcome = await drain(ports(rig.session, writes, logs), db, 8);
    expect(outcome.delivered).toEqual([row.id]);
    expect(writes).toHaveLength(1);
    expect(rig.resizes).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);
    expect(logs.filter((l) => ASKED.test(l))).toHaveLength(1);
    expect(rig.session.inputSeq).toBe(0); // no byte reached the app's input
  }, 30_000);

  it('a session streaming without a composer gets one nudge, not one per pass', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const rig = await adoptAfterRestart({ mirrorSeed: true, streamForever: true, ignoreResize: true });
    const row = enqueue(db);
    const logs: string[] = [];

    const outcome = await drain(ports(rig.session, [], logs), db, 5);
    expect(outcome.delivered).toEqual([]);
    expect(mailbox.getById(db, row.id)?.detail).toBe('no-composer-marker');
    expect(rig.resizes).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);
    // One line for the nudge, then one for the hold that stays, not one per pass.
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatch(ASKED);
    expect(logs[1]).toMatch(/did not ask the app to redraw \(not-armed\): it was already nudged once/);
  }, 30_000);

  it('a session that has shown a composer since the attach is not nudged, and the log says why once', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const rig = await adoptAfterRestart({ mirrorSeed: true });
    await rig.draw('full');
    const first = enqueue(db);
    const writes: string[] = [];
    const logs: string[] = [];
    expect((await drain(ports(rig.session, writes, logs), db, 4)).delivered).toEqual([first.id]);

    await rig.draw('pager'); // the composer goes away
    const second = enqueue(db);
    const outcome = await drain(ports(rig.session, writes, logs), db, 4);
    expect(outcome.delivered).toEqual([]);
    expect(mailbox.getById(db, second.id)?.detail).toBe('no-composer-marker');
    expect(rig.resizes).toEqual([]);
    expect(writes).toHaveLength(1);
    expect(logs).toEqual([
      '[inbox] terminal term-heron: no composer on the screen copy the gate reads; did not ask the app to redraw ' +
        '(not-armed): the gate has read a composer on its screen copy since Tower adopted it',
    ]);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// The arm and the log with a fake session process. Platform-neutral.
// ---------------------------------------------------------------------------

/** Short waits so the suite stays fast. */
const FAST: RepaintNudgeTiming = { firstOutputMs: 60, quietMs: 15, maxMs: 400, restoreRetryMs: [10, 10, 10] };

interface FakeClient extends IShellperClient {
  /** Whether each successive resize lands; past the end of the list, every resize lands. */
  landing: boolean[];
  resizeCalls: Array<{ cols: number; rows: number }>;
}

function fakeClient(): FakeClient {
  const emitter = new EventEmitter() as unknown as FakeClient;
  emitter.landing = [];
  emitter.resizeCalls = [];
  Object.defineProperty(emitter, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(emitter, 'connected', { get: () => true });
  Object.defineProperty(emitter, 'welcomeCols', { get: () => null });
  Object.defineProperty(emitter, 'welcomeRows', { get: () => null });
  emitter.write = () => true;
  emitter.resize = (cols: number, rows: number) => {
    emitter.resizeCalls.push({ cols, rows });
    return emitter.landing.length > 0 ? emitter.landing.shift()! : true;
  };
  return emitter;
}

function fakeSession(): PtySession {
  return new PtySession({
    id: 'term-plover', command: 'agy', args: [], cols: 80, rows: 24,
    cwd: os.tmpdir(), env: {}, label: 'Architect', logDir: os.tmpdir(), diskLogEnabled: false,
  });
}

/** An adoption whose replay shows transcript rows and no composer. */
function adopt(session: PtySession, client: FakeClient): void {
  const replay = Buffer.from('transcript only\r\n'.repeat(3));
  session.attachShellper(client, replay, 4242, 'shellper-plover', { adopted: true });
}

/** agy's whole frame at 80x24, composer included. */
function agyFrame(): string {
  const rule = '─'.repeat(80);
  return '\x1b[?1049h\x1b[H\x1b[2J' + 'transcript\r\n'.repeat(19) +
    '\x1b[21;1H' + rule + '\x1b[22;1H\x1b[2K' + MARK + ' ' + HINT + '\x1b[23;1H' + rule +
    '\x1b[24;1H\x1b[2K  standin-model   ~/ws\x1b[22;3H';
}

describe('#2199 the repaint nudge arm', () => {
  it('an adopt arms it with or without a separate mirror seed; a launch and the in-place reconnect do not', () => {
    const adopted = fakeSession();
    adopt(adopted, fakeClient());
    expect(adopted.repaintNudgeArmed).toBe(true);

    const launched = fakeSession();
    launched.attachShellper(fakeClient(), Buffer.from('booting\r\n'), 4242, 'shellper-plover');
    expect(launched.repaintNudgeArmed).toBe(false);
    launched.attachShellper(fakeClient(), Buffer.alloc(0), 4242, 'shellper-plover'); // in-place reconnect
    expect(launched.repaintNudgeArmed).toBe(false);
  });

  it('output keeps the arm; a composer the gate reads spends it; so does a typed draft', async () => {
    for (const draft of ['', 'half a sentence']) {
      const session = fakeSession();
      const client = fakeClient();
      adopt(session, client);
      client.emit('data', Buffer.from('\x1b]0;tick\x07\x1b7\x1b[24;1Hstatus tick\x1b8'));
      expect(session.repaintNudgeArmed).toBe(true);
      expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('no-composer-marker');
      expect(session.repaintNudgeArmed).toBe(true);

      client.emit('data', Buffer.from(agyFrame() + draft));
      const verdict = await classifyAgentScreen(session, AGY_PROFILE);
      expect(verdict.detail).toBe(draft ? 'user-text' : 'empty');
      expect(session.repaintNudgeArmed).toBe(false);
      expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
      expect(client.resizeCalls).toEqual([]);
    }
  });

  it.each([
    ['launched', 'not-armed', /Tower launched this session itself/, (s: PtySession, c: FakeClient) => {
      s.attachShellper(c, Buffer.alloc(0), 4242, 'shellper-plover');
    }],
    ['a composer read', 'not-armed', /the gate has read a composer/, (s: PtySession, c: FakeClient) => {
      adopt(s, c);
      s.noteComposerShown();
    }],
    ['exited', 'unavailable', /its process has exited/, (s: PtySession, c: FakeClient) => {
      adopt(s, c);
      c.emit('exit', { code: 0, signal: null });
    }],
    ['waiting to be restarted', 'unavailable', /waiting to be restarted/, (s: PtySession, c: FakeClient) => {
      s.restartOnExit = true;
      adopt(s, c);
      c.emit('exit', { code: 1, signal: null });
    }],
    ['relaunch held', 'unavailable', /its relaunch is held back/, (s: PtySession, c: FakeClient) => {
      s.restartOnExit = true;
      adopt(s, c);
      c.emit('exit', { code: 1, signal: null });
      s.holdRelaunch('signed out');
    }],
    ['shrink not sent', 'unavailable', /the resize to 80x23 could not be sent/, (s: PtySession, c: FakeClient) => {
      adopt(s, c);
      c.landing = [false];
    }],
  ] as const)('a nudge that changes nothing says why: %s', async (_label, outcome, reason, setUp) => {
    const session = fakeSession();
    const client = fakeClient();
    setUp(session, client);
    expect(await session.nudgeRepaint(FAST)).toBe(outcome);
    expect(session.repaintNudgeSkipReason).toMatch(reason);
    session.detachShellper();
  });

  it('a nudge already running says why', async () => {
    const session = fakeSession();
    adopt(session, fakeClient());
    const running = session.nudgeRepaint(FAST);
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(session.repaintNudgeSkipReason).toBe('a nudge is already in progress');
    expect(await running).toBe('silent');
  });

  it('a nudge that runs clears the reason; one already spent says why', async () => {
    const session = fakeSession();
    const client = fakeClient();
    adopt(session, client);
    client.landing = [false];
    expect(await session.nudgeRepaint(FAST)).toBe('unavailable');
    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(session.repaintNudgeSkipReason).toBeNull();
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(session.repaintNudgeSkipReason).toBe('it was already nudged once since Tower adopted it');
  });
});

describe('#2199 a hold that is not nudged is logged once per hold episode', () => {
  it('logs the reason on the first pass of a hold, not on the next, and again for the next hold', async () => {
    const session = fakeSession();
    const client = fakeClient();
    adopt(session, client);
    const logs: string[] = [];
    const ask = () => requestRepaintForSession(session, (_level, msg) => { logs.push(msg); });

    client.landing = [false, false, false];
    for (let pass = 0; pass < 3; pass++) {
      expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('no-composer-marker');
      expect(await ask()).toBe(false);
    }
    expect(logs).toEqual([
      '[inbox] terminal term-plover: no composer on the screen copy the gate reads; did not ask the app to redraw ' +
        '(unavailable): the resize to 80x23 could not be sent to its session process',
    ]);

    // The composer shows (the hold ends), then goes away again: a new hold, logged once more.
    client.emit('data', Buffer.from(agyFrame()));
    expect((await classifyAgentScreen(session, AGY_PROFILE)).clean).toBe(true);
    client.emit('data', Buffer.from('\x1b[H\x1b[2J(a pager, no prompt)'));
    for (let pass = 0; pass < 2; pass++) {
      expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('no-composer-marker');
      expect(await ask()).toBe(false);
    }
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatch(/\(not-armed\): the gate has read a composer on its screen copy since Tower adopted it$/);
    session.detachShellper();
  });
});
