/**
 * Spec 1229, S14-S16 (test scenarios 16 and 18): `porch repair`'s dry run, and `--apply`, on
 * fixtures.
 *
 * Each case strands records the way porch did before Spec 1229, in a scratch repository
 * (`helpers/real-repo.ts`: a bare `origin` and a clone of it, the checkout the repair runs in).
 * A second clone plays the builders: it cuts each project's branch from `main`, commits the
 * record the PR carries, merges the branch into `main` with `git merge --no-ff`, and then commits
 * the records porch used to write after the merge, pushed to `origin` or to a second remote. The
 * scratch forge (`helpers/scratch-forge.ts`) holds the PRs; its `gh`/`glab`/`tea` traps are first
 * on PATH and every case asserts none ran.
 *
 * What is asserted: each record's outcome and reason; restored bytes equal to the branch's; a
 * synthesised or finished record differing from its source only in `phase` and `context` (plus
 * `verify_skip_reason: not requested` for a verify never asked); the forge and git calls made;
 * and the checkout left as it was (refs, HEAD, FETCH_HEAD, status). For `--apply`: each refusal
 * leaves everything as it was; one commit holds exactly the listed files and is pushed; the
 * printed `pr-create` command, run by `sh`, gives the fake forge the body byte for byte; and once
 * merged, a fresh clone's `porch pending` waits only on the open asks.
 *
 * POSIX only: the forge's concepts are `sh` scripts.
 */

import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import * as yaml from 'js-yaml';
import { cli, pending } from '../index.js';
import {
  applyRepair, builderBranchStem, formatRepairApplied, formatRepairPlan, isProjectBranch, planRepair, PR_BODY_MAX_CHARS, RepairRefusedError,
  VERIFY_UNDER_WAY_DAYS,
  type RepairEntry, type RepairOutcome, type RepairPlan,
} from '../repair.js';
import { STATE_YAML_OPTIONS } from '../state.js';
import { setPrStateReaderForTests } from '../../../lib/pr-state-read.js';
import { REAL_GIT } from '../../check/__tests__/helpers/git-fixture.js';
import { useRealRepo, type RealRepo } from './helpers/real-repo.js';
import { createScratchForge, type ScratchForge } from './helpers/scratch-forge.js';
import { printedForgeEnvNotes } from '../../../lib/forge-printed-env.js';

const UNREAD_SECRET = 'tok-SECRET-repair-1229';
const REPO = path.resolve(__dirname, '../../../../../../');
const PROTOCOLS = ['bugfix', 'air', 'pir', 'spir'] as const;

const STARTED = '2026-07-01T09:00:00.000Z';
const REQUESTED = '2026-07-20T09:00:00.000Z';
/** The day every PR merges. */
const MERGED_AT = '2026-07-22T12:00:00Z';
/** Commits before the merge, and the records written after it. */
const BEFORE_MERGE = '2026-07-22T11:00:00Z';
const AFTER_MERGE = '2026-07-22T13:00:00Z';
const LATER = '2026-07-23T09:00:00Z';

/** A status.yaml as porch writes it. */
function record(id: string, protocol: string, phase: string, gates: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return yaml.dump({
    id,
    title: 'repair-fixture',
    protocol,
    phase,
    plan_phases: [],
    current_plan_phase: null,
    gates,
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: STARTED,
    updated_at: REQUESTED,
    ...extra,
  }, STATE_YAML_OPTIONS);
}

const requested = (extra: Record<string, unknown> = {}) => ({ status: 'pending', requested_at: REQUESTED, ...extra });
const approved = (extra: Record<string, unknown> = {}) => ({ status: 'approved', requested_at: REQUESTED, approved_at: BEFORE_MERGE, ...extra });

/** Overrides of the scratch forge's concepts, as `sh` scripts wrapping its own. */
interface ForgeWrappers {
  /** PR numbers whose `pr-view` fails with a server error. */
  failView?: number[];
  /** PR numbers `recently-merged` leaves out, as a list capped at 1,000 would. */
  hideFromMergedList?: number[];
  /** `pr-search` answers every query with GitHub's rate-limit error. */
  rateLimitSearch?: boolean;
}

function wrap(forge: ScratchForge, concept: string, body: string): void {
  const script = path.join(forge.dir, `${concept}-wrapped.sh`);
  fs.writeFileSync(script, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  forge.config[concept] = script;
}

/** The shipped protocols and the forge's configuration on `main`, pushed; the forge read through the scratch forge. */
function setUp(repo: RealRepo, wrappers: ForgeWrappers = {}): ScratchForge {
  const forge = createScratchForge(repo.root, repo.origin);
  const own = { ...forge.config };
  if (wrappers.failView) {
    const cases = wrappers.failView.map((n) => `"${n}"`).join('|');
    wrap(forge, 'pr-view', `case "$CODEV_PR_NUMBER" in ${cases}) echo "fake forge: server error" >&2; exit 1;; esac\nexec ${own['pr-view']}`);
  }
  if (wrappers.hideFromMergedList) {
    const filter = `let s="";process.stdin.on("data",(d)=>{s+=d}).on("end",()=>{const hide=${JSON.stringify(wrappers.hideFromMergedList)};process.stdout.write(JSON.stringify(JSON.parse(s).filter((p)=>!hide.includes(p.number))))})`;
    wrap(forge, 'recently-merged', `${own['recently-merged']} | "${process.execPath}" -e '${filter}'`);
  }
  if (wrappers.rateLimitSearch) {
    wrap(forge, 'pr-search', 'echo "GraphQL: API rate limit exceeded for user ID 1." >&2\nexit 1');
  }
  const files: Record<string, string> = {};
  for (const name of PROTOCOLS) {
    files[`codev/protocols/${name}/protocol.json`] = fs.readFileSync(path.join(REPO, 'codev-skeleton/protocols', name, 'protocol.json'), 'utf-8');
  }
  // An adopter's own forge key, read by no concept: its value must never be printed (Spec 1229).
  files['.codev/config.json'] = JSON.stringify({ forge: { ...forge.config, 'api-token': UNREAD_SECRET }, porch: { consultation: { models: 'none' } } }, null, 2);
  repo.commit(repo.checkout, files, 'shipped protocols and the scratch forge');
  repo.git(repo.checkout, 'push', '-q', 'origin', 'main');
  vi.stubEnv('PATH', `${forge.trapBin}${path.delimiter}${process.env.PATH ?? ''}`);
  setPrStateReaderForTests(null);
  return forge;
}

/** A record written after the merge, and the remotes its branch is pushed to. */
interface AfterMerge {
  content: string;
  at: string;
  remotes: string[];
}

interface Strand {
  dir: string;
  branch: string;
  /** The record the PR carries to `main`. */
  base: string;
  pr: number;
  after?: AfterMerge[];
  /** The forge deletes the branch on `origin` once everything is pushed. */
  deleteOnOrigin?: boolean;
  /** The forge's merge time; MERGED_AT when absent. */
  mergedAt?: string;
}

/** The builders' clone: cuts branches, merges them into `main`, pushes the records after the merge. */
class Builders {
  readonly dir: string;

  constructor(private readonly repo: RealRepo, private readonly forge: ScratchForge, remotes: Record<string, string> = {}) {
    this.dir = path.join(repo.root, 'builders');
    repo.git(repo.root, 'clone', '-q', repo.origin, this.dir);
    for (const [name, url] of Object.entries(remotes)) repo.git(this.dir, 'remote', 'add', name, url);
  }

  /** Git with the author and committer dates set to `at`. */
  gitAt(at: string, ...args: string[]): string {
    return execFileSync(REAL_GIT, args, {
      cwd: this.dir,
      env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }

  commitAt(at: string, files: Record<string, string>, message: string): string {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(this.dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(this.dir, rel), content);
      this.repo.git(this.dir, 'add', '--', rel);
    }
    this.gitAt(at, 'commit', '-q', '-m', message);
    return this.gitAt(at, 'rev-parse', 'HEAD');
  }

  private onMain(): void {
    this.repo.git(this.dir, 'switch', '-q', 'main');
    this.repo.git(this.dir, 'pull', '-q', '--ff-only', 'origin', 'main');
  }

  /** Records committed straight on `main` (projects whose PR never merged, or have none). */
  onBase(files: Record<string, string>): void {
    this.onMain();
    this.commitAt(BEFORE_MERGE, files, 'records on main');
    this.repo.git(this.dir, 'push', '-q', 'origin', 'main');
  }

  /**
   * Force-push `branch` on origin to a commit that does not descend from what was merged: cut
   * from `main`'s first commit, holding `content` at `file`.
   */
  unrelatedTip(branch: string, file: string, content: string): void {
    const first = this.repo.git(this.dir, 'rev-list', '--max-parents=0', 'main').trim();
    this.repo.git(this.dir, 'switch', '-q', '-c', `${branch}-reused`, first);
    this.commitAt(LATER, { [file]: content }, 'an unrelated commit on a reused branch name');
    this.repo.git(this.dir, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
    this.repo.git(this.dir, 'switch', '-q', 'main');
  }

  /** A project whose PR merged with `base`, then records written after the merge. Returns the merged head. */
  strand(s: Strand): string {
    const file = `codev/projects/${s.dir}/status.yaml`;
    this.onMain();
    this.repo.git(this.dir, 'switch', '-q', '-c', s.branch);
    const head = this.commitAt(BEFORE_MERGE, { [file]: s.base }, `${s.dir}: the record the PR carries`);
    this.repo.git(this.dir, 'push', '-q', 'origin', s.branch);
    this.repo.git(this.dir, 'switch', '-q', 'main');
    this.gitAt(MERGED_AT, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${s.pr} from ${s.branch}`, s.branch);
    this.repo.git(this.dir, 'push', '-q', 'origin', 'main');
    const mergeCommit = this.gitAt(MERGED_AT, 'rev-parse', 'HEAD');
    this.repo.git(this.dir, 'switch', '-q', s.branch);
    for (const a of s.after ?? []) {
      this.commitAt(a.at, { [file]: a.content }, `${s.dir}: a record written after the merge`);
      for (const remote of a.remotes) this.repo.git(this.dir, 'push', '-q', remote, s.branch);
    }
    this.repo.git(this.dir, 'switch', '-q', 'main');
    if (s.deleteOnOrigin) this.repo.git(this.dir, 'push', '-q', 'origin', '--delete', s.branch);
    this.forge.addPr({ number: s.pr, headRefName: s.branch, state: 'MERGED', mergedAt: s.mergedAt ?? MERGED_AT, mergedHeadOid: head, mergeCommit });
    return head;
  }
}

/** Everything a dry run must leave as it was. */
function snapshot(repo: RealRepo, checkout = repo.checkout) {
  const gitDir = path.resolve(checkout, repo.git(checkout, 'rev-parse', '--git-dir').trim());
  const fetchHead = path.join(gitDir, 'FETCH_HEAD');
  return {
    refs: repo.git(checkout, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)'),
    head: fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf-8'),
    fetchHead: fs.existsSync(fetchHead) ? fs.readFileSync(fetchHead, 'utf-8') : null,
    status: repo.git(checkout, '--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all'),
  };
}

function entry(plan: RepairPlan, dir: string): RepairEntry {
  const found = plan.entries.find((e) => e.dir === dir);
  if (!found) throw new Error(`no entry for ${dir}; entries: ${plan.entries.map((e) => e.dir).join(', ')}`);
  return found;
}

function outcome<K extends RepairOutcome['kind']>(plan: RepairPlan, dir: string, kind: K): Extract<RepairOutcome, { kind: K }> {
  const o = entry(plan, dir).outcome;
  expect(o.kind, `${dir}: ${JSON.stringify(o.kind === 'left alone' ? o.reason : o.kind)}`).toBe(kind);
  return o as Extract<RepairOutcome, { kind: K }>;
}

function leftAlone(plan: RepairPlan, dir: string): string {
  return outcome(plan, dir, 'left alone').reason;
}

describe('builderBranchStem and isProjectBranch', () => {
  it('names the branch afx spawn cut, and matches it exactly or with a dash suffix', () => {
    expect(builderBranchStem('spir', '1229')).toBe('builder/spir-1229');
    expect(builderBranchStem('bugfix', 'bugfix-1224')).toBe('builder/bugfix-1224');
    expect(builderBranchStem('spir', '0120')).toBe('builder/spir-120');
    expect(isProjectBranch('builder/bugfix-12', 'builder/bugfix-12')).toBe(true);
    expect(isProjectBranch('builder/bugfix-12-fix-the-thing', 'builder/bugfix-12')).toBe(true);
    expect(isProjectBranch('builder/bugfix-123', 'builder/bugfix-12')).toBe(false);
  });
});

describe('planRepair outside the real-IO opt-in', () => {
  it('refuses: its git and forge reads are off under test', async () => {
    await expect(planRepair(process.cwd())).rejects.toThrow(/off under test without CODEV_PORCH_TEST_REAL_IO=1/);
  });
});

describe.skipIf(process.platform === 'win32')('porch repair dry run (Spec 1229, S14, scenario 16)', () => {
  const getRepo = useRealRepo();

  it('lists every stranded record with the right outcome, and changes nothing', async () => {
    const repo = getRepo();
    const forge = setUp(repo, { failView: [22], hideFromMergedList: [23] });
    const fork = repo.addRemote('fork');
    const b = new Builders(repo, forge, { fork });

    // 201: the records after the merge on origin; restored byte for byte.
    const done201 = record('bugfix-201', 'bugfix', 'verified', { pr: approved({ pr: 11 }) });
    b.strand({
      dir: 'bugfix-201-origin-record', branch: 'builder/bugfix-201', pr: 11,
      base: record('bugfix-201', 'bugfix', 'pr', { pr: requested({ pr: 11 }) }),
      after: [
        { content: record('bugfix-201', 'bugfix', 'pr', { pr: approved({ pr: 11 }) }), at: AFTER_MERGE, remotes: ['origin'] },
        { content: done201, at: LATER, remotes: ['origin'] },
      ],
    });

    // 202: a legacy record (PR only in pr_history); the record after the merge only on the fork,
    // and the branch deleted on origin.
    const history202 = { pr_history: [{ phase: 'pr', pr_number: 12, branch: 'builder/air-202', created_at: REQUESTED }] };
    const done202 = record('202', 'air', 'verified', { pr: approved() }, history202);
    b.strand({
      dir: '202-fork-record', branch: 'builder/air-202', pr: 12,
      base: record('202', 'air', 'pr', { pr: requested() }, history202),
      after: [{ content: done202, at: AFTER_MERGE, remotes: ['fork'] }],
      deleteOnOrigin: true,
    });

    // 203: the branch's newest record is at an earlier phase than the base's: left alone.
    b.strand({
      dir: '203-invalid-record', branch: 'builder/pir-203', pr: 13,
      base: record('203', 'pir', 'review', { 'plan-approval': approved(), 'dev-approval': approved(), pr: requested({ pr: 13 }) }),
      after: [{ content: record('203', 'pir', 'implement', { 'plan-approval': approved() }), at: AFTER_MERGE, remotes: ['origin'] }],
    });

    // 204: a legacy SPIR whose verify-approval was requested after the merge and never decided.
    const gates204 = { 'spec-approval': approved(), 'plan-approval': approved(), pr: approved({ pr: 14 }) };
    const asked204 = record('204', 'spir', 'verify', { ...gates204, 'verify-approval': { status: 'pending', requested_at: AFTER_MERGE } });
    b.strand({
      dir: '204-open-verify-ask', branch: 'builder/spir-204', pr: 14,
      base: record('204', 'spir', 'review', { ...gates204, 'verify-approval': { status: 'pending' } }),
      after: [{ content: asked204, at: AFTER_MERGE, remotes: ['origin'] }],
    });

    // 205: no PR in the file, a slugged branch, deleted after the merge: synthesised.
    const base205 = record('bugfix-205', 'bugfix', 'pr', { pr: requested() });
    b.strand({ dir: 'bugfix-205-no-branch', branch: 'builder/bugfix-205-fix-the-thing', pr: 15, base: base205, deleteOnOrigin: true });

    // 213: as 205, but the merged list leaves the PR out, so pr-search finds it.
    const base213 = record('bugfix-213', 'bugfix', 'pr', { pr: requested() });
    b.strand({ dir: 'bugfix-213-found-by-search', branch: 'builder/bugfix-213', pr: 23, base: base213, deleteOnOrigin: true });

    // 217: the branch kept on origin, but nothing recorded after the merge: synthesised.
    const base217 = record('bugfix-217', 'bugfix', 'pr', { pr: requested({ pr: 27 }) });
    b.strand({ dir: 'bugfix-217-branch-at-merge', branch: 'builder/bugfix-217', pr: 27, base: base217 });

    // 218: the branch name reused after the merge, its tip not descending from the merged head:
    // that record is no repair of this project, so it is synthesised.
    const base218 = record('bugfix-218', 'bugfix', 'pr', { pr: requested({ pr: 28 }) });
    b.strand({ dir: 'bugfix-218-reused-branch', branch: 'builder/bugfix-218', pr: 28, base: base218 });
    b.unrelatedTip('builder/bugfix-218', 'codev/projects/bugfix-218-reused-branch/status.yaml',
      record('bugfix-218', 'bugfix', 'verified', { pr: approved({ pr: 28 }) }));

    // 219: an older record on origin (fetched), a newer one on the fork (not fetched): the newest wins.
    const older219 = record('219', 'air', 'pr', { pr: approved({ pr: 30 }) });
    const newer219 = record('219', 'air', 'verified', { pr: approved({ pr: 30 }) });
    b.strand({
      dir: '219-newest-wins', branch: 'builder/air-219', pr: 30,
      base: record('219', 'air', 'pr', { pr: requested({ pr: 30 }) }),
      after: [
        { content: older219, at: AFTER_MERGE, remotes: ['origin', 'fork'] },
        { content: newer219, at: LATER, remotes: ['fork'] },
      ],
    });

    // 210: merged, but a worktree has the PR's branch checked out.
    b.strand({
      dir: 'bugfix-210-branch-checked-out', branch: 'builder/bugfix-210', pr: 20,
      base: record('bugfix-210', 'bugfix', 'pr', { pr: requested({ pr: 20 }) }),
    });

    // 212: merged, but pr-view fails for it.
    b.strand({
      dir: '212-view-fails', branch: 'builder/pir-212', pr: 22,
      base: record('212', 'pir', 'review', { 'plan-approval': approved(), 'dev-approval': approved(), pr: requested({ pr: 22 }) }),
    });

    const someCommit = repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
    forge.addPr({ number: 16, headRefName: 'builder/air-206', state: 'OPEN' });
    forge.addPr({ number: 17, headRefName: 'builder/air-207', state: 'CLOSED' });
    // 209: a pr gate naming no PR, and two merged PRs from the branch. No PR is tied, so the gate
    // is never taken as decided by either: the project is left alone and both are named.
    forge.addPr({ number: 19, headRefName: 'builder/bugfix-209', state: 'MERGED', mergedAt: MERGED_AT, mergedHeadOid: someCommit });
    forge.addPr({ number: 29, headRefName: 'builder/bugfix-209-again', state: 'MERGED', mergedAt: MERGED_AT, mergedHeadOid: someCommit });
    forge.addPr({ number: 21, headRefName: 'builder/air-211', state: 'MERGED', mergedAt: MERGED_AT, mergedHeadOid: someCommit });
    forge.addPr({ number: 24, headRefName: 'builder/spir-214', state: 'MERGED', mergedAt: MERGED_AT, mergedHeadOid: someCommit });
    b.onBase({
      'codev/projects/206-open-pr/status.yaml': record('206', 'air', 'pr', { pr: requested({ pr: 16 }) }),
      'codev/projects/207-closed-pr/status.yaml': record('207', 'air', 'pr', { pr: requested() }, {
        pr_history: [{ phase: 'pr', pr_number: 17, branch: 'builder/air-207', created_at: REQUESTED }],
      }),
      'codev/projects/bugfix-208-no-pr/status.yaml': record('bugfix-208', 'bugfix', 'pr', { pr: requested() }),
      'codev/projects/bugfix-209-two-prs/status.yaml': record('bugfix-209', 'bugfix', 'pr', { pr: requested() }),
      'codev/projects/211-builder-worktree/status.yaml': record('211', 'air', 'pr', { pr: requested({ pr: 21 }) }),
      'codev/projects/214-checkpoint-pr/status.yaml': record('214', 'spir', 'implement', { 'spec-approval': approved(), 'plan-approval': approved() }, {
        pr_history: [{ phase: 'specify', pr_number: 24, branch: 'builder/spir-214', created_at: REQUESTED }],
      }),
      'codev/projects/215-unreadable/status.yaml': 'id: [\n',
      'codev/projects/216-finished/status.yaml': record('216', 'air', 'verified', { pr: approved() }),
    });

    // The checkout: main pulled, origin fetched (so origin's branches have tracking refs), the
    // fork never fetched; one worktree on 210's branch, one builder worktree for 211.
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    repo.git(repo.checkout, 'fetch', '-q', 'origin');
    const wt210 = path.join(repo.root, 'wt-210');
    repo.git(repo.checkout, 'worktree', 'add', '-q', '-b', 'builder/bugfix-210', wt210, 'origin/builder/bugfix-210');
    const wt211 = path.join(repo.root, 'elsewhere', '.builders', 'air-211');
    repo.git(repo.checkout, 'worktree', 'add', '-q', '--detach', wt211);

    const before = snapshot(repo);
    const plan = await planRepair(repo.checkout);
    expect(snapshot(repo)).toEqual(before);
    expect(forge.forgeCliCalls()).toEqual([]);

    const restored201 = outcome(plan, 'bugfix-201-origin-record', 'restore');
    expect(restored201.content.toString('utf-8')).toBe(done201);
    expect(restored201.source).toBe('builder/bugfix-201 on origin');
    expect(restored201.phase).toBe('verified');
    expect(restored201.stillWaiting).toEqual([]);
    expect(entry(plan, 'bugfix-201-origin-record').pr).toEqual({ number: 11, from: 'the file', mergedAt: MERGED_AT });

    const restored202 = outcome(plan, '202-fork-record', 'restore');
    expect(restored202.content.toString('utf-8')).toBe(done202);
    expect(restored202.source).toBe('builder/air-202 on fork');
    expect(entry(plan, '202-fork-record').pr?.number).toBe(12);

    expect(leftAlone(plan, '203-invalid-record')).toMatch(/is at implement, earlier than the base's review/);

    const restored204 = outcome(plan, '204-open-verify-ask', 'restore');
    expect(restored204.content.toString('utf-8')).toBe(asked204);
    expect(restored204.phase).toBe('verify');
    expect(restored204.stillWaiting).toEqual(['verify-approval']);

    for (const [dir, base, pr, from] of [
      ['bugfix-205-no-branch', base205, 15, 'recently-merged'],
      ['bugfix-213-found-by-search', base213, 23, 'pr-search'],
    ] as const) {
      const synthesised = outcome(plan, dir, 'synthesise');
      const line = `PR #${pr} merged ${MERGED_AT}; no later record found (porch repair)`;
      expect(synthesised.repairLine).toBe(line);
      expect(entry(plan, dir).pr).toEqual({ number: pr, from, mergedAt: MERGED_AT });
      // Only phase and context.repair differ; gates and everything else as the base has them.
      expect(yaml.load(synthesised.content.toString('utf-8'))).toEqual({
        ...(yaml.load(base) as Record<string, unknown>),
        phase: 'verified',
        context: { repair: line },
      });
    }

    for (const [dir, base, pr] of [['bugfix-217-branch-at-merge', base217, 27], ['bugfix-218-reused-branch', base218, 28]] as const) {
      const synthesised = outcome(plan, dir, 'synthesise');
      expect(yaml.load(synthesised.content.toString('utf-8'))).toEqual({
        ...(yaml.load(base) as Record<string, unknown>),
        phase: 'verified',
        context: { repair: `PR #${pr} merged ${MERGED_AT}; no later record found (porch repair)` },
      });
    }

    const restored219 = outcome(plan, '219-newest-wins', 'restore');
    expect(restored219.content.toString('utf-8')).toBe(newer219);
    expect(restored219.source).toBe('builder/air-219 on fork');
    expect(restored219.committedAt).toBe('2026-07-23T09:00:00Z');

    expect(leftAlone(plan, '206-open-pr')).toBe('PR #16 is open');
    expect(leftAlone(plan, '207-closed-pr')).toBe('PR #17 was closed without merging');
    expect(leftAlone(plan, 'bugfix-208-no-pr')).toBe('no merged PR found from builder/bugfix-208');
    expect(leftAlone(plan, 'bugfix-209-two-prs')).toBe('several merged PRs from builder/bugfix-209: #19, #29');
    expect(leftAlone(plan, 'bugfix-210-branch-checked-out')).toBe(`a live worktree: ${wt210} has builder/bugfix-210 checked out`);
    expect(leftAlone(plan, '211-builder-worktree')).toBe(`a live worktree: ${wt211}`);
    expect(leftAlone(plan, '212-view-fails')).toBe('forge read failure (PR #22: unavailable: fake forge: server error)');
    expect(leftAlone(plan, '214-checkpoint-pr')).toBe(
      'PR #24 merged while the file is at implement, before review, where the merge is decided: whether it ended the project is for a human (it may be a checkpoint PR)',
    );
    expect(leftAlone(plan, '215-unreadable')).toMatch(/^status\.yaml does not parse: /);

    expect(plan.entries.map((e) => e.dir)).not.toContain('216-finished');
    expect(plan.scanned).toBe(19);
    expect(plan.terminal).toBe(1);
    expect(plan.entries).toHaveLength(18);
    // One list; a search for each project neither the file nor the list matched (208, 213); one
    // view per PR tied to a project past the worktree check (209's two candidates are never viewed).
    expect(plan.forgeCalls).toEqual({ recentlyMerged: 1, prView: 14, prSearch: 2, prSearchSkipped: 0 });
    // Each remote listed once; the fork's copies of 202's and 219's branches fetched, objects only.
    expect(plan.gitCalls).toEqual({ lsRemote: 2, fetch: 2 });

    // eslint-disable-next-line no-control-regex
    const listing = formatRepairPlan(plan).join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    expect(listing).toContain(`${repo.checkout}: 19 records, 1 terminal, 18 not terminal.`);
    expect(listing).toContain('Restore the newest branch record (4):');
    expect(listing).toContain('Restored and finished: no open ask (0):');
    expect(listing).toContain('Write a terminal record (4):');
    expect(listing).toContain('Left alone (10):');
    expect(listing).toMatch(
      /\n {2}204-open-verify-ask {2}\(spir 204, review\) → verify\n {4}PR #14 merged 2026-07-22T12:00:00Z \(PR from the file\)\n {4}source: builder\/spir-204 on origin @ [0-9a-f]{10}, committed 2026-07-22T13:00:00Z; restored byte for byte\n {4}still waiting after the restore: verify-approval\n/,
    );
    expect(listing).toContain(
      '  bugfix-213-found-by-search  (bugfix bugfix-213, pr) → verified\n' +
      '    PR #23 merged 2026-07-22T12:00:00Z (PR from pr-search)\n' +
      '    source: no later record on any remote; phase: verified, context.repair: "PR #23 merged 2026-07-22T12:00:00Z; no later record found (porch repair)"\n',
    );
    expect(listing).toContain('  206-open-pr  (air 206, pr): PR #16 is open\n');
    expect(listing).toContain('Forge calls made: 1 recently-merged, 14 pr-view, 2 pr-search.');
    expect(listing).toContain('Git: 2 ls-remote, 2 fetches of branch objects (no ref moved).');
    expect(plan.unreadableRemotes).toEqual([]);

    // The restored ask shows as waiting once the restored file is in place.
    fs.writeFileSync(path.join(repo.checkout, entry(plan, '204-open-verify-ask').file), restored204.content);
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(' ')); });
    try {
      await pending(repo.checkout);
    } finally {
      log.mockRestore();
    }
    // eslint-disable-next-line no-control-regex
    const text = printed.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    expect(text).toMatch(/204 — repair-fixture\n\s+phase: verify {2}gate: verify-approval/);
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 60_000);

  it('leaves alone every record whose branch copy, PR answer, protocol or phase fails a check', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    const strandWith = (n: number, dir: string, after: string | null): void => {
      const id = `bugfix-${n}`;
      const file = `codev/projects/${dir}/status.yaml`;
      b.strand({
        dir, branch: `builder/bugfix-${n}`, pr: n,
        base: record(id, 'bugfix', 'pr', { pr: requested({ pr: n }) }),
        after: after === null ? [] : [{ content: after, at: AFTER_MERGE, remotes: ['origin'] }],
      });
      if (after === null) {
        // The record removed on the branch after the merge.
        b.gitAt(AFTER_MERGE, 'switch', '-q', `builder/bugfix-${n}`);
        b.gitAt(AFTER_MERGE, 'rm', '-q', '--', file);
        b.gitAt(AFTER_MERGE, 'commit', '-q', '-m', 'the record removed');
        b.gitAt(AFTER_MERGE, 'push', '-q', 'origin', `builder/bugfix-${n}`);
        b.gitAt(AFTER_MERGE, 'switch', '-q', 'main');
      }
    };
    strandWith(501, 'bugfix-501-other-id', record('bugfix-999', 'bugfix', 'verified', { pr: approved() }));
    strandWith(502, 'bugfix-502-other-protocol', record('bugfix-502', 'air', 'verified', { pr: approved() }));
    strandWith(503, 'bugfix-503-unknown-phase', record('bugfix-503', 'bugfix', 'shipping', { pr: approved() }));
    strandWith(504, 'bugfix-504-unparseable', 'phase: [\n');
    strandWith(505, 'bugfix-505-file-removed', null);
    forge.addPr({ number: 506, headRefName: 'builder/bugfix-506', state: 'MERGED', mergedAt: MERGED_AT, mergedHeadOid: null });
    b.onBase({
      'codev/projects/bugfix-506-no-head/status.yaml': record('bugfix-506', 'bugfix', 'pr', { pr: requested({ pr: 506 }) }),
      'codev/projects/507-unknown-protocol/status.yaml': record('507', 'no-such-protocol', 'pr', { pr: requested({ pr: 507 }) }),
      'codev/projects/bugfix-508-unknown-base-phase/status.yaml': record('bugfix-508', 'bugfix', 'shipping', { pr: requested({ pr: 508 }) }),
    });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    repo.git(repo.checkout, 'fetch', '-q', 'origin');

    const before = snapshot(repo);
    const plan = await planRepair(repo.checkout);
    expect(snapshot(repo)).toEqual(before);

    const at = (n: number) => new RegExp(`^the branch record builder/bugfix-${n} on origin @ [0-9a-f]{10} `);
    expect(leftAlone(plan, 'bugfix-501-other-id')).toMatch(at(501));
    expect(leftAlone(plan, 'bugfix-501-other-id')).toMatch(/names id bugfix-999, not bugfix-501$/);
    expect(leftAlone(plan, 'bugfix-502-other-protocol')).toMatch(/names protocol air, not bugfix$/);
    expect(leftAlone(plan, 'bugfix-503-unknown-phase')).toMatch(/is at shipping, not a bugfix phase$/);
    expect(leftAlone(plan, 'bugfix-504-unparseable')).toMatch(/ does not parse: /);
    expect(leftAlone(plan, 'bugfix-505-file-removed')).toMatch(
      /^the newest branch record \(builder\/bugfix-505 on origin @ [0-9a-f]{10}\) has no codev\/projects\/bugfix-505-file-removed\/status\.yaml$/,
    );
    expect(leftAlone(plan, 'bugfix-506-no-head')).toBe('forge read failure (pr-view named no head commit for merged PR #506)');
    expect(leftAlone(plan, '507-unknown-protocol')).toMatch(/^protocol no-such-protocol could not be loaded: /);
    expect(leftAlone(plan, 'bugfix-508-unknown-base-phase')).toBe("phase shipping is not one of bugfix's phases");
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 30_000);

  it('finishes a branch record holding no open ask, restores one that holds one, and never writes over a base edited after the merge', async () => {
    const repo = getRepo();
    const forge = setUp(repo, { hideFromMergedList: [87] });
    const b = new Builders(repo, forge);
    const file = (dir: string) => `codev/projects/${dir}/status.yaml`;
    const spirGates = (pr: number) => ({ 'spec-approval': approved(), 'plan-approval': approved(), pr: approved({ pr }) });
    const notAsked = { status: 'pending' };
    const askedAfterMerge = { status: 'pending', requested_at: AFTER_MERGE };

    // 701: verify entered after the merge, verify-approval never asked: finished, skip recorded.
    const verify701 = record('701', 'spir', 'verify', { ...spirGates(71), 'verify-approval': notAsked });
    b.strand({
      dir: '701-verify-never-asked', branch: 'builder/spir-701', pr: 71,
      base: record('701', 'spir', 'review', { ...spirGates(71), pr: requested({ pr: 71 }), 'verify-approval': notAsked }),
      after: [{ content: verify701, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 702: every gate approved, still at review: finished.
    const pirGates = { 'plan-approval': approved(), 'dev-approval': approved() };
    const approved702 = record('702', 'pir', 'review', { ...pirGates, pr: approved({ pr: 72 }) });
    b.strand({
      dir: '702-all-approved', branch: 'builder/pir-702', pr: 72,
      base: record('702', 'pir', 'review', { ...pirGates, pr: requested({ pr: 72 }) }),
      after: [{ content: approved702, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 703: the pr gate still requested on the branch, its PR merged: no open ask, finished.
    const later703 = record('703', 'air', 'pr', { pr: requested({ pr: 73 }) }, { updated_at: AFTER_MERGE });
    b.strand({
      dir: '703-pr-gate-merged', branch: 'builder/air-703', pr: 73,
      base: record('703', 'air', 'pr', { pr: requested({ pr: 73 }) }),
      after: [{ content: later703, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 704: verify-approval asked after the merge and never decided: restored, NOT finished.
    const asked704 = record('704', 'spir', 'verify', { ...spirGates(74), 'verify-approval': askedAfterMerge });
    b.strand({
      dir: '704-open-verify-ask', branch: 'builder/spir-704', pr: 74,
      base: record('704', 'spir', 'review', { ...spirGates(74), pr: requested({ pr: 74 }), 'verify-approval': notAsked }),
      after: [{ content: asked704, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 705: the branch kept at the merged head; the base's copy marked approved by hand afterwards.
    // Nothing was recorded after the merge, so the base's own copy is finished, edit kept.
    b.strand({
      dir: '705-edited-on-base', branch: 'builder/spir-705', pr: 75,
      base: record('705', 'spir', 'review', { ...spirGates(75), pr: requested({ pr: 75 }) }),
    });
    const edited705 = record('705', 'spir', 'review', spirGates(75));
    // 706: the base's copy changed after the merge to something the branch never held, and the
    // branch has a later record: writing it would drop the base's change.
    b.strand({
      dir: '706-edited-on-base-and-branch', branch: 'builder/air-706', pr: 76,
      base: record('706', 'air', 'pr', { pr: requested({ pr: 76 }) }),
      after: [{ content: record('706', 'air', 'verified', { pr: approved({ pr: 76 }) }), at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 707: the base holds a branch record restored by hand (#1228); the branch's newer one wins.
    const mid707 = record('707', 'spir', 'verify', { ...spirGates(77), 'verify-approval': approved() });
    const done707 = record('707', 'spir', 'verified', { ...spirGates(77), 'verify-approval': approved() });
    b.strand({
      dir: '707-hand-restored', branch: 'builder/spir-707', pr: 77,
      base: record('707', 'spir', 'review', { ...spirGates(77), pr: requested({ pr: 77 }) }),
      after: [{ content: mid707, at: AFTER_MERGE, remotes: ['origin'] }, { content: done707, at: LATER, remotes: ['origin'] }],
    });
    // 708: the base already holds the newest record, which waits: nothing to write.
    const asked708 = record('708', 'spir', 'verify', { ...spirGates(78), 'verify-approval': askedAfterMerge });
    b.strand({
      dir: '708-base-holds-open-ask', branch: 'builder/spir-708', pr: 78,
      base: record('708', 'spir', 'review', { ...spirGates(78), pr: requested({ pr: 78 }) }),
      after: [{ content: asked708, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 709: the base already holds the newest record, with no open ask: finished. Its
    // spec-approval, requested and pending at an earlier phase, is stale by porch pending's rule.
    const verify709 = record('709', 'spir', 'verify', { ...spirGates(79), 'spec-approval': requested(), 'verify-approval': notAsked });
    b.strand({
      dir: '709-base-holds-no-ask', branch: 'builder/spir-709', pr: 79,
      base: record('709', 'spir', 'review', { ...spirGates(79), pr: requested({ pr: 79 }) }),
      after: [{ content: verify709, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 710: the branch's pr gate names a follow-on PR nobody read; 711: a status porch never writes.
    b.strand({
      dir: '710-other-pr', branch: 'builder/air-710', pr: 80,
      base: record('710', 'air', 'pr', { pr: requested({ pr: 80 }) }),
      after: [{ content: record('710', 'air', 'pr', { pr: requested({ pr: 81 }) }), at: AFTER_MERGE, remotes: ['origin'] }],
    });
    b.strand({
      dir: '711-unknown-status', branch: 'builder/air-711', pr: 82,
      base: record('711', 'air', 'pr', { pr: requested({ pr: 82 }) }),
      after: [{ content: record('711', 'air', 'pr', { pr: { status: 'rejected', requested_at: REQUESTED, pr: 82 } }), at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 712: finished on the branch with verify skipped, the gate still requested: restored, and
    // nothing waits (porch pending hides a finished project's gates).
    const done712 = record('712', 'spir', 'verified', { ...spirGates(83), 'verify-approval': askedAfterMerge }, {
      context: { verify_skip_reason: 'docs only' },
    });
    b.strand({
      dir: '712-finished-skip', branch: 'builder/spir-712', pr: 83,
      base: record('712', 'spir', 'review', { ...spirGates(83), pr: requested({ pr: 83 }) }),
      after: [{ content: done712, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 713: the architect asked for verify (verify --ask) and nobody decided: open, restored.
    const asked713 = record('713', 'spir', 'verify', { ...spirGates(84), 'verify-approval': notAsked }, {
      context: { verify_ask_reason: 'show the new view running' },
    });
    b.strand({
      dir: '713-verify-ask-reason', branch: 'builder/spir-713', pr: 84,
      base: record('713', 'spir', 'review', { ...spirGates(84), pr: requested({ pr: 84 }), 'verify-approval': notAsked }),
      after: [{ content: asked713, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 714: the pr gate names no PR, and the repair tied the project to one merged PR from its
    // branch (the merged list): that PR ends the gate, so the record is finished. 715: the same,
    // but the PR was found by pr-search alone: the gate stays open, and says why.
    const later714 = record('714', 'air', 'pr', { pr: requested() }, { updated_at: AFTER_MERGE });
    b.strand({
      dir: '714-pr-gate-by-branch', branch: 'builder/air-714', pr: 86,
      base: record('714', 'air', 'pr', { pr: requested() }),
      after: [{ content: later714, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    const later715 = record('715', 'air', 'pr', { pr: requested() }, { updated_at: AFTER_MERGE });
    b.strand({
      dir: '715-pr-gate-by-search', branch: 'builder/air-715', pr: 87,
      base: record('715', 'air', 'pr', { pr: requested() }),
      after: [{ content: later715, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // 716/717: verify entered after the merge and never asked, the PR merged 13 and 15 days ago:
    // the younger one's verify may be under way, so it is left alone. 718: nothing recorded after
    // a merge 13 days ago, at review: no terminal record is synthesised for it either.
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');
    for (const [n, days] of [[716, VERIFY_UNDER_WAY_DAYS - 1], [717, VERIFY_UNDER_WAY_DAYS + 1]] as const) {
      b.strand({
        dir: `${n}-verify-${days}-days`, branch: `builder/spir-${n}`, pr: n, mergedAt: daysAgo(days),
        base: record(String(n), 'spir', 'review', { ...spirGates(n), pr: requested({ pr: n }), 'verify-approval': notAsked }),
        after: [{ content: record(String(n), 'spir', 'verify', { ...spirGates(n), 'verify-approval': notAsked }), at: AFTER_MERGE, remotes: ['origin'] }],
      });
    }
    b.strand({
      dir: '718-no-record-13-days', branch: 'builder/spir-718', pr: 718, mergedAt: daysAgo(VERIFY_UNDER_WAY_DAYS - 1),
      base: record('718', 'spir', 'review', { ...spirGates(718), pr: requested({ pr: 718 }), 'verify-approval': notAsked }),
    });
    // 719: merged 13 days ago too, but its verify was decided (approved, the phase not yet moved
    // on): nothing can be under way, so its terminal record is written.
    b.strand({
      dir: '719-verify-decided-13-days', branch: 'builder/spir-719', pr: 719, mergedAt: daysAgo(VERIFY_UNDER_WAY_DAYS - 1),
      base: record('719', 'spir', 'verify', { ...spirGates(719), 'verify-approval': approved() }),
    });
    b.onBase({
      [file('705-edited-on-base')]: edited705,
      [file('706-edited-on-base-and-branch')]: record('706', 'air', 'pr', { pr: requested({ pr: 76 }) }, { title: 'renamed on main' }),
      [file('707-hand-restored')]: mid707,
      [file('708-base-holds-open-ask')]: asked708,
      [file('709-base-holds-no-ask')]: verify709,
    });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    repo.git(repo.checkout, 'fetch', '-q', 'origin');

    const before = snapshot(repo);
    const plan = await planRepair(repo.checkout);
    expect(snapshot(repo)).toEqual(before);

    const tip = (branch: string) => (repo.tip(repo.origin, branch) as string).slice(0, 10);
    const finishedAs = (content: string, context: Record<string, unknown>) => yaml.dump(
      { ...(yaml.load(content) as Record<string, unknown>), phase: 'verified', context },
      STATE_YAML_OPTIONS,
    );
    const line = (pr: number, branch: string, phase: string) =>
      `PR #${pr} merged ${MERGED_AT}; finished from the newest branch record ${tip(branch)} (at ${phase}, no open ask)`;

    const f701 = outcome(plan, '701-verify-never-asked', 'finish');
    const line701 = `${line(71, 'builder/spir-701', 'verify')}; verify-approval never asked, recorded as not requested (porch repair)`;
    expect(f701.repairLine).toBe(line701);
    expect(f701.verifyNotRequested).toBe(true);
    expect(f701.fromPhase).toBe('verify');
    expect(f701.source).toBe('builder/spir-701 on origin');
    expect(f701.content.toString('utf-8')).toBe(finishedAs(verify701, { verify_skip_reason: 'not requested', repair: line701 }));

    const f702 = outcome(plan, '702-all-approved', 'finish');
    expect(f702.verifyNotRequested).toBe(false);
    expect(f702.content.toString('utf-8')).toBe(finishedAs(approved702, { repair: `${line(72, 'builder/pir-702', 'review')} (porch repair)` }));

    const f703 = outcome(plan, '703-pr-gate-merged', 'finish');
    expect(f703.content.toString('utf-8')).toBe(finishedAs(later703, { repair: `${line(73, 'builder/air-703', 'pr')} (porch repair)` }));

    const r704 = outcome(plan, '704-open-verify-ask', 'restore');
    expect(r704.content.toString('utf-8')).toBe(asked704);
    expect(r704.stillWaiting).toEqual(['verify-approval']);

    const s705 = outcome(plan, '705-edited-on-base', 'synthesise');
    expect(s705.content.toString('utf-8')).toBe(finishedAs(edited705, { repair: `PR #75 merged ${MERGED_AT}; no later record found (porch repair)` }));

    expect(leftAlone(plan, '706-edited-on-base-and-branch')).toMatch(
      /^the base's copy was changed after the merge and is none of the branch's records: writing builder\/air-706 on origin @ [0-9a-f]{10} would drop that change, so which stands is for a human$/,
    );

    const r707 = outcome(plan, '707-hand-restored', 'restore');
    expect(r707.content.toString('utf-8')).toBe(done707);
    expect(r707.stillWaiting).toEqual([]);

    expect(leftAlone(plan, '708-base-holds-open-ask')).toBe(
      `the base already holds the newest branch record (builder/spir-708 on origin @ ${tip('builder/spir-708')}), which waits on verify-approval`,
    );

    const f709 = outcome(plan, '709-base-holds-no-ask', 'finish');
    expect(f709.verifyNotRequested).toBe(true);
    expect(yaml.load(f709.content.toString('utf-8'))).toMatchObject({ phase: 'verified', context: { verify_skip_reason: 'not requested' } });

    expect(leftAlone(plan, '710-other-pr')).toBe(
      `the branch record builder/air-710 on origin @ ${tip('builder/air-710')} holds what porch cannot classify as an open ask or not: gate pr (tied to PR #81, which was not read)`,
    );
    expect(leftAlone(plan, '711-unknown-status')).toBe(
      `the branch record builder/air-711 on origin @ ${tip('builder/air-711')} holds what porch cannot classify as an open ask or not: gate pr (status rejected)`,
    );

    const r712 = outcome(plan, '712-finished-skip', 'restore');
    expect(r712.content.toString('utf-8')).toBe(done712);
    expect(r712.stillWaiting).toEqual([]);

    const r713 = outcome(plan, '713-verify-ask-reason', 'restore');
    expect(r713.content.toString('utf-8')).toBe(asked713);
    expect(r713.stillWaiting).toEqual(['verify-approval']);

    expect(entry(plan, '714-pr-gate-by-branch').pr?.from).toBe('recently-merged');
    const f714 = outcome(plan, '714-pr-gate-by-branch', 'finish');
    expect(f714.content.toString('utf-8')).toBe(finishedAs(later714, { repair: `${line(86, 'builder/air-714', 'pr')} (porch repair)` }));
    expect(entry(plan, '715-pr-gate-by-search').pr?.from).toBe('pr-search');
    const r715 = outcome(plan, '715-pr-gate-by-search', 'restore');
    expect(r715.content.toString('utf-8')).toBe(later715);
    expect(r715.stillWaiting).toEqual(['pr (no PR on record; PR #87 is tied to the project by pr-search, not by one merged PR from its branch)']);

    const underWay = (pr: number, days: number) =>
      `PR #${pr} merged ${days} days ago under the earlier flow; its verify may be under way: finish it with porch, or run the repair again later`;
    expect(leftAlone(plan, `716-verify-${VERIFY_UNDER_WAY_DAYS - 1}-days`)).toBe(underWay(716, VERIFY_UNDER_WAY_DAYS - 1));
    const f717 = outcome(plan, `717-verify-${VERIFY_UNDER_WAY_DAYS + 1}-days`, 'finish');
    expect(f717.verifyNotRequested).toBe(true);
    expect(leftAlone(plan, '718-no-record-13-days')).toBe(underWay(718, VERIFY_UNDER_WAY_DAYS - 1));
    outcome(plan, '719-verify-decided-13-days', 'synthesise');

    // eslint-disable-next-line no-control-regex
    const listing = formatRepairPlan(plan).join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    expect(listing).toContain('Restore the newest branch record (5):');
    expect(listing).toContain('Restored and finished: no open ask (6):');
    expect(listing).toContain('Write a terminal record (2):');
    expect(listing).toContain('Left alone (6):');
    expect(listing).toContain(
      '  701-verify-never-asked  (spir 701, review) → verified\n' +
      `    PR #71 merged ${MERGED_AT} (PR from the file)\n` +
      `    source: builder/spir-701 on origin @ ${tip('builder/spir-701')}, committed 2026-07-22T13:00:00Z, at verify; phase: verified, context.repair: "${line701}"\n`,
    );

    // Written back, only the requested asks wait: 704's, restored; 708's, which the base held; and
    // 715's pr gate, which names no PR. 713's ask is the architect's, not yet put to the human, so
    // porch pending does not list it.
    for (const e of plan.entries) {
      if (e.outcome.kind !== 'left alone') fs.writeFileSync(path.join(repo.checkout, e.file), e.outcome.content);
    }
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(' ')); });
    try {
      await pending(repo.checkout);
    } finally {
      log.mockRestore();
    }
    // eslint-disable-next-line no-control-regex
    const text = printed.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    const waiting = [...text.matchAll(/^\s*(\d+) — repair-fixture$/gm)].map((m) => m[1]);
    expect(waiting.sort()).toEqual(['704', '708', '715']);
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 60_000);

  it('without a search by head branch, names the list as the only source, or the list\'s failure', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    b.onBase({ 'codev/projects/bugfix-601-x/status.yaml': record('bugfix-601', 'bugfix', 'pr', { pr: requested() }) });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    // GitLab's preset cannot search by head branch; the scratch scripts still answer every concept.
    const configFile = path.join(repo.checkout, '.codev/config.json');
    const config = JSON.parse(fs.readFileSync(configFile, 'utf-8')) as { forge: Record<string, string | null> };
    fs.writeFileSync(configFile, JSON.stringify({ ...config, forge: { ...config.forge, provider: 'gitlab' } }));

    let plan = await planRepair(repo.checkout);
    expect(leftAlone(plan, 'bugfix-601-x')).toBe(
      'no PR found (recently-merged lists no merged PR from builder/bugfix-601; pr-search cannot search by head branch on gitlab)',
    );
    expect(plan.forgeCalls).toEqual({ recentlyMerged: 1, prView: 0, prSearch: 0, prSearchSkipped: 0 });

    const failing = path.join(forge.dir, 'recently-merged-failing.sh');
    fs.writeFileSync(failing, '#!/bin/sh\necho "fake forge: list unavailable" >&2\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(configFile, JSON.stringify({ ...config, forge: { ...config.forge, provider: 'gitlab', 'recently-merged': failing } }));
    plan = await planRepair(repo.checkout);
    expect(leftAlone(plan, 'bugfix-601-x')).toBe('forge read failure (recently-merged: fake forge: list unavailable)');
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 30_000);

  it('after a rate-limit answer from pr-search, skips the remaining searches and lists those projects as left alone', async () => {
    const repo = getRepo();
    const forge = setUp(repo, { rateLimitSearch: true });
    const b = new Builders(repo, forge);
    b.onBase({
      'codev/projects/bugfix-301-a/status.yaml': record('bugfix-301', 'bugfix', 'pr', { pr: requested() }),
      'codev/projects/bugfix-302-b/status.yaml': record('bugfix-302', 'bugfix', 'pr', { pr: requested() }),
      'codev/projects/bugfix-303-c/status.yaml': record('bugfix-303', 'bugfix', 'pr', { pr: requested() }),
    });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');

    const before = snapshot(repo);
    const plan = await planRepair(repo.checkout);
    expect(snapshot(repo)).toEqual(before);

    expect(leftAlone(plan, 'bugfix-301-a')).toBe('forge read failure (pr-search: rate-limited)');
    expect(leftAlone(plan, 'bugfix-302-b')).toBe('forge read failure (pr-search skipped after a rate-limit answer)');
    expect(leftAlone(plan, 'bugfix-303-c')).toBe('forge read failure (pr-search skipped after a rate-limit answer)');
    expect(plan.forgeCalls).toEqual({ recentlyMerged: 1, prView: 0, prSearch: 1, prSearchSkipped: 2 });
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 30_000);

  it('leaves a merged project alone when a remote that could hold its branch cannot be read', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    b.strand({
      dir: 'bugfix-401-x', branch: 'builder/bugfix-401', pr: 41,
      base: record('bugfix-401', 'bugfix', 'pr', { pr: requested({ pr: 41 }) }),
    });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    repo.git(repo.checkout, 'remote', 'add', 'gone', path.join(repo.root, 'no-such-remote.git'));

    const before = snapshot(repo);
    const plan = await planRepair(repo.checkout);
    expect(snapshot(repo)).toEqual(before);
    expect(leftAlone(plan, 'bugfix-401-x')).toBe('remote gone could not be read; its copy of builder/bugfix-401 may hold a later record');
    expect(plan.unreadableRemotes).toEqual([{ remote: 'gone', reason: expect.stringMatching(/^git ls-remote --heads gone exited 128: /) }]);
    // eslint-disable-next-line no-control-regex
    const listing = formatRepairPlan(plan).join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    expect(listing).toContain('Remote gone could not be read: git ls-remote --heads gone exited 128: ');
    expect(listing).toContain(
      'If its URL is wrong, fix it (git remote set-url gone <url>); if the remote no longer exists, removing it ' +
      '(git remote remove gone) lets the repair go on without it.',
    );
  }, 30_000);

  it('refuses a shallow clone, whose missing history would make every record look unrelated', async () => {
    const repo = getRepo();
    setUp(repo);
    const shallow = path.join(repo.root, 'shallow');
    repo.git(repo.root, 'clone', '-q', '--depth', '1', `file://${repo.origin}`, shallow);
    await expect(planRepair(shallow)).rejects.toThrow(/is a shallow clone/);
  }, 30_000);

  it('porch repair takes no argument but --apply', async () => {
    const errors: string[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exited ${code ?? 0}`);
    }) as never);
    try {
      await expect(cli(['repair', '--force'])).rejects.toThrow('exited 1');
      await expect(cli(['repair', '--apply', '--force'])).rejects.toThrow('exited 1');
    } finally {
      error.mockRestore();
      exit.mockRestore();
    }
    expect(errors.join('\n')).toContain('Usage: porch repair [--apply]');
  });
});

describe('applyRepair outside the real-IO opt-in', () => {
  it('refuses: its git and forge calls are off under test', async () => {
    await expect(applyRepair(process.cwd())).rejects.toThrow(/off under test without CODEV_PORCH_TEST_REAL_IO=1/);
  });
});

describe.skipIf(process.platform === 'win32')('porch repair --apply (Spec 1229, S15, S16, scenario 18)', () => {
  const getRepo = useRealRepo();

  /** One stranded record (restorable) on main, the checkout pulled and origin fetched. */
  function strandOne(repo: RealRepo, forge: ScratchForge, b: Builders): void {
    b.strand({
      dir: 'bugfix-901-x', branch: 'builder/bugfix-901', pr: 91,
      base: record('bugfix-901', 'bugfix', 'pr', { pr: requested({ pr: 91 }) }),
      after: [{ content: record('bugfix-901', 'bugfix', 'verified', { pr: approved({ pr: 91 }) }), at: AFTER_MERGE, remotes: ['origin'] }],
    });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    repo.git(repo.checkout, 'fetch', '-q', 'origin');
    void forge;
  }

  async function refused(repo: RealRepo, forge: ScratchForge, pattern: RegExp): Promise<void> {
    const before = snapshot(repo);
    const prs = forge.prs();
    await expect(applyRepair(repo.checkout)).rejects.toThrow(pattern);
    await expect(applyRepair(repo.checkout)).rejects.toBeInstanceOf(RepairRefusedError);
    expect(snapshot(repo)).toEqual(before);
    expect(forge.prs()).toEqual(prs);
  }

  it('refuses on the base, on a detached HEAD, on a dirty tree, on a branch with its own commit, and on one behind the base', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    strandOne(repo, forge, b);
    const originMain = repo.tip(repo.origin, 'main');

    await refused(repo, forge, /refuses: main is the base branch, and a repair reaches the base only through a PR/);
    repo.detach();
    await refused(repo, forge, /refuses: HEAD is detached/);
    repo.git(repo.checkout, 'switch', '-q', 'main');

    repo.cutBranch('porch-repair');
    fs.writeFileSync(path.join(repo.checkout, 'stray.txt'), 'not a record\n');
    await refused(repo, forge, /refuses: the working tree has 1 change, and the repair commits only the records it lists\.\n {4}\?\? stray\.txt/);
    fs.rmSync(path.join(repo.checkout, 'stray.txt'));

    repo.commit(repo.checkout, { 'notes.md': 'a feature\n' }, 'a commit of its own');
    await refused(repo, forge, /refuses: porch-repair is not at the base as it is now\.[\s\S]*origin\/main is at [0-9a-f]{10}: porch-repair has 1 commit of its own and lacks 0 of the base's; cut a branch from it: git fetch origin && git switch -c porch-repair origin\/main/);

    // A branch at main, then main moves on origin (pushed from another clone, not yet fetched).
    repo.git(repo.checkout, 'switch', '-q', '-c', 'porch-repair-2', 'main');
    b.onBase({ 'codev/projects/bugfix-902-later/status.yaml': record('bugfix-902', 'bugfix', 'fix', {}) });
    await refused(repo, forge, /porch-repair-2 has 0 commits of its own and lacks 1 of the base's; bring the branch up to it: git fetch origin && git merge --ff-only origin\/main/);
    expect(repo.tip(repo.origin, 'main')).not.toBe(originMain);
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 60_000);

  it('commits only the listed records, pushes, and prints a pr-create command that carries the body byte for byte; merged, the base waits only on open asks', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    const spirGates = (pr: number) => ({ 'spec-approval': approved(), 'plan-approval': approved(), pr: approved({ pr }) });

    // Restored byte for byte.
    const done801 = record('801', 'air', 'verified', { pr: approved({ pr: 81 }) });
    b.strand({
      dir: '801-restored', branch: 'builder/air-801', pr: 81,
      base: record('801', 'air', 'pr', { pr: requested({ pr: 81 }) }),
      after: [{ content: done801, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // Finished: verify entered after the merge and never asked.
    const verify802 = record('802', 'spir', 'verify', { ...spirGates(82), 'verify-approval': { status: 'pending' } });
    b.strand({
      dir: '802-finished', branch: 'builder/spir-802', pr: 82,
      base: record('802', 'spir', 'review', { ...spirGates(82), pr: requested({ pr: 82 }), 'verify-approval': { status: 'pending' } }),
      after: [{ content: verify802, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // A legacy verify ask, restored and still open.
    const asked803 = record('803', 'spir', 'verify', { ...spirGates(83), 'verify-approval': { status: 'pending', requested_at: AFTER_MERGE } });
    b.strand({
      dir: '803-open-ask', branch: 'builder/spir-803', pr: 83,
      base: record('803', 'spir', 'review', { ...spirGates(83), pr: requested({ pr: 83 }), 'verify-approval': { status: 'pending' } }),
      after: [{ content: asked803, at: AFTER_MERGE, remotes: ['origin'] }],
    });
    // Synthesised, under a directory whose name holds a quote, a dollar sign and a backtick.
    const quoted = "bugfix-804-it's-$HOME-`id`";
    const base804 = record('bugfix-804', 'bugfix', 'pr', { pr: requested({ pr: 84 }) });
    b.strand({ dir: quoted, branch: 'builder/bugfix-804', pr: 84, base: base804, deleteOnOrigin: true });
    // A genuinely open gate on an open PR: left alone.
    forge.addPr({ number: 85, headRefName: 'builder/air-805', state: 'OPEN' });
    // A live builder worktree inside the checkout (ignored, as `.builders/` is): left alone, and
    // named in the PR body by its path inside the checkout.
    b.onBase({
      'codev/projects/805-open-pr/status.yaml': record('805', 'air', 'pr', { pr: requested({ pr: 85 }) }),
      'codev/projects/806-live-worktree/status.yaml': record('806', 'air', 'implement', {}),
      '.gitignore': '.builders/\n',
    });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    repo.git(repo.checkout, 'fetch', '-q', 'origin');
    repo.cutBranch('porch-repair');
    repo.git(repo.checkout, 'worktree', 'add', '-q', '--detach', path.join(repo.checkout, '.builders', 'air-806'));
    const base = repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
    const originMain = repo.tip(repo.origin, 'main');

    const applied = await applyRepair(repo.checkout);

    const files = [
      'codev/projects/801-restored/status.yaml',
      'codev/projects/802-finished/status.yaml',
      'codev/projects/803-open-ask/status.yaml',
      `codev/projects/${quoted}/status.yaml`,
    ];
    expect([...applied.files].sort()).toEqual([...files].sort());
    expect(applied.title).toBe('chore(porch): repair 4 stranded project records');
    expect(applied.base).toEqual({ remote: 'origin', name: 'main', tip: base });
    // One commit on the cut branch, holding exactly the listed files.
    expect(repo.git(repo.checkout, 'rev-list', '--count', `${base}..HEAD`).trim()).toBe('1');
    expect(repo.git(repo.checkout, 'rev-parse', 'HEAD').trim()).toBe(applied.commit);
    expect(repo.git(repo.checkout, 'log', '-1', '--format=%s').trim()).toBe(applied.title);
    expect(repo.git(repo.checkout, 'diff-tree', '--no-commit-id', '--name-only', '-r', '-z', 'HEAD').split('\0').filter(Boolean).sort()).toEqual([...files].sort());
    expect(repo.git(repo.checkout, '--no-optional-locks', 'status', '--porcelain')).toBe('');
    // A restored record is the branch's bytes; a finished one changes phase and context; a synthesised one too.
    const read = (f: string) => fs.readFileSync(path.join(repo.checkout, f), 'utf-8');
    expect(read(files[0])).toBe(done801);
    expect(read(files[2])).toBe(asked803);
    expect(yaml.load(read(files[1]))).toEqual({
      ...(yaml.load(verify802) as Record<string, unknown>),
      phase: 'verified',
      context: { verify_skip_reason: 'not requested', repair: expect.stringMatching(/^PR #82 merged .*; finished from the newest branch record [0-9a-f]{10} \(at verify, no open ask\)/) },
    });
    expect(yaml.load(read(files[3]))).toEqual({
      ...(yaml.load(base804) as Record<string, unknown>),
      phase: 'verified',
      context: { repair: `PR #84 merged ${MERGED_AT}; no later record found (porch repair)` },
    });
    // Pushed, with -u (the branch had no upstream); the base untouched.
    expect(applied.push).toEqual({ ok: true, remote: 'origin' });
    expect(repo.tip(repo.origin, 'porch-repair')).toBe(applied.commit);
    expect(repo.git(repo.checkout, 'rev-parse', '--abbrev-ref', 'porch-repair@{upstream}').trim()).toBe('origin/porch-repair');
    expect(repo.tip(repo.origin, 'main')).toBe(originMain);

    // The body: one line per record under the group headings, without the checkout's path.
    const head801 = (repo.tip(repo.origin, 'builder/air-801') as string).slice(0, 10);
    expect(applied.body.split('\n')).toEqual(expect.arrayContaining([
      'porch repair --apply: this PR writes every record listed to restore, finish or write; those left alone are unchanged. Its commit message holds the full listing.',
      'codev/projects/: 6 records, 0 terminal, 6 not terminal.',
      'Restore the newest branch record (2):',
      `- 801-restored: pr → verified, PR #81 merged ${MERGED_AT}, from builder/air-801 on origin @ ${head801}`,
      expect.stringMatching(/^- 803-open-ask: review → verify, PR #83 merged .*; still waiting: verify-approval$/),
      'Restored and finished: no open ask (1):',
      expect.stringMatching(/^- 802-finished: review → verified \(branch record at verify\), PR #82 merged .*, from builder\/spir-802 on origin @ [0-9a-f]{10}; verify recorded as not requested$/),
      'Write a terminal record (1):',
      `- bugfix-804-it's-$HOME-\`id\`: pr → verified, PR #84 merged ${MERGED_AT}, no later record`,
      'Left alone (2):',
      '- 805-open-pr (pr): PR #85 is open',
      `- 806-live-worktree (implement): a live worktree: ${path.join('.builders', 'air-806')}`,
    ]));
    expect(applied.body).not.toContain(repo.checkout);
    // The commit message holds the full listing, headed for the PR, also without the checkout's path.
    expect(repo.git(repo.checkout, 'log', '-1', '--format=%B').trimEnd()).toBe(`${applied.title}\n\n${applied.listing.trimEnd()}`);
    expect(applied.listing).toContain('porch repair --apply: one commit writes every record listed to restore, finish or write');
    expect(applied.listing).toContain(`806-live-worktree  (air 806, implement): a live worktree: ${path.join('.builders', 'air-806')}\n`);
    expect(applied.listing).toContain("bugfix-804-it's-$HOME-`id`  (bugfix bugfix-804, pr) → verified");
    expect(applied.listing).not.toContain(repo.checkout);
    // eslint-disable-next-line no-control-regex
    expect(applied.body + applied.listing).not.toMatch(/\u001b\[/);
    const printed = formatRepairApplied(applied).join('\n');
    expect(printed).toContain(`Committed ${(applied.commit as string).slice(0, 10)} on porch-repair: ${applied.title} (4 files).`);
    expect(printed).toContain('Pushed to origin.');
    expect(printed).toContain(applied.prCreate as string);
    // The printed line carries only what pr-create reads: the configured token is nowhere.
    expect(printed).not.toContain(UNREAD_SECRET);
    expect(applied.prCreate).not.toContain('CODEV_API_TOKEN');
    expect(applied.prCreateNotes).toEqual([]);
    expect(printed).not.toContain('does not set');
    const notes = printedForgeEnvNotes({ unset: ['CODEV_PR_DRAFT', 'CODEV_PR_REPO'], unfound: ['"$LIB/x.sh"'], truncated: false });
    const withNotes = formatRepairApplied({ ...applied, prCreateNotes: notes }).join('\n');
    expect(withNotes).toContain(
      "The command reads CODEV_PR_DRAFT, CODEV_PR_REPO, which this workspace's forge configuration does not set: the line above leaves them unset.",
    );
    expect(withNotes).toContain('The command\'s script sources "$LIB/x.sh", which porch could not find to read');
    // With pr-create disabled, the body is printed for a PR opened by hand.
    const byHand = formatRepairApplied({ ...applied, prCreate: null }).join('\n');
    expect(byHand).toContain(`pr-create is disabled for this forge: open a PR from porch-repair into main by hand, titled "${applied.title}", with this body:\n\n${applied.body.trimEnd()}`);

    // The printed command, run by sh, hands pr-create the title, the body and the head byte for byte.
    const ran = spawnSync('sh', ['-c', applied.prCreate as string], { cwd: repo.checkout, env: process.env, encoding: 'utf-8' });
    expect(ran.status, ran.stderr).toBe(0);
    const created = forge.prs().find((pr) => pr.headRefName === 'porch-repair');
    expect(created?.createdWith).toMatchObject({
      CODEV_PR_TITLE: applied.title,
      CODEV_PR_BODY: applied.body,
      CODEV_PR_HEAD: 'porch-repair',
      CODEV_PR_BASE: 'main',
    });
    expect(created?.body).toBe(applied.body);
    expect(created?.title).toBe(applied.title);

    // S16: merged, a fresh clone of the base waits only on the open asks: 803's restored verify
    // ask and 805's open PR. A second repair there finds nothing to write.
    const merged = forge.run('pr-merge', { CODEV_PR_NUMBER: String(created?.number) }, repo.checkout);
    expect(merged.status, merged.stderr).toBe(0);
    const fresh = path.join(repo.root, 'fresh');
    repo.git(repo.root, 'clone', '-q', repo.origin, fresh);
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
    try {
      await pending(fresh);
    } finally {
      log.mockRestore();
    }
    // eslint-disable-next-line no-control-regex
    const text = lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    expect([...text.matchAll(/^\s*(\d+) — repair-fixture$/gm)].map((m) => m[1]).sort()).toEqual(['803', '805']);
    const again = await planRepair(fresh);
    expect(again.entries.map((e) => [e.dir, e.outcome.kind])).toEqual([
      ['803-open-ask', 'left alone'],
      ['805-open-pr', 'left alone'],
      ['806-live-worktree', 'left alone'],
    ]);
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 90_000);

  it('keeps the commit when the push fails, prints the retry, and fails the command', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    strandOne(repo, forge, b);
    repo.cutBranch('porch-repair');
    repo.git(repo.checkout, 'remote', 'set-url', '--push', 'origin', path.join(repo.root, 'no-such-remote.git'));

    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(' ')); });
    const errors: string[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exited ${code ?? 0}`);
    }) as never);
    vi.spyOn(process, 'cwd').mockReturnValue(repo.checkout);
    try {
      await expect(cli(['repair', '--apply'])).rejects.toThrow('exited 1');
    } finally {
      log.mockRestore();
      error.mockRestore();
      exit.mockRestore();
      vi.mocked(process.cwd).mockRestore();
    }
    // eslint-disable-next-line no-control-regex
    const text = printed.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
    const commit = repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
    expect(repo.git(repo.checkout, 'log', '-1', '--format=%s').trim()).toBe('chore(porch): repair 1 stranded project record');
    expect(repo.tip(repo.origin, 'porch-repair')).toBeNull();
    expect(text).toContain(`Committed ${commit.slice(0, 10)} on porch-repair`);
    expect(text).toMatch(/The push to origin failed: .+/);
    expect(text).toContain('The commit stays on porch-repair. Retry the push with:\n\n  git push -u origin porch-repair\n');
    expect(text).toContain('Once it is pushed, open the PR from');
    expect(errors.join('\n')).toContain(`the repair commit ${commit.slice(0, 10)} was not pushed; it stays on porch-repair (retry: git push -u origin porch-repair)`);
    expect(forge.forgeCliCalls()).toEqual([]);
  }, 60_000);

  it('puts the files back when the commit fails', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    strandOne(repo, forge, b);
    repo.cutBranch('porch-repair');
    const hooks = path.join(repo.checkout, '.git', 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "hook: no" >&2\nexit 1\n', { mode: 0o755 });
    const before = snapshot(repo);

    await expect(applyRepair(repo.checkout)).rejects.toThrow(
      "porch repair --apply: the commit failed, and the files were put back as they were: git commit -q -m 'chore(porch): repair 1 stranded project record' -m <the listing> exited 1: hook: no",
    );
    expect(snapshot(repo)).toEqual(before);
    expect(repo.tip(repo.origin, 'porch-repair')).toBeNull();
  }, 30_000);

  it('makes no commit when nothing needs a repair', async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    b.onBase({ 'codev/projects/bugfix-910-no-pr/status.yaml': record('bugfix-910', 'bugfix', 'pr', { pr: requested() }) });
    repo.git(repo.checkout, 'pull', '-q', '--ff-only', 'origin', 'main');
    repo.cutBranch('porch-repair');
    const head = repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();

    const applied = await applyRepair(repo.checkout);
    expect(applied.commit).toBeNull();
    expect(applied.files).toEqual([]);
    expect(applied.prCreate).toBeNull();
    expect(repo.git(repo.checkout, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(repo.tip(repo.origin, 'porch-repair')).toBeNull();
    expect(formatRepairApplied(applied)).toEqual([expect.stringContaining('Nothing to repair: no commit made.')]);
  }, 30_000);

  it(`refuses, before writing, a listing longer than the ${PR_BODY_MAX_CHARS} characters a PR body takes`, async () => {
    const repo = getRepo();
    const forge = setUp(repo);
    const b = new Builders(repo, forge);
    // Records at a phase bugfix does not have: each is left alone at the scan, with no forge read.
    const many: Record<string, string> = {};
    for (let n = 0; n < 300; n++) {
      many[`codev/projects/bugfix-${1000 + n}-${'x'.repeat(180)}/status.yaml`] = record(`bugfix-${1000 + n}`, 'bugfix', 'shipping', {});
    }
    b.onBase(many);
    strandOne(repo, forge, b);
    repo.cutBranch('porch-repair');
    await refused(repo, forge, new RegExp(`refuses: the PR body \\(one line per record\\) is \\d+ characters, over the ${PR_BODY_MAX_CHARS} GitHub accepts\\. Nothing was written\\.`));
  }, 60_000);

});
