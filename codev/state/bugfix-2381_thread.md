# bugfix-2381 thread

Issue #2381: artifact-canvas browser tests, the first tests fail when the runner is slow to compile
the fixture page.

## Investigate (2026-12-15)

Brief from the architect: reproduce first, with only this worktree's Vite cache for the examples page
removed and the first compile delayed in the trial; no CPU burners. Test harness only, no longer
timeouts on assertions, no retries. Only the package's own browser suite locally; ask before any other.

Setup: dependencies installed offline from the local pnpm store (no downloads). Trial files live in the
session scratch folder, never in the repo: a probe script (one Chromium page, logs navigations, requests
and page errors), a trial Vite config (the examples config plus a delay on every module compile, for a
slow runner), and a trial Playwright config that wraps the package's own.

### What happens on a cold cache (Vite 6.4, `vite:deps` debug log + probe)

1. Vite's dependency pre-scan does not use the page's `esbuild.jsx: 'automatic'`, so it compiles JSX
   the classic way and never sees `react/jsx-dev-runtime`. Its first pre-bundle lacks it.
2. Playwright waits only for the port. Vite declares its crawl over 50ms after start when no request
   has come, so by the time a worker's browser arrives the incomplete pre-bundle is committed.
3. The first page's JSX modules import `react/jsx-dev-runtime`. Vite finds it, bundles again with a new
   hash, and broadcasts a full page reload (`optimized dependencies changed. reloading`).
4. Fast machine: the page's HMR client is already connected, the page reloads and renders. Every cold
   run on this Mac shows the second bundle and the reload.
5. Slow compile (trial, 500ms per module): the reload is broadcast before the page's HMR client has
   connected, so the page never reloads. It runs with React from both pre-bundles (old and new hash),
   throws `Invalid hook call`, and never renders its heading. `goto` returned after 2.6s; heading never
   (60s). That is CI's failure: `goto` quick, `h1` not found in 5s, only the first page of each worker.
6. Same delay with the cache warm: no second bundle, no reload, heading 78ms after `goto`.

Ruled out: a delay on the dependency optimizer alone (it holds the page's requests, so `goto` absorbs
it and the tests pass slowly); a late HMR client alone without a slow compile (the page still rendered).

### Other browser suites

- `apps/web` starts `vite` the same way (waits for the port only). Its config uses `@vitejs/plugin-react`,
  which lists the JSX runtimes in `optimizeDeps.include` and scans JSX as automatic: a cold probe of its
  three fixture pages showed one pre-bundle, no reload. It still compiles each fixture page inside the
  first test that opens it. `ConversationView` is lazy in `AgentPane` but static in `conversation.html`.
- `packages/codev` Playwright configs start Tower, not Vite.

### The package's own suite under the trial (2 workers, as on CI; no repo change)

| Vite dependency cache | compile delay | result |
|---|---|---|
| removed (cold) | 500ms a module | 2 failed, 56 passed: `columns-fragmentation.spec.ts:26` and `:40`, `toHaveText` at line 16, element(s) not found, 5000ms. Same two tests, same line as CI. |
| kept (warm) | 500ms a module | 58 passed; the first two took 2.4s, `goto` absorbing the compile |

So a slow compile alone does not fail the suite. A cold cache does: the second pre-bundle and its reload
strand the first page of each worker.

### Root cause

`packages/artifact-canvas/playwright.config.ts` waits only for the port, so the first test of each worker
is Vite's first page load. On a cold dependency cache that load is the one Vite re-bundles under (it
missed `react/jsx-dev-runtime`, `examples/vite.config.ts`), and on a slow runner the page misses the
reload and stays broken.

### Fix plan (BUGFIX scope, harness only)

1. `examples/vite.config.ts`: `optimizeDeps.include: ['react/jsx-dev-runtime']`, so Vite's first
   pre-bundle is complete: no second bundle, no reload (Vite's own advice in that log line). Dev-only
   page, never built into the package.
2. A Playwright `globalSetup` that loads the fixture page once and waits for its heading, so no test
   pays for Vite's first compile. Playwright starts the webServer before globalSetup.
3. `apps/web`: the same warm-up of its three fixture pages.
4. Regression spec: a cold Vite server for the examples page (its own cache folder); after its first
   pre-bundle, load the page; the pre-bundle must be unchanged (no second bundle).

## Fix (2026-12-15)

Done as planned: `optimizeDeps.include: ['react/jsx-dev-runtime']` in `examples/vite.config.ts`; a
`globalSetup` in each suite (canvas: load the fixture page, wait for its heading, list page errors if it
never comes; web: `goto` each of the three fixture pages, whose `load` waits for the whole static module
graph); regression spec `playwright/cold-start.spec.ts`.

Regression spec: own Vite server for the examples page with an empty cache folder; waits for the first
pre-bundle's `_metadata.json`, loads the page, requires the heading and the same pre-bundle (dependency
set and browser hash). Without the `include` it fails naming `react/jsx-dev-runtime`; with it, passes.

Trial results with the fix (same trial as investigate; the trial Vite config now imports the committed
examples config):

| run | result |
|---|---|
| warm-up only, no `include` (my first after-run, by mistake on the old trial config), cold, 500ms | global setup fails after 60s, page error `Cannot read properties of null (reading 'useRef')`: the warm-up page is stranded the same way. The `include` is needed; a warm-up alone moves the failure, it does not remove it. |
| full fix, cold, 500ms, 2 workers | 59 passed (58 + regression spec); the two tests that failed take ~0.9s |
| web global setup called directly against a cold web server, 500ms | done in 8s, no reload; afterwards each fixture page loads in ~120ms. Without it, the first `goto` of each page took 2.7-4.9s, inside the first test. |

Not run locally: the web browser suite (the brief: ask first). Its CI job runs on the PR.

## PR (2026-12-15)

PR #2383. Fix-phase checks (`porch done`, after the architect's go): `packages/codev` build passed,
unit suite passed in 875s.

CMAP: codex APPROVE (high, no issues); claude APPROVE (high), non-blocking notes. Taken: the regression
spec's wait for the first pre-bundle now has its own bound and names what never came, and the web global
setup checks each fixture page's status, so a broken page fails by name instead of warming nothing. Left:
the canvas global setup repeats `openFixture`'s heading selector (the reviewer judged it fine as is); the
`react/jsx-runtime` note is informational (the examples page is never built).
After those edits: both type checks pass, artifact-canvas browser suite 59 passed, web global setup
passes against a cold web dev server. No page code changed, so the dashboard browser suite was not
dispatched; no platform code, so no Windows run.

## Gate and merge (2026-12-16)

CI: all 11 checks green on the gate head. The owner approved the `pr` gate (relayed by the architect,
00:36 UTC); approval recorded with `porch approve`. Merging the head porch's merge task names, once
`codev check pr` reports CLEAR on it.
