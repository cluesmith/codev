/**
 * Spec 2125 sections 4 and 5: the coordinator question, unit by unit.
 *
 * Section 5's table is `decideAtConnect`, a pure function: each row is one test here, in the
 * table's order. Around it: the yes/no reading, the sentence of what the role may do (all eight
 * combinations), the listing as connect reads it, the poll for the running Tower to take up the
 * registration just written, and `coordinatorAtConnect` end to end against fakes, with the
 * question answered through a real stream.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import type { PeerCoordinatorAnswerResponse, PeerCoordinatorRequest, PeerCoordinatorResponse, PeerListing } from '@cluesmith/codev-types';
import {
  DENY_CONFIRMATION,
  QUESTION_PROMPT,
  REMOTE_OFF_NOTE,
  TAKE_UP_POLL_MS,
  TAKE_UP_TIMEOUT_MS,
  askLine,
  coordinatorAtConnect,
  decideAtConnect,
  isYes,
  listingAtConnectOf,
  readListingAtConnect,
  mayNowLine,
  questionLines,
  sameRegistration,
  towerAtConnect,
  type ConsentClient,
  type ConsentIO,
  type ListingAtConnect,
  type TowerAtConnect,
} from '../commands/coordinator-consent.js';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { namedCoordinator } from '../peer/consent.js';
import { COORDINATOR_MAY_NOTHING, STILL_REFUSED_LINE, maySentence } from '../peer/coordinator-words.js';
import { readListing, writeListing } from '../peer/store.js';
import { StandInRelay, type StandInAccount, type StandInTower } from './helpers/stand-in-relay.js';

const REGISTRATION = { serverUrl: 'https://cloud.example', towerId: 'T-SELF' };
const MBP = 'T-MBP';
const NAMED: ListingAtConnect = { kind: 'named', towerId: MBP, name: 'mbp' };

function state(over: Partial<PeerCoordinatorResponse> = {}): PeerCoordinatorResponse {
  return {
    coordinator: { state: 'named', towerId: MBP, name: 'mbp' },
    listedAt: 1,
    registration: REGISTRATION,
    towerName: 'ana-s-mbp',
    remoteMessaging: 'off',
    // Spec 2402: a choice made here that left the role nothing, so connect still has a question.
    access: { why: 'this-machine', since: 1 },
    may: COORDINATOR_MAY_NOTHING,
    maySentence: maySentence(COORDINATOR_MAY_NOTHING),
    sentence: null,
    ...over,
  };
}

const ready = (over: Partial<PeerCoordinatorResponse> = {}): TowerAtConnect => ({ kind: 'ready', state: state(over) });
const READ_ONLY = { message: null, read: true, readDecisions: false };
const WHOLE = { message: 'every architect here', read: true, readDecisions: true };

describe("section 5's table, row by row (decideAtConnect)", () => {
  it('no coordinator, a cloud without roles, or no relay: ask nothing, grant nothing; a note only with --allow-coordinator', () => {
    for (const listing of [{ kind: 'none' }, { kind: 'not-said' }, { kind: 'no-relay' }] as ListingAtConnect[]) {
      expect(decideAtConnect(listing, null, {}, true), listing.kind).toEqual({ kind: 'nothing', note: null });
      expect(decideAtConnect(listing, null, { allowCoordinator: true }, false), listing.kind).toEqual({
        kind: 'nothing',
        note: 'Your account has no coordinator; nothing was granted.',
      });
      // The Tower is never asked about: nothing would be stored.
      expect(decideAtConnect(listing, null, { denyCoordinator: true }, false).kind).toBe('nothing');
    }
  });

  it('this Tower is the coordinator: says so, asks nothing', () => {
    expect(decideAtConnect({ kind: 'self' }, null, { allowCoordinator: true }, true)).toEqual({ kind: 'self' });
  });

  it('a listing that could not be read: a warning naming why, never a question', () => {
    expect(decideAtConnect({ kind: 'unreadable', why: 'Codev Cloud is unreachable' }, null, {}, true)).toEqual({
      kind: 'unreadable',
      why: 'Codev Cloud is unreachable',
    });
  });

  it('a coordinator named: the running Tower is checked before anything is asked', () => {
    expect(decideAtConnect(NAMED, null, {}, true)).toEqual({ kind: 'check-tower' });
  });

  it('Tower not running, older, or not holding the registration: not asked; exit 1 only when an option was given', () => {
    for (const tower of [{ kind: 'not-running' }, { kind: 'older' }, { kind: 'not-taken-up', why: 'x' }] as TowerAtConnect[]) {
      expect(decideAtConnect(NAMED, tower, {}, true)).toEqual({ kind: 'tower-unavailable', tower, exitCode: 0 });
      expect(decideAtConnect(NAMED, tower, { allowCoordinator: true }, false)).toEqual({ kind: 'tower-unavailable', tower, exitCode: 1 });
      expect(decideAtConnect(NAMED, tower, { denyCoordinator: true }, false)).toEqual({ kind: 'tower-unavailable', tower, exitCode: 1 });
    }
  });

  it('--deny-coordinator is carried out, even over the whole bundle', () => {
    expect(decideAtConnect(NAMED, ready(), { denyCoordinator: true }, true)).toEqual({ kind: 'deny' });
    expect(decideAtConnect(NAMED, ready({ may: WHOLE }), { denyCoordinator: true }, false)).toEqual({ kind: 'deny' });
  });

  it('the whole bundle already here, stored or by connecting: says what it may do, asks nothing, whatever the options', () => {
    for (const access of [{ why: 'this-machine', since: 1 }, { why: 'connecting', since: null }] as const) {
      const whole = ready({ access, may: WHOLE, maySentence: maySentence(WHOLE), remoteMessaging: 'off' });
      for (const [options, interactive] of [[{}, true], [{}, false], [{ allowCoordinator: true }, false]] as const) {
        expect(decideAtConnect(NAMED, whole, options, interactive), access.why).toEqual({
          kind: 'whole',
          name: 'mbp',
          maySentence: 'may message every architect here and read this Tower',
          remoteMessaging: 'off',
        });
      }
    }
  });

  it("a person's no under this registration is not asked again, unless an option is given", () => {
    const denied = ready({ access: { why: 'denied', since: 42 } });
    expect(decideAtConnect(NAMED, denied, {}, true)).toEqual({ kind: 'denied-before', name: 'mbp', answeredAt: 42 });
    expect(decideAtConnect(NAMED, denied, {}, false)).toEqual({ kind: 'denied-before', name: 'mbp', answeredAt: 42 });
    expect(decideAtConnect(NAMED, denied, { allowCoordinator: true }, false)).toEqual({ kind: 'allow', name: 'mbp', partial: null });
    // A yes recorded earlier is no reason to skip the question: the bundle is not whole now.
    expect(decideAtConnect(NAMED, ready({ access: { why: 'this-machine', since: 42 } }), {}, true)).toEqual({ kind: 'ask', name: 'mbp', partial: null });
  });

  it('--allow-coordinator: allowed, naming what part of the bundle was already here', () => {
    expect(decideAtConnect(NAMED, ready(), { allowCoordinator: true }, false)).toEqual({ kind: 'allow', name: 'mbp', partial: null });
    const partial = ready({ may: READ_ONLY, maySentence: maySentence(READ_ONLY) });
    expect(decideAtConnect(NAMED, partial, { allowCoordinator: true }, true)).toEqual({
      kind: 'allow',
      name: 'mbp',
      partial: 'may read this Tower; may not message it or read decisions',
    });
  });

  it('at a terminal with no option: asked', () => {
    expect(decideAtConnect(NAMED, ready(), {}, true)).toEqual({ kind: 'ask', name: 'mbp', partial: null });
  });

  it('off a terminal with no option: refused, nothing assumed', () => {
    expect(decideAtConnect(NAMED, ready(), {}, false)).toEqual({ kind: 'refuse', name: 'mbp', partial: null });
  });
});

describe('the words', () => {
  it('isYes: only y or yes, in any case and with spaces around; Enter, anything else and end of input are a no', () => {
    for (const yes of ['y', 'Y', 'yes', 'YES', 'Yes', ' y ']) expect(isYes(yes), yes).toBe(true);
    for (const no of ['', 'n', 'no', 'maybe', 'yep', 'yes please', 'ye', null]) expect(isYes(no), String(no)).toBe(false);
  });

  it('maySentence: all eight combinations, from the grants that exist', () => {
    const every = 'every architect here';
    const cases: Array<[string | null, boolean, boolean, string]> = [
      [null, false, false, 'may not message or read this Tower'],
      [null, false, true, 'may read the decisions here; may not message it or read its status'],
      [null, true, false, 'may read this Tower; may not message it or read decisions'],
      [null, true, true, 'may read this Tower; may not message it'],
      [every, false, false, 'may message every architect here; may not read it'],
      [every, false, true, 'may message every architect here and read the decisions here; may not read its status'],
      [every, true, false, 'may message every architect here and read this Tower; may not read decisions'],
      [every, true, true, 'may message every architect here and read this Tower'],
    ];
    for (const [message, read, readDecisions, sentence] of cases) {
      expect(maySentence({ message, read, readDecisions }), sentence).toBe(sentence);
    }
  });

  it("the line after a yes, in the spec's words", () => {
    expect(mayNowLine('mbp', maySentence(WHOLE))).toBe("The account's coordinator (now mbp) may message every architect here and read this Tower.");
    expect(mayNowLine(null, maySentence(COORDINATOR_MAY_NOTHING))).toBe("The account's coordinator may not message or read this Tower.");
  });

  it('the question names the coordinator, what it may do, and that the permission follows the role', () => {
    const text = questionLines('mbp').join('\n');
    expect(text).toContain("Your Codev Cloud account has a coordinator: the Tower 'mbp'.");
    expect(text).toContain('Builders, shells and the Machine Manager cannot be messaged.');
    // Spec 2402: a yes no longer turns remote messaging on.
    expect(text).not.toContain('remote messaging on');
    expect(text).toContain('whichever Tower your account names as its coordinator, now or later.');
    expect(QUESTION_PROMPT).toBe('Allow? [y/N] ');
  });
});

describe('the listing as connect reads it (listingAtConnectOf)', () => {
  const limits = { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 };
  const listing = (over: Partial<PeerListing> & { selfRoles?: string[]; mbpRoles?: string[] } = {}): PeerListing => {
    const { selfRoles, mbpRoles, ...rest } = over;
    return {
      v: 1,
      relay: { protocols: [1] },
      self: { towerId: 'T-SELF', slug: 'ana-s-mbp', ...(selfRoles === undefined ? {} : { roles: selfRoles }) },
      limits,
      towers: [{ towerId: MBP, slug: 'mbp', online: true, protocols: [1], remoteMessaging: 'on', ...(mbpRoles === undefined ? {} : { roles: mbpRoles }) }],
      ...rest,
    };
  };

  it('names the coordinator, this Tower, none, or nothing said of roles', () => {
    expect(listingAtConnectOf(listing({ selfRoles: [], mbpRoles: ['coordinator'] }), 'T-SELF')).toEqual(NAMED);
    expect(listingAtConnectOf(listing({ selfRoles: ['coordinator'], mbpRoles: [] }), 'T-SELF')).toEqual({ kind: 'self' });
    expect(listingAtConnectOf(listing({ selfRoles: [], mbpRoles: [] }), 'T-SELF')).toEqual({ kind: 'none' });
    expect(listingAtConnectOf(listing({}), 'T-SELF')).toEqual({ kind: 'not-said' });
    // A role name this Tower does not know is no coordinator.
    expect(listingAtConnectOf(listing({ selfRoles: [], mbpRoles: ['auditor'] }), 'T-SELF')).toEqual({ kind: 'none' });
  });

  it('a listing just read and its cached copy say the same of the coordinator, for every way of stating roles', () => {
    // The three readers (connect, the cached view, the sighting on a refresh) share speaksOfRoles;
    // this proves connect and the cached view agree, including where the cache drops a Tower's [].
    const forms: Array<string[] | undefined> = [undefined, [], ['coordinator'], ['auditor']];
    const db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    try {
      for (const selfRoles of forms) {
        for (const mbpRoles of forms) {
          if (selfRoles?.[0] === 'coordinator' && mbpRoles?.[0] === 'coordinator') continue; // does not fit (C-5)
          const read = listing({ selfRoles, mbpRoles });
          writeListing(db, { relay: read.relay, limits: read.limits, towers: read.towers, ...(selfRoles === undefined ? {} : { selfRoles }), fetchedFor: 'https://cloud.example T-SELF' }, 1);
          const cached = namedCoordinator(readListing(db));
          const kind = cached.state === 'named' ? 'named' : cached.state;
          expect(kind, JSON.stringify({ selfRoles, mbpRoles })).toBe(listingAtConnectOf(read, 'T-SELF').kind);
        }
      }
    } finally {
      db.close();
    }
  });

  it('a cloud without a relay, and a listing of another Tower', () => {
    expect(listingAtConnectOf(listing({ relay: null, mbpRoles: ['coordinator'] }), 'T-SELF')).toEqual({ kind: 'no-relay' });
    expect(listingAtConnectOf(listing({ mbpRoles: ['coordinator'] }), 'T-OTHER')).toEqual({
      kind: 'unreadable',
      why: 'Codev Cloud answered with the peer list of another Tower',
    });
  });
});

describe("the listing connect reads with the new key, against the stand-in (readListingAtConnect)", () => {
  let relay: StandInRelay;
  let owner: StandInAccount;
  let self: StandInTower;
  let mbp: StandInTower;
  const read = (fetchImpl?: typeof fetch) =>
    readListingAtConnect({ serverUrl: relay.url, towerId: self.towerId, apiKey: self.apiKey }, fetchImpl);

  beforeEach(async () => {
    relay = new StandInRelay({ designation: true });
    await relay.start();
    owner = relay.addAccount({ ownerId: 'usr_consent', ownerEmail: 'owner@example.com' });
    self = relay.addTower({ account: owner, slug: 'ana-s-mbp' });
    mbp = relay.addTower({ account: owner, slug: 'mbp' });
  });
  afterEach(async () => {
    await relay.stop();
  });

  it('names the coordinator, this Tower, or none, by one listing call', async () => {
    expect(await read()).toEqual({ kind: 'none' });
    relay.setCoordinator(owner, mbp.towerId);
    expect(await read()).toEqual({ kind: 'named', towerId: mbp.towerId, name: 'mbp' });
    relay.setCoordinator(owner, self.towerId);
    expect(await read()).toEqual({ kind: 'self' });
    expect(relay.calls.filter((c) => c.route === 'listing')).toHaveLength(3);
  });

  it('an older cloud: no roles said, no relay, or no peer routes at all', async () => {
    relay.setCoordinator(owner, mbp.towerId);
    relay.setDesignation(false);
    expect(await read()).toEqual({ kind: 'not-said' });
    relay.setDesignation(true);
    relay.setMode('null');
    expect(await read()).toEqual({ kind: 'no-relay' });
    relay.setMode('absent');
    expect(await read()).toEqual({ kind: 'no-relay' });
  });

  it('unreadable: a bodyless 502, a refused key, two coordinators in one listing, the cloud down', async () => {
    relay.setCoordinator(owner, mbp.towerId);
    relay.injectFault({ kind: 'bodyless', status: 502, route: 'listing' }, 1);
    expect(await read()).toEqual({ kind: 'unreadable', why: 'Codev Cloud is unreachable' });

    // A listing naming a second coordinator is not in the expected form.
    const twoCoordinators: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      const listing = (await answer.json()) as { self: { roles?: string[] } };
      listing.self.roles = ['coordinator'];
      return new Response(JSON.stringify(listing), { status: answer.status, headers: answer.headers });
    };
    const two = await read(twoCoordinators);
    expect(two.kind).toBe('unreadable');
    expect((two as { why: string }).why).toContain('names a second coordinator');

    // A key the cloud no longer holds (the record carries the new one after the rotation).
    const oldKey = self.apiKey;
    relay.rotateKey(self.towerId);
    expect(await readListingAtConnect({ serverUrl: relay.url, towerId: self.towerId, apiKey: oldKey })).toEqual({
      kind: 'unreadable',
      why: "Codev Cloud refused this Tower's new key",
    });

    const url = relay.url;
    await relay.stop();
    expect(await readListingAtConnect({ serverUrl: url, towerId: self.towerId, apiKey: self.apiKey })).toEqual({
      kind: 'unreadable',
      why: 'Codev Cloud is unreachable',
    });
    await relay.start();
  });

  it('no call at all to a plain-http cloud that is not this machine', async () => {
    let called = false;
    const spy: typeof fetch = async () => {
      called = true;
      throw new Error('no call was to be made');
    };
    expect(await readListingAtConnect({ serverUrl: 'http://cloud.example', towerId: self.towerId, apiKey: self.apiKey }, spy)).toEqual({
      kind: 'no-relay',
    });
    expect(called).toBe(false);
  });
});

describe('the running Tower taking up the registration (towerAtConnect)', () => {
  /** A clock that moves only when slept on. */
  function fakeClock() {
    let now = 1_000_000;
    const sleeps: number[] = [];
    return { sleeps, clock: { now: () => now, sleep: async (ms: number) => void (sleeps.push(ms), (now += ms)) } };
  }
  const client = (answers: Array<Awaited<ReturnType<ConsentClient['getPeerCoordinator']>>>) => {
    let i = 0;
    return { calls: () => i, getPeerCoordinator: async () => answers[Math.min(i++, answers.length - 1)] };
  };

  it('ready once it names the registration just written, a trailing slash aside', async () => {
    const { clock, sleeps } = fakeClock();
    const older = state({ registration: { serverUrl: 'https://cloud.example', towerId: 'T-OLD' } });
    const none = state({ registration: null });
    const taken = state({ registration: { serverUrl: 'https://cloud.example/', towerId: 'T-SELF' } });
    const c = client([{ ok: true, result: none }, { ok: true, result: older }, { ok: true, result: taken }]);
    expect(await towerAtConnect(c, REGISTRATION, clock)).toEqual({ kind: 'ready', state: taken });
    expect(sleeps).toEqual([TAKE_UP_POLL_MS, TAKE_UP_POLL_MS]);
  });

  it('gives up after ten seconds, saying what it last saw', async () => {
    const { clock, sleeps } = fakeClock();
    const c = client([{ ok: true, result: state({ registration: { serverUrl: 'https://cloud.example', towerId: 'T-OLD' } }) }]);
    expect(await towerAtConnect(c, REGISTRATION, clock)).toEqual({ kind: 'not-taken-up', why: 'it still holds another registration' });
    expect(sleeps.length).toBe(TAKE_UP_TIMEOUT_MS / TAKE_UP_POLL_MS);
    expect(c.calls()).toBe(TAKE_UP_TIMEOUT_MS / TAKE_UP_POLL_MS + 1);
  });

  it('not running (nothing listening) and older (no such route) are known at once', async () => {
    const { clock, sleeps } = fakeClock();
    expect(await towerAtConnect(client([{ ok: false, status: 0, error: 'refused', notRunning: true }]), REGISTRATION, clock)).toEqual({ kind: 'not-running' });
    expect(await towerAtConnect(client([{ ok: false, status: 404, error: 'Not found', unknownRoute: true }]), REGISTRATION, clock)).toEqual({ kind: 'older' });
    expect(sleeps).toEqual([]);
  });

  it('sameRegistration compares server and Tower, never across Towers', () => {
    expect(sameRegistration(null, REGISTRATION)).toBe(false);
    expect(sameRegistration({ serverUrl: 'https://cloud.example//', towerId: 'T-SELF' }, REGISTRATION)).toBe(true);
    expect(sameRegistration({ serverUrl: 'https://other.example', towerId: 'T-SELF' }, REGISTRATION)).toBe(false);
  });
});

describe('asking at a terminal (askLine)', () => {
  function io(): ConsentIO & { input: PassThrough; written: () => string } {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk) => (written += String(chunk)));
    return { input, output, isInteractive: () => true, written: () => written };
  }

  it('reads one line: yes, Enter, and no', async () => {
    for (const [typed, yes] of [['y\n', true], ['\n', false], ['no\n', false], ['YES\n', true]] as const) {
      const terminal = io();
      const answer = askLine(terminal, DENY_CONFIRMATION);
      terminal.input.write(typed);
      expect(isYes(await answer), JSON.stringify(typed)).toBe(yes);
      expect(terminal.written()).toContain(DENY_CONFIRMATION);
    }
  });

  it('end of input is no answer, read as a no', async () => {
    const terminal = io();
    const answer = askLine(terminal, QUESTION_PROMPT);
    terminal.input.end();
    expect(await answer).toBeNull();
  });
});

describe('afx tower connect, the coordinator part (coordinatorAtConnect)', () => {
  type Said = Array<[string, string]>;
  function harness(opts: {
    listing: ListingAtConnect;
    tower?: PeerCoordinatorResponse | 'not-running';
    interactive?: boolean;
    answer?: 'fail';
    switchAfter?: 'on' | 'off';
  }) {
    const said: Said = [];
    const out = {
      success: (m: string) => void said.push(['success', m]),
      info: (m: string) => void said.push(['info', m]),
      warn: (m: string) => void said.push(['warn', m]),
      error: (m: string) => void said.push(['error', m]),
      line: (m: string) => void said.push(['line', m]),
    };
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const requests: PeerCoordinatorRequest[] = [];
    let towerCalls = 0;
    const client: ConsentClient = {
      getPeerCoordinator: async () => {
        towerCalls++;
        if (opts.tower === undefined) throw new Error('the Tower was asked, and should not have been');
        if (opts.tower === 'not-running') return { ok: false, status: 0, error: 'refused', notRunning: true };
        return { ok: true, result: opts.tower };
      },
      answerPeerCoordinator: async (request) => {
        requests.push(request);
        if (opts.answer === 'fail') return { ok: false, status: 409, error: "This Tower's Codev Cloud registration changed" };
        const after =
          request.answer === 'allow'
            ? state({ may: WHOLE, maySentence: maySentence(WHOLE), remoteMessaging: opts.switchAfter ?? 'on' })
            : state({ access: { why: 'denied', since: 1 } });
        const result: PeerCoordinatorAnswerResponse = {
          answer: request.answer,
          changes: [],
          removed: [],
          releasedWaiting: 0,
          coordinator: after,
        };
        return { ok: true, status: 200, result };
      },
    };
    const run = (options: { allowCoordinator?: boolean; denyCoordinator?: boolean } = {}) =>
      coordinatorAtConnect(
        { registration: REGISTRATION, towerName: 'ana-s-mbp', ...options },
        {
          io: { input, output, isInteractive: () => opts.interactive ?? true },
          out,
          client,
          readListing: async () => opts.listing,
          clock: { now: () => 0, sleep: async () => {} },
        },
      );
    return { said, requests, input, run, towerCalls: () => towerCalls };
  }

  it('a yes at the terminal: the question, then one allow call naming the registration', async () => {
    const h = harness({ listing: NAMED, tower: state() });
    const exit = h.run();
    setImmediate(() => h.input.write('y\n'));
    expect(await exit).toBe(0);
    expect(h.said.filter(([k]) => k === 'line').map(([, m]) => m)).toEqual(questionLines('mbp'));
    expect(h.requests).toEqual([{ answer: 'allow', registration: REGISTRATION, humanApproved: true }]);
    expect(h.said).toContainEqual(['success', "The account's coordinator (now mbp) may message every architect here and read this Tower."]);
    expect(h.said.map(([, m]) => m)).not.toContain(STILL_REFUSED_LINE);
  });

  it('a yes leaves the switch alone: with it off, the access is said to be still refused', async () => {
    const h = harness({ listing: NAMED, tower: state(), interactive: false, switchAfter: 'off' });
    expect(await h.run({ allowCoordinator: true })).toBe(0);
    expect(h.said.slice(-2)).toEqual([
      ['success', "The account's coordinator (now mbp) may message every architect here and read this Tower."],
      ['info', STILL_REFUSED_LINE],
    ]);
  });

  it('Enter at the terminal is a no, recorded; the connection stands', async () => {
    const h = harness({ listing: NAMED, tower: state() });
    const exit = h.run();
    setImmediate(() => h.input.write('\n'));
    expect(await exit).toBe(0);
    expect(h.requests).toEqual([{ answer: 'deny', registration: REGISTRATION, humanApproved: true }]);
    expect(h.said).toContainEqual(['success', "Nothing is granted to the account's coordinator, and your no is recorded."]);
  });

  it('off a terminal with no option: no call, exit 1, and the commands a person runs', async () => {
    const h = harness({ listing: NAMED, tower: state(), interactive: false });
    expect(await h.run()).toBe(1);
    expect(h.requests).toEqual([]);
    expect(h.said).toContainEqual(['info', "Tower 'ana-s-mbp' is connected."]);
    const error = h.said.find(([k]) => k === 'error')![1];
    expect(error).toContain('--allow-coordinator --a-human-explicitly-approved-this or --deny-coordinator');
    expect(error).toContain('afx peer coordinator allow');
  });

  it('--allow-coordinator off a terminal: the question printed, not asked, and allowed', async () => {
    const h = harness({ listing: NAMED, tower: state(), interactive: false });
    expect(await h.run({ allowCoordinator: true })).toBe(0);
    expect(h.said.filter(([k]) => k === 'line').map(([, m]) => m)).toEqual(questionLines('mbp'));
    expect(h.requests.map((r) => r.answer)).toEqual(['allow']);
  });

  it('a failed answer call: exit 1, nothing granted, the command named', async () => {
    const h = harness({ listing: NAMED, tower: state(), interactive: false, answer: 'fail' });
    expect(await h.run({ allowCoordinator: true })).toBe(1);
    expect(h.said).toContainEqual([
      'error',
      "Nothing was granted to the account's coordinator: This Tower's Codev Cloud registration changed. A person allows it with: afx peer coordinator allow",
    ]);
  });

  it('Tower not running: a warning, exit 0; with an option, an error and exit 1', async () => {
    const quiet = harness({ listing: NAMED, tower: 'not-running' });
    expect(await quiet.run()).toBe(0);
    expect(quiet.said[0][0]).toBe('warn');
    expect(quiet.said[0][1]).toContain('Tower is not running here, so the coordinator question was not asked.');
    const loud = harness({ listing: NAMED, tower: 'not-running', interactive: false });
    expect(await loud.run({ allowCoordinator: true })).toBe(1);
    expect(loud.said[0]).toEqual(['error', expect.stringContaining('--allow-coordinator could not be carried out.')]);
    expect(loud.requests).toEqual([]);
  });

  it('no coordinator: the Tower is not asked at all', async () => {
    const h = harness({ listing: { kind: 'none' } });
    expect(await h.run({ allowCoordinator: true })).toBe(0);
    expect(h.towerCalls()).toBe(0);
    expect(h.said).toEqual([['info', 'Your account has no coordinator; nothing was granted.']]);
  });

  it('the whole bundle with the switch off: what it may do, and that nothing arrives until the switch is on', async () => {
    const h = harness({ listing: NAMED, tower: state({ may: WHOLE, maySentence: maySentence(WHOLE) }), interactive: false });
    expect(await h.run()).toBe(0);
    expect(h.said).toEqual([
      ['info', "The account's coordinator (now mbp) may message every architect here and read this Tower."],
      ['info', REMOTE_OFF_NOTE],
    ]);
    expect(h.requests).toEqual([]);
  });
});
