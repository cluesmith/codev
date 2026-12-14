/**
 * A fake forge for the real-git porch tests (Spec 1229).
 *
 * `createScratchForge(root, bare)` writes one `sh` script per PR concept under `<root>/forge/`.
 * Each script runs `forge.mjs`, which keeps the PRs in a JSON file (`prs.json`) and reads branch
 * tips from the bare repository `bare`, so the forge's answers follow what was really pushed:
 *
 * - `pr-view`: the PR's `state`, `mergedAt` and `headRefOid` (the branch tip in `bare`; the merged
 *   head once merged).
 * - `pr-merge`: merges the PR's head into its base in `bare` with `git merge --no-ff`, in a
 *   temporary clone. With `CODEV_PR_HEAD_SHA` set, it refuses unless that is the branch tip, as
 *   the presets' head-bound merge does.
 * - `pr-list`, `recently-merged`, `pr-search`, `pr-exists`: views of the JSON file.
 * - `pr-create`: records a new open PR, with the `CODEV_*` environment it ran with, and prints
 *   `{"number", "url"}`.
 *
 * `config` is the `forge` section for `.codev/config.json`: these concepts name their scripts,
 * and every other known concept is set to `null`, so no concept falls through to the GitHub
 * default. `trapBin` holds a `gh`, `glab` and `tea` that record their command line and fail; put
 * it first on PATH and assert `forgeCliCalls()` stays empty, so a missed override shows up as a
 * failure rather than a call to a real forge.
 *
 * POSIX only (the concepts are `sh` scripts).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getKnownConcepts } from '../../../../lib/forge.js';
import { REAL_GIT } from '../../../check/__tests__/helpers/git-fixture.js';
import { writeShScript } from '../../../../__tests__/helpers/warm-executables.js';

export type FakePrState = 'OPEN' | 'MERGED' | 'CLOSED';

export interface FakePr {
  number: number;
  title: string;
  body: string;
  headRefName: string;
  baseRefName: string;
  state: FakePrState;
  createdAt: string;
  mergedAt: string | null;
  /** The head that was merged, kept as GitHub keeps it after the branch moves or goes. */
  mergedHeadOid: string | null;
  /** The merge commit on the base. */
  mergeCommit: string | null;
  /** The `CODEV_*` variables `pr-create` ran with; absent for a PR a test added directly. */
  createdWith?: Record<string, string>;
}

export interface ConceptRun {
  status: number;
  stdout: string;
  stderr: string;
}

export interface ScratchForge {
  /** Directory holding the scripts, `prs.json` and the trap log. */
  dir: string;
  /** The `forge` section for `.codev/config.json`. */
  config: Record<string, string | null>;
  /** Directory holding the `gh` / `glab` / `tea` traps; put it first on PATH. */
  trapBin: string;
  /** Every PR, in number order. */
  prs(): FakePr[];
  /** PR `n`; throws when there is none. */
  pr(n: number): FakePr;
  /** Record a PR directly (as if opened elsewhere); returns its number. */
  addPr(pr: Partial<FakePr> & { headRefName: string }): number;
  /** Run a concept's script in `cwd` with `env` added, as porch would. */
  run(concept: string, env: Record<string, string>, cwd: string): ConceptRun;
  /** Command lines the trapped forge CLIs were run with; empty when none was. */
  forgeCliCalls(): string[];
}

/** The concepts this forge implements. */
export const SCRATCH_CONCEPTS = ['pr-view', 'pr-merge', 'pr-list', 'recently-merged', 'pr-search', 'pr-exists', 'pr-create'] as const;

const FORGE_CLIS = ['gh', 'glab', 'tea'];

/** A path that can stand in a shell command line as it is. */
function shellSafePath(p: string): string {
  if (!/^[A-Za-z0-9_@%+=:,./-]+$/.test(p)) {
    throw new Error(`scratch forge: path ${JSON.stringify(p)} needs shell quoting; use a temp directory without such characters`);
  }
  return p;
}

const FORGE_JS = `
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [STATE, BARE, GIT, DIR] = JSON.parse(process.env.SCRATCH_FORGE);
const concept = process.argv[2];
const env = process.env;

function fail(message, code = 1) {
  process.stderr.write('fake forge ' + concept + ': ' + message + '\\n');
  process.exit(code);
}
const load = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf-8')) : { prs: [] });
const save = (s) => writeFileSync(STATE, JSON.stringify(s, null, 2) + '\\n');
const git = (cwd, ...args) => execFileSync(GIT, args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function tip(branch) {
  try { return git(BARE, 'rev-parse', '--verify', '-q', 'refs/heads/' + branch); } catch { return null; }
}
const now = () => new Date().toISOString().replace(/\\.\\d+Z$/, 'Z');
const url = (n) => 'https://forge.invalid/scratch/pull/' + n;
function find(s, n) {
  const pr = s.prs.find((p) => p.number === Number(n));
  if (!pr) fail('no PR #' + n);
  return pr;
}
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');

switch (concept) {
  case 'pr-view': {
    const p = find(load(), env.CODEV_PR_NUMBER);
    const head = p.state === 'MERGED' ? p.mergedHeadOid : tip(p.headRefName);
    if (env.CODEV_INCLUDE_COMMENTS === '1') {
      process.stdout.write(p.title + '\\n' + p.state + '\\n');
      break;
    }
    out({
      number: p.number, title: p.title, body: p.body, url: url(p.number), state: p.state,
      author: { login: 'builder' }, baseRefName: p.baseRefName, headRefName: p.headRefName,
      headRefOid: head ?? '', isDraft: false, mergedAt: p.mergedAt,
      mergeCommit: p.mergeCommit ? { oid: p.mergeCommit } : null, reviewDecision: '',
    });
    break;
  }
  case 'pr-merge': {
    const s = load();
    const p = find(s, env.CODEV_PR_NUMBER);
    if (p.state !== 'OPEN') fail('PR #' + p.number + ' is ' + p.state + '; nothing to merge');
    const head = tip(p.headRefName);
    if (!head) fail('PR #' + p.number + "'s branch " + p.headRefName + ' is not on the remote');
    if (env.CODEV_PR_HEAD_SHA && env.CODEV_PR_HEAD_SHA !== head) {
      fail('refusing: PR #' + p.number + "'s head is " + head + ', not ' + env.CODEV_PR_HEAD_SHA);
    }
    const work = mkdtempSync(join(DIR, 'merge-'));
    try {
      git(work, 'clone', '-q', '--branch', p.baseRefName, BARE, 'w');
      const w = join(work, 'w');
      git(w, 'fetch', '-q', 'origin', 'refs/heads/' + p.headRefName);
      const fetched = git(w, 'rev-parse', 'FETCH_HEAD');
      if (fetched !== head) fail('PR #' + p.number + "'s branch moved during the merge (" + head + ' -> ' + fetched + ')');
      git(w, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #' + p.number + ' from ' + p.headRefName, head);
      git(w, 'push', '-q', 'origin', 'HEAD:refs/heads/' + p.baseRefName);
      p.mergeCommit = git(w, 'rev-parse', 'HEAD');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
    p.state = 'MERGED';
    p.mergedAt = now();
    p.mergedHeadOid = head;
    save(s);
    break;
  }
  case 'pr-list': {
    out(load().prs.filter((p) => p.state === 'OPEN').map((p) => ({
      number: p.number, title: p.title, url: url(p.number), reviewDecision: '', body: p.body,
      createdAt: p.createdAt, author: { login: 'builder' }, reviewRequests: [], isDraft: false,
    })));
    break;
  }
  case 'recently-merged': {
    const since = env.CODEV_SINCE_DATE ? Date.parse(env.CODEV_SINCE_DATE) : -Infinity;
    out(load().prs.filter((p) => p.state === 'MERGED' && Date.parse(p.mergedAt) > since).map((p) => ({
      number: p.number, title: p.title, url: url(p.number), body: p.body, createdAt: p.createdAt,
      mergedAt: p.mergedAt, headRefName: p.headRefName,
    })));
    break;
  }
  case 'pr-search': {
    // A small subset of GitHub's search syntax: head:<branch>, is:open|merged|closed, and
    // plain words, each of which must appear in the title, body or head branch.
    const terms = (env.CODEV_SEARCH_QUERY ?? '').split(/\\s+/).filter(Boolean);
    const matches = (p) => terms.every((t) => {
      if (t.startsWith('head:')) return p.headRefName === t.slice(5);
      if (t.startsWith('is:')) return p.state === t.slice(3).toUpperCase();
      return (p.title + '\\n' + p.body + '\\n' + p.headRefName).toLowerCase().includes(t.toLowerCase());
    });
    out(load().prs.filter(matches).map((p) => ({
      number: p.number, headRefName: p.headRefName, baseRefName: p.baseRefName, state: p.state,
    })));
    break;
  }
  case 'pr-exists': {
    const branch = env.CODEV_BRANCH_NAME ?? '';
    const exists = load().prs.some((p) => p.headRefName === branch && (p.state === 'OPEN' || p.state === 'MERGED'));
    process.stdout.write(exists ? 'true\\n' : 'false\\n');
    break;
  }
  case 'pr-create': {
    if (!env.CODEV_PR_TITLE) fail('CODEV_PR_TITLE is required', 2);
    if (env.CODEV_PR_BODY === undefined) fail('CODEV_PR_BODY is required (set it to "" for an empty body)', 2);
    const head = env.CODEV_PR_HEAD || git(process.cwd(), 'branch', '--show-current');
    if (!head) fail('no head branch: set CODEV_PR_HEAD or run on a branch', 2);
    const s = load();
    const number = s.prs.reduce((max, p) => Math.max(max, p.number), 0) + 1;
    const createdWith = Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('CODEV_')));
    s.prs.push({
      number, title: env.CODEV_PR_TITLE, body: env.CODEV_PR_BODY, headRefName: head,
      baseRefName: env.CODEV_PR_BASE || 'main', state: 'OPEN', createdAt: now(), mergedAt: null,
      mergedHeadOid: null, mergeCommit: null, createdWith,
    });
    save(s);
    out({ number, url: url(number) });
    break;
  }
  default:
    fail('unknown concept', 2);
}
`;

export function createScratchForge(root: string, bare: string): ScratchForge {
  const dir = shellSafePath(path.join(root, 'forge'));
  shellSafePath(process.execPath);
  const trapBin = path.join(dir, 'trap-bin');
  fs.mkdirSync(trapBin, { recursive: true });
  const stateFile = path.join(dir, 'prs.json');
  const trapLog = path.join(dir, 'forge-cli-calls.log');
  const forgeJs = path.join(dir, 'forge.mjs');
  fs.writeFileSync(forgeJs, FORGE_JS);
  fs.writeFileSync(stateFile, JSON.stringify({ prs: [] }, null, 2) + '\n');

  // The forge's own settings ride in one variable set by each script, so a concept command
  // run with any environment (porch's, or a merge line a builder pastes) finds them.
  const settings = JSON.stringify([stateFile, bare, REAL_GIT, dir]).replace(/'/g, `'\\''`);
  const config: Record<string, string | null> = {};
  for (const concept of getKnownConcepts()) config[concept] = null;
  for (const concept of SCRATCH_CONCEPTS) {
    const script = path.join(dir, `${concept}.sh`);
    writeShScript(
      script,
      `#!/bin/sh\nSCRATCH_FORGE='${settings}' exec "${process.execPath}" "${forgeJs}" ${concept}\n`,
    );
    config[concept] = shellSafePath(script);
  }

  for (const cli of FORGE_CLIS) {
    writeShScript(
      path.join(trapBin, cli),
      `#!/bin/sh\nprintf '%s\\n' "${cli} $*" >> "${trapLog}"\necho "scratch forge: a real forge CLI was run: ${cli} $*" >&2\nexit 127\n`,
    );
  }

  const readPrs = (): FakePr[] => (JSON.parse(fs.readFileSync(stateFile, 'utf-8')) as { prs: FakePr[] }).prs;

  return {
    dir,
    config,
    trapBin,
    prs: () => [...readPrs()].sort((a, b) => a.number - b.number),
    pr(n) {
      const found = readPrs().find((p) => p.number === n);
      if (!found) throw new Error(`scratch forge: no PR #${n}`);
      return found;
    },
    addPr(pr) {
      const prs = readPrs();
      const number = pr.number ?? prs.reduce((max, p) => Math.max(max, p.number), 0) + 1;
      if (prs.some((p) => p.number === number)) throw new Error(`scratch forge: PR #${number} exists`);
      prs.push({
        number,
        title: `PR ${number}`,
        body: '',
        baseRefName: 'main',
        state: 'OPEN',
        createdAt: '2026-01-01T00:00:00Z',
        mergedAt: null,
        mergedHeadOid: null,
        mergeCommit: null,
        ...pr,
      });
      fs.writeFileSync(stateFile, JSON.stringify({ prs }, null, 2) + '\n');
      return number;
    },
    run(concept, env, cwd) {
      const command = config[concept];
      if (!command) throw new Error(`scratch forge: ${concept} is not one of its concepts`);
      const result = spawnSync('sh', ['-c', command], { cwd, env: { ...process.env, ...env }, encoding: 'utf-8' });
      return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
    },
    forgeCliCalls: () => (fs.existsSync(trapLog) ? fs.readFileSync(trapLog, 'utf-8').trim().split('\n') : []),
  };
}
