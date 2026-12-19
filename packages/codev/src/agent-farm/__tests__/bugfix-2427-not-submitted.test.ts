/**
 * Issue #2427: a message is `delivered` only when it was submitted, and a line that starts with one
 * of Tower's own messages is named as that (`tower-frame`), never as a person's draft (`user-text`).
 *
 * A message to a Codex agent was left on its input line unsubmitted and reported delivered, and every
 * later message was then held `busy:user-text`, as if a person were typing there. Three things went
 * wrong, and each is pinned here on fakes and recorded screens:
 *
 *   - the echo check passes as soon as the header is on the line, which it is before any Enter;
 *     the delivery path now also asks whether the frame LEFT the line (`not-submitted`);
 *   - the gate could not tell Tower's own frame from a person's draft; a line that starts with the
 *     whole header of a message Tower delivered to that agent is now `tower-frame`, reported at once,
 *     and the stranded message is flagged;
 *   - Tower wrote a short frame to Codex as plain typing with Enter 50 ms later, inside the 120 ms in
 *     which Codex takes an Enter after fast typing as a newline; every frame to Codex is now a paste.
 *
 * The same faults under a real pty, through the production ports, are in
 * `bugfix-2427-standin-delivery.test.ts`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import {
  deliverAgentMail,
  echoNeedle,
  framesLeftOnLine,
  MailboxDrainer,
  submitEvidence,
  type DeliveryPorts,
  type DeliverySession,
  type UnverifiedDeliveryInfo,
} from '../servers/mailbox-delivery.js';
import { confirmSubmittedOnScreen } from '../servers/mailbox-wiring.js';
import { CODEX_PROFILE } from '../servers/gate-profiles.js';
import { classifyBuffer, readInputBox, type GateProfile, type GateVerdict } from '../servers/render-gate.js';
import {
  BRACKET_EVERY_FRAME,
  PASTE_BEGIN,
  PASTE_END,
  writeMessageToSession,
  writeStrategyForApp,
  isLongFrame,
  holdsKeyBytes,
} from '../servers/message-write.js';
import { INTERRUPT_KEY_BYTES, notWrittenNote, writeInterrupt } from '../servers/interrupt-enter.js';
import { holdWords, isStuckHold } from '../servers/held-words.js';
import type { BoxClock } from '../servers/conversation/input/composer.js';
import { formatArchitectToBuilderMessage, formatBuilderMessage } from '../utils/message-format.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { formatVerdict, isUnverifiableVerdict, TOWER_FRAME_DETAIL } from '@cluesmith/codev-sdk/hold-verdict';

const WS = '/ws/a';
const AGENT = 'spir-42';
const NOW = 1_000_000;
const CLEAN: GateVerdict = { clean: true, detail: 'empty' };
const fixture = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', 'gate', name), 'utf8');

/** A screen copy showing `bytes`, as the gate reads it. */
async function screenOf(bytes: string, cols = 120, rows = 40): Promise<SessionScreen> {
  const screen = new SessionScreen(cols, rows);
  screen.feed(bytes);
  await screen.read();
  return screen;
}

let db: Database.Database;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
});
afterEach(() => db.close());

/** A message Tower delivered to `to` with an Enter, at `at`. */
function delivered(formatted: string, to = AGENT, at = NOW, noEnter = false): string {
  const row = mailbox.enqueue(db, { workspacePath: WS, toAgent: to, body: 'b', formattedMessage: formatted, noEnter }, at);
  mailbox.markDelivered(db, row.id, at);
  return row.id;
}

describe('Issue #2427: which lines are Tower\'s own frame (framesLeftOnLine)', () => {
  const FIRST = formatArchitectToBuilderMessage(AGENT, 'please rebase on main');
  const SECOND = formatArchitectToBuilderMessage(AGENT, 'and then run the tests');

  it('a line that starts with a message Tower delivered to that agent is that message', () => {
    const id = delivered(FIRST);
    expect(framesLeftOnLine(db, WS, AGENT, FIRST)).toEqual([id]);
  });

  it('codex puts several back at once, one after another: every one on the line is found', () => {
    const a = delivered(FIRST, AGENT, NOW);
    const b = delivered(SECOND, AGENT, NOW + 1);
    expect(framesLeftOnLine(db, WS, AGENT, `${FIRST}\n${SECOND}`).sort()).toEqual([a, b].sort());
  });

  it("a person who types '###' is still a person", () => {
    delivered(FIRST);
    expect(framesLeftOnLine(db, WS, AGENT, '### my notes on the plan')).toEqual([]);
    expect(framesLeftOnLine(db, WS, AGENT, '### [ARCHITECT:main INSTRUCTION → builder-spir-42 | sometime] ###')).toEqual([]);
  });

  it("the header of a message delivered to ANOTHER agent, or never delivered, or not at the line's start, is not Tower's frame there", () => {
    delivered(FIRST, 'spir-7');
    expect(framesLeftOnLine(db, WS, AGENT, FIRST)).toEqual([]);
    const held = mailbox.enqueue(db, { workspacePath: WS, toAgent: AGENT, body: 'b', formattedMessage: SECOND }, NOW);
    expect(framesLeftOnLine(db, WS, AGENT, SECOND)).toEqual([]);
    expect(held.status).toBe('held');
    const id = delivered(FIRST);
    expect(framesLeftOnLine(db, WS, AGENT, `a draft first\n${FIRST}`)).toEqual([]);
    expect(framesLeftOnLine(db, WS, AGENT, FIRST)).toEqual([id]);
  });

  it('a --no-enter message is written to stay on the line, so it is not one left there', () => {
    delivered(FIRST, AGENT, NOW, true);
    expect(framesLeftOnLine(db, WS, AGENT, FIRST)).toEqual([]);
  });

  // Spec 2458: a builder's frame to its architect may carry the builder's estimate in its header.
  // The stored head is the text that was written, figure and all, so a stranded one is still known.
  it("a builder's frame that carries its estimate, left on the architect's line, is that frame", () => {
    const architect = 'review';
    const withFigure = formatBuilderMessage('builder-aspir-2458', architect, 'phase 4 is done', undefined, false, 40);
    expect(withFigure.split('\n', 1)[0]).toContain('MESSAGE · 40% →');
    const id = delivered(withFigure, architect);
    expect(framesLeftOnLine(db, WS, architect, withFigure)).toEqual([id]);
    // The same header without the figure was never delivered, so it is not Tower's frame there.
    const withoutFigure = withFigure.replace(' · 40%', '');
    expect(framesLeftOnLine(db, WS, architect, withoutFigure)).toEqual([]);
  });

  it("the screen shape (codex 0.177.4's rows, a Tower frame left on its line): the gate reads user-text, and its text is that frame", async () => {
    const screen = await screenOf(fixture('codex2427-stranded-frame-120x40.busy.txt'));
    const { term, cols, rows } = await screen.read();
    const verdict = classifyBuffer(term, cols, rows, CODEX_PROFILE);
    expect(verdict).toMatchObject({ clean: false, reason: 'busy', detail: 'user-text' });
    // The frame on that screen, as Tower's formatter writes it.
    const onScreen = [
      '### [ARCHITECT:main INSTRUCTION → builder-spir-42 | 2026-12-16T21:47:15.000Z] ###',
      'please rebase on main before the review',
      '###############################  (reply: afx send architect "…")',
    ].join('\n');
    const id = delivered(onScreen);
    expect(framesLeftOnLine(db, WS, 'spir-42', verdict.inputBoxText!)).toEqual([id]);
  });
});

/** Fake delivery ports over one session, with the screen verdict and the after-Enter answer a test sets. */
function ports(over: {
  verdict?: GateVerdict;
  submitted?: boolean | 'absent';
  profile?: GateProfile;
} = {}) {
  const notices: UnverifiedDeliveryInfo[] = [];
  const logs: string[] = [];
  const writes: string[] = [];
  const asked: string[][] = [];
  const session: DeliverySession = {
    id: 'term-2427',
    bytesWritten: 0,
    lastDataAt: NOW - 10_000,
    inputSeq: 0,
    lastInputAt: 0,
    info: { cols: 120, rows: 40 },
    command: 'codex',
    launchArgs: [],
    cwd: WS,
    writable: true,
    write: () => true,
  } as DeliverySession;
  const p: DeliveryPorts = {
    getSessionForAgent: () => session,
    resolveProfile: () => over.profile ?? CODEX_PROFILE,
    classify: () => Promise.resolve(over.verdict ?? CLEAN),
    composerFingerprint: () => 'composer',
    writeMessage: (_s, formatted, _noEnter, precheck) => {
      const abort = precheck();
      if (abort) return Promise.resolve({ status: 'aborted', abort });
      writes.push(formatted);
      return Promise.resolve({ status: 'written' });
    },
    watchEcho: () => Promise.resolve({ verify: () => Promise.resolve(true) }),
    ...(over.submitted === 'absent'
      ? {}
      : {
          confirmSubmitted: (_s: DeliverySession, _p: GateProfile, evidence: readonly string[]) => {
            asked.push([...evidence]);
            return Promise.resolve(over.submitted ?? true);
          },
        }),
    onUnverifiedDelivery: (info) => notices.push(info),
    broadcast: () => {},
    onHeldStateChange: () => {},
    onEscalation: () => {},
    onLiveness: () => {},
    remoteDeliveryAllowed: () => true,
    log: (m) => logs.push(m),
    now: () => NOW,
  };
  return { ports: p, notices, logs, writes, asked };
}

function enqueue(formatted: string, noEnter = false) {
  return mailbox.enqueue(db, { workspacePath: WS, toAgent: AGENT, body: 'b', formattedMessage: formatted, noEnter }, NOW - 1);
}

describe('Issue #2427: delivered means submitted', () => {
  const FRAME = formatArchitectToBuilderMessage(AGENT, 'please rebase on main');

  it('a message whose header appeared but that did not leave the line is unverified, not-submitted: flagged, noticed, never written again', async () => {
    const h = ports({ submitted: false });
    const row = enqueue(FRAME);
    const out = await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(out.delivered).toEqual([row.id]);
    expect(out.unverifiedCause).toBe('not-submitted');
    expect(out.verified).toBe(true); // the echo did see it: that alone was the old "delivered"
    expect(mailbox.getById(db, row.id)).toMatchObject({ status: 'delivered', escalated: 1 });
    expect(h.notices).toEqual([expect.objectContaining({ mailboxId: row.id, cause: 'not-submitted' })]);
    expect(h.logs.some((l) => l.includes('not-submitted') && l.includes('NOT re-written'))).toBe(true);
    // #1584: one write, and nothing pending to write it again.
    expect(h.writes).toEqual([FRAME]);
    expect((await deliverAgentMail(h.ports, db, WS, AGENT)).delivered).toEqual([]);
    expect(h.writes).toHaveLength(1);
  });

  it('it looks for the header, the last words and the paste placards', async () => {
    const h = ports({ submitted: true });
    enqueue(FRAME);
    await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(h.asked).toEqual([submitEvidence(FRAME, echoNeedle(FRAME))]);
    expect(h.asked[0]).toEqual(expect.arrayContaining([echoNeedle(FRAME), 'Pastedtext', 'PastedContent']));
  });

  it('a message seen to leave the line is delivered and verified, as before', async () => {
    const h = ports({ submitted: true });
    const row = enqueue(FRAME);
    const out = await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(out).toMatchObject({ delivered: [row.id], verified: true });
    expect(out.unverifiedCause).toBeUndefined();
    expect(mailbox.getById(db, row.id)?.escalated).toBe(0);
    expect(h.notices).toEqual([]);
  });

  it('a --no-enter message is written to stay there, so it is not asked about', async () => {
    const h = ports({ submitted: false });
    enqueue(FRAME, true);
    const out = await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(out.unverifiedCause).toBeUndefined();
    expect(h.asked).toEqual([]);
  });

  it('a port with no after-Enter check makes no claim either way, as before', async () => {
    const h = ports({ submitted: 'absent' });
    const row = enqueue(FRAME);
    const out = await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(out).toMatchObject({ delivered: [row.id], verified: true });
    expect(out.unverifiedCause).toBeUndefined();
  });
});

describe("Issue #2427: a line that starts with Tower's own frame is held as tower-frame", () => {
  const FIRST = formatArchitectToBuilderMessage(AGENT, 'please rebase on main');
  const NEXT = formatArchitectToBuilderMessage(AGENT, 'and then run the tests');
  const userText = (text: string): GateVerdict => ({ clean: false, reason: 'busy', detail: 'user-text', inputBoxText: text });

  it('names the hold, flags the message left there, and says so once', async () => {
    const left = delivered(FIRST);
    const h = ports({ verdict: userText(`${FIRST}\n`) });
    const next = enqueue(NEXT);
    const out = await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(out).toMatchObject({ delivered: [], reason: 'busy', detail: TOWER_FRAME_DETAIL });
    expect(mailbox.getById(db, next.id)).toMatchObject({ status: 'held', reason: 'busy', detail: TOWER_FRAME_DETAIL });
    expect(mailbox.getById(db, left)).toMatchObject({ status: 'delivered', escalated: 1 });
    expect(h.notices).toEqual([expect.objectContaining({ mailboxId: left, cause: 'not-submitted' })]);
    expect(h.writes).toEqual([]); // Tower sends nothing there, no key either
    await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(h.notices).toHaveLength(1);
  });

  it("a person's draft, even one starting '###', is still user-text", async () => {
    delivered(FIRST);
    const h = ports({ verdict: userText('### my notes on the plan') });
    const next = enqueue(NEXT);
    const out = await deliverAgentMail(h.ports, db, WS, AGENT);
    expect(out.detail).toBe('user-text');
    expect(mailbox.getById(db, next.id)?.detail).toBe('user-text');
    expect(h.notices).toEqual([]);
  });

  it('a hold on a tower-frame is reported at once, to an architect too, in words that say what to do and send no key', () => {
    const drainer = new MailboxDrainer({ intervalMs: 999_999 });
    expect(drainer.isPastReporting(NOW, NOW, TOWER_FRAME_DETAIL)).toBe(true);
    expect(drainer.isPastReporting(NOW, NOW, 'user-text')).toBe(false);
    const hold = { toAgent: 'main', reason: 'busy' as const, detail: TOWER_FRAME_DETAIL };
    expect(isStuckHold({ ...hold, recipientKind: 'architect' })).toBe(true);
    expect(isStuckHold({ ...hold, detail: 'user-text', recipientKind: 'architect' })).toBe(false);
    const words = holdWords(hold);
    expect(`${words.why}${words.lead}${words.action}`).toMatch(/press Enter there to submit what is on it, or clear it/);
    expect(`${words.why}${words.action}`).not.toMatch(/afx interrupt/);
    expect(formatVerdict('busy', TOWER_FRAME_DETAIL)).toBe('busy:tower-frame (a message Tower delivered is on its input line, not submitted)');
    // The gate read that screen fine: it is not the can't-verify class.
    expect(isUnverifiableVerdict('busy', TOWER_FRAME_DETAIL)).toBe(false);
  });
});

describe('Issue #2427: every frame to codex is a paste', () => {
  const SHORT = formatArchitectToBuilderMessage(AGENT, 'rebase on main');

  function written(strategy = writeStrategyForApp('codex')): string[] {
    const writes: string[] = [];
    writeMessageToSession({ write: (d: string) => { writes.push(d); return true; } }, SHORT, true, 0, strategy);
    return writes;
  }

  it('a short frame to codex is one bracketed paste, not plain typing', () => {
    expect(isLongFrame(SHORT)).toBe(false);
    expect(writeStrategyForApp('codex')).toEqual(BRACKET_EVERY_FRAME);
    const writes = written();
    expect(writes).toHaveLength(1);
    expect(writes[0].startsWith(PASTE_BEGIN)).toBe(true);
    expect(writes[0].endsWith(PASTE_END)).toBe(true);
  });

  it('claude keeps the plain short write, byte for byte', () => {
    expect(written(writeStrategyForApp('claude'))).toEqual([SHORT]);
  });

  it("a raw frame holding a key keeps the plain write to codex: a paste would make the Esc text", () => {
    const writes: string[] = [];
    writeMessageToSession({ write: (d: string) => { writes.push(d); return true; } }, '\x1b', true, 0, writeStrategyForApp('codex'));
    expect(writes).toEqual(['\x1b']);
    expect(holdsKeyBytes('/compact')).toBe(false);
    expect(holdsKeyBytes('line one\nline two\ttabbed\r')).toBe(false);
  });
});

describe('Issue #2427: the after-Enter check on a screen (confirmSubmittedOnScreen)', () => {
  const FRAME_LONG = formatArchitectToBuilderMessage(AGENT, 'a long instruction '.repeat(70));
  const ON_LINE = [
    '### [ARCHITECT:main INSTRUCTION → builder-spir-42 | 2026-12-16T21:47:15.000Z] ###',
    'please rebase on main before the review',
    '###############################  (reply: afx send architect "…")',
  ].join('\n');

  it('false while the frame is on the line; true once the input box is read empty', async () => {
    const evidence = submitEvidence(ON_LINE, echoNeedle(ON_LINE));
    const stranded = { gateScreen: await screenOf(fixture('codex2427-stranded-frame-120x40.busy.txt')) } as unknown as DeliverySession;
    expect(await confirmSubmittedOnScreen(stranded, CODEX_PROFILE, evidence)).toBe(false);
    const idle = { gateScreen: await screenOf(fixture('codex1672-idle-80x24.clean.txt'), 80, 24) } as unknown as DeliverySession;
    expect(await confirmSubmittedOnScreen(idle, CODEX_PROFILE, evidence)).toBe(true);
  });

  it("a long frame codex shows as a placard is not seen to leave the line either, though it is not named tower-frame", async () => {
    // Codex shows a long paste as a placard, not its text. The after-Enter check still sees it there
    // (the placards are in its evidence), so that delivery is reported not-submitted; but the line no
    // longer starts with Tower's header, so a later message is held user-text, not tower-frame.
    const PLACARD = '[Pasted Content 1200 chars]';
    const screen = await screenOf(['', `› ${PLACARD}`, '', '  gpt-standin low · ~/standin'].join('\r\n'), 80, 24);
    const { term, rows } = await screen.read();
    expect(readInputBox(term, rows, CODEX_PROFILE)).toBe(PLACARD); // read, and found there by its placard
    const evidence = submitEvidence(FRAME_LONG, echoNeedle(FRAME_LONG));
    expect(await confirmSubmittedOnScreen({ gateScreen: screen } as unknown as DeliverySession, CODEX_PROFILE, evidence)).toBe(false);
    delivered(FRAME_LONG);
    expect(framesLeftOnLine(db, WS, AGENT, PLACARD)).toEqual([]);
  });

  it('no screen copy: Tower cannot say it was submitted', async () => {
    expect(await confirmSubmittedOnScreen({} as DeliverySession, CODEX_PROFILE, ['x'])).toBe(false);
  });
});

describe("Issue #2427: an interrupt's message goes only onto an empty codex box after its Ctrl+C", () => {
  const T0 = 5_000_000;

  async function interrupting(before: string, afterKey: string) {
    const screen = await screenOf(before, 80, 24);
    const writes: string[] = [];
    // Each look waits for the screen copy to have parsed what the app drew after the key.
    const clock: BoxClock & { at: number } = { at: T0, now: () => clock.at, sleep: async (ms) => { clock.at += ms; await screen.read(); } };
    const session = {
      gateScreen: screen,
      lastInputAt: T0 - 10_000,
      lastResizeAt: 0,
      inputSeq: 1,
      write: (data: string) => {
        writes.push(data);
        session.lastInputAt = clock.at;
        session.inputSeq += 1;
        if (data === INTERRUPT_KEY_BYTES['ctrl-c']) screen.feed(`\x1b[2J\x1b[H${afterKey}`);
        return true;
      },
    };
    await screen.read();
    const outcome = await writeInterrupt(session, CODEX_PROFILE, {
      firstKey: (key) => session.write(INTERRUPT_KEY_BYTES[key]), askReported: () => false, message: 'stop', noEnter: true, withoutLooking: false,
    }, clock);
    return { outcome, writes };
  }

  it('a box that keeps its text after the Ctrl+C: the key went, the message waits, and the sender is told why', async () => {
    const draft = fixture('codex1672-draft-80x24.busy.txt');
    const { outcome, writes } = await interrupting(draft, draft);
    expect(outcome).toEqual({ status: 'held', key: 'ctrl-c', saw: 'draft' });
    expect(writes).toEqual([INTERRUPT_KEY_BYTES['ctrl-c']]);
    expect(notWrittenNote('spir-42', 'ctrl-c', 'draft')).toMatch(/holds text from before, which the message's Enter would send with it/);
  });

  it('a box the Ctrl+C cleared takes the message', async () => {
    const { outcome, writes } = await interrupting(fixture('codex1672-draft-80x24.busy.txt'), fixture('codex1672-idle-80x24.clean.txt'));
    expect(outcome).toEqual({ status: 'written' });
    // Written as codex now takes every message: one paste.
    expect(writes).toEqual([INTERRUPT_KEY_BYTES['ctrl-c'], `${PASTE_BEGIN}stop${PASTE_END}`]);
  });
});
