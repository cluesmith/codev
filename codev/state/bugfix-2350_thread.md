# bugfix-2350: the team-cli author test asked the real forge who is signed in

## Investigate

Reproduced with a stand-in `gh` first on PATH that logs its command line. When it takes 10 s to answer, `auto-detects author
when not provided` fails as the issue says: "Test timed out in 5000ms", after 10.5 s.

- **Cause.** `teamMessage` without an author runs the forge's `user-identity` concept. The test's temp workspace has no
  config, so that resolves to the default, `gh api user`: a network call, made synchronously, with a 30 s limit of its own
  against the test's 5 s.
- The old assertion (the author is not empty) also passed on the git fallback and on `unknown`. So the test passed with the
  forge unreachable, on whatever git name the machine had, and "it passes" proves nothing here. The count of `gh` calls does.
- In the same file, the skipped `afx team message emits deprecation warning` posts without an author too. Enabled, it fails
  the same way against the slow `gh`. No other test in the file reaches the forge.

## Fix

- Every test workspace in the file names its own `user-identity` command in `.codev/config.json`, so the real config and
  launch path still runs, with no network. The auto-detect test asserts that exact login.
- The git fallback was covered only by accident, so it has its own test: the identity command fails, and the git name comes
  from the environment, which git reads over every config file.
- With `gh` failing, and with `gh` taking 10 s: 20 passed, 0 `gh` calls. With the stand-in removed: the auto-detect test fails.

## Left as they are

- `describe.skip('afx team deprecation')`. Its recorded reason is "spy ordering", with no failure output kept. With the
  stand-in and the skip removed, the whole file passed 20 runs of 20 against the slow `gh`. Whether to enable it is asked at
  the gate.
- `team-github.test.ts`, "returns gracefully when gh CLI succeeds or fails", makes a live `team-activity` call. Another file,
  and its 45 s limit is above the forge's 30 s, so a slow network does not fail it.

## PR

PR #2351. Build and one whole-suite run passed through porch, and the PR checks were green on their first run. No browser suite:
one unit-test file changed and no page (the architect's word).

Reviews: codex APPROVE, claude APPROVE, nothing blocking, so no changes. Claude doubted the margin of the `team-github.test.ts`
test left alone above. Checked: it makes one forge call (the repository comes from the local git remote), and against the 10 s
`gh` it took 10 s and passed, so the note stands.

## Gate

The owner approved the pr gate (relayed by the architect). The two skipped `afx team deprecation` tests stay skipped, on the
architect's decision: 20 runs of the file alone do not test their recorded reason, spy state across the whole suite, so
enabling them is its own change. Merge from porch's merge task once `codev check pr` is CLEAR on the head it names.
