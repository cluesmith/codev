/**
 * Issue #2403: a terminal's socket through Codev Cloud's tunnel is admitted by the tunnel's stamp
 * and the page's Origin, without the key in the browser.
 *
 * The REAL `decideWebSocketAuthorization`. Every refusal below differs from an admitted socket by
 * one condition only, so each check is shown to carry weight: with that one check left out of the
 * rule, its test fails.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type * as http from 'node:http';
import { WS_MARKER_PROTOCOL, WS_KEY_PROTOCOL_PREFIX } from '@cluesmith/codev-types';

const KEY = 'a'.repeat(64);
/** The key of another of the person's Towers, which a page on Codev Cloud's origin can hold. */
const OTHER_TOWER_KEY = 'b'.repeat(64);
const CLOUD = 'https://cloud.example.com';

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => KEY),
  readLocalKey: vi.fn(() => KEY),
}));

import { decideWebSocketAuthorization, resetExpectedKeyCache } from '../utils/server-utils.js';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';

const ROOT_TERMINAL = '/ws/terminal/term-1';
const WORKSPACE_TERMINAL = `/workspace/${Buffer.from('/Users/me/proj').toString('base64url')}/ws/terminal/term-1`;

/** What arrives through the tunnel from Codev Cloud's page: Host, marker and key stamped by `TunnelClient`. */
const THROUGH_TUNNEL: Record<string, string> = {
  host: 'localhost:4100',
  'x-codev-tunnel-proxy': '1',
  'codev-tower-key': KEY,
  origin: CLOUD,
};

const offering = (key: string): string => `${WS_MARKER_PROTOCOL}, ${WS_KEY_PROTOCOL_PREFIX}${key}`;

function upgrade(path: string, headers: Record<string, string | undefined>): http.IncomingMessage {
  const present = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined));
  return { method: 'GET', url: path, headers: present } as unknown as http.IncomingMessage;
}

function decide(path: string, headers: Record<string, string | undefined>, serverUrl: string | null = CLOUD) {
  return decideWebSocketAuthorization(upgrade(path, headers), path, () => serverUrl);
}

beforeEach(() => {
  resetExpectedKeyCache();
  (ensureLocalKey as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => KEY);
});

describe('a terminal socket through the tunnel without the key in the browser (#2403)', () => {
  it.each([ROOT_TERMINAL, WORKSPACE_TERMINAL])('is admitted on %s with the stamp and the registered server\'s Origin', (path) => {
    expect(decide(path, THROUGH_TUNNEL)).toEqual({ allowed: true, via: 'tunnel' });
  });

  it("is admitted with another Tower's key offered and everything else right: a wrong key does not spoil it", () => {
    expect(decide(ROOT_TERMINAL, { ...THROUGH_TUNNEL, 'sec-websocket-protocol': offering(OTHER_TOWER_KEY) }))
      .toEqual({ allowed: true, via: 'tunnel' });
  });

  it.each([
    ['a trailing slash', 'https://cloud.example.com/'],
    ['a path', 'https://cloud.example.com/towers/abc?x=1'],
    ['its default port written out', 'https://cloud.example.com:443'],
    ['its host in capitals', 'https://CLOUD.example.com'],
  ])('matches the same page when the stored server address has %s', (_name, serverUrl) => {
    expect(decide(ROOT_TERMINAL, THROUGH_TUNNEL, serverUrl)).toEqual({ allowed: true, via: 'tunnel' });
  });

  it('matches an Origin with its default port written out', () => {
    expect(decide(ROOT_TERMINAL, { ...THROUGH_TUNNEL, origin: 'https://cloud.example.com:443' })).toEqual({ allowed: true, via: 'tunnel' });
  });

  it('works for a local cloud on http://localhost:<port>', () => {
    expect(decide(ROOT_TERMINAL, { ...THROUGH_TUNNEL, origin: 'http://localhost:5555' }, 'http://localhost:5555'))
      .toEqual({ allowed: true, via: 'tunnel' });
  });
});

describe('each condition carries weight: one changed, the socket is refused, in its own fixed words', () => {
  const ORIGIN_DIFFERENT = 'Origin is not the registered Codev Cloud server';
  const cases: Array<[string, Record<string, string | undefined>, string | null, string]> = [
    // 1. the Host check, as today
    ['a Host Tower does not take', { host: 'attacker.example' }, CLOUD, 'disallowed Host'],
    // 2. the tunnel's marker and the key it stamps
    ['no tunnel marker', { 'x-codev-tunnel-proxy': undefined }, CLOUD, 'no key offered'],
    ['no tunnel marker, another Tower\'s key offered', { 'x-codev-tunnel-proxy': undefined, 'sec-websocket-protocol': offering(OTHER_TOWER_KEY) }, CLOUD, 'invalid key offered'],
    ['no stamped key', { 'codev-tower-key': undefined }, CLOUD, 'tunnel key missing or invalid'],
    ['a wrong stamped key', { 'codev-tower-key': OTHER_TOWER_KEY }, CLOUD, 'tunnel key missing or invalid'],
    ['the right key under the legacy header only', { 'codev-tower-key': undefined, 'codev-web-key': KEY }, CLOUD, 'tunnel key missing or invalid'],
    // 3. the registration and the Origin
    ['no connected registration', {}, null, 'no connected Codev Cloud registration'],
    ['a server address that cannot be read', {}, 'not a url', 'registered Codev Cloud address unreadable'],
    ['a server address of another scheme', {}, 'ftp://cloud.example.com', 'registered Codev Cloud address unreadable'],
    ['no Origin', { origin: undefined }, CLOUD, 'Origin missing'],
    ['another host', { origin: 'https://attacker.example' }, CLOUD, ORIGIN_DIFFERENT],
    ['a host under the server\'s', { origin: 'https://evil.cloud.example.com' }, CLOUD, ORIGIN_DIFFERENT],
    ['a host the server\'s name begins', { origin: 'https://cloud.example.com.attacker.example' }, CLOUD, ORIGIN_DIFFERENT],
    ['another scheme', { origin: 'http://cloud.example.com' }, CLOUD, ORIGIN_DIFFERENT],
    ['another port', { origin: 'https://cloud.example.com:8443' }, CLOUD, ORIGIN_DIFFERENT],
    ['an Origin of null', { origin: 'null' }, CLOUD, ORIGIN_DIFFERENT],
    ['an Origin that cannot be parsed', { origin: 'not an origin' }, CLOUD, ORIGIN_DIFFERENT],
    ['another Tower\'s key offered and another Origin', { origin: 'https://attacker.example', 'sec-websocket-protocol': offering(OTHER_TOWER_KEY) }, CLOUD, ORIGIN_DIFFERENT],
  ];

  it.each(cases)('%s', (_name, change, serverUrl, reason) => {
    for (const path of [ROOT_TERMINAL, WORKSPACE_TERMINAL]) {
      const decision = decide(path, { ...THROUGH_TUNNEL, ...change }, serverUrl);
      expect(decision).toEqual({ allowed: false, reason });
    }
  });

  it('words no refusal with a key or a header value', () => {
    const values = [KEY, OTHER_TOWER_KEY, 'attacker.example', 'cloud.example.com', 'not an origin', 'not a url'];
    for (const [, change, serverUrl] of cases) {
      const decision = decide(ROOT_TERMINAL, { ...THROUGH_TUNNEL, ...change }, serverUrl);
      if (decision.allowed) throw new Error('admitted');
      for (const value of values) expect(decision.reason).not.toContain(value);
    }
  });

  it('never words a missing or different Origin as a bad key', () => {
    for (const origin of [undefined, 'https://attacker.example']) {
      const decision = decide(ROOT_TERMINAL, { ...THROUGH_TUNNEL, origin });
      if (decision.allowed) throw new Error('admitted');
      expect(decision.reason).not.toMatch(/key/i);
    }
  });

  it('fails closed with no local key, even with the right key offered', () => {
    (ensureLocalKey as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('unreadable');
    });
    resetExpectedKeyCache();
    expect(decide(ROOT_TERMINAL, THROUGH_TUNNEL)).toEqual({ allowed: false, reason: 'local key unavailable' });
    expect(decide(ROOT_TERMINAL, { ...THROUGH_TUNNEL, 'sec-websocket-protocol': offering(KEY) }))
      .toEqual({ allowed: false, reason: 'local key unavailable' });
  });

  it('a direct request with the marker, or the marker and a wrong key, and no Origin of the server is refused', () => {
    const direct = { host: 'localhost:4100', 'x-codev-tunnel-proxy': '1' };
    expect(decide(ROOT_TERMINAL, direct)).toEqual({ allowed: false, reason: 'tunnel key missing or invalid' });
    expect(decide(ROOT_TERMINAL, { ...direct, 'codev-tower-key': OTHER_TOWER_KEY }))
      .toEqual({ allowed: false, reason: 'tunnel key missing or invalid' });
  });
});

describe('only the two terminal routes', () => {
  it.each([
    '/ws/messages',
    '/ws/other',
    '/workspace/abc/ws/messages',
    '/ws/terminal/',
    '/ws/terminal/term-1/extra',
    '/workspace/abc/ws/terminal/term-1/extra',
    '/workspace/ws/terminal/term-1',
    '/x/ws/terminal/term-1',
  ])('%s keeps today\'s rule: the stamp and the Origin admit nothing', (path) => {
    expect(decide(path, THROUGH_TUNNEL)).toEqual({ allowed: false, reason: 'no key offered' });
  });
});

describe('the key in the subprotocol, as today', () => {
  it.each([ROOT_TERMINAL, WORKSPACE_TERMINAL, '/ws/messages'])('admits %s with the right key, through the tunnel or not', (path) => {
    const tokenOnly = { host: 'localhost:4100', 'sec-websocket-protocol': offering(KEY) };
    expect(decide(path, tokenOnly, null)).toEqual({ allowed: true, via: 'subprotocol' });
    expect(decide(path, { ...THROUGH_TUNNEL, origin: 'https://attacker.example', 'sec-websocket-protocol': offering(KEY) }))
      .toEqual({ allowed: true, via: 'subprotocol' });
  });

  it('refuses a wrong key on a socket that did not come through the tunnel', () => {
    expect(decide(ROOT_TERMINAL, { host: 'localhost:4100', origin: CLOUD, 'sec-websocket-protocol': offering(OTHER_TOWER_KEY) }))
      .toEqual({ allowed: false, reason: 'invalid key offered' });
  });

  it('refuses the right key from a Host Tower does not take', () => {
    expect(decide(ROOT_TERMINAL, { host: 'attacker.example', 'sec-websocket-protocol': offering(KEY) }))
      .toEqual({ allowed: false, reason: 'disallowed Host' });
  });
});
