/**
 * Spec 2402 "Connecting": the coordinator part of `afx tower connect`, unit by unit.
 *
 * Nothing asks. Connect prints one line, in the spec's order (this Tower is the coordinator; the
 * running Tower cannot say; the sentence, its subject from the listing just read), and exits 0.
 * `--deny-coordinator` records a no under the registration just written, and exits 1 only when it
 * could not. Around it: the yes reading `afx peer coordinator allow`'s confirmation uses, the may
 * sentence, the listing as connect reads it, and the poll for the running Tower to take up the
 * registration just written.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import type { PeerCoordinatorAnswerResponse, PeerCoordinatorRequest, PeerCoordinatorResponse, PeerListing } from '@cluesmith/codev-types';
import {
  TAKE_UP_POLL_MS,
  TAKE_UP_TIMEOUT_MS,
  askLine,
  connectLine,
  connectSubject,
  coordinatorAtConnect,
  isYes,
  listingAtConnectOf,
  readListingAtConnect,
  sameRegistration,
  towerAtConnect,
  towerIsRunning,
  type ConsentClient,
  type ConsentIO,
  type ListingAtConnect,
} from '../commands/coordinator-consent.js';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { namedCoordinator } from '../peer/consent.js';
import {
  ALLOW_CONFIRMATION,
  COORDINATOR_MAY_NOTHING,
  NO_COORDINATOR_YET_SUBJECT,
  SELF_SENTENCE,
  maySentence,
  towerCannotSayLine,
} from '../peer/coordinator-words.js';
import { readListing, writeListing } from '../peer/store.js';
import { olderTowerError } from '../utils/older-tower.js';
import { StandInRelay, type StandInAccount, type StandInTower } from './helpers/stand-in-relay.js';

const REGISTRATION = { serverUrl: 'https://cloud.example', towerId: 'T-SELF' };
const MBP = 'T-MBP';
const NAMED: ListingAtConnect = { kind: 'named', towerId: MBP, name: 'mbp' };
const WHOLE = { message: 'every architect and the Machine Manager here', read: true, readDecisions: true };
const AT = '1970-01-01 00:00 UTC';

/** The running Tower's answer: by default, a fresh connect (the bundle by connecting, the switch untouched). */
function state(over: Partial<PeerCoordinatorResponse> = {}): PeerCoordinatorResponse {
  return {
    coordinator: { state: 'named', towerId: MBP, name: 'mbp' },
    listedAt: 1,
    registration: REGISTRATION,
    towerName: 'ana-s-mbp',
    remoteMessaging: 'on',
    access: { why: 'connecting', since: null },
    may: WHOLE,
    maySentence: maySentence(WHOLE),
    sentence: null,
    ...over,
  };
}

const DENIED = { access: { why: 'denied', since: 42 }, may: COORDINATOR_MAY_NOTHING, maySentence: maySentence(COORDINATOR_MAY_NOTHING) } as const;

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
});

describe("connect's line (connectSubject, connectLine)", () => {
  it('the subject, from the listing just read', () => {
    expect(connectSubject(NAMED)).toBe("The account's coordinator (mbp)");
    for (const kind of ['none', 'not-said', 'no-relay'] as const) expect(connectSubject({ kind }), kind).toBe(NO_COORDINATOR_YET_SUBJECT);
    expect(connectSubject({ kind: 'unreadable', why: 'Codev Cloud is unreachable' })).toBe(
      'Could not learn whether your account has a coordinator (Codev Cloud is unreachable). Whichever Tower it names',
    );
    expect(connectSubject({ kind: 'self' })).toBeNull();
  });

  it("the spec's three examples, word for word", () => {
    expect(connectLine(NAMED, state())).toBe(
      "The account's coordinator (mbp) may message every architect and the Machine Manager here and read this Tower. To turn it off for this machine: afx peer coordinator deny",
    );
    expect(connectLine({ kind: 'none' }, state({ coordinator: { state: 'none' } }))).toBe(
      'Your account has no coordinator yet. One named later may message every architect and the Machine Manager here and read this Tower. To turn it off for this machine: afx peer coordinator deny',
    );
    expect(connectLine(NAMED, state({ ...DENIED, remoteMessaging: 'off' }))).toBe(
      `The account's coordinator (mbp) may not message or read this Tower: turned off at this machine on ${AT}. ` +
        'A person at this machine turns it back on with: afx peer coordinator allow. ' +
        'Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this',
    );
  });

  it('the why left out is only by connecting: a choice made here is said', () => {
    const read = { message: null, read: true, readDecisions: false };
    expect(connectLine(NAMED, state({ access: { why: 'this-machine', since: 42 }, may: read, maySentence: maySentence(read) }))).toBe(
      `The account's coordinator (mbp) may read this Tower; may not message it or read decisions: as set at this machine on ${AT}. ` +
        'To turn it off for this machine: afx peer coordinator deny',
    );
  });

  it('the listing naming this Tower is the self sentence; a no on it is said under the role', () => {
    expect(connectLine({ kind: 'self' }, state())).toBe(SELF_SENTENCE);
    expect(connectLine({ kind: 'self' }, state(DENIED), "The account's coordinator")).toBe(
      `The account's coordinator may not message or read this Tower: turned off at this machine on ${AT}. A person at this machine turns it back on with: afx peer coordinator allow`,
    );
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


describe('asking at a terminal (askLine), as afx peer coordinator allow confirms', () => {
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
      const answer = askLine(terminal, `${ALLOW_CONFIRMATION} `);
      terminal.input.write(typed);
      expect(isYes(await answer), JSON.stringify(typed)).toBe(yes);
      expect(terminal.written()).toContain(ALLOW_CONFIRMATION);
    }
  });

  it('end of input is no answer, read as a no', async () => {
    const terminal = io();
    const answer = askLine(terminal, `${ALLOW_CONFIRMATION} `);
    terminal.input.end();
    expect(await answer).toBeNull();
  });
});

describe('is Tower running here (towerIsRunning), as --deny-coordinator asks before sign-in', () => {
  it('nothing listening is not running; any answer, an older Tower\'s 404 included, is running', async () => {
    const asked = (outcome: Awaited<ReturnType<ConsentClient['getPeerCoordinator']>>) => towerIsRunning({ getPeerCoordinator: async () => outcome });
    expect(await asked({ ok: false, status: 0, error: 'refused', notRunning: true })).toBe(false);
    expect(await asked({ ok: false, status: 0, error: 'timed out' })).toBe(false);
    expect(await asked({ ok: false, status: 404, error: 'Not found', unknownRoute: true })).toBe(true);
    expect(await asked({ ok: true, result: state() })).toBe(true);
  });
});

describe('afx tower connect, the coordinator part (coordinatorAtConnect)', () => {
  type Said = Array<[string, string]>;
  type TowerHere = PeerCoordinatorResponse | 'not-running' | 'older' | 'older-build' | 'other-registration';
  function harness(opts: { listing: ListingAtConnect; tower?: TowerHere; answer?: 'fail'; removed?: number }) {
    const said: Said = [];
    const out = {
      success: (m: string) => void said.push(['success', m]),
      info: (m: string) => void said.push(['info', m]),
      warn: (m: string) => void said.push(['warn', m]),
      error: (m: string) => void said.push(['error', m]),
      line: (m: string) => void said.push(['line', m]),
    };
    const requests: PeerCoordinatorRequest[] = [];
    let towerCalls = 0;
    let now = 0;
    const client: ConsentClient = {
      getPeerCoordinator: async () => {
        towerCalls++;
        const tower = opts.tower;
        if (tower === undefined) throw new Error('the Tower was asked, and should not have been');
        if (tower === 'not-running') return { ok: false, status: 0, error: 'refused', notRunning: true };
        if (tower === 'older') return { ok: false, status: 404, error: 'Not found', unknownRoute: true };
        if (tower === 'older-build') {
          // A Spec 2125 build: a coordinator route, and nothing of the rule.
          const { access: _a, sentence: _s, ...before } = state();
          return { ok: true, result: before as unknown as PeerCoordinatorResponse };
        }
        if (tower === 'other-registration') return { ok: true, result: state({ registration: { serverUrl: 'https://cloud.example', towerId: 'T-OLD' } }) };
        return { ok: true, result: tower };
      },
      answerPeerCoordinator: async (request) => {
        requests.push(request);
        if (opts.answer === 'fail') return { ok: false, status: 409, error: "This Tower's Codev Cloud registration changed" };
        const result: PeerCoordinatorAnswerResponse = {
          answer: request.answer,
          changes: [],
          removed: Array.from({ length: opts.removed ?? 0 }, () => ({}) as PeerCoordinatorAnswerResponse['removed'][number]),
          releasedWaiting: 0,
          coordinator: state(DENIED),
        };
        return { ok: true, status: 200, result };
      },
    };
    const run = (options: { denyCoordinator?: boolean } = {}) =>
      coordinatorAtConnect(
        { registration: REGISTRATION, towerName: 'ana-s-mbp', ...options },
        {
          out,
          client,
          readListing: async () => opts.listing,
          // A clock that moves only when slept on, so the take-up wait ends at once.
          clock: { now: () => now, sleep: async (ms) => void (now += ms) },
        },
      );
    return { said, requests, run, towerCalls: () => towerCalls };
  }

  const FRESH_NAMED =
    "The account's coordinator (mbp) may message every architect and the Machine Manager here and read this Tower. To turn it off for this machine: afx peer coordinator deny";
  const FRESH_NONE =
    'Your account has no coordinator yet. One named later may message every architect and the Machine Manager here and read this Tower. To turn it off for this machine: afx peer coordinator deny';

  it('each listing prints its one line and exits 0, asking nothing (connect has no terminal) and answering nothing', async () => {
    const rows: Array<[ListingAtConnect, PeerCoordinatorResponse | undefined, string]> = [
      [{ kind: 'self' }, undefined, SELF_SENTENCE],
      [NAMED, state(), FRESH_NAMED],
      [{ kind: 'none' }, state({ coordinator: { state: 'none' } }), FRESH_NONE],
      [{ kind: 'not-said' }, state({ coordinator: { state: 'not-said' } }), FRESH_NONE],
      [{ kind: 'no-relay' }, state({ coordinator: { state: 'not-said' } }), FRESH_NONE],
      [
        { kind: 'unreadable', why: 'Codev Cloud is unreachable' },
        state({ coordinator: { state: 'not-said' } }),
        'Could not learn whether your account has a coordinator (Codev Cloud is unreachable). Whichever Tower it names may message every architect and the Machine Manager here and read this Tower. To turn it off for this machine: afx peer coordinator deny',
      ],
    ];
    for (const [listing, tower, line] of rows) {
      const h = harness({ listing, tower });
      expect(await h.run(), listing.kind).toBe(0);
      expect(h.said, listing.kind).toEqual([['info', line]]);
      expect(h.requests).toEqual([]);
      // The listing naming this Tower is said without asking the running Tower.
      expect(h.towerCalls() > 0).toBe(listing.kind !== 'self');
    }
  });

  it('the running Tower cannot say: not running, older, or not taken up, whatever the listing said; exit 0', async () => {
    const reasons: Array<[TowerHere, string]> = [
      ['not-running', towerCannotSayLine('not-running')],
      ['older', towerCannotSayLine('older')],
      ['older-build', towerCannotSayLine('older')],
      ['other-registration', towerCannotSayLine('not-taken-up')],
    ];
    expect(towerCannotSayLine('not-running')).toBe(
      "Tower here cannot say yet what the account's coordinator may do here (it is not running). Once it can, see: afx peer coordinator. To turn it off for this machine: afx peer coordinator deny",
    );
    for (const listing of [NAMED, { kind: 'none' }, { kind: 'unreadable', why: 'Codev Cloud is unreachable' }] as ListingAtConnect[]) {
      for (const [tower, line] of reasons) {
        const h = harness({ listing, tower });
        expect(await h.run(), `${listing.kind} ${String(tower)}`).toBe(0);
        expect(h.said, `${listing.kind} ${String(tower)}`).toEqual([['info', line]]);
      }
    }
  });

  it('waits for take-up: asked again every poll until the registration just written is held', async () => {
    const h = harness({ listing: NAMED, tower: 'other-registration' });
    await h.run();
    expect(h.towerCalls()).toBe(TAKE_UP_TIMEOUT_MS / TAKE_UP_POLL_MS + 1);
  });

  it('a no and a switch turned off are said as they are, with the undo command and the switch note', async () => {
    const h = harness({ listing: NAMED, tower: state({ ...DENIED, remoteMessaging: 'off' }) });
    expect(await h.run()).toBe(0);
    expect(h.said).toEqual([
      [
        'info',
        `The account's coordinator (mbp) may not message or read this Tower: turned off at this machine on ${AT}. ` +
          'A person at this machine turns it back on with: afx peer coordinator allow. ' +
          'Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this',
      ],
    ]);
  });

  it('--deny-coordinator: one deny call naming the registration just written, then the line from what Tower answers', async () => {
    const h = harness({ listing: NAMED, tower: state(), removed: 2 });
    expect(await h.run({ denyCoordinator: true })).toBe(0);
    expect(h.requests).toEqual([{ answer: 'deny', registration: REGISTRATION }]);
    expect(h.said).toEqual([
      ['success', `The account's coordinator (mbp) may not message or read this Tower: turned off at this machine on ${AT}. A person at this machine turns it back on with: afx peer coordinator allow`],
      ['info', 'Its 2 grants here were removed.'],
    ]);
  });

  it('--deny-coordinator on the coordinator itself is carried out, and said under the role', async () => {
    const h = harness({ listing: { kind: 'self' }, tower: state({ coordinator: { state: 'self' } }) });
    expect(await h.run({ denyCoordinator: true })).toBe(0);
    expect(h.requests).toHaveLength(1);
    expect(h.said).toEqual([
      ['success', `The account's coordinator may not message or read this Tower: turned off at this machine on ${AT}. A person at this machine turns it back on with: afx peer coordinator allow`],
    ]);
  });

  it('--deny-coordinator that cannot be carried out: not turned off, the command named, exit 1', async () => {
    const cases: Array<[TowerHere, 'fail' | undefined, string]> = [
      ['not-running', undefined, 'Tower is not running.'],
      ['older', undefined, olderTowerError("cannot take an answer about the account's coordinator")],
      ['other-registration', undefined, 'Tower did not take up the new registration within 10 seconds (it still holds another registration).'],
      [state(), 'fail', "This Tower's Codev Cloud registration changed."],
    ];
    for (const [tower, answer, why] of cases) {
      const h = harness({ listing: NAMED, tower, answer });
      expect(await h.run({ denyCoordinator: true }), why).toBe(1);
      expect(h.said, why).toEqual([['error', `The account's coordinator was not turned off here: ${why} Turn it off with: afx peer coordinator deny`]]);
    }
  });
});
