/**
 * Spec 1229, S9 (test scenario 11): every PR-carrying protocol leaves the base terminal at the
 * merge, with no commit after it.
 *
 * Each run is one project in a scratch repository (`helpers/real-repo.ts`: a bare `origin` and a
 * clone on a builder branch) running the SHIPPED protocol.json of BUGFIX, AIR, PIR, MAINTAIN,
 * SPIR or ASPIR, copied from codev-skeleton/. Porch's git runs for real, and its forge is the
 * scratch forge (`helpers/scratch-forge.ts`): `sh` concept scripts over a JSON file, whose
 * `pr-merge` merges the named head into the bare base with `git merge --no-ff` and refuses any
 * other head. A `gh`, `glab` and `tea` trap is first on PATH, so no real forge CLI runs.
 *
 * The project is seeded at the phase that carries its PR (the earlier phases' gates approved),
 * and from there a driver acts as a builder and a human would: it does the phase's work, opens
 * the PR through the forge and records it with `porch done --pr`, runs `porch done`, approves a
 * gate only when `porch next` waits at one, and — for SPIR and ASPIR — shows the head in its
 * thread in verify, recording the architect's ask with `porch verify --ask` in the asked runs.
 * When `porch next` hands the merge task, the driver runs the merge line exactly as handed: the
 * shell parses it and this checkout's `codev forge` runs it (`helpers/printed-line.ts`).
 *
 * What is asserted is read from git and the forge, not from porch's word: the base's
 * status.yaml after the merge, the merge commit's parents, the branch tips, and a `porch next`
 * after the merge that writes nothing.
 */

import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { approve, done, verifyAsk } from '../index.js';
import { next } from '../next.js';
import { loadProtocol } from '../protocol.js';
import { createInitialState, getStatusPath, writeState } from '../state.js';
import { setPrStateReaderForTests } from '../../../lib/pr-state-read.js';
import type { PorchNextResponse, ProjectState } from '../types.js';
import { useRealRepo, type RealRepo } from './helpers/real-repo.js';
import { createScratchForge, type ScratchForge } from './helpers/scratch-forge.js';
import { runPrintedLine, type PrintedLineRun } from './helpers/printed-line.js';

const REPO = path.resolve(__dirname, '../../../../../../');
const SHIPPED = ['bugfix', 'air', 'pir', 'maintain', 'spir', 'aspir'] as const;
type Shipped = (typeof SHIPPED)[number];

const TITLE = 'scratch-e2e';
const SEEDED_AT = '2026-12-10T06:00:00.000Z';
const VERIFY_TASK = 'Verify: show the PR head running, before the merge';
/** More `porch next` calls than any run needs; reaching it means porch stopped advancing. */
const MAX_STEPS = 25;
const RUN_TIMEOUT_MS = 60_000;

/**
 * Consultation off. No check is overridden: the PR-carrying phases' checks all run as shipped —
 * `pr_exists` through the forge's `pr-exists` concept, the review checks against the review the
 * driver writes, and `e2e_tests` finding no package.json.
 */
const PORCH_CONFIG = { consultation: { models: 'none' } };

/** The review the review phases' checks read. */
const REVIEW = '# Review\n\n## Architecture Updates\n\nNone.\n\n## Lessons Learned Updates\n\nNone.\n';

interface Run {
  name: string;
  protocol: Shipped;
  id: string;
  /** The phase that carries the PR, where the project is seeded. */
  start: string;
  /** Gates of earlier phases, approved in the seed. */
  approvedBefore: string[];
  /** The gate that decides the merge. */
  lastGate: string;
  /** The gates the human approves during the run, in order. */
  approvals: string[];
  /** SPIR/ASPIR: the architect's ask for the human's verify-approval. */
  ask?: string;
}

const RUNS: Run[] = [
  { name: 'BUGFIX', protocol: 'bugfix', id: '101', start: 'pr', approvedBefore: [], lastGate: 'pr', approvals: ['pr'] },
  { name: 'AIR', protocol: 'air', id: '102', start: 'pr', approvedBefore: [], lastGate: 'pr', approvals: ['pr'] },
  {
    name: 'PIR', protocol: 'pir', id: '103', start: 'review',
    approvedBefore: ['plan-approval', 'dev-approval'], lastGate: 'pr', approvals: ['pr'],
  },
  {
    name: 'MAINTAIN', protocol: 'maintain', id: '104', start: 'review',
    approvedBefore: [], lastGate: 'maintain-complete', approvals: ['maintain-complete'],
  },
  {
    name: 'SPIR, no verify ask', protocol: 'spir', id: '105', start: 'review',
    approvedBefore: ['spec-approval', 'plan-approval'], lastGate: 'pr', approvals: ['pr'],
  },
  {
    name: 'SPIR, with porch verify --ask', protocol: 'spir', id: '106', start: 'review',
    approvedBefore: ['spec-approval', 'plan-approval'], lastGate: 'pr', approvals: ['pr', 'verify-approval'],
    ask: 'touches the installer',
  },
  { name: 'ASPIR, no verify ask', protocol: 'aspir', id: '107', start: 'review', approvedBefore: [], lastGate: 'pr', approvals: ['pr'] },
  {
    name: 'ASPIR, with porch verify --ask', protocol: 'aspir', id: '108', start: 'review',
    approvedBefore: [], lastGate: 'pr', approvals: ['pr', 'verify-approval'], ask: 'owner wants to see it',
  },
];

/**
 * The shipped protocols and the scratch forge's configuration on `main`, pushed; the forge's
 * read used for every PR-state question; the forge-CLI traps first on PATH.
 */
function setUp(repo: RealRepo): ScratchForge {
  const forge = createScratchForge(repo.root, repo.origin);
  const files: Record<string, string> = {};
  for (const name of SHIPPED) {
    files[`codev/protocols/${name}/protocol.json`] = fs.readFileSync(path.join(REPO, 'codev-skeleton/protocols', name, 'protocol.json'), 'utf-8');
  }
  files['.codev/config.json'] = JSON.stringify({ forge: forge.config, porch: PORCH_CONFIG }, null, 2);
  repo.commit(repo.checkout, files, 'shipped protocols and the scratch forge');
  repo.git(repo.checkout, 'push', '-q', 'origin', 'main');
  vi.stubEnv('PATH', `${forge.trapBin}${path.delimiter}${process.env.PATH ?? ''}`);
  setPrStateReaderForTests(null);
  return forge;
}

/** Captures what porch prints, and turns `process.exit` into a throw naming the code. */
class Transcript {
  readonly lines: string[] = [];

  note(line: string): void {
    this.lines.push(line);
  }

  async porch<T>(what: string, fn: () => Promise<T>): Promise<T> {
    this.note(`$ ${what}`);
    const push = (...args: unknown[]) => { this.lines.push(`  ${args.map(String).join(' ')}`); };
    const log = vi.spyOn(console, 'log').mockImplementation(push);
    const error = vi.spyOn(console, 'error').mockImplementation(push);
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`${what} exited ${code ?? 0}`);
    }) as never);
    try {
      return await fn();
    } catch (err) {
      throw new Error(`${(err as Error).message}\n--- transcript ---\n${this.text()}`);
    } finally {
      log.mockRestore();
      error.mockRestore();
      exit.mockRestore();
    }
  }

  text(): string {
    // eslint-disable-next-line no-control-regex
    return this.lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  }
}

/** A builder's worktree on one project: the seed, and what a builder and a human do. */
class Project {
  readonly branch: string;
  /** status.yaml, relative to the repository root, with forward slashes. */
  readonly statusFile: string;
  readonly thread: string;
  readonly approvals: string[] = [];
  readonly log = new Transcript();
  pr: number | null = null;

  constructor(private readonly repo: RealRepo, private readonly forge: ScratchForge, readonly run: Run) {
    this.branch = `builder/${run.protocol}-${run.id}`;
    const statusPath = getStatusPath(repo.checkout, run.id, TITLE);
    this.statusFile = path.relative(repo.checkout, statusPath).split(path.sep).join('/');
    this.thread = `codev/state/${run.protocol}-${run.id}_thread.md`;

    repo.cutBranch(this.branch);
    const state = createInitialState(loadProtocol(repo.checkout, run.protocol), run.id, TITLE);
    state.phase = run.start;
    for (const gate of run.approvedBefore) {
      expect(state.gates[gate], `${run.protocol} has a ${gate} gate`).toBeDefined();
      state.gates[gate] = { status: 'approved', requested_at: SEEDED_AT, approved_at: SEEDED_AT };
    }
    writeState(statusPath, state);
    repo.git(repo.checkout, 'add', '--', this.statusFile);
    repo.git(repo.checkout, 'commit', '-q', '-m', `chore(porch): ${run.id} seeded at ${run.start}`);
    repo.git(repo.checkout, 'push', '-q', '-u', 'origin', this.branch);
  }

  get id(): string {
    return this.run.id;
  }

  head(): string {
    return this.repo.git(this.repo.checkout, 'rev-parse', 'HEAD').trim();
  }

  /** Commit `files` on the branch and push it, as a builder does. */
  commitAndPush(files: Record<string, string>, message: string): string {
    const sha = this.repo.commit(this.repo.checkout, files, message);
    this.repo.git(this.repo.checkout, 'push', '-q', 'origin', this.branch);
    return sha;
  }

  /**
   * The PR-carrying phase's work: the change and its review, pushed; the PR opened through the
   * forge and recorded with `porch done --pr` (once); then `porch done`.
   */
  async phaseWork(): Promise<void> {
    if (this.pr === null) {
      this.commitAndPush({
        [`src/${this.run.protocol}-${this.id}.ts`]: `export const change = ${JSON.stringify(this.run.name)};\n`,
        [`codev/reviews/${this.id}-${TITLE}.md`]: REVIEW,
      }, `[${this.run.name}] the change`);
      const created = this.forge.run('pr-create', { CODEV_PR_TITLE: `[${this.run.name}] the change`, CODEV_PR_BODY: '' }, this.repo.checkout);
      expect(created.status, created.stderr).toBe(0);
      const pr = (JSON.parse(created.stdout) as { number: number }).number;
      this.pr = pr;
      await this.log.porch(`porch done ${this.id} --pr ${pr} --branch ${this.branch}`, () =>
        done(this.repo.checkout, this.id, undefined, { pr, branch: this.branch }));
    }
    await this.signalDone();
  }

  async signalDone(): Promise<void> {
    await this.log.porch(`porch done ${this.id}`, () => done(this.repo.checkout, this.id));
  }

  /** Verify, before the merge: the ask when the architect made one, the head shown in the thread, then `porch done`. */
  async verify(): Promise<void> {
    const ask = this.run.ask;
    if (ask) await this.log.porch(`porch verify ${this.id} --ask "${ask}"`, () => verifyAsk(this.repo.checkout, this.id, ask));
    this.commitAndPush({ [this.thread]: `## Verify\n\nRan the PR's head with afx dev; the change works.\n` }, `[${this.run.name}] thread: verify`);
    await this.signalDone();
  }

  async approveGate(gate: string): Promise<void> {
    await this.log.porch(`porch approve ${this.id} ${gate} --a-human-explicitly-approved-this`, () =>
      approve(this.repo.checkout, this.id, gate, true));
    this.approvals.push(gate);
  }

  async porchNext(): Promise<PorchNextResponse> {
    const response = await this.log.porch(`porch next ${this.id}`, () => next(this.repo.checkout, this.id));
    this.log.note(`  → ${response.status}${response.gate ? ` (${response.gate})` : ''}: ${(response.tasks ?? []).map((t) => t.subject).join(' | ')}`);
    return response;
  }

  /** Drive the project until `porch next` hands the merge task; returns the merge line as handed. */
  async runToMergeTask(): Promise<MergeTask> {
    for (let step = 0; step < MAX_STEPS; step++) {
      const response = await this.porchNext();
      if (response.status === 'complete') return mergeTaskOf(response, this.log);
      if (response.status === 'gate_pending' && response.gate) {
        await this.approveGate(response.gate);
        continue;
      }
      const subject = response.status === 'tasks' ? response.tasks?.[0]?.subject : undefined;
      if (subject === 'Refresh your context') {
        // A refresh is owed until done (#1758): the builder refreshes, and the
        // receipt `afx self-refresh` leaves in the worktree is what porch reads.
        const boundary = /CONTEXT REFRESH BOUNDARY: `([^`]+)`/.exec(response.tasks?.[0]?.description ?? '')?.[1];
        fs.writeFileSync(
          path.join(this.repo.checkout, '.builder-refresh-challenge'),
          JSON.stringify({ nonce: 'n', issuedAt: Date.now(), boundary, consumedAt: Date.now() }),
        );
        continue;
      }
      if (subject === VERIFY_TASK) {
        await this.verify();
        continue;
      }
      if (subject?.startsWith('Consultation skipped')) {
        await this.signalDone();
        continue;
      }
      if (subject && /: (Build artifact|Complete phase work)$/.test(subject)) {
        await this.phaseWork();
        continue;
      }
      throw new Error(`porch next gave what no builder step answers\n--- transcript ---\n${this.log.text()}`);
    }
    throw new Error(`no merge task after ${MAX_STEPS} porch next calls\n--- transcript ---\n${this.log.text()}`);
  }
}

interface MergeTask {
  subject: string;
  /** The merge line, exactly as the task hands it. */
  line: string;
  /** The head it binds (`CODEV_PR_HEAD_SHA`). */
  head: string;
}

function mergeTaskOf(response: PorchNextResponse, log: Transcript): MergeTask {
  const task = response.tasks?.[0];
  if (!task || !task.subject.startsWith('Merge PR #')) {
    throw new Error(`porch next completed without a merge task\n--- transcript ---\n${log.text()}`);
  }
  const line = task.description.split('\n').map((l) => l.trim()).find((l) => l.includes('CODEV_PR_HEAD_SHA='));
  const head = line?.match(/CODEV_PR_HEAD_SHA=([0-9a-f]{40})\b/)?.[1];
  if (!line || !head) throw new Error(`the merge task carries no head-bound merge line:\n${task.description}`);
  return { subject: task.subject, line, head };
}

/** Run a handed `codev forge` line in the worktree, as the builder pastes it (`helpers/printed-line.ts`). */
function runLine(repo: RealRepo, line: string): Promise<PrintedLineRun> {
  return runPrintedLine(line, repo.checkout);
}

function showOnBase(repo: RealRepo, rev: string, file: string): string {
  return repo.git(repo.origin, 'show', `${rev}:${file}`);
}

const posix = process.platform === 'win32' ? describe.skip : describe;

posix('Spec 1229 S9: each PR-carrying protocol leaves the base terminal at the merge, with no commit after it', () => {
  const realRepo = useRealRepo();

  for (const run of RUNS) {
    it(run.name, async () => {
      const repo = realRepo();
      const forge = setUp(repo);
      const project = new Project(repo, forge, run);

      const task = await project.runToMergeTask();
      const pr = project.pr!;
      expect(task.subject).toBe(`Merge PR #${pr} at ${task.head.slice(0, 12)}`);
      expect(project.approvals).toEqual(run.approvals);
      // Porch's final record is the head it hands: local and pushed.
      expect(task.head).toBe(project.head());
      expect(repo.tip(repo.origin, project.branch)).toBe(task.head);
      expect(repo.git(repo.checkout, 'log', '-1', '--format=%s', task.head).trim()).toMatch(new RegExp(`^chore\\(porch\\): ${run.id} `));

      const baseBefore = repo.tip(repo.origin, 'main')!;
      const merged = await runLine(repo, task.line);
      expect(merged.status, merged.stderr).toBe(0);

      // The forge merged exactly the handed head, as a merge commit on the base.
      expect(forge.pr(pr)).toMatchObject({ state: 'MERGED', mergedHeadOid: task.head });
      const baseAfter = repo.tip(repo.origin, 'main')!;
      expect(repo.git(repo.origin, 'rev-parse', `${baseAfter}^1`, `${baseAfter}^2`).trim().split('\n')).toEqual([baseBefore, task.head]);

      // The base's status.yaml is porch's final record, byte for byte, and it is terminal.
      const baseStatus = showOnBase(repo, 'main', project.statusFile);
      expect(baseStatus).toBe(showOnBase(repo, task.head, project.statusFile));
      const state = yaml.load(baseStatus) as ProjectState;
      expect(state.phase).toBe('verified');
      expect(state.gates[run.lastGate]).toMatchObject({ status: 'approved', pr });
      expect(state.pr_history?.map((entry) => entry.pr_number)).toEqual([pr]);
      if (run.protocol === 'spir' || run.protocol === 'aspir') {
        // The thread entry verify asked for rode the PR too.
        expect(showOnBase(repo, 'main', project.thread)).toContain('## Verify');
        if (run.ask) {
          expect(state.context?.verify_ask_reason).toBe(run.ask);
          expect(state.context?.verify_skip_reason).toBeUndefined();
          expect(state.gates['verify-approval']).toMatchObject({ status: 'approved', pr });
          expect(state.gates['verify-approval'].approved_at).toBeDefined();
        } else {
          expect(state.context?.verify_skip_reason).toBe('not requested');
          expect(state.context?.verify_ask_reason).toBeUndefined();
          expect(state.gates['verify-approval']).toEqual({ status: 'pending' });
        }
      }

      // After the merge porch has nothing to do and writes nothing: no commit, local or pushed.
      const after = await project.porchNext();
      expect(after.status).toBe('complete');
      expect(after.tasks).toBeUndefined();
      expect(after.summary).toContain(`PR #${pr} merged at ${forge.pr(pr).mergedAt}; there is nothing left to merge.`);
      expect(project.head()).toBe(task.head);
      expect(repo.tip(repo.origin, project.branch)).toBe(task.head);
      expect(repo.git(repo.checkout, 'status', '--porcelain').trim()).toBe('');

      expect(forge.forgeCliCalls()).toEqual([]);
    }, RUN_TIMEOUT_MS);
  }
});

posix('Spec 1229 S9: a push after porch\'s head', () => {
  const realRepo = useRealRepo();

  it('makes the forge refuse the handed merge; the base does not move, and porch next names the new head', async () => {
    const repo = realRepo();
    const forge = setUp(repo);
    const project = new Project(repo, forge, RUNS[0]);
    const task = await project.runToMergeTask();
    const pr = project.pr!;
    const baseBefore = repo.tip(repo.origin, 'main');

    const later = project.commitAndPush({ 'notes.md': 'one more thing\n' }, 'one more thing');
    const refused = await runLine(repo, task.line);

    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(`refusing: PR #${pr}'s head is ${later}, not ${task.head}`);
    expect(repo.tip(repo.origin, 'main')).toBe(baseBefore);
    expect(forge.pr(pr).state).toBe('OPEN');

    // The builder asks porch again: the three heads agree on the new tip, and the task names it.
    const again = await project.porchNext();
    expect(mergeTaskOf(again, project.log)).toMatchObject({ subject: `Merge PR #${pr} at ${later.slice(0, 12)}`, head: later });
    expect(forge.forgeCliCalls()).toEqual([]);
  }, RUN_TIMEOUT_MS);
});
