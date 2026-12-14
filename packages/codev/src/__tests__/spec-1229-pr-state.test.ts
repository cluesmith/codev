/**
 * Spec 1229, plan phase 2 — the display rule and the forge PR-state read.
 *
 * `lib/pr-state.ts` is the one statement of contract 2 every reader applies: these pin it (S5's
 * clock margin included) and the parsing of each forge's `pr-view` answer. `readPrState` is then
 * driven against a local `pr-view` override, one case per way a read can fail, so no failure can
 * come back looking like an open or absent PR.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  gateEnded,
  gatePrNumber,
  isFullCommitId,
  MERGE_CLOCK_MARGIN_MS,
  normalizePrState,
  prStateFromLists,
  prStateFromView,
  prStateWords,
  type PrState,
} from '../lib/pr-state.js';
import { readPrState, setPrStateReaderForTests } from '../lib/pr-state-read.js';
import { writeShScript } from './helpers/warm-executables.js';

const MERGED_AT = '2026-12-01T12:00:00.000Z';
const HEAD = 'a'.repeat(40);
const merged: PrState = { state: 'merged', mergedAt: MERGED_AT };

function minutesBeforeMerge(minutes: number): string {
  return new Date(Date.parse(MERGED_AT) - minutes * 60_000).toISOString();
}

describe('normalizePrState', () => {
  it('upper-cases, reads OPENED as OPEN, and a merge time as MERGED', () => {
    expect(normalizePrState('opened', null)).toBe('OPEN');
    expect(normalizePrState('closed', MERGED_AT)).toBe('MERGED');
    expect(normalizePrState('closed', null)).toBe('CLOSED');
  });
});

describe('prStateFromView: each forge preset\'s answer', () => {
  it("GitHub's MERGED with mergedAt is merged, carrying the time and the head", () => {
    expect(prStateFromView({ state: 'MERGED', mergedAt: MERGED_AT, headRefOid: HEAD })).toEqual({ state: 'merged', mergedAt: MERGED_AT, headSha: HEAD });
  });

  it("GitLab's merged is merged", () => {
    expect(prStateFromView({ state: 'merged', mergedAt: MERGED_AT })).toEqual({ state: 'merged', mergedAt: MERGED_AT });
  });

  it("Gitea's closed with a merge time is merged", () => {
    expect(prStateFromView({ state: 'closed', mergedAt: MERGED_AT })).toEqual({ state: 'merged', mergedAt: MERGED_AT });
  });

  it('OPEN and opened are open', () => {
    expect(prStateFromView({ state: 'OPEN', mergedAt: null })).toEqual({ state: 'open' });
    expect(prStateFromView({ state: 'opened', mergedAt: null })).toEqual({ state: 'open' });
  });

  it('closed with no merge time is closed', () => {
    expect(prStateFromView({ state: 'CLOSED', mergedAt: null })).toEqual({ state: 'closed' });
    expect(prStateFromView({ state: 'closed' })).toEqual({ state: 'closed' });
  });

  it('a head that is not a full commit id is left out', () => {
    expect(prStateFromView({ state: 'OPEN', headRefOid: 'abc123' })).toEqual({ state: 'open' });
  });

  it('a merged answer with no usable merge time is not checked', () => {
    expect(prStateFromView({ state: 'MERGED', mergedAt: null })).toEqual({
      state: 'not checked',
      reason: 'pr-view reported the PR merged with no merge time',
    });
    expect(prStateFromView({ state: 'MERGED', mergedAt: 'yesterday' })).toEqual({
      state: 'not checked',
      reason: 'pr-view returned mergedAt "yesterday", not a timestamp',
    });
    expect(prStateFromView({ state: 'closed', mergedAt: 42 })).toEqual({
      state: 'not checked',
      reason: 'pr-view returned mergedAt 42, not a timestamp',
    });
  });

  it('a missing state is not checked', () => {
    expect(prStateFromView({ mergedAt: null })).toEqual({ state: 'not checked', reason: 'pr-view returned no state' });
    expect(prStateFromView({ state: '' })).toEqual({ state: 'not checked', reason: 'pr-view returned no state' });
  });

  it('a state word no forge uses for open, merged or closed is not checked', () => {
    expect(prStateFromView({ state: 'locked' })).toEqual({ state: 'not checked', reason: 'pr-view returned state "locked"' });
  });

  it('a malformed answer is not checked', () => {
    for (const data of [null, [], 'MERGED', 7]) {
      expect(prStateFromView(data)).toEqual({ state: 'not checked', reason: 'pr-view returned something other than a JSON object' });
    }
  });
});

describe('prStateFromLists: membership only, never absence', () => {
  const open = [{ number: 5 }];
  const recent = [{ number: 6, mergedAt: MERGED_AT }, { number: 8 }];

  it('a PR in the open list is open', () => {
    expect(prStateFromLists(5, open, recent)).toEqual({ state: 'open' });
  });

  it('a PR in the merged list is merged at its time', () => {
    expect(prStateFromLists(6, open, recent)).toEqual({ state: 'merged', mergedAt: MERGED_AT });
  });

  it('a PR in both lists is merged: a merge is final, and the open list may predate it', () => {
    expect(prStateFromLists(6, [{ number: 6 }], recent)).toEqual({ state: 'merged', mergedAt: MERGED_AT });
  });

  it('a PR in neither list, or listed merged with no time, is unknown', () => {
    expect(prStateFromLists(7, open, recent)).toBeNull();
    expect(prStateFromLists(8, open, recent)).toBeNull();
    expect(prStateFromLists(5, null, null)).toBeNull();
  });
});

describe('gatePrNumber', () => {
  const history = [{ pr_number: 10 }, { pr_number: 11 }];

  it("a gate's recorded pr wins", () => {
    expect(gatePrNumber('pr', { pr: 10 }, history)).toBe(10);
    expect(gatePrNumber('verify-approval', { pr: 11 }, history)).toBe(11);
  });

  it('a legacy pr gate is tied to the last pr_history entry', () => {
    expect(gatePrNumber('pr', {}, history)).toBe(11);
    expect(gatePrNumber('pr', undefined, history)).toBe(11);
  });

  it('a legacy gate of any other name is tied to no PR', () => {
    expect(gatePrNumber('verify-approval', {}, history)).toBeNull();
  });

  it('a pr gate with no PR anywhere is tied to no PR', () => {
    expect(gatePrNumber('pr', {}, undefined)).toBeNull();
    expect(gatePrNumber('pr', {}, [])).toBeNull();
  });
});

describe('gateEnded: contract 2 (S5)', () => {
  it('the margin is five minutes', () => {
    expect(MERGE_CLOCK_MARGIN_MS).toBe(5 * 60_000);
  });

  it('a verify-approval requested after mergedAt is waiting', () => {
    expect(gateEnded('verify-approval', new Date(Date.parse(MERGED_AT) + 60_000).toISOString(), merged)).toBe(false);
  });

  it('requested 4 minutes before mergedAt, it is waiting', () => {
    expect(gateEnded('verify-approval', minutesBeforeMerge(4), merged)).toBe(false);
  });

  it('requested exactly 5 minutes before, it has ended', () => {
    expect(gateEnded('verify-approval', minutesBeforeMerge(5), merged)).toBe(true);
  });

  it('requested 10 minutes before, it has ended', () => {
    expect(gateEnded('verify-approval', minutesBeforeMerge(10), merged)).toBe(true);
  });

  it('a pr gate with its PR merged has ended at any timing', () => {
    expect(gateEnded('pr', new Date(Date.parse(MERGED_AT) + 3_600_000).toISOString(), merged)).toBe(true);
    expect(gateEnded('pr', minutesBeforeMerge(1), merged)).toBe(true);
    expect(gateEnded('pr', undefined, merged)).toBe(true);
  });

  it('a closed PR ends any gate', () => {
    expect(gateEnded('pr', minutesBeforeMerge(1), { state: 'closed' })).toBe(true);
    expect(gateEnded('verify-approval', new Date().toISOString(), { state: 'closed' })).toBe(true);
  });

  it('an open PR or a read that failed ends none', () => {
    for (const state of [{ state: 'open' }, { state: 'not checked', reason: 'rate-limited' }] as PrState[]) {
      expect(gateEnded('pr', minutesBeforeMerge(60), state)).toBe(false);
      expect(gateEnded('verify-approval', minutesBeforeMerge(60), state)).toBe(false);
    }
  });

  it('a non-pr gate whose request time cannot be read is waiting', () => {
    expect(gateEnded('verify-approval', undefined, merged)).toBe(false);
    expect(gateEnded('verify-approval', 'not a time', merged)).toBe(false);
  });
});

describe('prStateWords', () => {
  it('names the PR and its state, or why it was not checked', () => {
    expect(prStateWords(12, merged)).toBe('PR #12 merged');
    expect(prStateWords(12, { state: 'closed' })).toBe('PR #12 closed');
    expect(prStateWords(12, { state: 'open' })).toBe('PR #12 open');
    expect(prStateWords(12, { state: 'not checked', reason: 'rate-limited' })).toBe('PR state not checked: rate-limited');
  });
});

describe('isFullCommitId', () => {
  it('accepts 40 or 64 lowercase hexadecimal characters only', () => {
    expect(isFullCommitId('0123456789abcdef0123456789abcdef01234567')).toBe(true);
    expect(isFullCommitId('f'.repeat(64))).toBe(true);
    expect(isFullCommitId('F'.repeat(40))).toBe(false);
    expect(isFullCommitId('a'.repeat(39))).toBe(false);
    expect(isFullCommitId('a'.repeat(41))).toBe(false);
    expect(isFullCommitId('abc1234')).toBe(false);
    expect(isFullCommitId(`${'a'.repeat(40)}\n`)).toBe(false);
  });
});

describe('readPrState: the off switch and the test seam', () => {
  afterEach(() => {
    setPrStateReaderForTests(null);
    vi.unstubAllEnvs();
  });

  it('under vitest without the opt-in it reads nothing and says so', async () => {
    vi.stubEnv('CODEV_PORCH_TEST_REAL_IO', '');
    expect(await readPrState(1, { workspaceRoot: os.tmpdir(), cwd: os.tmpdir(), timeoutMs: 1_000 })).toEqual({
      state: 'not checked',
      reason: 'forge reads are off under test',
    });
  });

  it('an injected reader answers in its place', async () => {
    const reader = vi.fn(async () => merged);
    setPrStateReaderForTests(reader);
    expect(await readPrState(3, { workspaceRoot: '/w', cwd: '/c', timeoutMs: 500 })).toEqual(merged);
    expect(reader).toHaveBeenCalledWith(3, { workspaceRoot: '/w', cwd: '/c', timeoutMs: 500 });
  });
});

describe.skipIf(process.platform === 'win32')('readPrState against a local pr-view override', { timeout: 20_000 }, () => {
  let root: string;
  let home: string;

  /** `.codev/config.json` with `forge["pr-view"]` set to `command` (null disables it). */
  function forgeConcept(command: string | null): void {
    fs.mkdirSync(path.join(root, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(root, '.codev', 'config.json'), JSON.stringify({ forge: { 'pr-view': command } }));
  }

  /** A pr-view script answering with `body` (shell), recording the PR number it was asked for. */
  function prViewScript(body: string): string {
    const script = path.join(root, 'pr-view.sh');
    writeShScript(script, `#!/bin/sh\necho "$CODEV_PR_NUMBER" > '${path.join(root, 'asked')}'\n${body}\n`); // not a new executable: its first run is slow on macOS (#2277)
    return script;
  }

  const read = (timeoutMs = 5_000) => readPrState(17, { workspaceRoot: root, cwd: root, timeoutMs });

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-pr-state-')));
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-home-')));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('CODEV_PORCH_TEST_REAL_IO', '1');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('a merged answer is merged, for the PR asked about', async () => {
    forgeConcept(prViewScript(`echo '{"state":"MERGED","mergedAt":"${MERGED_AT}","headRefOid":"${HEAD}"}'`));
    expect(await read()).toEqual({ state: 'merged', mergedAt: MERGED_AT, headSha: HEAD });
    expect(fs.readFileSync(path.join(root, 'asked'), 'utf-8').trim()).toBe('17');
  });

  it('an open answer is open', async () => {
    forgeConcept(prViewScript(`echo '{"state":"OPEN","mergedAt":null}'`));
    expect(await read()).toEqual({ state: 'open' });
  });

  it('an answer with no usable state is not checked, with the reason', async () => {
    forgeConcept(prViewScript(`echo '{"title":"no state here"}'`));
    expect(await read()).toEqual({ state: 'not checked', reason: 'pr-view returned no state' });
  });

  it('a read past its bound is not checked: timed out', async () => {
    forgeConcept(prViewScript('exec sleep 30'));
    const started = Date.now();
    expect(await read(300)).toEqual({ state: 'not checked', reason: 'timed out after 0.3s' });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('a rate-limited read is not checked: rate-limited', async () => {
    forgeConcept(prViewScript(`echo 'GraphQL: API rate limit exceeded for user ID 1.' >&2; exit 1`));
    expect(await read()).toEqual({ state: 'not checked', reason: 'rate-limited' });
  });

  it('a disabled pr-view is not checked: pr-view disabled', async () => {
    forgeConcept(null);
    expect(await read()).toEqual({ state: 'not checked', reason: 'pr-view disabled' });
  });

  it('any other failure is not checked: unavailable, with the first stderr line', async () => {
    forgeConcept(prViewScript(`printf '\\nno such PR: 17\\nmore detail\\n' >&2; exit 1`));
    expect(await read()).toEqual({ state: 'not checked', reason: 'unavailable: no such PR: 17' });
  });

  it('an answer that is not JSON is not checked: unavailable', async () => {
    forgeConcept(prViewScript(`echo 'MERGED'`));
    expect(await read()).toEqual({ state: 'not checked', reason: 'unavailable: pr-view returned no JSON' });
  });

  it('a forge configuration that cannot be read is not checked: unavailable', async () => {
    fs.mkdirSync(path.join(root, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(root, '.codev', 'config.json'), '{ "forge": ');
    const state = await read();
    expect(state.state).toBe('not checked');
    expect(state.state === 'not checked' && state.reason).toMatch(/^unavailable: /);
  });
});
