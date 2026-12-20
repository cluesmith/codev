/**
 * Issue #2234: after a Tower restart, an agy agent's held messages stayed held after the one
 * redraw Tower asked for. Its answer never reached Tower whole: the session process (shellper)
 * dropped output to Tower whenever `socket.write()` returned false, which a full-screen redraw
 * always makes it do, and an idle app does not draw again. The shellper side (it no longer drops
 * below a cap, and says so in a GAP frame when it does) is pinned in `shellper-process.test.ts`.
 * Here, Tower's side:
 *
 *   1. a GAP frame, through the real shellper and client, marks Tower's copy as possibly cut: the
 *      gate may ask for a redraw again, and a window opened on it is owed one;
 *   2. a nudge whose answer still left no composer gets one more, no sooner than its delay, and no
 *      third; a composer read in between spends it;
 *   3. a held message whose first nudge's answer was cut delivers after the second, with no key;
 *   4. the LIVENESS line says Tower asked for a redraw and names Refresh.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { NO_INPUT_BOX_WORDS } from '@cluesmith/codev-sdk/hold-verdict';
import { ShellperProcess, MAX_QUEUED_OUTPUT_BYTES, type IShellperPty, type PtyOptions } from '../../terminal/shellper-process.js';
import { ShellperClient, type IShellperClient } from '../../terminal/shellper-client.js';
import { PtySession, REPAINT_RETRY_AFTER_MS, type RepaintNudgeTiming } from '../../terminal/pty-session.js';
import { testEndpointIn } from '../../terminal/__tests__/shellper-test-endpoint.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import { deliverAgentMail, type DeliveryPorts } from '../servers/mailbox-delivery.js';
import { AGY_PROFILE } from '../servers/gate-profiles.js';
import {
  classifyAgentScreen,
  composerFingerprintForSession,
  formatLivenessWarning,
  requestRepaintForSession,
} from '../servers/mailbox-wiring.js';

const WS = '/ws/heron';
const AGENT = 'main';
const MARK = '\x1b[38;2;138;180;248m>\x1b[39m';
const HINT = '\x1b[38;2;154;160;166mAccept-edits mode: shift+tab to cycle\x1b[39m';
const FAST: RepaintNudgeTiming = { firstOutputMs: 60, quietMs: 15, maxMs: 400, restoreRetryMs: [10, 10, 10], retryAfterMs: 80 };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/** agy's whole frame at 80x24, composer included. */
function agyFrame(): string {
  const rule = '─'.repeat(80);
  return '\x1b[?1049h\x1b[H\x1b[2J' + 'transcript\r\n'.repeat(19) +
    '\x1b[21;1H' + rule + '\x1b[22;1H\x1b[2K' + MARK + ' ' + HINT + '\x1b[23;1H' + rule +
    '\x1b[24;1H\x1b[2K  standin-model   ~/ws\x1b[22;3H';
}

/** The same frame cut short, as the field's was: prose, and the end of it never arrived. */
function cutFrame(): string {
  return '\x1b[?1049h\x1b[H\x1b[2J' + 'transcript\r\n'.repeat(23) + 'transcript cut in the mid\x1b[38;2;1';
}

interface FakeClient extends IShellperClient {
  resizeCalls: Array<{ cols: number; rows: number }>;
  /** What the app draws in answer to each resize, in turn; past the end, nothing. */
  answers: string[];
}

/** A session process that reports dropped output by default; `reportsGaps: false` is one older than #2234. */
function fakeClient(reportsGaps = true): FakeClient {
  const emitter = new EventEmitter() as unknown as FakeClient;
  emitter.resizeCalls = [];
  emitter.answers = [];
  Object.defineProperty(emitter, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(emitter, 'connected', { get: () => true });
  Object.defineProperty(emitter, 'welcomeCols', { get: () => null });
  Object.defineProperty(emitter, 'welcomeRows', { get: () => null });
  Object.defineProperty(emitter, 'reportsGaps', { get: () => reportsGaps });
  emitter.write = () => true;
  emitter.resize = (cols: number, rows: number) => {
    emitter.resizeCalls.push({ cols, rows });
    const answer = emitter.answers.shift();
    if (answer) setTimeout(() => emitter.emit('data', Buffer.from(answer)), 5);
    return true;
  };
  return emitter;
}

function fakeSession(clock: () => number = Date.now): PtySession {
  return new PtySession({
    id: 'term-plover', command: 'agy', args: [], cols: 80, rows: 24,
    cwd: os.tmpdir(), env: {}, label: 'Architect', logDir: os.tmpdir(), diskLogEnabled: false, clock,
  });
}

/** An adoption whose replay shows transcript rows and no composer. */
function adopt(session: PtySession, client: FakeClient): void {
  session.attachShellper(client, Buffer.from('transcript only\r\n'.repeat(3)), 4242, 'shellper-plover', { adopted: true });
}

class MockPty implements IShellperPty {
  pid = 4321;
  private dataCallback: ((data: string) => void) | null = null;
  spawn(_command: string, _args: string[], _options: PtyOptions): void {}
  write(): void {}
  resize(): void {}
  kill(): void {}
  onData(callback: (data: string) => void): void { this.dataCallback = callback; }
  onExit(): void {}
  simulateData(data: string): void { this.dataCallback?.(data); }
}

describe('#2234 a GAP from the session process marks Tower\'s copy as possibly cut', () => {
  it('through the real shellper and client: a launched session is re-armed and owed a redraw', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gap-2234-'));
    const socketPath = testEndpointIn(dir, 's.sock');
    const pty = new MockPty();
    const shellper = new ShellperProcess(() => pty, socketPath, 10_000, () => {});
    await shellper.start('agy', [], dir, {}, 80, 24);
    const client = new ShellperClient(socketPath);
    expect((await client.connect()).reportsGaps).toBe(true); // said on WELCOME, so Tower trusts its silence
    expect(client.reportsGaps).toBe(true);
    const replay = await client.waitForReplay();
    const session = fakeSession();
    session.attachShellper(client, replay, pty.pid, 'shellper-gap'); // Tower launched it: fed live, not armed
    cleanups.push(() => { session.detachShellper(); client.disconnect(); shellper.shutdown(); fs.rmSync(dir, { recursive: true, force: true }); });
    expect(session.repaintNudgeArmed).toBe(false);
    expect(session.screenRebuilt).toBe(false);

    // Tower stops reading long enough for the shellper's queue to pass its cap: output is dropped.
    const [[, tower]] = [...((shellper as unknown as { connections: Map<string, { socket: net.Socket }> }).connections)];
    let over = true;
    let proto: object | null = Object.getPrototypeOf(tower.socket);
    let real: PropertyDescriptor | undefined;
    while (proto && !(real = Object.getOwnPropertyDescriptor(proto, 'writableLength'))) proto = Object.getPrototypeOf(proto);
    if (!real?.get) throw new Error('net.Socket has no writableLength getter on its prototype chain');
    const realLength = real.get;
    Object.defineProperty(tower.socket, 'writableLength', {
      configurable: true,
      get: () => (over ? MAX_QUEUED_OUTPUT_BYTES + 1 : realLength.call(tower.socket)),
    });
    pty.simulateData(agyFrame().slice(0, 200));
    pty.simulateData(agyFrame().slice(200)); // dropped: the composer never reaches Tower
    over = false;
    tower.socket.emit('drain');

    const deadline = Date.now() + 2_000;
    while (!session.repaintNudgeArmed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(session.repaintNudgeArmed).toBe(true);
    expect(session.repaintNudgeCause).toBe('gap');
    expect(session.screenRebuilt).toBe(true);
    expect(session.repaintNudgesRun).toBe(0);
  });

  it('re-arms a session whose nudges were spent, and one the gate had read a composer on', async () => {
    const spent = fakeSession();
    const spentClient = fakeClient();
    adopt(spent, spentClient);
    expect(await spent.nudgeRepaint({ ...FAST, retryAfterMs: 0 })).toBe('silent');
    expect(await spent.nudgeRepaint({ ...FAST, retryAfterMs: 0 })).toBe('silent');
    expect(await spent.nudgeRepaint(FAST)).toBe('not-armed');
    spentClient.emit('gap', { droppedBytes: 900, droppedFrames: 3 });
    expect(spent.repaintNudgeArmed).toBe(true);
    expect(spent.repaintNudgesRun).toBe(0);

    const shown = fakeSession();
    const shownClient = fakeClient();
    adopt(shown, shownClient);
    shown.noteComposerShown();
    expect(shown.repaintNudgeArmed).toBe(false);
    shownClient.emit('gap', { droppedBytes: 1, droppedFrames: 1 });
    expect(shown.repaintNudgeArmed).toBe(true);
    for (const s of [spent, shown]) s.detachShellper();
  });
});

describe('#2234 a second nudge, and no third', () => {
  it('waits its delay after the first, runs once more, then says both are spent', async () => {
    let now = 1_000_000;
    const session = fakeSession(() => now);
    const client = fakeClient();
    adopt(session, client);

    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(session.repaintNudgesRun).toBe(1);
    now += FAST.retryAfterMs! - 1;
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(session.repaintNudgeSkipReason).toMatch(/asked to redraw once and the gate still reads no composer; it is asked once more 1 s from now/);
    expect(client.resizeCalls).toHaveLength(2);

    now += 1;
    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(session.repaintNudgesRun).toBe(2);
    expect(client.resizeCalls).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }, { cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);

    now += 60 * 60_000;
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(session.repaintNudgeSkipReason).toBe('it was already asked to redraw twice, and the gate has read no composer on its screen copy since');
    expect(client.resizeCalls).toHaveLength(4);
    expect(session.inputSeq).toBe(0); // no byte reached the app's input
    session.detachShellper();
  });

  it('the live default waits ten seconds', async () => {
    let now = 1_000_000;
    const session = fakeSession(() => now);
    adopt(session, fakeClient());
    const { retryAfterMs: _unused, ...liveDelay } = FAST;
    expect(REPAINT_RETRY_AFTER_MS).toBe(10_000);
    expect(await session.nudgeRepaint(liveDelay)).toBe('silent');
    now += 9_999;
    expect(await session.nudgeRepaint(liveDelay)).toBe('not-armed');
    now += 1;
    expect(await session.nudgeRepaint(liveDelay)).toBe('silent');
    session.detachShellper();
  });

  it('a composer the gate reads after the first spends the second', async () => {
    let now = 1_000_000;
    const session = fakeSession(() => now);
    const client = fakeClient();
    adopt(session, client);
    client.answers = [agyFrame(), agyFrame()]; // the shrink's answer, then the restore's
    expect(await session.nudgeRepaint(FAST)).toBe('drew');
    expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('empty');
    expect(session.repaintNudgesRun).toBe(0); // a later hold's LIVENESS line does not count this ask
    now += 60_000;
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(session.repaintNudgeSkipReason).toMatch(/the gate has read a composer/);
    session.detachShellper();
  });
});

describe('#2234 a held message whose first redraw was cut delivers after the second, with no key', () => {
  let db: Database.Database;
  afterEach(() => db?.close());

  it('the field case: no composer after the first answer, the second answer whole', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    let now = 1_000_000;
    const session = fakeSession(() => now);
    const client = fakeClient();
    adopt(session, client);
    // The shrink's answer and the restore's: both cut on their way, as at 19:53; then whole.
    client.answers = [cutFrame(), cutFrame(), agyFrame(), agyFrame()];
    const writes: string[] = [];
    const logs: string[] = [];
    const ports: DeliveryPorts = {
      getSessionForAgent: () => session,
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

    const first = await deliverAgentMail(ports, db, WS, AGENT);
    expect(first.delivered).toEqual([]);
    expect(mailbox.getById(db, row.id)?.detail).toBe('no-composer-marker');
    expect(logs[0]).toMatch(/asked the app to redraw \(one-row resize and back\): drew\. Why: Tower adopted the session after a restart, so its screen copy was rebuilt from a replay$/);

    // A pass soon after: not yet.
    expect((await deliverAgentMail(ports, db, WS, AGENT)).delivered).toEqual([]);
    expect(logs[1]).toMatch(/it is asked once more 10 s from now/);

    // Ten seconds on, the backstop's pass asks once more, and the answer arrives whole.
    now += REPAINT_RETRY_AFTER_MS;
    let outcome = await deliverAgentMail(ports, db, WS, AGENT);
    for (let n = 0; n < 5 && outcome.delivered.length === 0; n++) {
      await new Promise((r) => setTimeout(r, (outcome.retryAfterMs ?? 200) + 20));
      outcome = await deliverAgentMail(ports, db, WS, AGENT);
    }
    expect(outcome.delivered).toEqual([row.id]);
    expect(writes).toHaveLength(1);
    expect(logs[2]).toMatch(/asked the app to redraw again, the last time \(one-row resize and back\): drew\. Why: Tower adopted/);
    expect(client.resizeCalls).toHaveLength(4);
    expect(session.inputSeq).toBe(0);
    session.detachShellper();
  }, 30_000);
});

describe('#2234 a session process older than #2234: a composer the gate had read and lost gets two asks', () => {
  let db: Database.Database;
  afterEach(() => db?.close());

  it('two asks per composer read and then lost, never per failed ask', async () => {
    let now = 1_000_000;
    const session = fakeSession(() => now);
    const client = fakeClient(false);
    adopt(session, client);
    client.emit('data', Buffer.from(agyFrame()));
    expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('empty'); // a composer read

    // A reply streams over the composer and its end is cut; a held message asks. Every answer is cut too.
    client.emit('data', Buffer.from(cutFrame()));
    client.answers = [cutFrame(), cutFrame(), cutFrame(), cutFrame()];
    expect(await session.nudgeRepaint(FAST)).toBe('drew');
    expect(session.repaintNudgeCause).toBe('composer-lost');
    now += FAST.retryAfterMs!;
    expect(await session.nudgeRepaint(FAST)).toBe('drew');
    expect(session.repaintNudgesRun).toBe(2);

    // Both answers were cut, so the gate read no composer: no third ask, however many passes, however late.
    for (let pass = 0; pass < 5; pass++) {
      now += 60 * 60_000;
      expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('no-composer-marker');
      expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    }
    expect(session.repaintNudgeSkipReason).toBe('it was already asked to redraw twice, and the gate has read no composer on its screen copy since');
    expect(client.resizeCalls).toHaveLength(4);

    // The app draws its composer again and the gate reads it: a later loss gets two asks of its own.
    client.emit('data', Buffer.from(agyFrame()));
    expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('empty');
    expect(session.repaintNudgesRun).toBe(0);
    client.emit('data', Buffer.from(cutFrame()));
    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(session.repaintNudgesRun).toBe(1);
    expect(client.resizeCalls).toHaveLength(6);
    expect(session.inputSeq).toBe(0); // no byte reached the app's input
    session.detachShellper();
  });

  it('a session process that reports gaps is not asked for a lost composer: a drop would have been said', async () => {
    const session = fakeSession();
    const client = fakeClient(true);
    adopt(session, client);
    client.emit('data', Buffer.from(agyFrame()));
    expect((await classifyAgentScreen(session, AGY_PROFILE)).detail).toBe('empty');
    session.noteDeliveredFromComposer(); // a clean read alone no longer spends the adoption arm
    client.emit('data', Buffer.from(cutFrame()));
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(session.repaintNudgeSkipReason).toMatch(/the gate has read a composer/);
    expect(client.resizeCalls).toEqual([]);
    session.detachShellper();
  });

  it('the repeated pattern on the issue: a reply cuts the composer, and the next message is asked for and delivered', async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const session = fakeSession();
    const client = fakeClient(false);
    adopt(session, client);
    client.emit('data', Buffer.from(agyFrame()));
    const writes: string[] = [];
    const logs: string[] = [];
    const ports: DeliveryPorts = {
      getSessionForAgent: () => session,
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
    const enqueue = (body: string) => mailbox.enqueue(db, {
      workspacePath: WS, toAgent: AGENT, body, formattedMessage: `### [ARCHITECT INSTRUCTION] ###\n${body}`,
    });

    const deliver = async () => {
      let outcome = await deliverAgentMail(ports, db, WS, AGENT);
      for (let n = 0; n < 5 && outcome.delivered.length === 0; n++) {
        await new Promise((r) => setTimeout(r, (outcome.retryAfterMs ?? 200) + 20));
        outcome = await deliverAgentMail(ports, db, WS, AGENT);
      }
      return outcome.delivered;
    };

    const first = enqueue('status?');
    expect(await deliver()).toEqual([first.id]);
    expect(logs).toEqual([]); // the gate read the composer: no ask

    client.emit('data', Buffer.from(cutFrame())); // the reply streamed over the composer, its end cut
    const second = enqueue('and now?');
    client.answers = [agyFrame(), agyFrame()];
    expect(await deliver()).toEqual([second.id]);
    expect(writes).toHaveLength(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(
      /asked the app to redraw \(one-row resize and back\): drew\. Why: a composer the gate had read is gone, and its session process predates Issue #2234 so drops output without saying so$/,
    );
    expect(client.resizeCalls).toHaveLength(2);
    session.detachShellper();
  }, 30_000);
});

describe('#2234 the LIVENESS line says what Tower saw', () => {
  const base = { workspacePath: '/ws/codev', toAgent: 'main', streak: 10, reason: 'busy' as const, detail: 'no-composer-marker' as const, noInputBox: true as const };

  it('after Tower asked for a redraw: that it asked, that its copy still has no input box, and Refresh', () => {
    const w = formatLivenessWarning(base, 2);
    expect(w.log).toContain(
      'held busy:no-composer-marker for 10 consecutive checks: Tower asked the app to redraw its screen twice ' +
        '(a resize; Tower sends no key) and its copy of the screen still shows no input box.',
    );
    expect(w.log).toContain("press Refresh in the terminal's toolbar in the Tower dashboard");
    expect(w.log).not.toContain(NO_INPUT_BOX_WORDS);
    expect(w.body).toContain('main @ ');
    expect(formatLivenessWarning(base, 1).log).toContain('redraw its screen once');
  });

  it('with no redraw asked, the words are unchanged', () => {
    expect(formatLivenessWarning(base).log).toContain(NO_INPUT_BOX_WORDS);
    expect(formatLivenessWarning(base, 0).log).toContain(NO_INPUT_BOX_WORDS);
  });
});
