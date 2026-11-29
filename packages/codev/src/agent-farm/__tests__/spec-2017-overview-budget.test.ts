/**
 * Spec 2017: the overview's spend projection. `projectHourlyForgeCalls` turns the cache's own
 * timings into forge calls per hour for one watched workspace, per budget; `overviewSpendFor`
 * resolves a real workspace's path and budgets into that projection.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  INVALIDATE_DEBOUNCE_MS,
  LIST_TTL_MS,
  SEARCH_TTL_MS,
  USER_TTL_MS,
  overviewSpendFor,
  projectHourlyForgeCalls,
} from '../servers/overview-budget.js';

const GH_FOUR = {
  'pr-list': 'gh',
  'issue-list': 'gh',
  'recently-closed': 'gh',
  'recently-merged': 'gh',
  'user-identity': 'gh:rest',
} as const;

describe('projectHourlyForgeCalls (Spec 2017)', () => {
  it('bundle path: gh 20–60 calls/h, gh REST 1', () => {
    expect(projectHourlyForgeCalls({ mode: 'bundle', bundleBudget: 'gh', identityBudget: 'gh:rest' })).toEqual([
      { budget: 'gh', floor: 20, ceiling: 60 },
      { budget: 'gh:rest', floor: 1, ceiling: 1 },
    ]);
  });

  it('four-call path: gh 52–132 calls/h, gh REST 1', () => {
    expect(projectHourlyForgeCalls({ mode: 'four-calls', budgets: { ...GH_FOUR } })).toEqual([
      { budget: 'gh', floor: 52, ceiling: 132 },
      { budget: 'gh:rest', floor: 1, ceiling: 1 },
    ]);
  });

  it('leaves out a disabled concept: recently-merged null → gh 46–126', () => {
    expect(projectHourlyForgeCalls({ mode: 'four-calls', budgets: { ...GH_FOUR, 'recently-merged': null } })).toEqual([
      { budget: 'gh', floor: 46, ceiling: 126 },
      { budget: 'gh:rest', floor: 1, ceiling: 1 },
    ]);
  });

  it('Linear: gh 26–66, linear 27–67 (identity counted on the linear budget)', () => {
    // Why identity lands on `linear`, not `gh:rest`: linear/user-identity.sh declares
    // `# forge-executable: curl`, curl is one of GENERIC_TRANSPORTS, and a generic transport
    // keys to the provider. Spec scenario 12's 26/66 counted only the four lists; the plan
    // (approved with this figure) counts every overview call per budget, as the spec's
    // success criterion asks. Do not "correct" this back to 26/66.
    expect(projectHourlyForgeCalls({
      mode: 'four-calls',
      budgets: { 'pr-list': 'gh', 'issue-list': 'linear', 'recently-closed': 'linear', 'recently-merged': 'gh', 'user-identity': 'linear' },
    })).toEqual([
      { budget: 'gh', floor: 26, ceiling: 66 },
      { budget: 'linear', floor: 27, ceiling: 67 },
    ]);
  });

  it('is derived from the cache constants', () => {
    const hour = 3_600_000;
    const [gh] = projectHourlyForgeCalls({ mode: 'four-calls', budgets: { ...GH_FOUR } });
    expect(gh.floor).toBe(2 * (hour / LIST_TTL_MS) + 2 * (hour / SEARCH_TTL_MS));
    expect(gh.ceiling).toBe(2 * (hour / INVALIDATE_DEBOUNCE_MS) + 2 * (hour / SEARCH_TTL_MS));
    const [, rest] = projectHourlyForgeCalls({ mode: 'bundle', bundleBudget: 'gh', identityBudget: 'gh:rest' });
    expect(rest.floor).toBe(hour / USER_TTL_MS);
  });

  it('a workspace with every fetch disabled projects no calls', () => {
    expect(projectHourlyForgeCalls({ mode: 'bundle', bundleBudget: null, identityBudget: null })).toEqual([]);
  });
});

describe('overviewSpendFor (Spec 2017)', () => {
  let ws: string;
  beforeEach(() => {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2017-budget-'));
  });
  afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));

  const configure = (forge: Record<string, unknown>) => {
    fs.mkdirSync(path.join(ws, '.codev'));
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ forge }));
  };

  it('github (no config): the bundle path, gh 20–60 and gh REST 1', () => {
    expect(overviewSpendFor(ws)).toEqual({
      path: { mode: 'bundle' },
      rows: [{ budget: 'gh', floor: 20, ceiling: 60 }, { budget: 'gh:rest', floor: 1, ceiling: 1 }],
    });
  });

  it('linear: the four-call path, gh 26–66 and linear 27–67', () => {
    configure({ provider: 'linear' });
    expect(overviewSpendFor(ws)).toEqual({
      path: { mode: 'four-calls', reason: 'overview-bundle not implemented by provider linear', calls: 4 },
      rows: [{ budget: 'gh', floor: 26, ceiling: 66 }, { budget: 'linear', floor: 27, ceiling: 67 }],
    });
  });

  it('gitlab: the four-call path, every call on the glab budget', () => {
    configure({ provider: 'gitlab' });
    expect(overviewSpendFor(ws)).toEqual({
      path: { mode: 'four-calls', reason: 'overview-bundle not implemented by provider gitlab', calls: 4 },
      rows: [{ budget: 'glab', floor: 53, ceiling: 133 }],
    });
  });

  it('a disabled constituent on github: the four-call path, gh 46–126', () => {
    configure({ 'recently-merged': null });
    expect(overviewSpendFor(ws)).toEqual({
      path: { mode: 'four-calls', reason: 'recently-merged customised in project config', calls: 3 },
      rows: [{ budget: 'gh', floor: 46, ceiling: 126 }, { budget: 'gh:rest', floor: 1, ceiling: 1 }],
    });
  });
});
