#!/usr/bin/env node
/**
 * push-kind (#2073): may this pull_request run skip its heavy jobs?
 *
 * Porch records each phase change as a commit touching only
 * `codev/projects/<id>/status.yaml` and pushes it. Such a head holds the same code as the
 * commit below it, so a workflow that already passed on that code need not run again.
 *
 *   1. Only `pull_request` runs may skip. A push, a schedule or a manual run runs everything.
 *   2. Walk back from the PR head while each commit is status-only: one parent, and every
 *      changed path matching `codev/projects/<dir>/status.yaml`. Those commits are the status
 *      chain; the first other commit, or the merge base, is the code commit. No status
 *      chain: a code push.
 *   3. Gather this workflow's runs whose head is the code commit or a status commit below the
 *      head. Skip only when at least one has completed, every completed one concluded
 *      `success`, and none failed, was cancelled or ended otherwise. Runs still in progress
 *      are reported but neither grant nor block the skip.
 *   4. Anything else runs in full, including any read that fails: never wait, never copy a
 *      failure.
 *
 * Writes `skip=true|false` to $GITHUB_OUTPUT and prints the case it took, with the run it
 * relied on. Run by the `push-kind` job of test.yml and e2e.yml; unit tests beside it
 * (`node --test 'scripts/ci/*.test.mjs'`).
 */

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * The one kind of path a status-only commit may change. Deliberately narrower than
 * `codev check pr`'s porch-only (anything under `codev/projects/`, packages/codev/src/commands/
 * check/porch-only.ts): that one only reads CI results, this one decides whether CI runs.
 */
const STATUS_FILE = /^codev\/projects\/[^/]+\/status\.yaml$/;
/** Longer status chains than this are not walked: the head runs everything. */
export const MAX_CHAIN = 30;
/** The API lists at most 300 files of a commit per page: a full page may have been cut. */
const FILES_PAGE = 300;

/** A read of history or runs that failed: the run goes ahead in full, saying why. */
export class ReadError extends Error {}

export function isStatusPath(path) {
  return STATUS_FILE.test(path);
}

/**
 * `commit`: `{ sha, parents: string[], files: string[] | null }`, `files` listing every
 * changed path (both sides of a rename) or null when the list may be incomplete.
 * An empty commit is not status-only: an empty push is how a run is asked for again.
 */
export function isStatusOnly(commit) {
  return commit.parents.length === 1 && commit.files !== null && commit.files.length > 0 && commit.files.every(isStatusPath);
}

/**
 * Walk from `head` toward `mergeBase` through status-only commits, reading each with
 * `getCommit(sha)`. Returns `{ codeCommit, statusChain }` (statusChain head-first, empty for
 * a code push), or `{ tooLong: true, statusChain }` past MAX_CHAIN.
 */
export async function walkStatusChain(head, mergeBase, getCommit, max = MAX_CHAIN) {
  const statusChain = [];
  let sha = head;
  for (;;) {
    if (sha === mergeBase) return { codeCommit: sha, statusChain };
    if (statusChain.length === max) return { tooLong: true, statusChain };
    const commit = await getCommit(sha);
    if (!isStatusOnly(commit)) return { codeCommit: sha, statusChain };
    statusChain.push(sha);
    sha = commit.parents[0];
  }
}

/**
 * Decide from a walk and this workflow's runs (`{ id, headSha, status, conclusion, url }`).
 * Only runs on the code commit or a status commit below the head count, and never the
 * current run. Returns `{ skip, kind, ... }`; `kind` is one of
 * code | too-long | verdict | failed | running | no-run.
 */
export function decide(walk, runs, currentRunId) {
  if (walk.tooLong) return { skip: false, kind: 'too-long', chain: walk.statusChain.length };
  const { codeCommit, statusChain } = walk;
  if (statusChain.length === 0) return { skip: false, kind: 'code', codeCommit };

  // Same code, oldest first: the code commit, then the status commits up to (not) the head.
  const sameCode = [codeCommit, ...statusChain.slice(1).reverse()];
  const relevant = runs.filter((run) => sameCode.includes(run.headSha) && run.id !== currentRunId);
  const base = { codeCommit, chain: statusChain.length, runs: relevant.length };
  const completed = relevant.filter((run) => run.status === 'completed');
  const bad = completed.find((run) => run.conclusion !== 'success');
  if (bad) return { ...base, skip: false, kind: 'failed', run: bad };
  if (completed.length === 0) {
    const going = relevant.find((run) => run.status !== 'completed');
    return going ? { ...base, skip: false, kind: 'running', run: going } : { ...base, skip: false, kind: 'no-run' };
  }
  // Rely on the success nearest the code commit: the run most likely to have run in full.
  const byAge = (run) => sameCode.indexOf(run.headSha);
  const run = completed.reduce((best, r) => (byAge(r) < byAge(best) ? r : best));
  return { ...base, skip: true, kind: 'verdict', run };
}

const short = (sha) => sha.slice(0, 12);

/** One line saying which case was taken, and why. */
export function describe(decision) {
  const { kind, run } = decision;
  const over = decision.codeCommit ? `${decision.chain} status-only commit${decision.chain === 1 ? '' : 's'} over code commit ${short(decision.codeCommit)}` : '';
  switch (kind) {
    case 'code':
      return `code push: head ${short(decision.codeCommit)} changes more than porch status files — running everything`;
    case 'too-long':
      return `more than ${MAX_CHAIN} status-only commits above the code — running everything`;
    case 'verdict':
      return `status-only push: ${over}; this workflow passed on the same code in run ${run.url} (head ${short(run.headSha)}) — skipping the heavy jobs`;
    case 'failed':
      return `status-only push: ${over}; run ${run.url} (head ${short(run.headSha)}) on the same code concluded ${run.conclusion} — running everything`;
    case 'running':
      return `status-only push: ${over}; run ${run.url} (head ${short(run.headSha)}) on the same code is still ${run.status} — running everything`;
    case 'no-run':
      return `status-only push: ${over}; no run of this workflow on the same code — running everything`;
    default:
      throw new Error(`unknown decision kind ${JSON.stringify(kind)}`);
  }
}

// =============================================================================
// GitHub reads (GITHUB_TOKEN, read-only)
// =============================================================================

function need(value, what) {
  if (value === undefined || value === null || value === '') throw new ReadError(`${what} is not set`);
  return value;
}

function makeApi(env) {
  const base = need(env.GITHUB_API_URL, 'GITHUB_API_URL');
  const token = need(env.GH_TOKEN, 'GH_TOKEN');
  return async (path) => {
    let res;
    try {
      res = await fetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new ReadError(`GET ${path}: ${err.message}`);
    }
    if (!res.ok) throw new ReadError(`GET ${path}: HTTP ${res.status}`);
    let data;
    try {
      data = await res.json();
    } catch (err) {
      throw new ReadError(`GET ${path}: ${err.message}`);
    }
    // A next page means this one does not hold the whole list (a commit's files, for one).
    return { data, more: /\brel="next"/.test(res.headers.get('link') ?? '') };
  };
}

function shaOf(value, what) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) throw new ReadError(`${what} is not a commit SHA: ${JSON.stringify(value)}`);
  return value;
}

/**
 * A commit as `isStatusOnly` reads it, from GET /repos/{repo}/commits/{sha}. `more`: the
 * response has a next page, so its file list is incomplete.
 */
export function parseCommit(data, sha, more = false) {
  if (!Array.isArray(data?.parents) || !Array.isArray(data?.files)) throw new ReadError(`commit ${sha}: no parents or files in the response`);
  const parents = data.parents.map((p, i) => shaOf(p?.sha, `commit ${sha} parent ${i + 1}`));
  const files = [];
  for (const file of data.files) {
    if (typeof file?.filename !== 'string') throw new ReadError(`commit ${sha}: a changed file has no filename`);
    files.push(file.filename);
    if (typeof file.previous_filename === 'string') files.push(file.previous_filename);
  }
  return { sha, parents, files: more || data.files.length >= FILES_PAGE ? null : files };
}

/** Runs as `decide` reads them, from GET /repos/{repo}/actions/workflows/{file}/runs. */
export function parseRuns(data, sha) {
  if (!Array.isArray(data?.workflow_runs) || typeof data.total_count !== 'number') throw new ReadError(`runs on ${sha}: no workflow_runs in the response`);
  if (data.total_count > data.workflow_runs.length) throw new ReadError(`runs on ${sha}: ${data.total_count} runs, more than one page`);
  return data.workflow_runs.map((run) => {
    if (typeof run?.id !== 'number' || typeof run.status !== 'string' || typeof run.html_url !== 'string') {
      throw new ReadError(`runs on ${sha}: a run without id, status or html_url`);
    }
    return { id: run.id, headSha: shaOf(run.head_sha, `run ${run.id} head_sha`), status: run.status, conclusion: run.conclusion ?? null, url: run.html_url };
  });
}

/** `.github/workflows/test.yml` from `owner/repo/.github/workflows/test.yml@refs/...`. */
export function workflowFile(workflowRef, repo) {
  const prefix = `${repo}/.github/workflows/`;
  const at = workflowRef?.lastIndexOf('@') ?? -1;
  if (!workflowRef?.startsWith(prefix) || at < 0) throw new ReadError(`GITHUB_WORKFLOW_REF ${JSON.stringify(workflowRef)} names no workflow of ${repo}`);
  return workflowRef.slice(prefix.length, at);
}

async function classify(env) {
  const api = makeApi(env);
  const repo = need(env.GITHUB_REPOSITORY, 'GITHUB_REPOSITORY');
  const head = shaOf(env.PR_HEAD_SHA, 'PR_HEAD_SHA');
  const baseRef = need(env.GITHUB_BASE_REF, 'GITHUB_BASE_REF');
  const workflow = workflowFile(env.GITHUB_WORKFLOW_REF, repo);
  const currentRunId = Number(need(env.GITHUB_RUN_ID, 'GITHUB_RUN_ID'));

  const compare = await api(`/repos/${repo}/compare/${encodeURIComponent(baseRef)}...${head}?per_page=1`);
  const mergeBase = shaOf(compare.data?.merge_base_commit?.sha, 'merge base');
  const walk = await walkStatusChain(head, mergeBase, async (sha) => {
    const commit = await api(`/repos/${repo}/commits/${sha}?per_page=${FILES_PAGE}`);
    return parseCommit(commit.data, sha, commit.more);
  });
  const runs = [];
  if (!walk.tooLong && walk.statusChain.length > 0) {
    for (const sha of [walk.codeCommit, ...walk.statusChain.slice(1)]) {
      runs.push(...parseRuns((await api(`/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?head_sha=${sha}&per_page=100`)).data, sha));
    }
  }
  return decide(walk, runs, currentRunId);
}

/** The decision for this run, and the line that explains it. A failed read runs everything. */
export async function main(env = process.env) {
  let skip = false;
  let line;
  if (env.GITHUB_EVENT_NAME !== 'pull_request') {
    line = `${env.GITHUB_EVENT_NAME ?? 'unknown'} event: only pull_request runs may skip — running everything`;
  } else {
    try {
      const decision = await classify(env);
      skip = decision.skip;
      line = describe(decision);
    } catch (err) {
      if (!(err instanceof ReadError)) throw err;
      line = `could not read history or runs (${err.message}) — running everything`;
      console.log(`::warning title=push-kind::${line}`);
    }
  }
  console.log(`push-kind: ${line}`);
  console.log(`::notice title=push-kind::skip=${skip}: ${line}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `skip=${skip}\n`);
  return { skip, line };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
