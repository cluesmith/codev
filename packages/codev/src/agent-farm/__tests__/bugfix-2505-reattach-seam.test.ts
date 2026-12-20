/**
 * Issue #2505 — after a Tower restart, a reattached terminal whose session process predates #2234 has
 * its screen copy rebuilt from the process's replay, which is only the most recent bytes of what the
 * app drew (`REPLAY_PAYLOAD_MAX`, 8 MiB: the log's "replay is 8388603 bytes"). When the app's last
 * whole frame lies before that cut, the copy holds no input box until the app next draws one. Those
 * passes are not counted toward the liveness mark until the app has drawn since the reattach, or a
 * grace period has passed.
 *
 * At the seam, in production's own call shape (`tower-terminals.ts` reconcile: the ring seeded with
 * `capRingSeed`'s cut, the copy with the whole replay): a real Tower session object adopted from a fake
 * session process, the real gate reading its copy, and the real drainer. Only `Date` is faked.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import Database from 'better-sqlite3';
import { PtySession } from '../../terminal/pty-session.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import { LIVENESS_MIN_MS, MailboxDrainer, REATTACH_GRACE_MS, type DeliveryPorts, type LivenessInfo } from '../servers/mailbox-delivery.js';
import { AGY_PROFILE } from '../servers/gate-profiles.js';
import { classifyAgentScreen, composerFingerprintForSession } from '../servers/mailbox-wiring.js';
import { capRingSeed } from '../servers/tower-terminals.js';

const WS = '/ws/heron';
const AGENT = 'main';
const T0 = Date.UTC(2026, 11, 19, 22, 57, 29);
const STEP = 1_500; // the backstop interval

/** A session process from before #2234's fix: it says nothing of dropped output. */
function oldProcessClient(): IShellperClient {
  const emitter = new EventEmitter() as unknown as IShellperClient;
  Object.defineProperty(emitter, 'lastDataAt', { get: () => T0 - 60_000 });
  Object.defineProperty(emitter, 'connected', { get: () => true });
  Object.defineProperty(emitter, 'welcomeCols', { get: () => null });
  Object.defineProperty(emitter, 'welcomeRows', { get: () => null });
  Object.defineProperty(emitter, 'reportsGaps', { get: () => false });
  (emitter as unknown as { write: () => boolean }).write = () => true;
  (emitter as unknown as { resize: () => boolean }).resize = () => true;
  return emitter;
}

function ports(session: PtySession, liveness: LivenessInfo[]): DeliveryPorts {
  return {
    getSessionForAgent: () => session,
    resolveProfile: () => AGY_PROFILE,
    classify: (s, p) => classifyAgentScreen(s, p),
    composerFingerprint: (s, p) => composerFingerprintForSession(s, p),
    writeMessage: (_s, _msg, _noEnter, precheck) => {
      const abort = precheck();
      if (abort) return { status: 'aborted', abort };
      return { status: 'written' };
    },
    watchEcho: () => Promise.resolve({ verify: () => Promise.resolve(true) }),
    broadcast: () => {},
    onHeldStateChange: () => {},
    onEscalation: () => {},
    onLiveness: (info) => liveness.push(info),
    remoteDeliveryAllowed: () => true,
    log: () => {},
    now: () => Date.now(),
  };
}

describe('#2505 a reattached pre-#2234 session whose replay holds no whole frame', () => {
  afterEach(() => vi.useRealTimers());

  /** A real session adopted at T0 in production's call shape, its copy with no input box, and a drainer. */
  async function adoptedAtT0() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    // The replay the old process sends: its most recent bytes only, transcript repaints that never
    // redraw the input box. The app's last whole frame, the one that drew it, lies before the cut.
    const repaint = '\x1b[1;1H' + 'streamed reply, lorem ipsum dolor sit amet\r\n'.repeat(19);
    const replay = Buffer.from(repaint.repeat(2_000));

    const session = new PtySession({
      id: 'term-heron', command: 'agy', args: [], cols: 80, rows: 24,
      cwd: os.tmpdir(), env: {}, label: 'Architect', logDir: os.tmpdir(), diskLogEnabled: false,
    });
    session.attachShellper(oldProcessClient(), capRingSeed(replay, 'shellper-heron'), 4242, 'shellper-heron', { mirrorSeed: replay, adopted: true });
    await session.gateScreen!.read();
    expect(session.predatesOutputFix).toBe(true);
    expect(session.adoptedAt).toBe(T0);
    expect(session.drawnSinceAdopt).toBe(false);

    const db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const row = mailbox.enqueue(db, { workspacePath: WS, toAgent: AGENT, body: 'hi', formattedMessage: '[x] hi' }, T0);
    const liveness: LivenessInfo[] = [];
    const drainer = new MailboxDrainer({ intervalMs: 999_999, escalationMs: 999_999 });
    drainer.start(ports(session, liveness), db);
    /** The app draws a screen with no input box (a dialog that stays open), at the clock as it stands. */
    const drawDialog = async () => {
      (session as unknown as { shellperClient: EventEmitter }).shellperClient.emit('data', Buffer.from('\x1b[H\x1b[2J(a dialog, no prompt)'));
      await session.gateScreen!.read();
      expect(session.drawnSinceAdopt).toBe(true);
    };
    /** Backstop passes, a backstop interval apart, for as long as `ms` from `from`. */
    const passFor = async (from: number, ms: number) => {
      while (Date.now() - from < ms) {
        await drainer.tick();
        vi.setSystemTime(Date.now() + STEP);
      }
    };
    const done = () => { drainer.stop(); db.close(); };
    return { session, db, row, liveness, drainer, drawDialog, passFor, done };
  }

  it('is not counted toward the liveness mark until it draws again or the grace period passes', async () => {
    const { db, row, liveness, drainer, drawDialog, passFor, done } = await adoptedAtT0();

    // Through the grace period: the copy has no input box on every pass, and nothing is raised.
    await passFor(T0, REATTACH_GRACE_MS);
    expect(['no-composer-marker', 'no-region-end']).toContain(mailbox.getById(db, row.id)?.detail);
    expect(liveness).toEqual([]);
    expect(drainer.noInputBoxPastThreshold(WS, AGENT)).toBe(false);

    // The app draws again: that is counted, and once it has lasted the mark it is raised, once.
    await drawDialog();
    const drewAt = Date.now();
    await passFor(drewAt, LIVENESS_MIN_MS);
    expect(liveness).toEqual([]);
    await drainer.tick();
    expect(liveness).toHaveLength(1);
    expect(liveness[0]).toMatchObject({ workspacePath: WS, toAgent: AGENT, reason: 'busy', noInputBox: true });
    expect(drainer.noInputBoxPastThreshold(WS, AGENT)).toBe(true);
    done();
  });

  it('counts a draw that lands in the same millisecond as the adopt: no grace is waited out', async () => {
    const { liveness, drainer, drawDialog, passFor, done } = await adoptedAtT0();
    // The app's output arrives before the clock has moved on from the adopt.
    expect(Date.now()).toBe(T0);
    await drawDialog();
    // The dialog stays open: raised once it has lasted the mark from T0, not the grace and then the mark.
    await passFor(T0, LIVENESS_MIN_MS);
    expect(liveness).toEqual([]);
    await drainer.tick();
    expect(liveness).toHaveLength(1);
    expect(liveness[0]).toMatchObject({ toAgent: AGENT, reason: 'busy', noInputBox: true });
    done();
  });
});
