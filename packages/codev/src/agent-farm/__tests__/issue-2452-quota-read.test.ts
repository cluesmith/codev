/**
 * Issue #2452: the `quota` read, as the receiving Tower projects it and the asking Tower checks it,
 * and the account key Tower's readers give each account. Made-up readings only
 * (`helpers/peer-read-fixtures.ts`): no provider is called and no sign-in or its files are read.
 *
 * - never an account's label or plan, never a harness's reason: every string field of the read is
 *   listed here, so a new one fails this file until it is listed;
 * - the current account first; each list bounded, what is left out counted in `unlisted`;
 * - one page at every bound, with no cursor, and the wire holds a quota answer to that;
 * - a quota query takes no workspace and no cursor;
 * - the account key: 16 hex digits, the same for one account on every machine, one per harness, null
 *   without an identifier, and nothing else crosses in its place.
 */

import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  PEER_MAX_ANSWER_BYTES,
  PEER_READ_HARNESS_NAMES,
  PEER_READ_MAX_QUOTA_ACCOUNTS,
  PEER_READ_MAX_QUOTA_GROUPS,
  PEER_READ_MAX_QUOTA_HARNESSES,
  PEER_READ_MAX_QUOTA_WINDOWS,
  PEER_READ_RULES,
  PEER_READ_STRING_BOUNDS,
  type MachineHarnessQuota,
  type MachineQuotaAccount,
  type PeerReadResult,
  type PeerReadRule,
} from '@cluesmith/codev-types';
import { ReadUnpageable, buildProjection, joinReadPages, pageRead, projectQuota, validateReadPage, type PeerReadSources } from '../peer/reads.js';
import { classifyRelayAnswer, encodeQueryPayload, readPageJson, readQueryPayload } from '../peer/contract.js';
import { quotaAccountKey } from '../servers/quota/account-key.js';
import { askTowerQuota } from '../servers/quota/index.js';
import { NOT_READ_UNDER_TEST } from '../servers/quota/usage-home.js';
import { NO_READS, QUOTA_AS_OF, QUOTA_KEY_A, QUOTA_KEY_B, SENTINEL, SINCE, quotaReadings } from './helpers/peer-read-fixtures.js';

type QuotaResult = Extract<PeerReadResult, { read: 'quota' }>;
const project = (quota: readonly MachineHarnessQuota[]) => projectQuota(SINCE, quota) as QuotaResult;
const utf8 = (text: string) => new TextEncoder().encode(text);

/** Every string and enum field of a rule, by its path (`quota.harnesses[].state`). */
function stringFields(rule: PeerReadRule, at: string): string[] {
  if (rule.kind === 'object') return Object.entries(rule.fields).flatMap(([key, field]) => stringFields(field, `${at}.${key}`));
  if (rule.kind === 'list') return stringFields(rule.of, `${at}[]`);
  return rule.kind === 'string' || rule.kind === 'enum' ? [at] : [];
}

/** Every key of every object in `value`, by its path. */
function keyPaths(value: unknown, at: string): string[] {
  if (Array.isArray(value)) return value.flatMap((entry) => keyPaths(entry, `${at}[]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => [`${at}.${key}`, ...keyPaths(inner, `${at}.${key}`)]);
}

function account(overrides: Partial<MachineQuotaAccount> = {}): MachineQuotaAccount {
  return { label: null, current: false, accountKey: null, plan: null, asOf: QUOTA_AS_OF, groups: [{ name: null, windows: [] }], ...overrides };
}

function harness(overrides: Partial<MachineHarnessQuota> = {}): MachineHarnessQuota {
  return { harness: 'claude', state: 'read', reason: null, nextTryAt: null, accounts: [], ...overrides };
}

describe('never a label, plan or reason', () => {
  it('lists every string field of the read: a new one fails here until it is listed', () => {
    expect(stringFields(PEER_READ_RULES.quota, 'quota')).toEqual([
      'quota.generatedAt',
      'quota.harnesses[].harness',
      'quota.harnesses[].state',
      'quota.harnesses[].nextTryAt',
      'quota.harnesses[].accounts[].accountKey',
      'quota.harnesses[].accounts[].asOf',
      'quota.harnesses[].accounts[].groups[].name',
      'quota.harnesses[].accounts[].groups[].windows[].label',
      'quota.harnesses[].accounts[].groups[].windows[].resetsAt',
    ]);
  });

  it('answers with none of them, whatever the readings hold', () => {
    const local = quotaReadings();
    const answer = project(local);
    const keys = keyPaths(answer.quota, 'quota');
    expect(keys.filter((key) => /\.(reason|plan|signedInAt)$/.test(key))).toEqual([]);
    // `label` is a window's alone, never an account's.
    expect([...new Set(keys.filter((key) => key.endsWith('.label')))]).toEqual(['quota.harnesses[].accounts[].groups[].windows[].label']);
    expect(JSON.stringify(answer)).not.toContain(SENTINEL);
    // Not vacuous: the readings carry a sentinel in each field left out.
    for (const field of ['claudeLabel', 'plan', 'codexReason', 'signedInAt']) expect(JSON.stringify(local)).toContain(`${SENTINEL}-${field}`);
  });

  it("drops a field the asker does not know, an account's label among them", () => {
    const page = structuredClone(project(quotaReadings()).quota) as unknown as { harnesses: Array<{ reason?: string; accounts: Array<{ label?: string }> }> };
    page.harnesses[0].reason = SENTINEL;
    page.harnesses[0].accounts[0].label = SENTINEL;
    const checked = validateReadPage('quota', page);
    expect(checked.ok).toBe(true);
    expect(JSON.stringify(checked)).not.toContain(SENTINEL);
  });
});

describe('the projection', () => {
  it("keeps each harness in the readers' order, its state and next try, and the current account first", () => {
    const { quota, unlisted } = project(quotaReadings());
    expect(unlisted).toBe(0);
    expect(quota.generatedAt).toBe(SINCE);
    expect(quota.harnesses.map((h) => [h.harness, h.state, h.nextTryAt])).toEqual([
      ['claude', 'read', null],
      ['codex', 'refused', '2026-12-09T10:00:00.000Z'],
      ['gemini', 'stale', null],
      ['opencode', 'unavailable', null],
    ]);
    expect(quota.harnesses[0].accounts.map((a) => [a.accountKey, a.current])).toEqual([
      [QUOTA_KEY_A, true],
      [QUOTA_KEY_B, false],
    ]);
    expect(quota.harnesses[0].accounts[0]).toEqual({
      accountKey: QUOTA_KEY_A,
      current: true,
      asOf: QUOTA_AS_OF,
      groups: [
        {
          name: null,
          windows: [
            { label: '5-hour', usedPercent: 42, resetsAt: '2026-12-09T12:00:00.000Z' },
            { label: 'weekly', usedPercent: 17.25, resetsAt: null },
            { label: 'weekly · Opus', usedPercent: null, resetsAt: null },
          ],
        },
      ],
    });
    expect(quota.harnesses[2].accounts[0].groups.map((g) => g.name)).toEqual(['Gemini Models', 'Other models']);
  });

  it('carries an account key only as 16 lowercase hex digits: anything else, an address included, is null', () => {
    for (const key of ['owner@example.com', QUOTA_KEY_A.toUpperCase(), QUOTA_KEY_A.slice(1), `${QUOTA_KEY_A}0`]) {
      const { quota } = project([harness({ accounts: [account({ current: true, accountKey: key })] })]);
      expect(quota.harnesses[0].accounts[0].accountKey, key).toBeNull();
      // The asker refuses it whole, naming the field and never its value.
      const page = { generatedAt: SINCE, harnesses: [{ harness: 'claude', state: 'read', nextTryAt: null, accounts: [{ accountKey: key, current: true, asOf: QUOTA_AS_OF, groups: [] }] }] };
      expect(validateReadPage('quota', page)).toEqual({ ok: false, field: 'quota.harnesses[0].accounts[0].accountKey' });
    }
    // A Tower older than #2452's readings has no key: null.
    const older = account({ current: true });
    delete older.accountKey;
    expect(project([harness({ accounts: [older] })]).quota.harnesses[0].accounts[0].accountKey).toBeNull();
  });

  it('builds from the read sources, which have no workspace to narrow to', async () => {
    const sources: PeerReadSources = { ...NO_READS, quota: async () => ({ generatedAt: SINCE, quota: quotaReadings() }) };
    const projection = await buildProjection(sources, 'quota', null);
    expect(projection.result).toEqual(project(quotaReadings()));
    expect(projection.fileVersions.size).toBe(0);
  });
});

describe('bounds: what is left out is counted', () => {
  const window = (label: string) => ({ label, usedPercent: 1, resetsAt: null });

  it('keeps the current account when there are more than the bound, and counts the rest', () => {
    const accounts = Array.from({ length: PEER_READ_MAX_QUOTA_ACCOUNTS + 1 }, (_, i) => account({ asOf: `2026-12-0${i + 1}T00:00:00.000Z` }));
    accounts.push(account({ current: true, accountKey: QUOTA_KEY_A }));
    const { quota, unlisted } = project([harness({ accounts })]);
    expect(quota.harnesses[0].accounts).toHaveLength(PEER_READ_MAX_QUOTA_ACCOUNTS);
    expect(quota.harnesses[0].accounts[0]).toMatchObject({ current: true, accountKey: QUOTA_KEY_A });
    expect(unlisted).toBe(2);
  });

  it('leaves out a window whose label is past its bound, and the harnesses, groups and windows past theirs', () => {
    const max = PEER_READ_STRING_BOUNDS['quota-label'].max;
    const windows = [window('x'.repeat(max + 1)), ...Array.from({ length: PEER_READ_MAX_QUOTA_WINDOWS + 1 }, (_, i) => window(`w${i}`))];
    const groups = Array.from({ length: PEER_READ_MAX_QUOTA_GROUPS + 1 }, (_, i) => ({ name: `g${i}`, windows: i === 0 ? windows : [] }));
    const harnesses = Array.from({ length: PEER_READ_MAX_QUOTA_HARNESSES + 1 }, (_, i) =>
      harness({ accounts: i === 0 ? [account({ current: true, groups })] : [] }),
    );
    const { quota, unlisted } = project(harnesses);
    expect(quota.harnesses).toHaveLength(PEER_READ_MAX_QUOTA_HARNESSES);
    expect(quota.harnesses[0].accounts[0].groups).toHaveLength(PEER_READ_MAX_QUOTA_GROUPS);
    expect(quota.harnesses[0].accounts[0].groups[0].windows.map((w) => w.label)).toEqual(['w0', 'w1', 'w2', 'w3', 'w4', 'w5']);
    // One harness, one group, the long label and one window past the bound.
    expect(unlisted).toBe(4);
  });

  it('fits one answer at every bound, with no cursor, and the asker takes it', () => {
    const max = PEER_READ_STRING_BOUNDS['quota-label'].max;
    // Quote marks, which JSON writes in two bytes each, and the longest number JSON writes.
    const label = '"'.repeat(max);
    const windows = Array.from({ length: PEER_READ_MAX_QUOTA_WINDOWS }, () => ({ label, usedPercent: Number.MAX_VALUE, resetsAt: '2026-12-09T12:00:00.000Z' }));
    const groups = Array.from({ length: PEER_READ_MAX_QUOTA_GROUPS }, () => ({ name: label, windows }));
    const accounts = Array.from({ length: PEER_READ_MAX_QUOTA_ACCOUNTS }, (_, i) =>
      account({ current: i === 0, accountKey: QUOTA_KEY_A, asOf: QUOTA_AS_OF, groups }),
    );
    const harnesses = Array.from({ length: PEER_READ_MAX_QUOTA_HARNESSES }, () =>
      harness({ harness: 'opencode', state: 'signed-out', nextTryAt: '2026-12-09T12:00:00.000Z', accounts }),
    );
    const result = project(harnesses);
    expect(result.unlisted).toBe(0);
    const { page, json } = pageRead({ result, fileVersions: new Map() }, { workspace: null, position: null, key: randomBytes(32), now: Date.parse(SINCE), asker: 'mbp' });
    expect(page.next).toBeNull();
    expect(utf8(json).length).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
    expect(validateReadPage('quota', JSON.parse(json).quota)).toMatchObject({ ok: true });
    expect(joinReadPages('quota', [result])).toBe(result);
  });
});

describe('what cannot be one page fails, never sent past the cap', () => {
  it('a quota object over the cap, which the bounds never make, is refused as any page over it is', () => {
    const result = project(quotaReadings());
    const huge = { ...result, quota: { ...result.quota, harnesses: Array.from({ length: 2_000 }, () => result.quota.harnesses[0]) } } as QuotaResult;
    expect(() => pageRead({ result: huge, fileVersions: new Map() }, { workspace: null, position: null, key: randomBytes(32), now: 0, asker: 'mbp' })).toThrow(ReadUnpageable);
  });

  it('joins only one page', () => {
    const result = project(quotaReadings());
    expect(() => joinReadPages('quota', [result, result])).toThrow('reads: the quota read is one page');
  });
});

describe("Tower's quota source", () => {
  it('with no usage home to read (under a test without a fixture home), says each harness is unreadable and reads nothing', () => {
    expect(askTowerQuota()).toEqual(
      ['claude', 'codex', 'gemini', 'opencode'].map((harness) => ({ harness, state: 'unreadable', reason: NOT_READ_UNDER_TEST, nextTryAt: null, accounts: [] })),
    );
  });

  it('the bound on harnesses holds every harness a Tower can name, so none is left out for want of room', () => {
    expect(PEER_READ_MAX_QUOTA_HARNESSES).toBeGreaterThanOrEqual(PEER_READ_HARNESS_NAMES.length);
    expect(askTowerQuota().length).toBeLessThanOrEqual(PEER_READ_MAX_QUOTA_HARNESSES);
  });
});

describe('on the wire: one page, no workspace, no cursor', () => {
  const answer = (body: Record<string, unknown>) =>
    classifyRelayAnswer(
      { answered: true, status: 200, contentType: 'application/json', outcomeHeader: 'answered', body: utf8(JSON.stringify(body)) },
      { kind: 'query', expect: 'quota', relayStated: true },
    );

  it('takes a quota answer only with next null', () => {
    const body = JSON.parse(readPageJson({ v: 1, outcome: 'answered', next: null, ...project(quotaReadings()) })) as Record<string, unknown>;
    expect(answer(body)).toMatchObject({ decidedBy: 'receiver', outcome: 'answered', page: { read: 'quota', next: null } });
    expect(answer({ ...body, next: 'AAAA' })).toMatchObject({ outcome: 'unavailable' });
  });

  it('sends and takes a quota query with neither a workspace nor a page', () => {
    const now = Date.parse(SINCE);
    expect(encodeQueryPayload(now, { what: 'quota' })).toMatchObject({ ok: true });
    expect(encodeQueryPayload(now, { what: 'quota', workspace: 'codev' })).toEqual({ ok: false, reason: 'malformed' });
    expect(encodeQueryPayload(now, { what: 'quota', page: 'AAAA' })).toEqual({ ok: false, reason: 'malformed' });
    const query = (payload: Record<string, unknown>) => readQueryPayload(utf8(JSON.stringify({ sentAt: now, ...payload })), now);
    expect(query({ what: 'quota' })).toEqual({ ok: true, payload: { sentAt: now, what: 'quota' } });
    expect(query({ what: 'quota', workspace: 'codev' })).toEqual({ ok: false, reason: 'malformed' });
    expect(query({ what: 'quota', page: 'AAAA' })).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('the account key (servers/quota/account-key.ts)', () => {
  it('is 16 hex digits, the same for one account wherever it is worked out, and apart per harness', () => {
    const key = quotaAccountKey('claude', 'acct-made-up-1');
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(quotaAccountKey('claude', 'acct-made-up-1')).toBe(key);
    expect(quotaAccountKey('claude', 'acct-made-up-2')).not.toBe(key);
    expect(quotaAccountKey('codex', 'acct-made-up-1')).not.toBe(key);
    expect(key).not.toContain('acct');
  });

  it('is null without an identifier', () => {
    expect(quotaAccountKey('claude', null)).toBeNull();
    expect(quotaAccountKey('claude', '')).toBeNull();
  });
});
