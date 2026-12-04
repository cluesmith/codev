// Unit tests for push-kind (#2073): node --test 'scripts/ci/*.test.mjs'
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { decide, describe as describeDecision, isStatusOnly, isStatusPath, main, MAX_CHAIN, parseCommit, parseRuns, walkStatusChain, workflowFile } from './push-kind.mjs';

const sha = (n) => n.toString(16).padStart(40, '0');
const STATUS = 'codev/projects/2073-ci-push-kind/status.yaml';

/** A first-parent history, oldest first: [files, extraParents?] per commit; commit i is sha(i + 1). */
function history(...commits) {
  const map = new Map();
  commits.forEach((files, i) => {
    const parents = i === 0 ? [sha(999)] : [sha(i)];
    const entry = Array.isArray(files) ? { files } : files;
    map.set(sha(i + 1), { sha: sha(i + 1), parents: [...parents, ...(entry.extraParents ?? [])], files: entry.files });
  });
  const head = sha(commits.length);
  const getCommit = async (s) => {
    const c = map.get(s);
    if (!c) throw new Error(`read past the history: ${s}`);
    return c;
  };
  return { head, getCommit };
}

const MERGE_BASE = sha(999);
const run = (id, n, status, conclusion = null) => ({ id, headSha: sha(n), status, conclusion, url: `https://github.com/o/r/actions/runs/${id}` });
const ok = (id, n) => run(id, n, 'completed', 'success');

async function decideFor(commits, runs, currentRunId = 9999) {
  const { head, getCommit } = history(...commits);
  return decide(await walkStatusChain(head, MERGE_BASE, getCommit), runs, currentRunId);
}

describe('status-only paths', () => {
  it('matches only codev/projects/<dir>/status.yaml', () => {
    assert.equal(isStatusPath(STATUS), true);
    for (const p of ['codev/projects/status.yaml', 'codev/projects/a/b/status.yaml', 'x/codev/projects/a/status.yaml', 'codev/projects/a/status.yml', 'codev/projects/a/notes.md', 'codev/status.yaml']) {
      assert.equal(isStatusPath(p), false, p);
    }
  });

  it('an empty commit, a merge, or a list that may be cut is not status-only', () => {
    assert.equal(isStatusOnly({ parents: [sha(1)], files: [] }), false);
    assert.equal(isStatusOnly({ parents: [sha(1), sha(2)], files: [STATUS] }), false);
    assert.equal(isStatusOnly({ parents: [sha(1)], files: null }), false);
    assert.equal(isStatusOnly({ parents: [sha(1)], files: [STATUS, 'codev/projects/9-x/status.yaml'] }), true);
  });
});

describe('classifying the head', () => {
  it('a code head runs everything', async () => {
    const d = await decideFor([['src/a.ts'], ['src/b.ts']], [ok(1, 1)]);
    assert.deepEqual([d.skip, d.kind], [false, 'code']);
  });

  it('one status commit over a green code commit skips, relying on that run', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS]], [ok(10, 1)]);
    assert.deepEqual([d.skip, d.kind, d.codeCommit, d.run.id], [true, 'verdict', sha(1), 10]);
    assert.match(describeDecision(d), /1 status-only commit over code commit 000000000000; this workflow passed on the same code in run https:\/\/github\.com\/o\/r\/actions\/runs\/10/);
  });

  it('several status commits over a green code commit skip, relying on the code commit run', async () => {
    const runs = [ok(11, 2), ok(10, 1), run(12, 3, 'in_progress')];
    const d = await decideFor([['src/a.ts'], [STATUS], [STATUS], [STATUS]], runs);
    assert.deepEqual([d.skip, d.kind, d.chain, d.run.id], [true, 'verdict', 3, 10]);
  });

  it('a success on a status commit below the head counts when the code commit has no run', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS], [STATUS]], [ok(20, 2)]);
    assert.deepEqual([d.skip, d.run.id], [true, 20]);
  });

  it('status over red runs everything', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS]], [run(10, 1, 'completed', 'failure')]);
    assert.deepEqual([d.skip, d.kind, d.run.id], [false, 'failed', 10]);
    assert.match(describeDecision(d), /concluded failure — running everything/);
  });

  it('status over cancelled runs everything', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS]], [run(10, 1, 'completed', 'cancelled')]);
    assert.deepEqual([d.skip, d.kind], [false, 'failed']);
  });

  it('a failure on the same code wins over a success: red code never shows green', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS], [STATUS]], [ok(10, 1), run(11, 2, 'completed', 'failure')]);
    assert.deepEqual([d.skip, d.kind, d.run.id], [false, 'failed', 11]);
  });

  it('status over a run still in progress runs everything (never waits)', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS]], [run(10, 1, 'in_progress')]);
    assert.deepEqual([d.skip, d.kind, d.run.id], [false, 'running', 10]);
    assert.match(describeDecision(d), /is still in_progress — running everything/);
  });

  it('status with no run on the same code runs everything', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS]], []);
    assert.deepEqual([d.skip, d.kind], [false, 'no-run']);
  });

  it('runs on the head itself, on other code, and the current run do not count', async () => {
    const runs = [ok(30, 2), ok(31, 7), { ...ok(9999, 1) }];
    const d = await decideFor([['src/a.ts'], [STATUS]], runs, 9999);
    assert.deepEqual([d.skip, d.kind, d.runs], [false, 'no-run', 0]);
  });

  it('a commit touching a status file and one other file is a code commit', async () => {
    const d = await decideFor([['src/a.ts'], [STATUS, 'scripts/ci/push-kind.mjs']], [ok(10, 1)]);
    assert.deepEqual([d.skip, d.kind], [false, 'code']);
  });

  it('a status file outside codev/projects/ is a code commit', async () => {
    const d = await decideFor([['src/a.ts'], ['docs/projects/2073-x/status.yaml']], [ok(10, 1)]);
    assert.deepEqual([d.skip, d.kind], [false, 'code']);
  });

  it('a merge commit in the chain is the code commit', async () => {
    const d = await decideFor([['src/a.ts'], { files: [STATUS], extraParents: [sha(500)] }, [STATUS]], [ok(10, 1), ok(20, 2)]);
    assert.deepEqual([d.skip, d.codeCommit, d.chain, d.run.id], [true, sha(2), 1, 20]);
  });

  it('a chain reaching the merge base takes the merge base as the code commit', async () => {
    const d = await decideFor([[STATUS], [STATUS]], [{ ...ok(40, 999) }]);
    assert.deepEqual([d.skip, d.codeCommit, d.chain], [true, MERGE_BASE, 2]);
  });

  it(`more than ${MAX_CHAIN} status commits runs everything`, async () => {
    const d = await decideFor([['src/a.ts'], ...Array.from({ length: MAX_CHAIN + 1 }, () => [STATUS])], [ok(10, 1)]);
    assert.deepEqual([d.skip, d.kind], [false, 'too-long']);
  });
});

describe('reading the API', () => {
  it('a renamed file counts both of its paths', () => {
    const c = parseCommit({ parents: [{ sha: sha(1) }], files: [{ filename: STATUS, previous_filename: 'src/status.yaml' }] }, sha(2));
    assert.deepEqual(c.files, [STATUS, 'src/status.yaml']);
    assert.equal(isStatusOnly(c), false);
  });

  it('a full page of files may be cut, so it is not status-only', () => {
    const files = Array.from({ length: 300 }, (_, i) => ({ filename: `codev/projects/${i}-x/status.yaml` }));
    assert.equal(parseCommit({ parents: [{ sha: sha(1) }], files }, sha(2)).files, null);
  });

  it('refuses a response it does not recognise', () => {
    assert.throws(() => parseCommit({ parents: [] }, sha(2)), /no parents or files/);
    assert.throws(() => parseRuns({ total_count: 2, workflow_runs: [] }, sha(2)), /more than one page/);
    assert.throws(() => parseRuns({ total_count: 1, workflow_runs: [{ id: 1, status: 'completed', html_url: 'u', head_sha: 'x' }] }, sha(2)), /not a commit SHA/);
  });

  it('names the workflow file from GITHUB_WORKFLOW_REF', () => {
    assert.equal(workflowFile('o/r/.github/workflows/test.yml@refs/pull/7/merge', 'o/r'), 'test.yml');
    assert.throws(() => workflowFile('x/y/.github/workflows/test.yml@main', 'o/r'), /names no workflow/);
  });
});

describe('main', () => {
  const realFetch = globalThis.fetch;
  let dir;
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function env(extra = {}) {
    dir = mkdtempSync(path.join(tmpdir(), 'push-kind-'));
    return {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_API_URL: 'https://api.test',
      GH_TOKEN: 't',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_BASE_REF: 'main',
      GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/test.yml@refs/pull/7/merge',
      GITHUB_RUN_ID: '9999',
      PR_HEAD_SHA: sha(2),
      GITHUB_OUTPUT: path.join(dir, 'out'),
      ...extra,
    };
  }

  const routes = {
    '/repos/o/r/compare/main...0000000000000000000000000000000000000002?per_page=1': { merge_base_commit: { sha: MERGE_BASE } },
    [`/repos/o/r/commits/${sha(2)}?per_page=300`]: { parents: [{ sha: sha(1) }], files: [{ filename: STATUS }] },
    [`/repos/o/r/commits/${sha(1)}?per_page=300`]: { parents: [{ sha: MERGE_BASE }], files: [{ filename: 'src/a.ts' }] },
    [`/repos/o/r/actions/workflows/test.yml/runs?head_sha=${sha(1)}&per_page=100`]: {
      total_count: 1,
      workflow_runs: [{ id: 10, head_sha: sha(1), status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/10' }],
    },
  };

  const response = (status, body, link = null) => ({ ok: status === 200, status, json: async () => body, headers: { get: (h) => (h === 'link' ? link : null) } });
  const serve = (table, links = {}) => async (url) => {
    const path = url.replace('https://api.test', '');
    return table[path] ? response(200, table[path], links[path]) : response(404, {});
  };

  it('skips a status-only head over a green run and writes skip=true', async () => {
    globalThis.fetch = serve(routes);
    const e = env();
    const { skip, line } = await main(e);
    assert.equal(skip, true);
    assert.match(line, /runs\/10/);
    assert.equal(readFileSync(e.GITHUB_OUTPUT, 'utf8'), 'skip=true\n');
  });

  it('a commit whose files run onto a next page is a code commit', async () => {
    globalThis.fetch = serve(routes, { [`/repos/o/r/commits/${sha(2)}?per_page=300`]: '<https://api.test/x?page=2>; rel="next", <https://api.test/x?page=4>; rel="last"' });
    const { skip, line } = await main(env());
    assert.equal(skip, false);
    assert.match(line, /code push: head 000000000000 changes more than porch status files/);
  });

  it('runs everything on a non-pull_request event, reading nothing', async () => {
    globalThis.fetch = async () => assert.fail('no read expected');
    const e = env({ GITHUB_EVENT_NAME: 'push' });
    assert.equal((await main(e)).skip, false);
    assert.equal(readFileSync(e.GITHUB_OUTPUT, 'utf8'), 'skip=false\n');
  });

  it('runs everything when the runs cannot be read (a fork token without access)', async () => {
    globalThis.fetch = async (url) => (url.includes('/actions/') ? response(403, {}) : serve(routes)(url));
    const e = env();
    const { skip, line } = await main(e);
    assert.equal(skip, false);
    assert.match(line, /could not read history or runs \(GET .*: HTTP 403\) — running everything/);
    assert.equal(readFileSync(e.GITHUB_OUTPUT, 'utf8'), 'skip=false\n');
  });

  it('runs everything when the network fails or the token is missing', async () => {
    globalThis.fetch = async () => {
      throw new TypeError('fetch failed');
    };
    assert.match((await main(env())).line, /could not read history or runs \(GET .*: fetch failed\)/);
    rmSync(dir, { recursive: true, force: true });
    assert.match((await main(env({ GH_TOKEN: '' }))).line, /could not read history or runs \(GH_TOKEN is not set\)/);
  });
});
