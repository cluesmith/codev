# bugfix-2180 thread

Issue #2180: a Tower whose tunnel the service closes right after each good sign-in reconnects
every 2 to 3 s for ever.

## Investigate (2026-12-09)

**Reproduced** with a stand-in service (127.0.0.1, ephemeral port; the tests' `MockTunnelServer`)
that accepts the sign-in, lets the Tower reach `connected`, then closes the socket 200 ms later.
The gaps before the reconnects were 2173, 2460, 2093 and 2609 ms. They never climb, so the Tower
makes about 1,200 connections an hour, matching the field report.

**Root cause** (`packages/codev/src/agent-farm/lib/tunnel-client.ts`):
- `setState('connected')` sets `consecutiveFailures = 0` (and `rateLimitCount = 0`). The close
  handler then increments the counter to 1, and `scheduleReconnect()` waits
  `calculateBackoff(1)`, 2 to 3 s. Any connection that reaches `connected`, however briefly,
  resets the curve, so it never climbs.
- The close handler treats every close code alike: cleanup, count, reconnect. There is no
  "another Tower took this registration" outcome.
- Status: `/api/tunnel/status` carries `state` and `lastFailure` only, so `afx tower status`
  prints `disconnected` and `auth rejected: rate_limited` as they come.

**Part 3 (two Towers, one registration): where it can arise**
- A copied `~/.agent-farm` (cloud-config.json), on another machine or as another Tower's
  `CODEV_AGENT_FARM_DIR`. The Tower cannot see the other machine. Only the service can, which is
  what the 4409 `displaced` signal is for.
- A second Tower on the same state directory on another port: already refused by the #1629 owner
  lock (`db/tower-owner.ts`), claimed at the top of `bootSequence()` before `initTunnel`.
  `bugfix-1629-tower-owner.test.ts` "REFUSES when a live Tower already owns the DB" pins it.
- A restart that left the old process alive: the same port is held, so the new start refuses.
  The old process also holds the owner lock while it is alive and serving. Graceful shutdown runs
  `server.close()` and `shutdownTunnel()` in one synchronous stretch (no await between them), so
  there is no window where the port is free but the old tunnel still lives.
- Test-only residue: the owner lock is per DB file. Under `NODE_ENV=test`, two Towers in one
  directory with different `AF_TEST_DB` values do not contend it, yet they share one
  cloud-config.json. Not a production path.

**Scope:** fits BUGFIX. The work stays on one axis: tunnel-client state, then the words for it in
the status route, CLI, log and dashboard.

## Fix (2026-12-09)

Decisions, for the PR body:
- **Flap window: 60 s** (`STABLE_CONNECTION_MS`). It outlasts one heartbeat round (30 s ping +
  10 s pong), so a connection that lives through it has carried traffic both ways. Until then
  the counters (`consecutiveFailures`, `rateLimitCount`) do not reset, so a sign-in the service
  closes again climbs 2.5, 4.5, 8.5, 16.5, 32.5 s, then 60 s, then the 5-minute floor after 10
  closes: about 12 connections an hour instead of about 1,000. "Flapping" means 2 or more short
  connections in a row (one is a blip).
- **Displaced: stop, with no automatic retry.** Any retry by the displaced Tower takes the
  registration back from the Tower that holds it, which is then displaced in turn. With a copied
  state directory, two machines would trade it at every retry. After a restart that left the old
  process alive, the old one's retry would park the new one, which is the Tower the owner wants.
  What resumes it is a human act: a Tower restart, Connect, or `afx tower connect` (each makes a
  new client). The risk of a false positive is bounded: the signal is an exact code and reason,
  honoured only on the current socket.
- **Rate limited:** the status now reads "refusing this Tower's sign-ins for now (rate limited)
  … when another Tower holds this registration, or after too many sign-ins", with the next
  attempt.
- The words live once, in `tunnelNotice()` in `tower-tunnel.ts`. The status route serves them as
  `notice`; `afx tower status` prints them, the log says them, and the dashboard puts them in
  the indicator's title.
- The close handler's synchronous `cleanup()` (#2161) stays first; the displaced branch comes
  after it.

Surprise: the live cloud indicator is `packages/codev/templates/tower.html`. `apps/web`'s
`CloudStatus.tsx` has been unmounted since 5e21296f1 (only its tests import it), so my edit
there was taken back and the words went to the Tower page. `apps/web`'s machine line (the
Overview's Machine block) also names `displaced`.

End-to-end, against a scratch Tower (own CODEV_AGENT_FARM_DIR and SHELLPER_SOCKET_DIR, port
14987, invented names, Machine Manager off, no IDE) and a stand-in service:
- Flap mode (closed 200 ms after each sign-in): the reconnect gaps were 2.9, 4.3, 8.5 and 16.2 s.
  `afx tower status` and the log said "The link is flapping … 4 times in a row over 17 s …
  next attempt in 16 s".
- Displaced mode (4409): it parked, with 5 sign-ins at the park and still 5 five seconds later.
  The ERROR log line carries the remedy, `afx tower status` shows `Connection: displaced` plus
  the words, and the Tower page (Playwright) shows a red dot, "another Tower took this
  registration" and Connect, with the words as the title.

Tests: `bugfix-2180-tunnel-flap-displaced.test.ts` (stand-in only). The flap and displaced tests
fail without the fix: every delay 2500 ms, and the displaced Tower reconnects. The required
hazard test (reconnect, then 4409 on the old socket: nothing changes) passes either way and
pins the stale guard.

## 2026-12-10, PR #2183: review and CI

CMAP: codex APPROVE; claude APPROVE with non-blocking findings. Fixed in 614fb7951, each with a
test that fails without it:
- A deliberate `disconnect()` cleared the flap record only after its state change, so a
  credential-change reconnect could log one spurious "flapping" WARN.
- "Flapping" outlived the condition when later attempts failed before sign-in.
- `TunnelStatus` in `packages/types` lacked `flapping`.
- The page indicator had a stray `data-testid` on two of its six branches.

Left for the architect: displaced parks with no automatic retry. The issue allowed "or retries
rarely"; claude suggested a retry every few hours as a safety net against a spurious 4409.

The first CI run failed `peer-send.e2e`. The two-Tower harness drops a tunnel seconds after each
sign-in and waits 30 s, so under the fix the fifth reconnect was 32.5 s away. Lesson: any harness
that drops tunnels on purpose is a flap by this definition, which is why the e2e caught it and
the unit runs did not. The fix is a test-only knob, `AF_TEST_TUNNEL_STABLE_MS` (`NODE_ENV=test`
only, as `AF_TEST_PEER_BACKOFF_MS` is). The harness sets it to 1 ms. Locally `peer-send.e2e`
passes (22 tests).

The architect flagged a stray node-pty spawn-helper (`sleep 300`, pid 58931). It was from my
full test run (issue 2174's leak), and one SIGTERM stopped it. I check for these after
terminal/session runs.

## 2026-12-10, the architect's ruling: displaced retries slowly

The architect ruled that displaced must not park for ever. A Tower may be a machine whose owner's
only way in is the cloud link (the owner's Mac is one), and a park there is a lock-out. The
shape, as built:
- Retry on the slow curve only: 15 min, then 30, then every 60, with up to a minute of jitter.
- While displaced, every failed attempt stays `displaced` (one remap in `setState`, the real
  reason kept in `lastFailure`) and goes through `scheduleReconnect` onto the slow curve, which
  does not start over. The rate-limit timer is skipped while displaced.
- A connection that lasts the stable minute leaves it; `disconnect()` drops it; Connect and
  `afx tower connect` make a new client and try at once.
- Words: "tries again at HH:MM (in N min)" in status, the log and the page (the page on the
  viewer's clock). Each retry is its own logged transition. The first displacement is an ERROR,
  a retry displaced again a WARN.

Consequence of "a stable connection clears it", flagged to the architect rather than changed:
two live Towers on one registration swap every 15 minutes for ever. Each holds for more than a
minute, so each one's slow curve starts over at its next displacement, and the 30/60 steps only
come when retries fail quickly. Keeping the curve's position until a connection holds for an
hour, while the displaced state still clears at the minute, would let them settle at one swap
an hour.

The re-review agreed: codex REQUEST_CHANGES on that cadence, claude COMMENT on a stale doc comment.
The architect chose to keep the curve's place. As built:
- The displaced state still ends at the stable minute.
- The place on the curve (`displacedTries`) is kept until a connection holds
  `DISPLACED_CURVE_HOLD_MS` = 2 h. Not 1 h: a holder's connection lasts as long as the other
  Tower's wait, up to 60 min plus jitter. A one-hour hold forgot the place just before every
  hourly swap, and the mutation check showed the cadence falling back to 15.5 min.
- A two-client test against a stand-in that displaces the older connection at each sign-in pins
  the waits: A 15.5, B 15.5, A 30.5, B 30.5, then 60.5 min each.
- The words now say the two take turns, at most one swap an hour. The remedy is to connect one of
  them afresh so each has its own registration, or stop the other.

Also from claude: while displaced, an ordinary drop inside the first minute after a retry also
stays on the slow curve (one blip can turn a 15-min wait into 30, then 60). This is deliberate
and cautious, and it is recorded here.

## 2026-12-10, the architect's integration review: the page agrees with the CLI

`renderCloudStatus()` took its `connected` branch before it looked at `status.flapping`. So
during each connection's first minute, while a flap was on record, the page showed plain green
and `afx tower status` said flapping. Now:
- Connected with a flap on record shows an amber dot, the name, and "flapping: dropped N times
  since HH:MM" (viewer's clock), with the Tower's words as the title.
- Connecting does the same; it had the same gap.
- Disconnected uses the same note.
- At phone width the name no longer breaks; the note wraps beside it instead.
- Checked in Chromium at 1400 and 390 px against a scratch Tower whose stand-in closes each
  connection 15 s after sign-in.

The slow curve's place is NOT shown on a connected Tower. The API carries `displaced` while
connected only for a retry's first minute; the kept place is not served at all; and the CLI says
nothing then either, so the page agrees with it. In two-Tower turns the Tower that is waiting is
the one with something to say, and it does.

## 2026-12-10 14:40 UTC: approved, and merged with main

The owner ruled main-205 "approve": merge with the slow retry as built. I approved the pr gate
through porch. The agreed merge order was PR 2184, then PR 2181, then this one, then PR 2187.
PR 2181 landed at 14:37 (`80787c514`).

Merging origin/main into this branch was clean. PRs 2184 and 2181 had already settled their own
`tower-client.ts` overlap. The status fields this PR adds to `packages/sdk/src/tower-client.ts`
and `packages/types/src/api.ts` still sit next to theirs.

Fixed in passing: the `displaced` state's doc in `api.ts` still said "this one stopped", which
was true before the slow retry. It now names the slow curve.

Checks after the merge:
- tsc passes for types, sdk, codev and web. codev and web needed a rebuild of sdk and types for
  the new exports from PR 2184.
- Touched test files: codev 8 files, 596 tests; sdk tower-client 8 files, 153 tests; web
  machineLine, 14 tests. All pass.
