/**
 * The account's coordinator as a receiving Tower remembers it (Spec 2125 section 2, "A change of
 * holder is recorded"), on an in-memory global database:
 *
 * - the ordering rule: statements timed by `issuedAt`, listings by arrival, an older observation
 *   ignored, so a delayed statement from the former holder records no change back;
 * - a change is a line of the record, written with the memory in one transaction; a listing
 *   naming none is recorded as "names no coordinator now"; a rename changes nothing;
 * - a new registration forgets the memory, as the cached listing is forgotten;
 * - authorization never reads it: the matcher does not import it, and the receiver and discovery
 *   import from it only the observation and a refusal's wording;
 * - the record: pruned with the rest, read in the log's window, interleaved by `afx peer log`.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { PeerCoordinatorAnswerLogView, PeerCoordinatorChangeView, PeerLogEntry } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { coordinatorNow, describeCoordinatorChange, observeCoordinator } from '../peer/coordinator.js';
import * as store from '../peer/store.js';
import { readLog } from '../peer/surfaces.js';
import { coordinatorAnswerLine, coordinatorChangeLine, interleavedLog, logLine } from '../commands/peer.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const T0 = Date.UTC(2026, 11, 8, 9, 0, 0, 0);
const DEVVM = '01JDEVVM0000000000000000AA';
const MBP = '01JMBP000000000000000000AA';
const STUDIO = '01JSTUDIO00000000000000AAA';
const REG = `https://cloud.example ${DEVVM}`;
const OTHER_REG = `https://cloud.example 01JDEVVMNEW000000000000AA`;
const mbp = { towerId: MBP, slug: 'mbp' };
const studio = { towerId: STUDIO, slug: 'studio' };

let db: Database.Database;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
});
afterEach(() => db.close());

const changes = () => store.listCoordinatorChanges(db, { limit: 100 }).map(({ from, to, source, at }) => ({ from, to, source, at }));

describe('observing the holder', () => {
  it('records the first holder seen, then only a change of holder by Tower id', () => {
    expect(observeCoordinator(db, { holder: mbp, at: T0, source: 'statement' }, REG)).toEqual({ kind: 'changed', from: null, to: mbp });
    expect(observeCoordinator(db, { holder: mbp, at: T0 + 1, source: 'listing' }, REG)).toEqual({ kind: 'same' });
    expect(observeCoordinator(db, { holder: studio, at: T0 + 2, source: 'listing' }, REG)).toEqual({ kind: 'changed', from: mbp, to: studio });
    expect(changes()).toEqual([
      { from: mbp, to: studio, source: 'listing', at: T0 + 2 },
      { from: null, to: mbp, source: 'statement', at: T0 },
    ]);
    expect(coordinatorNow(db, REG)).toEqual(studio);
  });

  it('a rename of the holder changes nothing in the record, and the new name is shown', () => {
    observeCoordinator(db, { holder: mbp, at: T0, source: 'listing' }, REG);
    expect(observeCoordinator(db, { holder: { towerId: MBP, slug: 'mbp-2026' }, at: T0 + 1, source: 'statement' }, REG)).toEqual({ kind: 'same' });
    expect(changes()).toHaveLength(1);
    expect(coordinatorNow(db, REG)).toEqual({ towerId: MBP, slug: 'mbp-2026' });
  });

  it('a listing naming none is recorded as "names no coordinator now"; none again is no change', () => {
    expect(observeCoordinator(db, { holder: null, at: T0, source: 'listing' }, REG)).toEqual({ kind: 'same' });
    observeCoordinator(db, { holder: mbp, at: T0 + 1, source: 'listing' }, REG);
    expect(observeCoordinator(db, { holder: null, at: T0 + 2, source: 'listing' }, REG)).toEqual({ kind: 'changed', from: mbp, to: null });
    expect(observeCoordinator(db, { holder: null, at: T0 + 3, source: 'listing' }, REG)).toEqual({ kind: 'same' });
    expect(changes()[0]).toEqual({ from: mbp, to: null, source: 'listing', at: T0 + 2 });
    expect(coordinatorNow(db, REG)).toBeNull();
    expect(describeCoordinatorChange({ from: mbp, to: null })).toBe('your account names no coordinator now, was mbp');
    expect(describeCoordinatorChange({ from: mbp, to: studio })).toBe("the account's coordinator is now studio, was mbp");
  });

  it('ignores an older observation: a delayed statement from the former holder records no change back', () => {
    // The listing that named studio arrived at T0 + 10; mbp's statement was issued before it.
    observeCoordinator(db, { holder: mbp, at: T0, source: 'statement' }, REG);
    observeCoordinator(db, { holder: studio, at: T0 + 10, source: 'listing' }, REG);
    expect(observeCoordinator(db, { holder: mbp, at: T0 + 9, source: 'statement' }, REG)).toEqual({ kind: 'older' });
    expect(coordinatorNow(db, REG)).toEqual(studio);
    expect(changes()).toHaveLength(2);
    // One issued after it is a change back.
    expect(observeCoordinator(db, { holder: mbp, at: T0 + 11, source: 'statement' }, REG)).toEqual({ kind: 'changed', from: studio, to: mbp });
  });

  it('a new registration forgets the memory, so its first holder is recorded from none', () => {
    observeCoordinator(db, { holder: mbp, at: T0, source: 'listing' }, REG);
    expect(coordinatorNow(db, OTHER_REG)).toBeNull();
    // An observation under the new registration is not ordered against the old one's.
    expect(observeCoordinator(db, { holder: studio, at: T0 - DAY, source: 'listing' }, OTHER_REG)).toEqual({ kind: 'changed', from: null, to: studio });
    expect(coordinatorNow(db, REG)).toBeNull();
    expect(coordinatorNow(db, null)).toBeNull();
  });

  it('is forgotten with the cached listing when the registration changes', () => {
    observeCoordinator(db, { holder: mbp, at: T0, source: 'listing' }, REG);
    expect(store.forgetListingUnlessFor(db, REG)).toEqual({ listing: false, coordinator: false });
    expect(store.readCoordinatorMemory(db)).not.toBeNull();
    // No listing was cached here: only the holder is dropped, and the answer says which.
    expect(store.forgetListingUnlessFor(db, OTHER_REG)).toEqual({ listing: false, coordinator: true });
    expect(store.readCoordinatorMemory(db)).toBeNull();
    // The record of changes is history, and stays.
    expect(changes()).toHaveLength(1);
  });

  it('writes the memory and the change in one transaction: a failed change leaves the memory as it was', () => {
    observeCoordinator(db, { holder: mbp, at: T0, source: 'listing' }, REG);
    db.exec(`CREATE TRIGGER refuse_change BEFORE INSERT ON peer_coordinator_changes BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    expect(() => observeCoordinator(db, { holder: studio, at: T0 + 1, source: 'listing' }, REG)).toThrow(/refused/);
    expect(coordinatorNow(db, REG)).toEqual(mbp);
  });
});

describe('authorization never reads the remembered holder', () => {
  const source = (file: string) => readFileSync(fileURLToPath(new URL(`../peer/${file}`, import.meta.url)), 'utf8');
  /** The names a file imports from `coordinator.js`. */
  const importedFromCoordinator = (file: string): string[] => {
    const found = [...source(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/coordinator\.js'/g)];
    return found.flatMap((m) => m[1].split(',').map((name) => name.trim()).filter(Boolean));
  };

  it('the matcher does not import it', () => {
    expect(source('grants.ts')).not.toMatch(/coordinator\.js/);
  });

  it('the receiver and discovery import only the observation and the wording of a refusal, never the holder', () => {
    for (const file of ['receiver.ts', 'discovery.ts']) {
      const names = importedFromCoordinator(file);
      expect(names.length, file).toBeGreaterThan(0);
      for (const name of names) expect(['observeCoordinator', 'notCoordinatorDetail', 'describeCoordinatorChange'], `${file}: ${name}`).toContain(name);
    }
  });
});

describe('the record of changes', () => {
  it('is pruned with the record', () => {
    observeCoordinator(db, { holder: mbp, at: T0, source: 'listing' }, REG);
    observeCoordinator(db, { holder: studio, at: T0 + 20 * DAY, source: 'listing' }, REG);
    expect(store.prunePeerStorage(db, 30, T0 + 31 * DAY)).toMatchObject({ coordinatorChanges: 1 });
    expect(changes().map((c) => c.to)).toEqual([studio]);
  });

  it('lists the changes since a time, and those a Tower was part of', () => {
    observeCoordinator(db, { holder: mbp, at: T0, source: 'listing' }, REG);
    observeCoordinator(db, { holder: studio, at: T0 + 5, source: 'listing' }, REG);
    observeCoordinator(db, { holder: null, at: T0 + 9, source: 'listing' }, REG);
    expect(store.listCoordinatorChanges(db, { since: T0 + 5, limit: 10 }).map((c) => c.at)).toEqual([T0 + 9, T0 + 5]);
    expect(store.listCoordinatorChanges(db, { towerId: MBP, limit: 10 }).map((c) => c.at)).toEqual([T0 + 5, T0]);
    expect(store.listCoordinatorChanges(db, { limit: 1 }).map((c) => c.at)).toEqual([T0 + 9]);
  });

  it("is read in the log's window: since the oldest entry shown when older ones exist, else all", () => {
    observeCoordinator(db, { holder: mbp, at: T0, source: 'listing' }, REG);
    for (const at of [T0 + 10, T0 + 20, T0 + 30]) {
      store.insertRecord(db, {
        direction: 'inbound',
        at,
        kind: 'message',
        peerTowerId: MBP,
        peerSlug: 'mbp',
        tunnelSession: null,
        messageId: null,
        fromAddress: null,
        toAddress: null,
        payloadSize: 10,
        outcome: 'delivered',
        reason: null,
      });
    }
    observeCoordinator(db, { holder: studio, at: T0 + 25, source: 'statement' }, REG);
    const all = readLog(db, { limit: 10 });
    expect(all.truncated).toBe(false);
    expect(all.coordinatorChanges.map((c) => [c.from, c.to, c.source])).toEqual([
      ['mbp', 'studio', 'statement'],
      [null, 'mbp', 'listing'],
    ]);
    const window = readLog(db, { limit: 2 });
    expect(window.truncated).toBe(true);
    expect(window.coordinatorChanges.map((c) => c.at)).toEqual([T0 + 25]);
    expect(window.entries.map((e) => e.admittedBy)).toEqual([null, null]);
  });

  it("carries the answers to the coordinator question in the same window, and none for one peer's log (Spec 2388)", () => {
    for (const at of [T0 + 10, T0 + 20, T0 + 30]) {
      store.insertRecord(db, {
        direction: 'inbound',
        at,
        kind: 'message',
        peerTowerId: MBP,
        peerSlug: 'mbp',
        tunnelSession: null,
        messageId: null,
        fromAddress: null,
        toAddress: null,
        payloadSize: 10,
        outcome: 'delivered',
        reason: null,
      });
    }
    store.writeCoordinatorAnswer(db, 'allow', REG, T0 + 5, 'command');
    store.writeCoordinatorAnswer(db, 'deny', REG, T0 + 25, 'cloud');
    expect(readLog(db, { limit: 10 }).coordinatorAnswers).toEqual([
      { at: T0 + 25, answer: 'deny', via: 'cloud' },
      { at: T0 + 5, answer: 'allow', via: 'command' },
    ]);
    expect(readLog(db, { limit: 2 }).coordinatorAnswers).toEqual([{ at: T0 + 25, answer: 'deny', via: 'cloud' }]);
    expect(readLog(db, { limit: 10, peerTowerId: MBP }).coordinatorAnswers).toEqual([]);
  });
});

describe("the coordinator answers' history (Spec 2388)", () => {
  const answers = () => store.listCoordinatorAnswers(db, { limit: 100 }).map(({ at, answer, via, registration }) => ({ at, answer, via, registration }));

  it('keeps each answer with its way, the newest standing; each way reads back', () => {
    store.writeCoordinatorAnswer(db, 'allow', REG, T0, 'command');
    store.writeCoordinatorAnswer(db, 'deny', REG, T0 + 1, 'page');
    store.writeCoordinatorAnswer(db, 'allow', OTHER_REG, T0 + 2, 'cloud');
    store.writeCoordinatorAnswer(db, 'grant', OTHER_REG, T0 + 3, 'command');
    expect(answers()).toEqual([
      { at: T0 + 3, answer: 'grant', via: 'command', registration: OTHER_REG },
      { at: T0 + 2, answer: 'allow', via: 'cloud', registration: OTHER_REG },
      { at: T0 + 1, answer: 'deny', via: 'page', registration: REG },
      { at: T0, answer: 'allow', via: 'command', registration: REG },
    ]);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'grant', answeredAt: T0 + 3, registration: OTHER_REG, via: 'command' });
  });

  it('refuses a way outside the three, writing neither the answer nor its line', () => {
    expect(() => store.writeCoordinatorAnswer(db, 'allow', REG, T0, 'agent' as store.CoordinatorAnswerRow['via'])).toThrow(/coordinator answer way/);
    expect(store.readCoordinatorAnswer(db)).toBeNull();
    expect(answers()).toEqual([]);
  });

  it('writes the answer and its line together: a failed line leaves the standing answer as it was', () => {
    store.writeCoordinatorAnswer(db, 'allow', REG, T0, 'command');
    db.exec(`CREATE TRIGGER refuse_line BEFORE INSERT ON peer_coordinator_answers BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    expect(() => store.writeCoordinatorAnswer(db, 'deny', REG, T0 + 1, 'cloud')).toThrow(/refused/);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'allow', answeredAt: T0, registration: REG, via: 'command' });
  });

  it('reads an answer recorded before the way was kept as not known', () => {
    store.writeCoordinatorAnswer(db, 'allow', REG, T0, 'command');
    db.prepare('UPDATE peer_settings SET coordinator_answer_via = NULL').run();
    expect(store.readCoordinatorAnswer(db)).toMatchObject({ answer: 'allow', via: null });
    db.prepare("UPDATE peer_settings SET coordinator_answer_via = 'agent'").run();
    expect(() => store.readCoordinatorAnswer(db)).toThrow(/coordinator answer way/);
  });

  it('lists the answers since a time, at most a limit', () => {
    for (const at of [T0, T0 + 5, T0 + 9]) store.writeCoordinatorAnswer(db, 'allow', REG, at, 'page');
    expect(store.listCoordinatorAnswers(db, { since: T0 + 5, limit: 10 }).map((a) => a.at)).toEqual([T0 + 9, T0 + 5]);
    expect(store.listCoordinatorAnswers(db, { limit: 1 }).map((a) => a.at)).toEqual([T0 + 9]);
  });

  it('is pruned with the record, and the answer that stands is kept', () => {
    store.writeCoordinatorAnswer(db, 'allow', REG, T0, 'cloud');
    expect(store.prunePeerStorage(db, 30, T0 + 31 * DAY)).toMatchObject({ coordinatorAnswers: 1 });
    expect(answers()).toEqual([]);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'allow', answeredAt: T0, registration: REG, via: 'cloud' });
  });
});

describe('afx peer log', () => {
  const entry = (at: number, admittedBy: PeerLogEntry['admittedBy']): PeerLogEntry => ({
    direction: 'inbound',
    at,
    lastAt: at,
    count: 1,
    aggregate: false,
    kind: 'message',
    peer: 'mbp',
    peerTowerId: MBP,
    tunnelSession: null,
    messageId: null,
    from: null,
    to: 'codev:architect',
    payloadSize: 12,
    outcome: 'delivered',
    reason: null,
    admittedBy,
    message: null,
  });
  const change = (at: number, from: string | null, to: string | null): PeerCoordinatorChangeView => ({
    at,
    from,
    fromTowerId: from === null ? null : `id-${from}`,
    to,
    toTowerId: to === null ? null : `id-${to}`,
    source: 'listing',
  });

  it('says when only the role admitted a request', () => {
    expect(logLine(entry(T0, 'coordinator'))).toContain("delivered, as the account's coordinator");
    expect(logLine(entry(T0, 'tower'))).not.toContain('coordinator');
  });

  it('writes a change of coordinator as its own line', () => {
    expect(coordinatorChangeLine(change(T0, 'mbp', 'devvm'))).toMatch(/  \*    the account's coordinator is now devvm, was mbp$/);
    expect(coordinatorChangeLine(change(T0, null, 'devvm'))).toMatch(/the account's coordinator is now devvm$/);
    expect(coordinatorChangeLine(change(T0, 'devvm', null))).toMatch(/your account names no coordinator now, was devvm$/);
  });

  it('interleaves the changes with the entries by time, newest first, an entry above a change at the same moment', () => {
    const lines = interleavedLog(
      [entry(T0 + 30, null), entry(T0 + 10, null)],
      [change(T0 + 40, 'mbp', 'devvm'), change(T0 + 30, 'studio', 'mbp'), change(T0 + 5, null, 'studio')],
      [],
    );
    // mbp's statement at T0 + 30 came with the request recorded at T0 + 30: the change is below it.
    expect(lines.map((l) => (l.includes('is now') ? l.slice(l.indexOf('is now')) : 'entry'))).toEqual([
      'is now devvm, was mbp',
      'entry',
      'is now mbp, was studio',
      'entry',
      'is now studio',
    ]);
  });

  // Spec 2388: each answer to the coordinator question is a starred line of its own, with its way.
  const answer = (at: number, a: PeerCoordinatorAnswerLogView['answer'], via: PeerCoordinatorAnswerLogView['via']): PeerCoordinatorAnswerLogView => ({
    at,
    answer: a,
    via,
  });

  it("writes an answer as its own starred line, with which way it came", () => {
    expect(coordinatorAnswerLine(answer(T0, 'allow', 'cloud'))).toBe(
      `${new Date(T0).toISOString()}  *    a person allowed the account's coordinator, through Codev Cloud's address`,
    );
    expect(coordinatorAnswerLine(answer(T0, 'allow', 'page'))).toMatch(/a person allowed the account's coordinator, on this Tower's page at its own address$/);
    expect(coordinatorAnswerLine(answer(T0, 'deny', 'command'))).toMatch(/  \*    a person said no to the account's coordinator, at this machine, with the command$/);
    expect(coordinatorAnswerLine(answer(T0, 'deny', 'cloud'))).toMatch(/a person said no to the account's coordinator, through Codev Cloud's address$/);
    expect(coordinatorAnswerLine(answer(T0, 'grant', 'command'))).toMatch(
      /a person chose what the account's coordinator may do \(afx peer grant --coordinator\), at this machine$/,
    );
  });

  it('interleaves the answers with the changes and the entries: an entry above a starred line at the same moment, an answer above a change', () => {
    const lines = interleavedLog(
      [entry(T0 + 30, null), entry(T0 + 10, null)],
      [change(T0 + 30, 'studio', 'mbp'), change(T0 + 20, null, 'studio')],
      [answer(T0 + 40, 'deny', 'page'), answer(T0 + 30, 'allow', 'cloud'), answer(T0 + 20, 'grant', 'command'), answer(T0 + 5, 'allow', 'command')],
    );
    const kind = (l: string) => (l.includes('is now') ? `change ${l.slice(l.indexOf('is now'))}` : l.includes('a person') ? `answer ${l.slice(l.indexOf('a person'))}` : 'entry');
    expect(lines.map(kind)).toEqual([
      'answer a person said no to the account\'s coordinator, on this Tower\'s page at its own address',
      'entry',
      'answer a person allowed the account\'s coordinator, through Codev Cloud\'s address',
      'change is now mbp, was studio',
      'answer a person chose what the account\'s coordinator may do (afx peer grant --coordinator), at this machine',
      'change is now studio',
      'entry',
      'answer a person allowed the account\'s coordinator, at this machine, with the command',
    ]);
    // No answers: the lines are the entries and the changes alone, as before.
    expect(interleavedLog([entry(T0, null)], [change(T0 - 1, null, 'mbp')], [])).toHaveLength(2);
  });
});
