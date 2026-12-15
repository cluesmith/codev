# bugfix-2313 thread

Issue #2313: the tunnel's config watcher replaces its client on a late file-change report for an
unchanged config. Subject per the issue's comments and the architect's brief: a late or repeated
report for a cloud config whose credentials have not changed since the current client was made
must not replace the client. Plus: one test through the system's real file watcher again.

## Investigate (2026-12-15)

Root cause, `startConfigWatcher` in `packages/codev/src/agent-farm/servers/tower-tunnel.ts`: a
report for a config with the same credentials is skipped only while the client is `connected`. In
every other state the watcher builds a new client, which forgets what the current one knows:

- between attempts (`disconnected`): the new client has never connected, so a key the cloud now
  refuses ends in `auth_failed` (breaker, retry in 15 min) instead of `deregistered` — the
  #1871 test's failure in the issue's trace;
- `displaced`: the new client signs in at once and takes the registration back, and the slow
  curve's place is lost — this is also the try-now-route test's timeout ("keeps a displaced
  Tower's place"), whose `until(displaced)` never came true once a late report of its own first
  write replaced the displaced client with one that connected;
- `connecting` / `auth_failed`: an extra sign-in, and for `auth_failed` a second alarm.

What the client is made from: `api_key`, `tower_id`, `server_url` (the existing
`sameCredentials`); `tower_name`/`display_name` reach only log lines and the identity write-back.
Every path that lets a client go on purpose also sets `tunnelClient = null`, so a held client is
never a destroyed one.

Neighbouring tests with private polling helpers: only the tests that run `initTunnel` with the
real `fs.watch` depend on file-change timing (try-now-route, clean-stop; 1871 now fires the
watcher by hand, peer-entry-point mocks cloud-config). The other tunnel tests' `waitFor`s wait on
local sockets only.

Reproduced on the unfixed code (new tests, not yet committed): `bugfix-2313-config-watcher.test.ts`
(real tunnel module and client against MockTunnelServer, scratch CODEV_AGENT_FARM_DIR) and an
`it.each` in `tower-tunnel.test.ts`: 9 fail, each for the reported reason — a report of unchanged
credentials while the client is between attempts ends `auth_failed` instead of `deregistered`;
displaced, auth_failed, connecting and identity-only cases start a new client.

Decision on "the same": key, Tower id, server URL (what `new TunnelClient` is given). Kept in every
state the client still tries from, `auth_failed` included (it half-opens every 15 min; Try now /
`afx tower connect --retry` reset its breaker on the same client since #2193, and the CLI's
re-registration signals that route too). Replaced only when it will never sign in again
(`deregistered`). Scope: the watcher in tower-tunnel.ts and its tests only.

Next step: fix phase — add the comparison in `startConfigWatcher`, run the two test files, commit.

## Fix (2026-12-15)

`keepsClientFor(config)` in tower-tunnel.ts: client set, not `deregistered`, and
`sameCredentials(tunnelRegistration, config)`; the watcher logs "keeping it (<state>)" and returns.
Commits: Fix 03345add5, Test e9a69ca8d. Unfixed: 9 of the new cases fail for the reported reason;
fixed: the new file and five neighbouring tunnel files pass (175 tests), tsc clean, new file
stable over repeated runs. Architect confirmed: no dashboard-e2e for this change; Windows run on
the gate head only.

Next step: ask the architect for a "go" on the whole suite (porch done's `tests` check is
`npm test` in packages/codev), then `porch done bugfix-2313`, then the PR phase.

Whole suite through `porch done` on the architect's go: build and tests passed first run. Advanced
to the PR phase.

## PR (2026-12-15)

Next step: push, open the PR (body in my scratchpad draft), run CMAP (codex, claude) in the
background, then notify the architect with both verdicts, dispatch the Windows workflow on the
gate head, and `porch done bugfix-2313` for the `pr` gate. Stop there.

PR #2363 opened. CMAP (first attempts of both lanes failed on a TLS handshake timeout to GitHub
before reviewing; re-run):
- claude: APPROVE. Nits: the `!` on `tunnelClient` after `keepsClientFor`, the keep line has no
  masked key, and the between-attempts test rests on the first retry outlasting the 500 ms
  debounce. Took the third (the test now asserts that precondition); left the first two (the `!`
  follows a synchronous check; the key on that line is the one logged when the client was made).
- codex: REQUEST_CHANGES: replace an `auth_failed` client on unchanged credentials, as the issue's
  fourth comment suggested. Rebutted: the brief says do nothing when the same; `auth_failed` still
  half-opens every 15 min (not terminal); Try now / `afx tower connect --retry` reset the breaker
  on the same client and `--reauth` writes a new key, and no doc offers rewriting the file as a
  retry; replacing would cost a refused sign-in and a repeated ERROR per late report and leave
  try-now-route's breaker test exposed to the same flake. Written in the PR body for the gate.

Next step: push, update the PR body (CMAP section), dispatch the Windows workflow on the gate
head, notify the architect with verdicts and the gate summary, `porch done bugfix-2313`, stop.

Gate requested; gate head 10a280035; Windows run 49572174818 dispatched on it. Architect accepted
the auth_failed rebuttal as their decision; the owner's word on the gate follows once the checks
and the Windows run end green, first run.

Next step: on the checks' end, one line to the architect; then wait for the relayed approval,
`porch approve bugfix-2313 pr --a-human-explicitly-approved-this`, commit this thread, `porch next`
for the merge task.

RESTART NOTICE (2026-12-15): thread committed and pushed on the architect's order; this commit
moves the PR head past the gate head 10a280035 (checks and Windows run 49572174818 were started
on 10a280035). No test, build or dispatch running from this worktree beyond a gh poll of those
checks, which the restart ends.

EXACT NEXT STEP after resume: read this file; `gh run list --branch builder/bugfix-2313` and
`gh run view 49572174818` for the results on 10a280035 (first runs, never re-run); send the
architect ONE line with them; then wait. No whole suite without the architect's line. On the
relayed human approval: `porch approve bugfix-2313 pr --a-human-explicitly-approved-this`, commit
the thread's last entry, `porch next` for the merge task, merge only the head it names once
`codev check pr 2363` is CLEAR, no --delete-branch.

## Approval and merge (2026-12-15)

First runs, all green: on 10a280035 Tests, CLI Integration Tests and Windows (on demand)
49572174818; on 56a6f88c5 Tests and CLI Integration Tests. The owner approved PR #2363 on head
56a6f88c5 (relayed by the architect); `porch approve bugfix-2313 pr` recorded it. This is the
thread's last entry: porch's final record and the merge follow, merged with
`gh pr merge 2363 --merge --admin --match-head-commit <head porch names>` once
`codev check pr 2363` is CLEAR on that head; no main merged in while git merges cleanly.
