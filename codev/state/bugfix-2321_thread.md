# bugfix-2321 thread

Issue #2321: the dashboard test "N=3, attribution renders for three sibling architects"
(`spec-823-builder-attribution.test.ts`) passed only on a retry, run after run.

## Investigate

**The first attempt's own evidence.** The dashboard suite's logs on main (13 runs, 5 to 15 December)
show N=3 retried in 10 of them and N=2 in 1. Every one of those first attempts failed the same way:

```
"route.fetch: Target page, context or browser has been closed …" while running route callback.
  at spec-823-builder-attribution.test.ts:97  const response = await route.fetch();
```

This is not an assertion failure. Each failing first attempt had already passed all its own
assertions (six attribution spans, each architect's name). It failed because the test's `/api/state`
route was still waiting for Tower to answer when the page closed.

**What it waited for, and why N=3.** A probe copy of the file logged every `/api/state` read, every
WebSocket, and when the test body ended. It ran alone on a trial Tower with its own port, state
directory and socket directory, with #2277's `afterEach` removed:

- The mocked architects carry made-up terminal ids (`term-823-main`, …). The page opens a terminal
  WebSocket for each architect, and Tower closes each one as an unknown session.
- Each such close makes the page read `/api/state` again (#991: a session that comes back under a new
  id after a Tower restart is found this way). That gives one extra read at N=1, two at N=2 and three
  at N=3, all about 10 to 30 ms after the first render.
- The test ends right after the first render, and the mock passed each read on to Tower. At N=3 the
  third read was still waiting when the page closed, so N=3 failed 10 runs out of 10. N=1, N=2 and
  layout passed 10 out of 10.

**Whether a person sees it: no.** The Work view shows "Loading..." until `/api/state` is in
(`apps/web/src/components/WorkView.tsx`: `overview: state ? … : null`). Builder rows therefore
render only once the architect count is known, so there is never a first render without
attribution. The cause is in the test, not the product.

**Already masked on main.** PR #2297 (fixes #2277) merged on 14 December at 22:25 UTC, after this
issue was filed. It added `afterEach(page.unrouteAll({ behavior: 'ignoreErrors' }))` to this file,
which drops the read left waiting. Since then this test has not been retried in any of the
50 completed dashboard runs, including main's run on 15 December. That change hides the read left
waiting rather than removing it.

**Fix chosen: in the test.** Read Tower's real workspace state once, before the page opens, and
answer every read from memory, so no read waits on Tower. Remove #2277's `afterEach` from this
file, so that a read left waiting fails loudly again. The N=3 test is then its own regression
test.

**Other tests retried in recent runs.** The counts come from the dashboard suite's logs, with the
prefix stripped up to the timestamp. An earlier fixed-column pass missed lines, because the
step-name column changes width between runs.

- **On main** (13 runs): spec-823 N=3 retried in 10 runs and N=2 in 1. spec-2269's phone case
  retried once, on 15 December, before PR #2352, so it is not counted. Nothing else was retried.
- **In the 50 completed runs since #2297** (branches included):
  - In the 8 runs containing #2352: spec-2202 size-holder, once.
  - In the 42 runs without #2352: spec-2269 phone case 31, spec-2269 desktop held-request case 5,
    apps/web #2226 one icon 2, spec-2299-track desktop Track case 1, and apps/web R6.6 1 (that test
    has since been removed with Explain, in #2335).
- **Same shape as this issue** (a passed-through `route.fetch` cut off when the page closed): none.
  "while running route callback" appears only in spec-823's runs.

## Fix

The fix is in `spec-823-builder-attribution.test.ts` only:
- `mockState` reads Tower's real state once, before the page opens, through the keyed `request`
  fixture. If that read fails, the test fails.
- Every `/api/state` read the page makes is answered from memory with `route.fulfill()`.
- #2277's `afterEach(unrouteAll({ behavior: 'ignoreErrors' }))` is removed from this file.

**Why a fulfill cannot fail this way.** I checked this in the source of Playwright 1.59.1:
- `route.fulfill()` sends its answer through `_raceWithTargetClose` → `LongStandingScope.safeRace`,
  which resolves quietly when the page's closed scope closes.
- `route.fetch()` has no such race. When the page closes it rejects, and `RouteHandler._handleImpl`
  rethrows that as "… while running route callback".

**Local runs.** These ran alone on a trial Tower (own port, state directory and socket directory),
with no retries:
- Without the fix (the file as on main, minus #2277's `afterEach`): 10 of 40 failed. N=3 failed 9 of
  10 and N=1 failed 1 of 10, all with the route-callback error.
- With the fix: 80 of 80 passed, each test 20 of 20.

## PR

PR #2373 is open. Both reviewers approved with high confidence:
- **codex:** no issues.
- **claude:** checked the Playwright claims line by line in 1.59.1 and found they hold. It made four
  points, none blocking:
  - The PR body now says plainly that removing the `afterEach` is the part of the guard that does not
    depend on timing.
  - The gate-head dashboard run is named below once dispatched.
  - The `makeArchitect` comment is reworded.
  - It suggested a follow-up issue for the sibling files. I did not file one, because the brief says no
    fix for them here; that is the architect's call.

**Sibling files.** These still pass a polled read on to Tower with `route.fetch()`, and are not changed
here:
- `/api/state`: `architect-pane-layout` (this issue's exact shape, made-up architect terminal ids
  included), `team-tab` and `bugfix-2253-keyboard`, each behind #2297's `ignoreErrors` cleanup, and
  `spec-2136-conversation`, which has no cleanup.
- `/api/overview`: `spec-2141-input`.
- `/api/machine…`: `spec-2041-machine-tab`, `spec-2041-two-pane`, `spec-2045-machine-view` and the
  `made-up-machine` helper.

None of them shows the error in the logs read here.

## Gate

Checks on gate head `0aaaa400a`, first run:
- **PR checks:** all 11 passed.
- **Dashboard suite** (dispatched once, run 49630917412): passed, with no test retried or failed in
  any step. spec-823 passed on its first attempt.

The owner approved the PR at the `pr` gate on 15 December, through the Attention page, and the
architect relayed it. Recorded with `porch approve`. Next: porch's final record, then the merge of
the head it names.
