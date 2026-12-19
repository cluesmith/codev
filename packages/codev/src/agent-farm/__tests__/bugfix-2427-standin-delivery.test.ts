/**
 * Issue #2427, under a real pty: stand-in apps that leave a message Tower wrote on their input line,
 * driven through the production delivery path. The ports are `makeDeliveryPorts`' own (the gate's
 * classify over the session's screen copy, the composer fingerprint, the paced write with codex's
 * write strategy, the echo watch and the after-Enter check); only the session lookup, the profile
 * (codex's) and the notices are the test's. The stand-in is `fixtures/bugfix-2427-standin-tui.mjs`.
 *
 * Every case ends with Tower NOT saying a message it left on the line was delivered:
 *
 *   - an app that takes the text and drops the Enter: the message is `not-submitted`, and the next
 *     one is held `tower-frame`, not `user-text`;
 *   - an app that queues a message mid-turn and puts it back on the line when the turn is
 *     interrupted: the message read as submitted when it left the line, and once it is back the next
 *     one is held `tower-frame` and the first is flagged;
 *   - an app with codex's 120 ms rule (an Enter soon after fast typing is a newline): the plain short
 *     write Tower used before is left there and now reported `not-submitted`, and Tower's write now
 *     (a paste) is submitted;
 *   - an interrupt whose Ctrl+C left text on the line: the message is not written onto it.
 */

import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import type { IPty } from 'node-pty';
import { loadNodePty } from '../../terminal/node-pty-loader.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import {
  deliverAgentMail,
  type DeliveryOutcome,
  type DeliveryPorts,
  type DeliverySession,
  type UnverifiedDeliveryInfo,
} from '../servers/mailbox-delivery.js';
import { makeDeliveryPorts } from '../servers/mailbox-wiring.js';
import { CODEX_PROFILE } from '../servers/gate-profiles.js';
import { readInputBox, bufferLines } from '../servers/render-gate.js';
import { BRACKETED_PASTE, submitMessagePaced } from '../servers/message-write.js';
import { INTERRUPT_KEY_BYTES, writeInterrupt } from '../servers/interrupt-enter.js';
import { formatArchitectToBuilderMessage } from '../utils/message-format.js';
import { TOWER_FRAME_DETAIL } from '@cluesmith/codev-sdk/hold-verdict';

const STANDIN = join(import.meta.dirname, 'fixtures', 'bugfix-2427-standin-tui.mjs');
const WS = '/ws/standin';
const AGENT = 'builder-spir-42';
const COLS = 100;
const ROWS = 30;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type StandinSession = DeliverySession & { gateScreen: SessionScreen; lastResizeAt: number };

interface Standin {
  session: StandinSession;
  /** The text on its input line, as the gate reads it. */
  box(): Promise<string | null>;
  /** Everything on its screen. */
  text(): Promise<string>;
  /** A key a PERSON presses: counted as the terminal's input, as Tower counts a person's. */
  press(bytes: string): void;
}

let running: IPty[] = [];
let sessions = 0;

async function startStandin(...args: string[]): Promise<Standin> {
  const screen = new SessionScreen(COLS, ROWS);
  const pty = loadNodePty().spawn(process.execPath, [STANDIN, ...args], {
    name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: import.meta.dirname, env: { ...process.env, TERM: 'xterm-256color' },
  });
  running.push(pty);
  const session = {
    id: `standin-2427-${process.pid}-${sessions++}`,
    bytesWritten: 0,
    lastDataAt: Date.now(),
    inputSeq: 0,
    lastInputAt: 0,
    lastResizeAt: 0,
    info: { cols: COLS, rows: ROWS },
    command: 'codex',
    launchArgs: [] as string[],
    cwd: WS,
    writable: true,
    write: (data: string) => { pty.write(data); return true; },
    gateScreen: screen,
  } as unknown as StandinSession;
  pty.onData((d) => {
    session.lastDataAt = Date.now();
    screen.feed(d);
  });
  const standin: Standin = {
    session,
    box: async () => {
      const { term, rows } = await screen.read();
      return readInputBox(term, rows, CODEX_PROFILE);
    },
    text: async () => {
      const { term, rows } = await screen.read();
      return bufferLines(term).slice(-rows).join('\n');
    },
    press: (bytes) => {
      session.inputSeq += 1;
      session.lastInputAt = Date.now();
      pty.write(bytes);
    },
  };
  await until(async () => (await standin.box()) !== null, 'the stand-in drew its input box');
  return standin;
}

async function until(check: () => Promise<boolean>, what: string, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(25);
  }
}

let db: Database.Database;
let notices: UnverifiedDeliveryInfo[];
/** Everything the delivery path said or sent anywhere: its log, and every port it called, with their arguments. */
let said: string[];
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  notices = [];
  said = [];
});
afterEach(async () => {
  db.close();
  for (const pty of running) pty.kill();
  running = [];
});

/** An empty mailbox, for a second case in one test. */
function freshMailbox(): void {
  db.close();
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  notices = [];
}

/** The production delivery ports, pointed at the stand-in. */
function portsFor(standin: Standin, over: Partial<DeliveryPorts> = {}): DeliveryPorts {
  const record = (port: string) => (...args: unknown[]) => { said.push(`${port} ${JSON.stringify(args)}`); };
  const live = makeDeliveryPorts(record('log'));
  return {
    ...live,
    getSessionForAgent: () => standin.session,
    resolveProfile: () => CODEX_PROFILE,
    requestRepaint: undefined,
    escalateHeldToOwner: (info) => { record('escalateHeldToOwner')(info); return true; },
    clearHeldOwnerNotice: record('clearHeldOwnerNotice'),
    broadcast: record('broadcast'),
    onHeldStateChange: record('onHeldStateChange'),
    onEscalation: record('onEscalation'),
    onLiveness: record('onLiveness'),
    onUnverifiedDelivery: (info) => { notices.push(info); record('onUnverifiedDelivery')(info); },
    remoteDeliveryAllowed: () => true,
    log: record('log'),
    ...over,
  };
}

/** One delivery, run as the drainer runs it: passes that hold only while the composer settles are retried. */
async function deliver(ports: DeliveryPorts): Promise<DeliveryOutcome> {
  for (let pass = 0; ; pass++) {
    const out = await deliverAgentMail(ports, db, WS, AGENT);
    const settling = out.delivered.length === 0 && (out.detail === 'composer-redraw' || out.detail === 'recent-input');
    if (!settling || pass >= 40) return out;
    await sleep(out.retryAfterMs ?? 100);
  }
}

function enqueue(body: string) {
  return mailbox.enqueue(db, {
    workspacePath: WS, toAgent: AGENT, body, formattedMessage: formatArchitectToBuilderMessage(AGENT, body, undefined, false, 'architect:main'),
  });
}

describe('Issue #2427: stand-in apps under a real pty, through the production delivery path', () => {
  it('an app that takes the text and drops the Enter: not-submitted, and the next message is held tower-frame', async () => {
    const standin = await startStandin('--mode', 'drop-enter');
    const ports = portsFor(standin);

    const first = enqueue('please rebase on main');
    const out = await deliver(ports);
    expect(out.delivered).toEqual([first.id]);
    expect(out.unverifiedCause).toBe('not-submitted');
    expect(mailbox.getById(db, first.id)).toMatchObject({ status: 'delivered', escalated: 1 });
    expect(await standin.box()).toMatch(/^### \[ARCHITECT:main INSTRUCTION → builder-spir-42/);

    const next = enqueue('and then run the tests');
    const held = await deliver(ports);
    expect(held).toMatchObject({ delivered: [], reason: 'busy', detail: TOWER_FRAME_DETAIL });
    expect(mailbox.getById(db, next.id)).toMatchObject({ status: 'held', detail: TOWER_FRAME_DETAIL });
    // Once: the stranded message was flagged when it was delivered.
    expect(notices).toEqual([expect.objectContaining({ mailboxId: first.id, cause: 'not-submitted' })]);
    expect(await standin.box()).not.toMatch(/run the tests/);
  }, 20_000);

  it('an app that queues a message mid-turn and puts it back on the line at an interrupt: held tower-frame, the first one flagged', async () => {
    const standin = await startStandin('--mode', 'queue-restore');
    const ports = portsFor(standin);

    const first = enqueue('please rebase on main');
    const out = await deliver(ports);
    // It left the line (into the app's queue), so it read as submitted.
    expect(out).toMatchObject({ delivered: [first.id], verified: true });
    expect(out.unverifiedCause).toBeUndefined();
    expect(await standin.text()).toMatch(/↳ queued: ### \[ARCHITECT:main INSTRUCTION/);

    // A person presses Esc: the turn ends, and the app puts the queued message back on the line.
    standin.press('\x1b');
    await until(async () => /^### \[ARCHITECT:main INSTRUCTION/.test((await standin.box()) ?? ''), 'the message was back on the line');

    const next = enqueue('and then run the tests');
    const held = await deliver(ports);
    expect(held).toMatchObject({ delivered: [], reason: 'busy', detail: TOWER_FRAME_DETAIL });
    expect(mailbox.getById(db, next.id)).toMatchObject({ status: 'held', detail: TOWER_FRAME_DETAIL });
    expect(mailbox.getById(db, first.id)).toMatchObject({ status: 'delivered', escalated: 1 });
    expect(notices).toEqual([expect.objectContaining({ mailboxId: first.id, cause: 'not-submitted' })]);
  }, 20_000);

  it("codex's 120 ms rule: the plain short write is left on the line and reported not-submitted; Tower's write now is submitted", async () => {
    const before = await startStandin('--mode', 'burst');
    // The write Tower used for a short frame to codex before this issue: plain text, Enter 50 ms later.
    const plain = portsFor(before, {
      writeMessage: (session, msg, noEnter, precheck) => submitMessagePaced(session, msg, noEnter, precheck, undefined, BRACKETED_PASTE),
    });
    const stranded = enqueue('rebase on main');
    const out = await deliver(plain);
    expect(out).toMatchObject({ delivered: [stranded.id], unverifiedCause: 'not-submitted' });
    expect(await before.box()).toMatch(/^### \[ARCHITECT:main INSTRUCTION/);

    freshMailbox();
    const now = await startStandin('--mode', 'burst');
    const sent = enqueue('rebase on main');
    const ok = await deliver(portsFor(now));
    expect(ok).toMatchObject({ delivered: [sent.id], verified: true });
    expect(ok.unverifiedCause).toBeUndefined();
    expect(await now.text()).toMatch(/› ### \[ARCHITECT:main INSTRUCTION[^\n]*\n• \(submitted\)/);
    expect(notices).toEqual([]);
  }, 20_000);

  it("an interrupt whose Ctrl+C left text on the line: the key goes, the message does not", async () => {
    const standin = await startStandin('--mode', 'drop-enter', '--ctrl-c', 'keep');
    const ports = portsFor(standin);
    enqueue('please rebase on main');
    expect((await deliver(ports)).unverifiedCause).toBe('not-submitted');
    const onLine = await standin.box();

    const writes: string[] = [];
    const session = {
      gateScreen: standin.session.gateScreen,
      get lastInputAt() { return standin.session.lastInputAt; },
      get lastResizeAt() { return standin.session.lastResizeAt; },
      get inputSeq() { return standin.session.inputSeq; },
      write: (data: string) => { writes.push(data); return standin.session.write(data); },
    };
    const outcome = await writeInterrupt(session, CODEX_PROFILE, {
      firstKey: (key) => session.write(INTERRUPT_KEY_BYTES[key]), askReported: () => false, message: 'stop now', noEnter: false, withoutLooking: false,
    });
    expect(outcome).toEqual({ status: 'held', key: 'ctrl-c', saw: 'draft' });
    expect(writes).toEqual([INTERRUPT_KEY_BYTES['ctrl-c']]);
    expect(await standin.box()).toBe(onLine);
  }, 20_000);

  it("a person's typed text stays in Tower's memory: never in the outcome, the row, the log or any port", async () => {
    const TYPED = 'my-own-draft-7f3a';
    /** Run one delivery while the line holds `onLine`, typed by a person, and look for their words everywhere. */
    const deliverPast = async (standin: Standin, typed: string, expected: string) => {
      standin.press(typed);
      await until(async () => ((await standin.box()) ?? '').includes(TYPED), 'the typed text was on the line');
      const next = enqueue('and then run the tests');
      const out = await deliver(portsFor(standin));
      expect(out.detail).toBe(expected);
      const rows = JSON.stringify(db.prepare('SELECT * FROM mailbox').all());
      expect(rows).toContain(next.id);
      for (const [where, text] of [['outcome', JSON.stringify(out)], ['rows', rows], ['log and ports', said.join('\n')], ['notices', JSON.stringify(notices)]]) {
        expect(text, where).not.toContain(TYPED);
      }
    };

    // A person's draft.
    await deliverPast(await startStandin('--mode', 'drop-enter'), `a note ${TYPED}`, 'user-text');
    // A person's text in Tower's header shape, naming no message Tower delivered.
    freshMailbox();
    await deliverPast(await startStandin('--mode', 'drop-enter'), `### [ARCHITECT:main INSTRUCTION → ${AGENT} | then] ### ${TYPED}`, 'user-text');
    // A person's words typed after a frame Tower left there: the line is Tower's frame, and their words stay unsaid.
    freshMailbox();
    const stranded = await startStandin('--mode', 'drop-enter');
    enqueue('please rebase on main');
    expect((await deliver(portsFor(stranded))).unverifiedCause).toBe('not-submitted');
    await deliverPast(stranded, ` ${TYPED}`, TOWER_FRAME_DETAIL);
  }, 30_000);

  it('the same interrupt on a line its Ctrl+C clears: the message is written', async () => {
    const standin = await startStandin('--mode', 'drop-enter');
    enqueue('please rebase on main');
    expect((await deliver(portsFor(standin))).unverifiedCause).toBe('not-submitted');
    const outcome = await writeInterrupt(standin.session, CODEX_PROFILE, {
      firstKey: (key) => standin.session.write(INTERRUPT_KEY_BYTES[key]), askReported: () => false, message: 'stop now', noEnter: true, withoutLooking: false,
    });
    expect(outcome).toEqual({ status: 'written' });
    await until(async () => (await standin.box()) === 'stop now', 'the message was on the line');
  }, 20_000);
});
