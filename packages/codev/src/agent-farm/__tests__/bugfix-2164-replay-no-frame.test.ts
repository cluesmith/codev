/**
 * Issue #2164 — after a Tower restart, an idle agent whose replay holds no current frame was held
 * forever (`busy:no-composer-marker`).
 *
 * The session process (shellper) keeps the last 10,000 lines of output for Tower to replay when it
 * reattaches. A full-screen app that redraws in place joins its rows with CRLF, so each redraw of
 * a streaming reply costs a screenful of lines while the screen itself stays put; a few hundred
 * redraws push the app's last FULL frame (its rules, its prompt, even its alternate-screen switch)
 * out of the replay. Tower rebuilds its screen copy (the render gate's mirror) from that replay,
 * so the copy shows transcript rows and no prompt. An idle app never redraws on its own, so the
 * gate classifies `no-composer-marker` on every pass and the message never delivers. In the field
 * two messages were held 87 and 74 minutes, and both delivered seconds after a person opened the
 * terminal in a browser (a viewer attach resizes the terminal, and the app redraws).
 *
 * The fix: when delivery meets a hold that cannot clear by itself, on a session Tower adopted from
 * the replay whose screen the gate has read no composer on since (Issue #2199: output alone does
 * not count), Tower changes the terminal's size by one row and back (at most twice per attach,
 * Issue #2234), then reads
 * the screen again. These tests run the real pieces: a real session
 * process on a real PTY, a stand-in full-screen app, Tower's adopt path, the real render gate and
 * the real delivery pass. The session process keeps a 200-line replay instead of 10,000 so a few
 * dozen redraws reproduce the eviction.
 *
 * The stand-in redraws only when the size really CHANGED (Node's tty emits `resize` only then),
 * which is the hardest case for any nudge, and it runs both directly and under a bash restart loop
 * shaped like `.builder-start.sh`, where a signal to the PTY's own child would reach bash only.
 *
 * POSIX only: a real PTY and a Unix socket. The nudge itself is a resize, which the Windows
 * workflow covers through the platform-neutral unit tests.
 */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { ShellperProcess, type IShellperPty, type PtyOptions } from '../../terminal/shellper-process.js';
import { ShellperClient } from '../../terminal/shellper-client.js';
import { PtySession } from '../../terminal/pty-session.js';
import { loadNodePty } from '../../terminal/node-pty-loader.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import { deliverAgentMail, type DeliveryPorts } from '../servers/mailbox-delivery.js';
import { AGY_PROFILE } from '../servers/gate-profiles.js';
import { classifyAgentScreen, composerFingerprintForSession, requestRepaintForSession } from '../servers/mailbox-wiring.js';

const WS = '/ws/kestrel';
const AGENT = 'main';
const REPLAY_LINES = 200;
const STREAM_FRAMES = 60; // 60 redraws x 19 CRLFs ≈ 1,140 lines: the full frame is long gone

/**
 * The stand-in: an alternate-screen app that paints agy's composer look (the agy gate profile's
 * marker colour, rules and gray hint), then streams a reply that redraws only the transcript rows,
 * then idles. It redraws the whole frame on `resize` (only fired on a real change) unless
 * STANDIN_IGNORE_RESIZE is set. On SIGUSR1 it draws one more transcript frame, to model an app
 * that draws on its own; it writes its pid to STANDIN_PID so a test can send that signal.
 */
const STANDIN = String.raw`
const fs = require('node:fs');
const MARK = '\x1b[38;2;138;180;248m>\x1b[39m';
const HINT = '\x1b[38;2;154;160;166mAccept-edits mode: shift+tab to cycle\x1b[39m';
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
process.stdin.setRawMode(true);
process.stdin.resume();
fs.writeFileSync(process.env.STANDIN_PID, String(process.pid));
process.on('SIGUSR1', () => { transcript.push('(a line drawn on its own)'); out.write(transcriptFrame()); });
out.on('resize', () => {
  cols = out.columns; rows = out.rows;
  if (!process.env.STANDIN_IGNORE_RESIZE) out.write(full());
});
out.write(full());
let i = 0;
const frames = Number(process.env.STANDIN_FRAMES);
const step = () => {
  if (i >= frames) {
    transcript.push('(reply done)');
    out.write(transcriptFrame(), () => fs.writeFileSync(process.env.STANDIN_DONE, 'done'));
    return;
  }
  i += 1;
  transcript.push('[' + String(i).padStart(5, '0') + '] streamed reply: lorem ipsum dolor sit amet');
  out.write(transcriptFrame(), () => setTimeout(step, 2));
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

interface Rig {
  session: PtySession;
  client: ShellperClient;
  resizes: Array<{ cols: number; rows: number }>;
  replay: Buffer;
  /** The stand-in app's own pid (not bash's, when wrapped). */
  appPid: () => number;
}

/**
 * Start the stand-in under a real session process, let it stream until its full frame has left
 * the replay, then do what Tower does after a restart: connect, take the replay, and adopt the
 * session with the replay as the mirror's seed.
 */
async function adoptAfterRestart(opts: { wrapped?: boolean; ignoreResize?: boolean } = {}): Promise<Rig> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b2164-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'standin.cjs');
  fs.writeFileSync(app, STANDIN);
  const done = path.join(dir, 'done');
  const pidFile = path.join(dir, 'pid');
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    TERM: 'xterm-256color',
    STANDIN_FRAMES: String(STREAM_FRAMES),
    STANDIN_DONE: done,
    STANDIN_PID: pidFile,
    ...(opts.ignoreResize ? { STANDIN_IGNORE_RESIZE: '1' } : {}),
  };
  const node = JSON.stringify(process.execPath);
  const [command, args] = opts.wrapped
    // `.builder-start.sh`'s shape: a non-interactive bash restart loop, the app a plain child.
    ? ['/bin/bash', ['-c', `while true; do ${node} ${JSON.stringify(app)}; sleep 2; done`]]
    : [process.execPath, [app]];

  const socket = path.join(dir, 's.sock');
  const shellper = new ShellperProcess(realPty, socket, REPLAY_LINES);
  await shellper.start(command, args, dir, env, 80, 24);
  cleanups.push(() => shellper.shutdown());
  await until(() => fs.existsSync(done), 15_000, 'the stand-in to finish streaming');

  // Tower restarts: a new client connects and receives the replay.
  const client = new ShellperClient(socket);
  cleanups.push(() => client.disconnect());
  const welcome = await client.connect();
  const replay = await client.waitForReplay();
  const resizes: Array<{ cols: number; rows: number }> = [];
  const send = client.resize.bind(client);
  client.resize = (c: number, r: number) => {
    resizes.push({ cols: c, rows: r });
    return send(c, r);
  };

  const session = new PtySession({
    id: 'term-kestrel', command: opts.wrapped ? 'agy-wrapped.sh' : 'agy', args: [], cols: 80, rows: 24,
    cwd: dir, env: {}, label: 'Architect', logDir: dir, diskLogEnabled: false,
  });
  // Tower's adopt path (tower-terminals.ts reconcile): ring seed and full-replay mirror seed.
  session.attachShellper(client, replay, welcome.pid, 'shellper-kestrel', { mirrorSeed: replay, adopted: true });
  return { session, client, resizes, replay, appPid: () => Number(fs.readFileSync(pidFile, 'utf-8')) };
}

function ports(rig: Rig, writes: string[], withNudge: boolean): DeliveryPorts {
  return {
    getSessionForAgent: () => rig.session,
    resolveProfile: () => AGY_PROFILE,
    classify: (s, p) => classifyAgentScreen(s, p),
    composerFingerprint: (s, p) => composerFingerprintForSession(s, p),
    ...(withNudge ? { requestRepaint: (s, p) => requestRepaintForSession(s, () => {}, p) } : {}),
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
    now: Date.now(),
  });
}

describe.skipIf(process.platform === 'win32')('#2164 an app adopted from a replay with no current frame', () => {
  let db: Database.Database;
  afterEach(() => db?.close());

  it('reproduces: the replay holds no full frame, and without the nudge the message is held for good', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const rig = await adoptAfterRestart();
    const text = rig.replay.toString('utf-8');
    expect(text).not.toContain('\x1b[?1049h'); // the alternate-screen switch is gone
    expect(text).not.toContain('─────'); // and so are both rules
    expect(text).toContain('(reply done)');

    const row = enqueue(db);
    const writes: string[] = [];
    const outcome = await drain(ports(rig, writes, false), db, 4);
    expect(outcome.delivered).toEqual([]);
    expect(outcome.detail).toBe('no-composer-marker');
    expect(mailbox.getById(db, row.id)?.detail).toBe('no-composer-marker');
    expect(writes).toEqual([]);
  }, 30_000);

  it.each([
    ['launched directly', false],
    ['under a bash restart loop', true],
  ])('delivers with nobody opening the terminal: %s', async (_label, wrapped) => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const rig = await adoptAfterRestart({ wrapped });
    const row = enqueue(db);
    const writes: string[] = [];

    const outcome = await drain(ports(rig, writes, true), db, 8);
    expect(outcome.delivered).toEqual([row.id]);
    expect(writes).toHaveLength(1);
    // One wiggle, ending at the size it began at, and the mirror with it.
    expect(rig.resizes).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);
    expect([rig.session.info.cols, rig.session.info.rows]).toEqual([80, 24]);
    const view = await rig.session.gateScreen!.read();
    expect([view.cols, view.rows]).toEqual([80, 24]);
    // No byte reached the app's input.
    expect(rig.session.inputSeq).toBe(0);
  }, 30_000);

  it('an app that ignores the nudge stays held on the can-not-clear detail, and is nudged only once', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const rig = await adoptAfterRestart({ ignoreResize: true });
    const row = enqueue(db);
    const writes: string[] = [];

    const outcome = await drain(ports(rig, writes, true), db, 4);
    expect(outcome.delivered).toEqual([]);
    expect(mailbox.getById(db, row.id)?.detail).toBe('no-composer-marker');
    expect(rig.resizes).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);
    expect(writes).toEqual([]);
  }, 30_000);

  it('a session that has drawn since Tower adopted it, but shown no composer, is nudged once and delivers', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const rig = await adoptAfterRestart();
    const before = rig.session.bytesWritten;
    process.kill(rig.appPid(), 'SIGUSR1'); // the app draws a line of its own, after the adopt
    await until(() => rig.session.bytesWritten > before, 5_000, 'the app to draw after the adopt');
    const row = enqueue(db);
    const writes: string[] = [];

    const outcome = await drain(ports(rig, writes, true), db, 8);
    expect(outcome.delivered).toEqual([row.id]);
    expect(writes).toHaveLength(1);
    expect(rig.resizes).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// The delivery decision alone, with fake ports: which holds ask for a redraw, and what follows.
// Platform-neutral, so the Windows workflow runs it too.
// ---------------------------------------------------------------------------

describe('#2164 delivery asks for a redraw only for a screen it could not verify', () => {
  let db: Database.Database;
  afterEach(() => db?.close());

  function fakeRig(verdicts: Array<import('../servers/render-gate.js').GateVerdict>, repaintAnswer: boolean) {
    const calls = { classify: 0, repaint: 0 };
    const writes: string[] = [];
    const session = {
      id: 'term-fake', bytesWritten: 0, lastDataAt: 0, inputSeq: 0, lastInputAt: 0,
      info: { cols: 80, rows: 24 }, command: 'agy', launchArgs: [], cwd: WS, writable: true, write: () => true,
    };
    const p: DeliveryPorts = {
      getSessionForAgent: () => session,
      resolveProfile: () => AGY_PROFILE,
      classify: async () => verdicts[Math.min(calls.classify++, verdicts.length - 1)],
      composerFingerprint: () => 'empty',
      requestRepaint: async () => {
        calls.repaint += 1;
        return repaintAnswer;
      },
      writeMessage: (_s, msg, _n, precheck) => {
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
      log: () => {},
      now: () => 10_000_000,
    };
    return { p, calls, writes };
  }

  it.each(['no-composer-marker', 'no-region-end'] as const)(
    '%s: asks once, reads the screen again, and delivers when it is now clean',
    async (detail) => {
      db = new Database(':memory:');
      db.exec(GLOBAL_SCHEMA);
      const row = enqueue(db);
      const rig = fakeRig([{ clean: false, reason: 'busy', detail }, { clean: true, detail: 'empty' }], true);
      const outcome = await deliverAgentMail(rig.p, db, WS, AGENT);
      expect(rig.calls).toEqual({ classify: 2, repaint: 1 });
      expect(outcome.delivered).toEqual([row.id]);
      expect(rig.writes).toHaveLength(1);
    },
  );

  it('a redraw that did not happen leaves the first reading standing: held, one classify', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const row = enqueue(db);
    const rig = fakeRig([{ clean: false, reason: 'busy', detail: 'no-composer-marker' }], false);
    const outcome = await deliverAgentMail(rig.p, db, WS, AGENT);
    expect(rig.calls).toEqual({ classify: 1, repaint: 1 });
    expect(outcome.detail).toBe('no-composer-marker');
    expect(mailbox.getById(db, row.id)?.status).toBe('held');
  });

  it.each(['user-text', 'recent-input', 'composer-redraw'] as const)(
    'a hold that clears by itself (%s) never asks for a redraw',
    async (detail) => {
      db = new Database(':memory:');
      db.exec(GLOBAL_SCHEMA);
      enqueue(db);
      const rig = fakeRig([{ clean: false, reason: 'busy', detail }], true);
      await deliverAgentMail(rig.p, db, WS, AGENT);
      expect(rig.calls.repaint).toBe(0);
    },
  );
});
