# bugfix-2193 thread

Issue #2193: a registered Tower has no "try again now", and a clean stop does not close the cloud
connection cleanly. Both parts in one PR, two commits (architect brief, 2026-12-10).

## Investigate (2026-12-10)

Reproduced both against the repo's `ws` stand-in (`MockTunnelServer`), with a scratch test kept
outside the repo:

- **Part 2, the stop.** `TunnelClient.disconnect()` → `cleanup()` → `wsStream.destroy()`. For
  `ws`'s `createWebSocketStream`, `_destroy` calls `ws.terminate()` unless the socket is already
  CLOSED (`terminateOnDestroy` is only cleared by a ws `error`). The socket is destroyed, so the
  `ws.close()` that follows finds it CLOSING and sends nothing. The stand-in sees **1006**, never a
  close frame. `gracefulShutdown` then calls `shutdownTunnel()` synchronously and `process.exit(0)`
  without waiting.
- **Part 1, try now.** The page's Connect (`cloudConnect()`) always opens the new-registration
  dialog; `afx tower connect` asks to re-register. The route that would retry (body-less
  `POST /api/tunnel/connect`) exists, but it calls `connectTunnel()`, which **replaces** the
  client. A new client forgets the slow curve's place and the rate-limit count. Measured: a client
  two slow retries in (next try in 60 min) became, through the new client, one whose next
  displacement waits 15 min. So wiring the page to the existing route as-is would break #2180's
  place-keeping.

Plan:
- `TunnelClient.retryNow()`: same client, tries at once, keeps `displacedTries`,
  `displacedSince`, `rateLimitCount`, `consecutiveFailures`; a failed try is scheduled from those
  as any other attempt would be, so it never shortens the next wait. The body-less route uses it
  when the Tower's own client holds this registration, then waits (bounded) for the attempt's
  outcome and returns it.
- `afx tower connect --retry` calls that route; page shows **Try now** in the
  displaced / rate-limited / flapping (disconnected) states, with registering afresh a separate,
  named action. Notice words name the remedy.
- `disconnect()` closes with 1001 `going away`, tears the h2 session down first (its GOAWAY goes
  out while the socket is still open), keeps the duplex alive until ws is CLOSED so it cannot
  terminate, and returns a promise bounded at ~1.5 s (terminate on timeout). `shutdownTunnel()`
  returns it and `gracefulShutdown` awaits it in place. A `connectTunnel()` that finishes its
  metadata await after shutdown does not connect.

## Fix and tests (2026-12-10)

Built as planned. Two things changed on the way:

- **The shutdown race guard sits in `gatherMetadata()`.** It throws a `TunnelShutDownError` when
  the module was shut down while the instances were read, and `initTunnel` returns on it quietly.
  Without that, a Tower stopped during its start logged "Failed to read cloud config" and started
  the config watcher after shutdown.
- **The retry route waits 8 s, not 10.** The VS Code extension calls the same route through the
  SDK, whose default timeout is 10 s. The SDK's new `retryTunnel()` allows 20 s.

What a person's try does to the waits, measured against the stand-in:

- displaced two slow retries in (next 60.5 min) → Try now connects → displaced again → next wait
  60.5 min, tries still 2. A person's try is not counted as a slow retry.
- rate limited (next 60 s) → Try now refused again → next wait 300 s, not 60.
- flapping, three closes → the try is one more step on the back-off curve, which does not restart.

**Not a regression:** once displaced, any close before a connection has held 60 s leaves the
Tower displaced (#2180's design, `setState`). My live script hit this when it closed a connection
4 s after a try, and I mistook it for a bug at first.

Tests (the tunnel ones were run against the unfixed code and fail there; the page and CLI ones
test a function and a flag that do not exist without the fix):

- unit `bugfix-2193-clean-stop` (part 2), `-retry-now`, `-try-now-route`, `-tower-page-try-now`,
  `-connect-retry-cli` (part 1). Before I split them by part, the tunnel tests were 13, and 11 of
  them failed unfixed (the other two pin behaviour that did not change);
- e2e `bugfix-2193-tunnel-close-on-restart.e2e` (built Towers, stand-in relay, 3 restarts by
  `POST /api/shutdown` and 3 by SIGTERM). Unfixed, the stand-in sees `close 1006` then the sign-in;
  fixed, it sees `close 1001 going away` then the sign-in, every run;
- Playwright `e2e/bugfix-2193-try-now` in `playwright.peers.config.ts` (fresh Tower on port 14193):
  each state's buttons, Try now's request (POST, no body, no form) and its toasts. 32/32 in that
  config pass, the other suites included. Removed the stale `test.skip` "smart connect" test in
  `tower-cloud-connect.test.ts`, which described this feature as not implemented.
- A live check, scratch and not committed: a scratch Tower on port 14194 with its own directories
  against `MockTunnelServer`, driven to displaced, rate limited and flapping, clicking Try now.
  Every state connected or answered as above, and each of the three stops gave the stand-in
  1001 within 6–9 ms.

## Commits

The architect asked for two commits, one per part. `tunnel-client.ts` and `tower-tunnel.ts` carry
both parts, so I staged each part's hunks into the index (`git apply --cached`, plus a built
part-2 version of `tunnel-client.ts`, whose `retryNow` and `disconnect` share a hunk) and left the
working tree as it was. Commit 1 is the clean stop; commit 2 is try now, plus this log.

## PR #2196 and its review rounds (2026-12-10)

- codex r1 REQUEST_CHANGES: a try while the auth breaker held took the old path (reset, new
  client). Now `resetCircuitBreaker()` then `retryNow()` on the same client. Note: a key refused
  after a client has connected means `deregistered` (#1871), so `auth_failed` is only ever a
  client that never connected; my first test of it assumed otherwise and timed out.
- claude r1 APPROVE, non-blocking points taken: `--retry` conflicts, refused vs timed-out
  wording, the page's non-JSON refusal, a test for the `connecting` guard. Declined: awaiting
  the old client's close inside `connectTunnel`, because the config watcher's 500 ms re-check
  could then start a second connect and leave two live clients.
- codex r2 REQUEST_CHANGES, a real hole: a second `disconnect()` returned at once, and closes of
  clients retired by a reconnect were never awaited by a stop. Fixed: `disconnect()` returns the
  close under way; `retireClient()` tracks every retired close; `shutdownTunnel()` waits for all.
- codex r3: SDK `TowerTunnelRetry` lacked `flapping`/`displaced` (types only).
- Final: codex r4 APPROVE, claude r3 APPROVE on 4a94652; Windows workflow success on 4a94652
  (run 48589655600); earlier Windows runs cancelled as the head moved. Possible follow-up for
  the architect: the VS Code connect could use `retryTunnel()` and show the outcome.

## The architect's integration review (2026-12-10)

- Skeleton docs: the examples block (with `afx tower connect --retry`) mirrored into
  `codev-skeleton/resources/commands/agent-farm.md`; the four afx skill copies and three
  cheatsheets list `--retry` too; skill hashes regenerated (`skill-refresh.test.ts` pins them).
- Asked to bring `apps/web/src/components/CloudStatus.tsx` to the Tower page's behaviour, I found
  nothing mounts it: 5e21296f1 (Feb 2026, "Move cloud status from project dashboard to Tower UI")
  took it out of the dashboard's App.tsx and kept the file "for reference". Reported with options
  instead of building; the architect ruled A: delete it, its test, the three unused tunnel helpers
  in `apps/web/src/lib/api.ts`, and the CSS only it used (`.cloud-*`, `.confirm-dialog*`; the
  `cloud-pulse` keyframes stay, the held-mail badge uses them).
- The ruling's other half: the Overview's machine line keeps short labels, but rate limited and
  flapping are not states, so they fell through to plain "Codev Cloud disconnected" (a flap while
  up or signing in, to nothing): the page handed the line only `registered` and `state`. Now the
  page hands `lastFailure` and `flapping` too, and the line says "Codev Cloud disconnected: rate
  limited" (disconnected only, as the header) and "Codev Cloud flapping: dropped N times" (any
  state, as the header's amber dot). `RATE_LIMITED_FAILURE` moved to codev-types so the web line
  and the tunnel client share one value; it must be listed by name in the types index (the
  index re-exports `api.js` names explicitly), which a web test caught as `undefined`.
- VS Code follow-up filed as #2197 (area/vscode).
- Local only: Node 26 here has its own global `localStorage`, which shadows jsdom's, so ~15 web
  test files fail locally on HEAD too (`getItem` of undefined); CI's Node runs them.
