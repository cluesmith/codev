/**
 * Issue #2182 — a message held `no-live-pty` for a builder that is stopped on purpose.
 *
 * The owner notice repeated: the drainer's once-per-episode guard is in memory, so every Tower
 * restart (an install, say) found the same old hold un-noticed and told the architect again. And
 * it was worded as a defect: "delivery is STUCK… 'afx interrupt'", for a builder with no session
 * to interrupt.
 *
 * Drives the REAL drainer through the REAL binding (`makeDeliveryPorts`), against an in-memory
 * global.db, as `air-1477-owner-escalation-wiring.test.ts` does: the registry lookup that finds no
 * live session, the notice rows that make the guard durable, and the body the architect reads are
 * all production code. A restart is `stop()` + `start()` on the drainer, which is what a Tower
 * restart does to it: a fresh in-memory guard over the same database.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HeldAgentReason } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';

let db: Database.Database | null = null;

vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!db) {
      db = new Database(':memory:');
      db.exec(GLOBAL_SCHEMA);
    }
    return db;
  };
  return { getDb: ensure, getGlobalDb: ensure, closeDb: () => {}, closeGlobalDb: () => {} };
});

const { getGlobalDb } = await import('../db/index.js');
const { setArchitectByName, upsertBuilder } = await import('../state.js');
const { makeDeliveryPorts, formatOwnerNoticeBody, withHeldFacts } = await import('../servers/mailbox-wiring.js');
const { noProfileHold } = await import('../servers/gate-profiles.js');
const { MailboxDrainer } = await import('../servers/mailbox-delivery.js');
const { getWorkspaceTerminalsEntry } = await import('../servers/tower-terminals.js');
const mailbox = await import('../db/mailbox.js');
import { normalizeWorkspacePath } from '../utils/workspace-path.js';

const WS = normalizeWorkspacePath(mkdtempSync(join(tmpdir(), 'bugfix-2182-')));

afterAll(() => {
  db?.close();
  db = null;
  rmSync(WS, { recursive: true, force: true });
});

const MINUTE = 60_000;

function registerBuilder(id: string, issueNumber?: string): void {
  const worktree = join(WS, '.builders', id);
  mkdirSync(worktree, { recursive: true });
  upsertBuilder({
    id,
    name: id,
    status: 'implementing',
    phase: 'implement',
    worktree,
    branch: `builder/${id}`,
    type: 'bugfix',
    spawnedByArchitect: 'main',
    ...(issueNumber ? { issueNumber } : {}),
  });
}

/** One message to `toAgent`, held since `agoMs` ago. */
function holdOne(toAgent: string, agoMs: number): void {
  mailbox.enqueue(
    getGlobalDb(),
    { workspacePath: WS, toAgent, body: 'please merge', formattedMessage: 'please merge' },
    Date.now() - agoMs,
  );
}

/** Every notice row about `toAgent`, in any status: what the architect has been sent. */
function noticesAbout(toAgent: string) {
  return getGlobalDb()
    .prepare('SELECT * FROM mailbox WHERE supersede_key = ? ORDER BY created_at')
    .all(`${mailbox.NOTICE_SUPERSEDE_PREFIX}${toAgent}`) as Array<{ id: string; status: string; body: string; to_agent: string }>;
}

/** A drainer whose notice threshold has long passed for a message held minutes ago. */
function drainer() {
  return new MailboxDrainer({ intervalMs: 999_999, escalationMs: 1_000, ownerNoticeMs: 3_000 });
}

async function ticks(d: InstanceType<typeof MailboxDrainer>, n: number): Promise<void> {
  for (let i = 0; i < n; i++) await d.tick();
}

/** Tower's log lines, as `[level, line]`, from every binding {@link ports} made. */
const logged: Array<[string, string]> = [];
const ports = () => makeDeliveryPorts((level, m) => logged.push([level, m]));

describe('Issue #2182 — a stopped builder\'s held message is noticed once, as held until resumed', () => {
  beforeEach(() => {
    if (db) db.close();
    db = null;
    getGlobalDb();
    logged.length = 0;
    getWorkspaceTerminalsEntry(WS).builders.clear();
    getWorkspaceTerminalsEntry(WS).shells.clear();
    setArchitectByName(WS, 'main', { name: 'main', cmd: 'claude', startedAt: '2026-01-01T00:00:00.000Z' });
  });

  it('one notice across several ticks AND a Tower restart, with the resume wording, and none after', async () => {
    registerBuilder('bugfix-9001', '9001'); // no terminal listed: stopped
    holdOne('bugfix-9001', 10 * MINUTE);

    const d = drainer();
    d.start(ports(), getGlobalDb());
    await ticks(d, 3);
    expect(noticesAbout('bugfix-9001')).toHaveLength(1);

    // The architect reads it: the notice is delivered, as it is on a live Tower.
    const [first] = noticesAbout('bugfix-9001');
    mailbox.markDelivered(getGlobalDb(), first.id);

    // A Tower restart: the drainer's in-memory guard starts empty over the same database.
    d.stop();
    d.start(ports(), getGlobalDb());
    await ticks(d, 3);
    d.stop();

    const sent = noticesAbout('bugfix-9001');
    expect(sent).toHaveLength(1); // was 2: each restart told the architect again
    expect(sent[0].to_agent).toBe('main');
    expect(sent[0].body).toContain('held until it is resumed');
    expect(sent[0].body).toContain("'afx spawn 9001 --resume'");
    expect(sent[0].body).not.toContain('STUCK');
    expect(sent[0].body).not.toContain('interrupt');
    // The message itself stays held, for the resume.
    expect(mailbox.listHeld(getGlobalDb(), WS).filter((r) => r.to_agent === 'bugfix-9001')).toHaveLength(1);
    // Logged as what it is, not as starvation; the restart says why it told no one.
    const about = logged.filter(([, m]) => m.includes('bugfix-9001'));
    expect(about.filter(([, m]) => m.includes('held-until-resumed notice'))).toEqual([['INFO', expect.any(String)]]);
    expect(about.some(([, m]) => m.includes('STARVATION'))).toBe(false);
    expect(about.some(([level, m]) => level === 'INFO' && m.includes('already sent for this episode; not repeated'))).toBe(true);
  });

  it('a session Tower still lists but that is not running gets the STUCK notice, naming --resume, never interrupt', async () => {
    registerBuilder('bugfix-9002', '9002');
    // Listed in the registry, no live session behind it: it ended without being stopped.
    getWorkspaceTerminalsEntry(WS).builders.set('bugfix-9002', 'terminal-that-is-gone');
    holdOne('bugfix-9002', 10 * MINUTE);

    const d = drainer();
    d.start(ports(), getGlobalDb());
    await ticks(d, 2);
    d.stop();

    const sent = noticesAbout('bugfix-9002');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain('Message delivery is STUCK');
    expect(sent[0].body).toContain('ended without being stopped');
    expect(sent[0].body).toContain("'afx spawn 9002 --resume'");
    expect(sent[0].body).not.toContain('afx interrupt');
    // A session that should be running and is not is still starvation, logged as a warning.
    expect(logged.some(([level, m]) => level === 'WARN' && m.includes('STARVATION notice') && m.includes('bugfix-9002'))).toBe(true);
  });

  it('a builder with no issue is resumed by its id', async () => {
    registerBuilder('task-AbCd');
    holdOne('task-AbCd', 10 * MINUTE);

    const d = drainer();
    d.start(ports(), getGlobalDb());
    await ticks(d, 1);
    d.stop();

    expect(noticesAbout('task-AbCd')[0].body).toContain("'afx spawn task-AbCd --resume'");
  });

  /** A notice about `toAgent` the architect already read, sent `agoMs` ago (an earlier lifetime's). */
  function noticeSent(toAgent: string, agoMs: number): void {
    const row = mailbox.supersede(
      getGlobalDb(),
      WS,
      `${mailbox.NOTICE_SUPERSEDE_PREFIX}${toAgent}`,
      { workspacePath: WS, toAgent: 'main', body: 'earlier notice', formattedMessage: 'earlier notice' },
      Date.now() - agoMs,
    );
    mailbox.markDelivered(getGlobalDb(), row.id, Date.now() - agoMs + 1_000);
  }

  /** Enqueue one held message to `toAgent` created `agoMs` ago, returning its id. */
  function heldSince(toAgent: string, agoMs: number): string {
    return mailbox.enqueue(
      getGlobalDb(),
      { workspacePath: WS, toAgent, body: 'please merge', formattedMessage: 'please merge' },
      Date.now() - agoMs,
    ).id;
  }

  it('a later message that keeps the episode going after the first resolves keeps it told, across a restart', async () => {
    registerBuilder('bugfix-9005', '9005');
    const first = heldSince('bugfix-9005', 60 * MINUTE);
    noticeSent('bugfix-9005', 50 * MINUTE);
    heldSince('bugfix-9005', 40 * MINUTE); // arrives after the notice, while the first is held
    // The first resolves (dismissed) while the second is still held: the episode never ended,
    // though its OLDEST held message is now newer than the notice.
    mailbox.dismiss(getGlobalDb(), first, Date.now() - 30 * MINUTE);

    const d = drainer(); // a fresh drainer: the guard as a restarted Tower has it
    d.start(ports(), getGlobalDb());
    await ticks(d, 3);
    d.stop();

    expect(noticesAbout('bugfix-9005')).toHaveLength(1);
  });

  /** Make `id` a message from another Tower (Spec 1967), the only kind that can be held for release. */
  function fromAnotherTower(id: string): void {
    getGlobalDb().prepare(`UPDATE mailbox SET remote_tower_id = 'tower-elsewhere' WHERE id = ?`).run(id);
  }

  /** The notice pass of a restarted Tower, through the real binding, for `toAgent`'s held mail. */
  function noticePass(toAgent: string): boolean {
    return ports().escalateHeldToOwner!({
      workspacePath: WS, toAgent, reason: 'no-live-pty', detail: null, ageMs: 20 * MINUTE, heldCount: 1, streak: 1,
    });
  }

  it('a message held for release empties the set: once released it is a new episode and is told', () => {
    registerBuilder('bugfix-9006', '9006');
    const parked = heldSince('bugfix-9006', 60 * MINUTE);
    fromAnotherTower(parked);
    noticeSent('bugfix-9006', 50 * MINUTE);
    // Its permission is withdrawn: held for release, out of the set, which is now empty.
    expect(mailbox.holdForRelease(getGlobalDb(), parked, Date.now() - 40 * MINUTE)).toBe(true);
    // Its owner releases it: back in the set, a new episode.
    expect(mailbox.release(getGlobalDb(), parked, Date.now() - 20 * MINUTE)).toBe(true);

    expect(noticePass('bugfix-9006')).toBe(true);
    expect(noticesAbout('bugfix-9006')).toHaveLength(2);
  });

  it('a message held for release and released while other mail stayed held does not end the episode', () => {
    registerBuilder('bugfix-9007', '9007');
    heldSince('bugfix-9007', 60 * MINUTE); // held throughout
    noticeSent('bugfix-9007', 50 * MINUTE);
    const parked = heldSince('bugfix-9007', 45 * MINUTE);
    fromAnotherTower(parked);
    expect(mailbox.holdForRelease(getGlobalDb(), parked, Date.now() - 40 * MINUTE)).toBe(true);
    expect(mailbox.release(getGlobalDb(), parked, Date.now() - 20 * MINUTE)).toBe(true);

    expect(noticePass('bugfix-9007')).toBe(true);
    expect(noticesAbout('bugfix-9007')).toHaveLength(1);
  });

  it('a parked message dismissed later does not bridge the gap it left: the next episode is told', () => {
    registerBuilder('bugfix-9008', '9008');
    const parked = heldSince('bugfix-9008', 60 * MINUTE);
    fromAnotherTower(parked);
    noticeSent('bugfix-9008', 50 * MINUTE);
    expect(mailbox.holdForRelease(getGlobalDb(), parked, Date.now() - 40 * MINUTE)).toBe(true); // set empties
    heldSince('bugfix-9008', 30 * MINUTE); // a new episode begins
    // Dismissing clears the parked flag and records no release: it must not read as held all along.
    expect(mailbox.dismiss(getGlobalDb(), parked, Date.now() - 20 * MINUTE)).toBe(true);

    expect(noticePass('bugfix-9008')).toBe(true);
    expect(noticesAbout('bugfix-9008')).toHaveLength(2);
  });

  it('a shell Tower still lists but that is not running is told no builder command (it has none)', async () => {
    // A shell exists only as its terminal: listed, nothing live behind it, and no builder row.
    getWorkspaceTerminalsEntry(WS).shells.set('shell-7', 'terminal-that-is-gone');
    holdOne('shell-7', 10 * MINUTE);

    const d = drainer();
    d.start(ports(), getGlobalDb());
    await ticks(d, 2);
    d.stop();

    const sent = noticesAbout('shell-7');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain("Messages for shell 'shell-7'");
    expect(sent[0].body).toContain('nothing delivers them until it runs again');
    expect(sent[0].body).toContain("'afx inbox' lists them, to read or dismiss");
    expect(sent[0].body).not.toContain('afx spawn');
    expect(sent[0].body).not.toContain("builder 'shell-7'"); // never called a builder
    expect(sent[0].body).not.toContain('resumed');
    expect(sent[0].body).not.toContain('interrupt');
    expect(logged.some(([level, m]) => level === 'INFO' && m.includes('held-no-session notice') && m.includes('shell-7'))).toBe(true);
  });

  it('a recipient that is neither a listed shell nor a builder is given no resume command either', async () => {
    holdOne('gone-shell-8', 10 * MINUTE); // no builder row, no terminal of any kind listed

    const d = drainer();
    d.start(ports(), getGlobalDb());
    await ticks(d, 2);
    d.stop();

    const sent = noticesAbout('gone-shell-8');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain("Messages for 'gone-shell-8'");
    expect(sent[0].body).toContain('there is no resume command');
    expect(sent[0].body).not.toContain('afx spawn');
  });

  it('PINNED, accepted limit (not a bug): a dismissed remote row from the notice tells the same episode once more', () => {
    // A finished row from another Tower with no release recorded covers nothing, because it may
    // have been held for release at a moment no column records. So when it is the row that
    // carried the notice moment, the check finds a gap that was not there: one notice too many,
    // never one too few. The architect accepted this as it stands, with no schema change
    // (2026-12-10). If this starts failing with 1, the trade-off has changed: decide it, don't
    // just update the number.
    registerBuilder('bugfix-9009', '9009');
    const remote = heldSince('bugfix-9009', 60 * MINUTE);
    fromAnotherTower(remote);
    noticeSent('bugfix-9009', 50 * MINUTE);
    heldSince('bugfix-9009', 40 * MINUTE); // local mail arrives: the episode goes on
    expect(mailbox.dismiss(getGlobalDb(), remote, Date.now() - 30 * MINUTE)).toBe(true);

    expect(noticePass('bugfix-9009')).toBe(true); // a Tower restart's first notice pass
    expect(noticesAbout('bugfix-9009')).toHaveLength(2);
  });

  it('once the episode ended (all its mail resolved), new held mail is a new episode and is told', async () => {
    registerBuilder('bugfix-9003', '9003');
    const first = heldSince('bugfix-9003', 60 * MINUTE);
    noticeSent('bugfix-9003', 50 * MINUTE);
    // Its only message resolves with nothing else held (here while Tower was down, so nothing
    // cleared the notice in memory): the episode is over.
    mailbox.markDelivered(getGlobalDb(), first, Date.now() - 30 * MINUTE);
    heldSince('bugfix-9003', 20 * MINUTE); // a new episode begins

    const d = drainer();
    d.start(ports(), getGlobalDb());
    await ticks(d, 2);
    d.stop();

    const sent = noticesAbout('bugfix-9003');
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toContain('held until it is resumed');
  });
});

describe('Issue #2182 — formatOwnerNoticeBody for a no-live-pty hold', () => {
  const base = {
    workspacePath: '/ws/quillon',
    toAgent: 'bugfix-9004',
    reason: 'no-live-pty' as const,
    detail: null,
    ageMs: 20 * MINUTE,
    heldCount: 2,
    streak: 0,
  };

  it('needs the session facts: without them it refuses rather than guess the wording', () => {
    expect(() => formatOwnerNoticeBody(base)).toThrow(/needs its session facts/);
  });

  it('words a stopped builder as held until resumed, once, with no terminal command', () => {
    const body = formatOwnerNoticeBody({ ...base, session: { kind: 'builder', listed: false, resume: 'afx spawn 9004 --resume' } });
    expect(body).toBe(
      "Messages for builder 'bugfix-9004' @ quillon are held until it is resumed: it has no running session. " +
        '2 messages held ~20m (no-live-pty). Nothing is stuck: a stopped builder\'s messages are kept and ' +
        "delivered when it runs again, and this is said once. To deliver them: 'afx spawn 9004 --resume'. " +
        "'afx inbox' lists what is waiting.",
    );
  });

  it('words a shell truthfully: what holds it, nothing delivers until it runs, no resume command', () => {
    const body = formatOwnerNoticeBody({ ...base, toAgent: 'shell-3', session: { kind: 'shell', listed: true, resume: null } });
    expect(body).toBe(
      "Messages for shell 'shell-3' @ quillon are held: it has no running session, so nothing delivers " +
        'them until it runs again. 2 messages held ~20m (no-live-pty). It is not a builder, so there is no ' +
        "resume command. 'afx inbox' lists them, to read or dismiss.",
    );
  });

  it('refuses a builder with no resume command rather than word it without one', () => {
    expect(() => formatOwnerNoticeBody({ ...base, session: { kind: 'builder', listed: false, resume: null } })).toThrow(
      /carry no resume command/,
    );
  });
});

describe('Issue #2189 — the overview carries the registry facts that word each hold, for afx status', () => {
  beforeEach(() => {
    getWorkspaceTerminalsEntry(WS).builders.clear();
    getWorkspaceTerminalsEntry(WS).shells.clear();
    getWorkspaceTerminalsEntry(WS).architects.clear();
  });

  it('gives a stopped builder, a listed one, a shell and a stranger the facts the notice words them from', () => {
    registerBuilder('bugfix-9101', '9101'); // no terminal listed: stopped
    registerBuilder('bugfix-9102', '9102');
    getWorkspaceTerminalsEntry(WS).builders.set('bugfix-9102', 'terminal-that-is-gone'); // listed, not running
    getWorkspaceTerminalsEntry(WS).shells.set('shell-9103', 'terminal-that-is-gone');
    const shared: Record<string, HeldAgentReason> = {
      'bugfix-9101': { agent: 'bugfix-9101', reason: 'no-live-pty', escalated: true },
      'bugfix-9102': { agent: 'bugfix-9102', reason: 'no-live-pty', escalated: true },
      'shell-9103': { agent: 'shell-9103', reason: 'no-live-pty', escalated: true },
      'gone-9104': { agent: 'gone-9104', reason: 'no-live-pty', escalated: false },
      'bugfix-9105': { agent: 'bugfix-9105', reason: 'busy', escalated: true },
    };
    const before = structuredClone(shared);

    const heldReasons = withHeldFacts(shared, WS);

    expect(heldReasons['bugfix-9101'].session).toEqual({ kind: 'builder', listed: false, resume: 'afx spawn 9101 --resume' });
    expect(heldReasons['bugfix-9102'].session).toEqual({ kind: 'builder', listed: true, resume: 'afx spawn 9102 --resume' });
    expect(heldReasons['shell-9103'].session).toEqual({ kind: 'shell', listed: true, resume: null });
    expect(heldReasons['gone-9104'].session).toEqual({ kind: 'other', listed: false, resume: null });
    // A hold with a live session behind it gets no such facts.
    expect(heldReasons['bugfix-9105']).toEqual({ agent: 'bugfix-9105', reason: 'busy', escalated: true });
    // The overview's nested objects are shared between callers: this request's facts stay its own.
    expect(shared).toEqual(before);
  });

  it('gives a no-profile hold its agent kind, whose harness setting is one of the fixes', () => {
    getWorkspaceTerminalsEntry(WS).builders.set('bugfix-9106', 'terminal-9106');
    getWorkspaceTerminalsEntry(WS).architects.set('main', 'terminal-main');
    const heldReasons = withHeldFacts({
      'bugfix-9106': { agent: 'bugfix-9106', reason: 'no-profile', escalated: true },
      main: { agent: 'main', reason: 'no-profile', escalated: true },
      'shell-9107': { agent: 'shell-9107', reason: 'no-profile', escalated: true },
    }, WS);

    expect(heldReasons['bugfix-9106']).toEqual({ agent: 'bugfix-9106', reason: 'no-profile', escalated: true, agentKind: 'builder' });
    expect(heldReasons.main.agentKind).toBe('architect');
    expect(heldReasons['shell-9107'].agentKind).toBeNull();
    expect(heldReasons['bugfix-9106'].session).toBeUndefined();
  });

  it('the owner notice and afx status word a no-profile hold from the same words', () => {
    const base2189 = { workspacePath: '/ws/quillon', toAgent: 'bugfix-9108', ageMs: 20 * MINUTE, heldCount: 2, streak: 4 };
    expect(noProfileHold('builder')).toBe(
      'Tower has no screen profile for the app in that terminal, so its screen is never read and the held messages ' +
      'will never deliver on their own: either it is started through a wrapper script, and naming the harness it ' +
      'starts in shell.builderHarness (.codev/config.json) delivers the held messages on the next pass with no ' +
      'restart, or it runs a harness Tower has no screen profile for (only claude, codex and agy), which no setting changes',
    );
    const body = formatOwnerNoticeBody({ ...base2189, reason: 'no-profile', detail: null });
    expect(body.endsWith(` ${noProfileHold('builder')}. 'afx inbox' inspects the queue.`)).toBe(true);
    expect(noProfileHold(null)).toBe(
      'Tower has no screen profile for the app in that terminal, so its screen is never read and the held messages will never deliver on their own',
    );
  });
});
