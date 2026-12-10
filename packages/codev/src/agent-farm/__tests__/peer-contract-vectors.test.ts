/**
 * The shared contract vectors (Spec 1967, Wire Contract section 11), run unchanged from
 * `packages/types/fixtures/peer-contract-vectors.json`. Codev Cloud runs a copy of the
 * same file, so the two halves cannot disagree about the HMAC, the hash or the field rules.
 *
 * Each case's HMAC-SHA-256 and SHA-256 are computed here with `node:crypto` directly and
 * compared with the file BEFORE the case goes through `peer/contract.ts`, so a misreading
 * of the contract in that module cannot also be mirrored in what checks it.
 *
 * Spec 2125 (C-10) adds the roles: statement cases for `fromTowerRoles` (each verified one says
 * which roles R reads from it, `rolesRead`), and `listingCases` for the listing's `roles`.
 */

import { describe, it, expect } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  decodeBase64Url,
  listingCoordinator,
  readPeerListing,
  statementRoles,
  verifyRelayedRequest,
} from '../peer/contract.js';

interface VectorCase {
  name: string;
  secret: string;
  statement: string;
  mac: string;
  payload: string;
  receiverTowerId: string;
  receiverNow: number;
  verdict: 'verified' | 'not-verified' | 'refused';
  reason: string | null;
  /** Spec 2125: the roles R reads from a verified case that is about roles; `[]` when absent. */
  rolesRead?: string[];
}

interface ListingCase {
  name: string;
  /** The listing's body, base64url. */
  listing: string;
  fits: boolean;
  /** `"self"`, a listed Tower's id, or `null`; `null` whenever the listing does not fit. */
  coordinator: string | null;
}

const vectors = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../types/fixtures/peer-contract-vectors.json', import.meta.url)), 'utf8'),
) as { protocol: number; cases: VectorCase[]; listingCases: ListingCase[] };

/** The JSON text of a case's statement, mapped to base64url first (one case uses the standard alphabet). */
function statementObject(c: VectorCase): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(bytesOf(c.statement.replace(/\+/g, '-').replace(/\//g, '_')).toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Which way a value breaks C-4's role rule, judged here without contract.ts: `null` when it fits.
 * The categories are what the coverage tests below require the file to exercise.
 */
function roleRuleBreach(value: unknown): 'not-a-list' | 'too-many' | 'repeated' | 'not-a-string' | 'bad-name' | null {
  if (!Array.isArray(value)) return 'not-a-list';
  if (value.length > 8) return 'too-many';
  if (value.some((role) => typeof role !== 'string')) return 'not-a-string';
  if (value.some((role) => !/^[a-z][a-z0-9-]{0,31}$/.test(role as string))) return 'bad-name';
  if (new Set(value).size !== value.length) return 'repeated';
  return null;
}

/** Node's own decoder: lenient, which is right for an independent check of the bytes. */
const bytesOf = (base64url: string) => Buffer.from(base64url, 'base64url');

const SPEC_WORKED = {
  secret: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  payload:
    '{"sentAt":1764100000000,"to":{"workspace":"codev","kind":"architect","name":"local"},"from":{"workspace":"codev","kind":"architect","name":"main"},"body":"CI is green on the tunnel branch"}',
  payloadSha256: '25d8ef538f7d24c01101821a3073a10ac254fccd0968d4c2117682e47a2d0be3',
  statement:
    '{"v":1,"kind":"message","toTowerId":"01JDEVVM0000000000000000AA","fromTowerId":"01JMBP000000000000000000AA","fromTowerSlug":"ana-s-mbp","fromOwnerId":"usr_ana","fromOwnerHandle":null,"fromOwnerEmail":"ana@example.com","sameOwner":true,"requestId":"6f1c2a9e-3b4d-4c5e-8f60-718293a4b5c6","issuedAt":1764100000123,"statementId":"AAECAwQFBgcICQoLDA0ODw","payloadSha256":"25d8ef538f7d24c01101821a3073a10ac254fccd0968d4c2117682e47a2d0be3"}',
  mac: 'FepqsXkRsyaZ7F0_Du5vpiP4TG9X7sEBEDm1AabkiMQ',
  receiverTowerId: '01JDEVVM0000000000000000AA',
  receiverNow: 1764100000500,
};

/**
 * What node:crypto says of a case, independently of contract.ts. The statement is read as
 * base64url after mapping `+` and `/`, so for the one case written in the standard alphabet
 * the MAC is of the mapped bytes; contract.ts alone decides that case (step 2).
 */
function independently(c: VectorCase): { macMatches: boolean; hashMatches: boolean } {
  const statement = bytesOf(c.statement.replace(/\+/g, '-').replace(/\//g, '_'));
  const mac = createHmac('sha256', bytesOf(c.secret)).update(statement).digest('base64url');
  const hash = createHash('sha256').update(bytesOf(c.payload)).digest('hex');
  let stated: unknown;
  try {
    stated = (JSON.parse(statement.toString('utf8')) as { payloadSha256?: unknown }).payloadSha256;
  } catch {
    stated = undefined;
  }
  return { macMatches: mac === c.mac, hashMatches: stated === hash };
}

describe('peer contract vectors: the shared file', () => {
  it('is protocol 1, with uniquely named cases', () => {
    expect(vectors.protocol).toBe(1);
    expect(vectors.cases.length).toBeGreaterThan(100);
    expect(new Set(vectors.cases.map((c) => c.name)).size).toBe(vectors.cases.length);
  });

  it('carries the worked case of section 11 byte for byte', () => {
    const worked = vectors.cases[0];
    expect(Buffer.from(worked.secret, 'base64url')).toEqual(Buffer.from(Array.from({ length: 32 }, (_, i) => i)));
    expect(worked.secret).toBe(SPEC_WORKED.secret);
    expect(bytesOf(worked.payload).toString('utf8')).toBe(SPEC_WORKED.payload);
    expect(createHash('sha256').update(SPEC_WORKED.payload, 'utf8').digest('hex')).toBe(SPEC_WORKED.payloadSha256);
    expect(bytesOf(worked.statement).toString('utf8')).toBe(SPEC_WORKED.statement);
    expect(bytesOf(worked.statement)).toHaveLength(433);
    expect(worked.statement).toHaveLength(578);
    expect(createHmac('sha256', bytesOf(SPEC_WORKED.secret)).update(SPEC_WORKED.statement, 'utf8').digest('base64url')).toBe(
      SPEC_WORKED.mac,
    );
    expect(worked.mac).toBe(SPEC_WORKED.mac);
    expect(worked.receiverTowerId).toBe(SPEC_WORKED.receiverTowerId);
    expect(worked.receiverNow).toBe(SPEC_WORKED.receiverNow);
    expect(worked.verdict).toBe('verified');
  });

  it('gives every case its own statementId, so step 8 never decides one when they run in one session', () => {
    const ids: string[] = [];
    for (const c of vectors.cases) {
      let statement: unknown;
      try {
        statement = JSON.parse(bytesOf(c.statement.replace(/\+/g, '-').replace(/\//g, '_')).toString('utf8'));
      } catch {
        continue;
      }
      const id = (statement as { statementId?: unknown } | null)?.statementId;
      if (typeof id === 'string') ids.push(id);
    }
    expect(ids.length).toBeGreaterThan(130);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has a 32-byte secret in every case', () => {
    for (const c of vectors.cases) expect(bytesOf(c.secret), c.name).toHaveLength(32);
  });

  it('agrees with node:crypto: every verified case has a good MAC and hash, every refusal a good MAC', () => {
    let wrongMacs = 0;
    let wrongHashes = 0;
    for (const c of vectors.cases) {
      const { macMatches, hashMatches } = independently(c);
      if (c.verdict === 'verified') expect({ macMatches, hashMatches }, c.name).toEqual({ macMatches: true, hashMatches: true });
      if (c.verdict === 'refused') expect(macMatches, c.name).toBe(true);
      if (!macMatches) wrongMacs++;
      if (!hashMatches) wrongHashes++;
    }
    // The file exercises both failures the contract names: another secret, and an altered payload.
    expect(wrongMacs).toBeGreaterThan(0);
    expect(wrongHashes).toBeGreaterThan(0);
  });

  it('covers every verdict, and both refusals of steps 3 and 7', () => {
    const verdicts = new Set(vectors.cases.map((c) => `${c.verdict}:${c.reason}`));
    expect(verdicts).toEqual(
      new Set(['verified:null', 'not-verified:null', 'refused:unsupported-version', 'refused:clock-skew']),
    );
  });
});

describe('peer contract vectors: through contract.ts', () => {
  it.each(vectors.cases)('$name', (c) => {
    const secret = decodeBase64Url(c.secret);
    expect(secret).not.toBeNull();
    const result = verifyRelayedRequest({
      statementHeader: c.statement,
      macHeader: c.mac,
      body: bytesOf(c.payload),
      sessionSecret: secret,
      receiverTowerId: c.receiverTowerId,
      now: c.receiverNow,
    });
    expect({ verdict: result.verdict, reason: 'reason' in result ? result.reason : null }).toEqual({
      verdict: c.verdict,
      reason: c.reason,
    });
    // Where a case's name says which step decides it ("(step 6 before step 7)"), it is
    // decided there and not, by accident, at an earlier one.
    const named = /\(step (\d)/.exec(c.name);
    if (named) expect('step' in result ? result.step : null).toBe(Number(named[1]));
  });

  it('names the deciding step of every case that is not verified', () => {
    for (const c of vectors.cases) {
      if (c.verdict !== 'verified') expect(c.name, c.name).toMatch(/\(step \d/);
    }
  });

  it('reads the roles of every verified case: rolesRead, and none for a case without fromTowerRoles', () => {
    for (const c of vectors.cases.filter((v) => v.verdict === 'verified')) {
      const result = verifyRelayedRequest({
        statementHeader: c.statement,
        macHeader: c.mac,
        body: bytesOf(c.payload),
        sessionSecret: decodeBase64Url(c.secret),
        receiverTowerId: c.receiverTowerId,
        now: c.receiverNow,
      });
      if (result.verdict !== 'verified') throw new Error(`${c.name}: not verified`);
      expect(statementRoles(result.statement), c.name).toEqual(c.rolesRead ?? []);
      if (c.rolesRead === undefined) expect(statementObject(c), c.name).not.toHaveProperty('fromTowerRoles');
    }
  });
});

describe('peer contract vectors: roles in the statement (Spec 2125, C-4)', () => {
  const withRoles = vectors.cases.filter((c) => statementObject(c)?.fromTowerRoles !== undefined);

  it('covers absent, [], ["coordinator"] on both kinds, and an unknown role ignored', () => {
    const verified = vectors.cases.filter((c) => c.verdict === 'verified' && c.rolesRead !== undefined);
    const reads = verified.map((c) => ({ kind: statementObject(c)?.kind, sent: statementObject(c)?.fromTowerRoles, read: c.rolesRead }));
    expect(reads).toContainEqual({ kind: 'message', sent: undefined, read: [] });
    expect(reads).toContainEqual({ kind: 'message', sent: [], read: [] });
    expect(reads).toContainEqual({ kind: 'message', sent: ['coordinator'], read: ['coordinator'] });
    expect(reads).toContainEqual({ kind: 'query', sent: ['coordinator'], read: ['coordinator'] });
    expect(reads).toContainEqual({ kind: 'query', sent: [], read: [] });
    expect(reads).toContainEqual({ kind: 'message', sent: ['observer'], read: [] });
  });

  it('agrees with the role rule judged here: a case is verified exactly when its fromTowerRoles fits', () => {
    // A key given twice is invisible once parsed (JSON.parse keeps the last); step 4 refuses it whatever the value.
    const givenTwice = withRoles.filter((c) => /given twice as a key/.test(c.name));
    expect(givenTwice.map((c) => c.verdict)).toEqual(['not-verified']);
    for (const c of withRoles.filter((v) => !givenTwice.includes(v))) {
      const breach = roleRuleBreach(statementObject(c)?.fromTowerRoles);
      expect(c.verdict, c.name).toBe(breach === null ? 'verified' : 'not-verified');
      if (breach !== null) expect(c.name, c.name).toMatch(/\(step 4\)$/);
    }
  });

  it('breaks the rule each way C-4 names: not a list, more than 8, repeated, not a string, a name outside the pattern', () => {
    const breaches = new Set(withRoles.map((c) => roleRuleBreach(statementObject(c)?.fromTowerRoles)));
    for (const breach of ['not-a-list', 'too-many', 'repeated', 'not-a-string', 'bad-name'] as const) {
      expect(breaches.has(breach), breach).toBe(true);
    }
  });
});

describe('peer contract vectors: roles in the listing (Spec 2125, C-5)', () => {
  const body = (c: ListingCase) => JSON.parse(bytesOf(c.listing).toString('utf8')) as {
    self: { roles?: unknown };
    towers: Array<{ towerId: string; roles?: unknown }>;
  };

  it('has uniquely named listing cases', () => {
    expect(vectors.listingCases.length).toBeGreaterThan(10);
    expect(new Set(vectors.listingCases.map((c) => c.name)).size).toBe(vectors.listingCases.length);
  });

  it.each(vectors.listingCases)('$name', (c) => {
    const result = readPeerListing(bytesOf(c.listing));
    expect(result.ok, result.ok ? c.name : `${c.name}: ${result.problem}`).toBe(c.fits);
    if (!result.ok) return;
    const coordinator = listingCoordinator(result.listing);
    expect(coordinator === null || coordinator === 'self' ? coordinator : coordinator.towerId).toBe(c.coordinator);
  });

  it('covers a listing without roles, each holder of the role, and each way of not fitting', () => {
    const fitting = vectors.listingCases.filter((c) => c.fits);
    expect(fitting.map((c) => c.coordinator)).toEqual(expect.arrayContaining([null, 'self']));
    expect(fitting.some((c) => c.coordinator !== null && c.coordinator !== 'self')).toBe(true);
    expect(fitting.some((c) => [body(c).self, ...body(c).towers].every((t) => t.roles === undefined))).toBe(true);

    const notFitting = vectors.listingCases.filter((c) => !c.fits);
    const breaches = new Set<string>();
    for (const c of notFitting) {
      const lists = [body(c).self, ...body(c).towers].filter((t) => t.roles !== undefined).map((t) => t.roles);
      const breach = lists.map(roleRuleBreach).find((b) => b !== null);
      if (breach) breaches.add(breach);
      else {
        const holders = lists.filter((roles) => (roles as string[]).includes('coordinator')).length;
        expect(holders, c.name).toBeGreaterThan(1);
        breaches.add('two-coordinators');
      }
    }
    for (const breach of ['not-a-list', 'too-many', 'repeated', 'not-a-string', 'bad-name', 'two-coordinators']) {
      expect(breaches.has(breach), breach).toBe(true);
    }
  });
});
