/**
 * Issue #1573 — the delivery write edge tells the truth about what landed.
 *
 * Two field bugs shared one disease: silent message loss with a success receipt at the
 * sender. #1564 saw a ~1,900-char architect→builder send arrive as its final ~30 characters;
 * #1521 saw leading bytes eaten by a composer still settling after a turn. Both printed
 * `[ok] Message delivered`. PIR #1365 closed the biggest trigger (a Tower-side
 * interrupt/escape landing mid-write); these tests pin the residuals it left open — the
 * RECEIVING terminal can still eat bytes, and before this change Tower could not tell.
 *
 * Three properties, in leverage order:
 *
 *   1. **Settle-before-write** — a clean gate verdict is not a licence to write into a screen
 *      that is still repainting.
 *   2. **Echo verification** — `markDelivered` requires evidence from the terminal, not just a
 *      write that returned true.
 *   3. **A bounded, harness-agnostic needle** — the header line, normalized, so the match
 *      survives what real TUIs do to a line they are merely displaying.
 *
 * The gate's own screen classification is covered by render-gate.test.ts, and the delivery
 * orchestration's other branches by send-delivery.test.ts; this file is scoped to the write
 * edge's honesty.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import {
  deliverAgentMail,
  echoNeedle,
  normalizeForEcho,
  SETTLE_BEFORE_WRITE_MS,
  submitEvidence,
  type DeliveryPorts,
  type DeliverySession,
  type DeliveredBroadcast,
  type WriteAbort,
  type WriteResult,
} from '../servers/mailbox-delivery.js';
import { watchEchoOnScreen } from '../servers/mailbox-wiring.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import type { GateProfile, GateVerdict } from '../servers/render-gate.js';
import { formatArchitectToBuilderMessage, formatBuilderMessage } from '../utils/message-format.js';

// Issue #1664: a claude-shaped profile, so it carries claude's measured `queuesInputMidTurn`.
// Without it the delivery path keeps the whole-screen output settle, which is the branch
// these files' non-#1664 cases already exercise through `lastDataAt`.
const PROFILE: GateProfile = {
  app: 'claude',
  markerPattern: /^❯/,
  regionEndPatterns: [],
  queuesInputMidTurn: true,
};
const CLEAN: GateVerdict = { clean: true, detail: 'empty' };

/**
 * The real formatted shape of an architect→builder send, built by the PRODUCTION formatter
 * rather than hand-written. The frame is not this suite's to invent: #1574 made every header
 * self-attesting (`→ <recipient>`) and moved the reply hint onto the closing delimiter, and a
 * hand-copied fixture would have gone on passing while the needle it models drifted away from
 * the frame the delivery path actually writes. Deriving both from the formatter means a future
 * frame change that breaks header matching fails HERE.
 */
const FORMATTED = formatArchitectToBuilderMessage('spir-1', 'please review the plan');
const HEADER = FORMATTED.split('\n', 1)[0];
/** The same header as claude re-renders it on submit: `###` fences consumed as a markdown H3. */
const HEADER_AS_MARKDOWN = HEADER.replace(/^### /, '').replace(/ ###$/, '');

const NOW = 1_000_000;

interface Harness {
  ports: DeliveryPorts;
  session: DeliverySession & { writes: string[] };
  broadcasts: DeliveredBroadcast[];
  logs: string[];
  /** Formatted messages the write port accepted (one entry per completed paced write). */
  writes: string[];
  /** What the echo watch answers — false models a terminal that never showed the header. */
  echoVerified: boolean;
  /** Needles the echo watch was opened for, in order. */
  needles: string[];
  /** Ordered trace of the write edge, to pin that the watch opens BEFORE the write. */
  order: string[];
  /** Set by a test to run just before the in-lock precheck (models a race under the lock). */
  beforePrecheck: (() => void) | null;
  /** Issue #1664: the composer region's fingerprint, as the delivery path reads it. */
  composerFingerprint: string;
  now: number;
}

function harness(overrides: Partial<DeliverySession> = {}): Harness {
  const writes: string[] = [];
  const logs: string[] = [];
  const broadcasts: DeliveredBroadcast[] = [];
  const sessionWrites: string[] = [];
  const session = {
    id: 'term-1573',
    bytesWritten: 42,
    // Quiet for far longer than the settle window unless a test says otherwise.
    lastDataAt: NOW - 10_000,
    // Issue #1473: no input has reached this fake, so it is input-settled throughout.
    inputSeq: 0,
    lastInputAt: 0,
    info: { cols: 110, rows: 32 },
    command: 'claude',
    launchArgs: [] as string[],
    cwd: '/ws/a',
    writable: true,
    write: (data: string) => {
      sessionWrites.push(data);
      return true;
    },
    writes: sessionWrites,
    ...overrides,
  };
  const h: Harness = {
    session,
    broadcasts,
    logs,
    writes,
    echoVerified: true,
    needles: [],
    order: [],
    beforePrecheck: null,
    composerFingerprint: 'composer',
    now: NOW,
    ports: {
      getSessionForAgent: () => h.session,
      resolveProfile: () => PROFILE,
      classify: () => Promise.resolve(CLEAN),
      // Issue #1664: the composer-stability seam. Default is a composer that never moves, so
      // these tests keep asserting what they were written for (the classify verdict, the
      // settle, the lock); the in-lock re-check test drives it.
      composerFingerprint: () => h.composerFingerprint,
      writeMessage: (_s, formattedMessage, _noEnter, precheck): WriteResult => {
        h.order.push('write');
        h.beforePrecheck?.();
        const abort: WriteAbort | null = precheck();
        if (abort) return { status: 'aborted', abort };
        writes.push(formattedMessage);
        return { status: 'written' };
      },
      watchEcho: (_s, needle) => {
        h.needles.push(needle);
        h.order.push('watch');
        return Promise.resolve({
          verify: () => {
            h.order.push('verify');
            return Promise.resolve(h.echoVerified);
          },
        });
      },
      broadcast: (f) => broadcasts.push(f),
      onHeldStateChange: () => {},
      onEscalation: () => {},
      onLiveness: () => {},
      log: (m) => logs.push(m),
      now: () => h.now,
    },
  };
  return h;
}

describe('#1573 settle-before-write', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
  });
  afterEach(() => db.close());

  function enqueue(): mailbox.DbMailboxRow | { id: string } {
    return mailbox.enqueue(
      db,
      { workspacePath: '/ws/a', toAgent: 'spir-1', body: 'hi', formattedMessage: FORMATTED },
      NOW,
    );
  }

  it('holds without writing when the screen produced output inside the settle window', async () => {
    // A clean gate verdict on a composer that repainted 1 ms ago is indistinguishable from one
    // idle for a minute — that is the #1521 window, where the leading bytes of
    // `[USER via VS Code]` were eaten by a composer still settling after a turn.
    const h = harness({ lastDataAt: NOW - (SETTLE_BEFORE_WRITE_MS - 1) });
    const row = enqueue();

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    // Issue #1664 named this hold instead of leaving it detail-less, and arms the drainer's
    // one-shot re-drain for it — it clears one settle after the composer stops moving.
    expect(out).toEqual({
      delivered: [],
      reason: 'busy',
      detail: 'composer-redraw',
      retryAfterMs: SETTLE_BEFORE_WRITE_MS,
    });
    expect(h.writes).toEqual([]);
    expect(h.session.writes).toEqual([]);
    const stored = mailbox.getById(db, row.id);
    expect(stored?.status).toBe('held');
    expect(stored?.reason).toBe('busy');
    expect(stored?.detail).toBe('composer-redraw');
  });

  it('delivers once the screen has been quiet for the full settle window', async () => {
    const h = harness({ lastDataAt: NOW - SETTLE_BEFORE_WRITE_MS });
    const row = enqueue();

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out.delivered).toEqual([row.id]);
    expect(h.writes).toEqual([FORMATTED]);
    expect(mailbox.getById(db, row.id)?.status).toBe('delivered');
  });

  it('re-checks inside the per-terminal lock: a COMPOSER redraw while the lock is waited on aborts the write', async () => {
    // The pre-lock check happens before the submission lock is acquired. A delivery that waited
    // behind another submission would otherwise write onto a composer that started painting
    // while it queued — the same race #1365 closed for lock-taking writers, applied to
    // freshness. Issue #1664 scoped the in-lock re-check from "any output landed" to "the
    // composer region moved", which is the thing #1521 was actually about.
    const h = harness();
    const row = enqueue();
    h.beforePrecheck = () => {
      h.composerFingerprint = 'the composer repainted while we queued';
    };

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out).toEqual({
      delivered: [],
      reason: 'busy',
      detail: 'composer-redraw',
      retryAfterMs: SETTLE_BEFORE_WRITE_MS,
    });
    expect(h.writes).toEqual([]);
    expect(mailbox.getById(db, row.id)?.status).toBe('held');
  });

  it('delivers when only output landed while the lock was waited on — the composer never moved (Issue #1664)', async () => {
    // The counterpart of the test above, and the defect this issue is named for: the recipient
    // painting a spinner and a streaming transcript above an untouched composer is safe to
    // write to, and used to abort the write at exactly this point.
    const h = harness();
    const row = enqueue();
    let lastDataAt = NOW - 10_000;
    Object.defineProperty(h.session, 'lastDataAt', { get: () => lastDataAt });
    h.beforePrecheck = () => {
      lastDataAt = h.now - 1;
    };

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out.delivered).toEqual([row.id]);
    expect(h.writes).toEqual([FORMATTED]);
    expect(mailbox.getById(db, row.id)?.status).toBe('delivered');
  });

  it('holds when the session carries no usable output timestamp rather than writing blind', async () => {
    // NaN fails every comparison, so an unknown screen age must be phrased as "not settled".
    // A fail-open here would be worse than no check at all: it would look like a guarantee.
    const h = harness({ lastDataAt: Number.NaN });
    enqueue();

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out).toEqual({
      delivered: [],
      reason: 'busy',
      detail: 'composer-redraw',
      retryAfterMs: SETTLE_BEFORE_WRITE_MS,
    });
    expect(h.writes).toEqual([]);
  });
});

describe('#1573 echo verification before markDelivered', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
  });
  afterEach(() => db.close());

  function enqueue() {
    return mailbox.enqueue(
      db,
      { workspacePath: '/ws/a', toAgent: 'spir-1', body: 'hi', formattedMessage: FORMATTED },
      NOW,
    );
  }

  /**
   * THE CONTROL TEST for this issue, REWRITTEN for #1584 rather than deleted — the scenario is
   * unchanged, the contract is not. Every upstream signal says success (clean gate, completed
   * paced write, every `session.write` true) and the terminal never showed the message.
   *
   * #1573 answered that with a hold, so the drainer re-wrote the whole message on the next clean
   * pass, with no attempt cap — and #1583 saw one `afx send --file` re-injected dozens of times.
   * A completed write is at-least-once delivered, so the answer is now: record it, flag it, tell
   * the sender it could not be confirmed, and never write it again.
   */
  it('a completed write whose header never reaches the screen is delivered-unverified, not held', async () => {
    const h = harness();
    h.echoVerified = false;
    const row = enqueue();

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    // Issue #1473 added `unverifiedCause`, which names WHICH flag this is — here `no-echo`,
    // distinct from the `input-raced` case where the header did land and the tail did not.
    expect(out).toEqual({ delivered: [row.id], reason: null, verified: false, unverifiedCause: 'no-echo' });
    // Written exactly once — the property the whole hotfix exists for.
    expect(h.writes).toEqual([FORMATTED]);
    const stored = mailbox.getById(db, row.id);
    expect(stored?.status).toBe('delivered');
    // Flagged, so an unconfirmed delivery is discoverable rather than silent.
    expect(stored?.escalated).toBe(1);
    // The bytes went out, so the delivery IS broadcast — the agent may well have seen it.
    expect(h.broadcasts).toHaveLength(1);
    expect(h.logs.join('\n')).toContain('delivered-unverified');
  });

  it('a confirmed header marks the row delivered and broadcasts it', async () => {
    const h = harness();
    const row = enqueue();

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out.delivered).toEqual([row.id]);
    expect(mailbox.getById(db, row.id)?.status).toBe('delivered');
    expect(h.broadcasts).toHaveLength(1);
    // Verification asks about the HEADER line only — never the body, never the footer.
    expect(h.needles).toEqual([normalizeForEcho(HEADER)]);
    // The watch must OPEN BEFORE the write (CMAP round 1 — codex): its whole purpose is to
    // sample what the terminal showed beforehand, so that confirmation requires evidence this
    // write produced rather than a copy an earlier attempt left in scrollback.
    expect(h.order).toEqual(['watch', 'write', 'verify']);
  });

  it('a row whose verification failed is never written a second time (#1584)', async () => {
    // The inverse of the assertion this test carried under #1573, and the exact loop #1583
    // reported: the row left `held`, so every later clean-prompt pass re-wrote the whole
    // message. Nothing re-holds a completed write now, so the second pass has nothing to send.
    const h = harness();
    h.echoVerified = false;
    const row = enqueue();

    await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');
    expect(mailbox.getById(db, row.id)?.status).toBe('delivered');

    const second = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(second).toEqual({ delivered: [], reason: null });
    expect(h.writes).toEqual([FORMATTED]);
  });

  it('reports verified:true on the confirmed path and does not flag the row', async () => {
    const h = harness();
    const row = enqueue();

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out).toEqual({ delivered: [row.id], reason: null, verified: true });
    expect(mailbox.getById(db, row.id)?.escalated).toBe(0);
  });

  it('gives a slow renderer a second verify window before recording it unverified', async () => {
    // No bytes are written between the two windows — this is a second LOOK, not a retry. A
    // terminal that paints the header late is confirmed rather than flagged.
    const h = harness();
    let attempt = 0;
    h.ports.watchEcho = () =>
      Promise.resolve({
        verify: () => {
          attempt++;
          h.order.push('verify');
          return Promise.resolve(attempt > 1);
        },
      });
    const row = enqueue();

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out).toEqual({ delivered: [row.id], reason: null, verified: true });
    expect(attempt).toBe(2);
    expect(h.writes).toEqual([FORMATTED]);
    expect(mailbox.getById(db, row.id)?.escalated).toBe(0);
  });

  it('skips verification for a message too short to have a distinctive header', async () => {
    // A two-character raw send would match incidental screen text, so confirming it would be a
    // rubber stamp. Such sends keep the pre-#1573 behaviour instead of a fake guarantee.
    const h = harness();
    h.echoVerified = false;
    const row = mailbox.enqueue(
      db,
      { workspacePath: '/ws/a', toAgent: 'spir-1', body: 'y', formattedMessage: 'y' },
      NOW,
    );

    const out = await deliverAgentMail(h.ports, db, '/ws/a', 'spir-1');

    expect(out).toEqual({ delivered: [row.id], reason: null });
    expect(h.needles).toEqual([]);
    // No needle → no evidence either way, so `verified` is absent rather than a guess.
    expect('verified' in out).toBe(false);
  });
});

describe('#1573 echo needle', () => {
  it('normalizes away everything a TUI can do to a line it is displaying', () => {
    // Measured against live harnesses 2026-09-01: claude echoes the header verbatim into its
    // composer, then re-renders it markdown-stripped once submitted; codex keeps the fences.
    const needle = echoNeedle(FORMATTED);
    const claudeComposer = `❯ ${HEADER}`;
    const claudeSubmitted = `  ${HEADER_AS_MARKDOWN}`;
    const wrappedAcrossRows = `> ${HEADER.slice(0, 30)}\n  ${HEADER.slice(30)}`;

    expect(needle).not.toBe('');
    for (const rendered of [claudeComposer, claudeSubmitted, wrappedAcrossRows]) {
      expect(normalizeForEcho(rendered)).toContain(needle);
    }
    // #1574's recipient segment is part of what gets matched: the arrow is punctuation and
    // normalizes away, but the recipient NAME stays in the needle, so a frame delivered to the
    // wrong agent could not satisfy the right agent's verification.
    expect(HEADER).toContain('→ spir-1');
    expect(needle).toContain(normalizeForEcho('spir-1'));
  });

  it('is the FIRST line, never the tail', () => {
    // #1564's message arrived as its final ~30 characters, so a footer needle would have
    // certified the exact corruption this check exists to catch.
    const needle = echoNeedle(FORMATTED);
    expect(normalizeForEcho('###############################')).not.toContain(needle);
  });

  it('returns empty for a body with no distinctive first line', () => {
    expect(echoNeedle('ok')).toBe('');
    expect(echoNeedle('y\nmore text follows here')).toBe('');
  });

  // Spec 2458: a builder's estimate in its header is two or three more digits on the first line.
  // The needle is still that whole line, unique by its timestamp, and still found on every
  // rendering of it.
  it('works on a builder header that carries an estimate', () => {
    const frame = formatBuilderMessage('builder-aspir-2458', 'architect', 'phase 4 is done and its tests pass on the branch', undefined, false, 40);
    const header = frame.split('\n', 1)[0];
    expect(header).toContain('MESSAGE · 40% → architect');
    const needle = echoNeedle(frame);
    expect(needle).toBe(normalizeForEcho(header));
    expect(needle).toContain('MESSAGE40architect');
    const asMarkdown = header.replace(/^### /, '').replace(/ ###$/, '');
    for (const rendered of [`❯ ${header}`, `  ${asMarkdown}`, `> ${header.slice(0, 30)}\n  ${header.slice(30)}`]) {
      expect(normalizeForEcho(rendered)).toContain(needle);
    }
    // The after-Enter evidence opens with the same needle, and its tail is the body's.
    const evidence = submitEvidence(frame, needle);
    expect(evidence[0]).toBe(needle);
    expect(evidence[1]).toBe('ditstestspassonthebranch');
    // The figure is never the tail.
    expect(normalizeForEcho('###############################')).not.toContain(needle);
  });
});

describe('#1573 watchEchoOnScreen against a real screen mirror', () => {
  /** A session double carrying a real `SessionScreen`, which is what the binding reads. */
  function sessionWithScreen(screen: SessionScreen | null): DeliverySession {
    return { gateScreen: screen } as unknown as DeliverySession;
  }

  const NEEDLE = echoNeedle(FORMATTED);

  it('confirms the header claude echoes into its composer', async () => {
    const screen = new SessionScreen(110, 32);
    screen.feed('❯ \r\n────────────────────\r\n');
    const watch = await watchEchoOnScreen(sessionWithScreen(screen), NEEDLE);

    screen.feed(`❯ ${HEADER}\r\nplease review the plan\r\n`);

    await expect(watch.verify()).resolves.toBe(true);
    screen.dispose();
  });

  it('confirms the markdown-stripped header claude renders after the message is submitted', async () => {
    // The measured post-submit form: the `###` fences are consumed as an H3, so an exact-line
    // match would fail on every short claude delivery — the common case.
    const screen = new SessionScreen(110, 32);
    const watch = await watchEchoOnScreen(sessionWithScreen(screen), NEEDLE);

    screen.feed(`  ${HEADER_AS_MARKDOWN}\r\n  please review the plan\r\n`);

    await expect(watch.verify()).resolves.toBe(true);
    screen.dispose();
  });

  it('confirms a header that scrolled out of the viewport into scrollback', async () => {
    // A long message pushes its own header off the top while it is still being typed; the only
    // place it survives is scrollback, so the scan must reach past the viewport.
    const screen = new SessionScreen(110, 32);
    const watch = await watchEchoOnScreen(sessionWithScreen(screen), NEEDLE);

    screen.feed(`❯ ${HEADER}\r\n`);
    screen.feed(Array.from({ length: 200 }, (_, i) => `body line ${i}`).join('\r\n') + '\r\n');

    await expect(watch.verify()).resolves.toBe(true);
    screen.dispose();
  });

  /**
   * THE STALE-EVIDENCE REGRESSION (CMAP round 1 — codex). A first attempt left its header in
   * scrollback and was held; the retry's bytes are then swallowed. Verifying mere PRESENCE
   * would match the first attempt's copy and mark the retry delivered — reinstating the exact
   * false receipt this issue exists to remove, one redelivery later.
   */
  it('does NOT accept a header an earlier attempt left in scrollback', async () => {
    const screen = new SessionScreen(110, 32);
    screen.feed(`❯ ${HEADER}\r\n`); // the previous attempt's echo, still on screen
    screen.feed(Array.from({ length: 40 }, (_, i) => `agent output ${i}`).join('\r\n') + '\r\n');

    const watch = await watchEchoOnScreen(sessionWithScreen(screen), NEEDLE);
    // The retry is swallowed: nothing new reaches the screen.

    await expect(watch.verify()).resolves.toBe(false);
    screen.dispose();
  });

  it('confirms a REDELIVERY that does land, even with the earlier copy still on screen', async () => {
    // The other half of the same rule: a second copy must still be confirmable, or every
    // redelivery after a held attempt would be stuck reporting failure.
    const screen = new SessionScreen(110, 32);
    screen.feed(`❯ ${HEADER}\r\n`);
    const watch = await watchEchoOnScreen(sessionWithScreen(screen), NEEDLE);

    screen.feed(`❯ ${HEADER}\r\n`);

    await expect(watch.verify()).resolves.toBe(true);
    screen.dispose();
  });

  it('reports false for a terminal that never showed the header, and for a session with no mirror', async () => {
    const screen = new SessionScreen(110, 32);
    screen.feed('❯ \r\n────────────────────\r\n');
    const watch = await watchEchoOnScreen(sessionWithScreen(screen), NEEDLE);

    await expect(watch.verify()).resolves.toBe(false);
    // No mirror means no output has ever been rendered, so nothing can have been echoed.
    const noMirror = await watchEchoOnScreen(sessionWithScreen(null), NEEDLE);
    await expect(noMirror.verify()).resolves.toBe(false);
    screen.dispose();
  });

  it('returns as soon as the header appears, without waiting out its budget', async () => {
    const screen = new SessionScreen(110, 32);
    const watch = await watchEchoOnScreen(sessionWithScreen(screen), NEEDLE);
    screen.feed(`❯ ${HEADER}\r\n`);

    const started = Date.now();
    await watch.verify();

    // The full budget is 600ms; a hit on the first read must not pay any of it.
    expect(Date.now() - started).toBeLessThan(200);
    screen.dispose();
  });
});
