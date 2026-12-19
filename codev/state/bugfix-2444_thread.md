# bugfix-2444 — tunnel: reconnect at once after a working connection is lost, log who closed it

## Investigate (2026-12-18)

**Reproduced** with the existing test `bugfix-2180-tunnel-flap-displaced.test.ts` › "resets the
curve once a connection has lasted STABLE_CONNECTION_MS": a connection that lived past the
stable minute, closed by the stand-in service, gets its next attempt scheduled at
`calculateBackoff(1)` (2500 ms with the jitter fixed at its middle). Today's code pins the wait
the issue describes.

**Root cause.** `tunnel-client.ts`, the socket's `close` handler (inside `doConnect`): after the
displaced branch it does `consecutiveFailures++` then `scheduleReconnect()`, which waits
`calculateBackoff(consecutiveFailures)`. Once a connection has lasted, the stable timer has
reset `consecutiveFailures` to 0, so the loss of a working connection always waits
`calculateBackoff(1)` = 2000 ms + up to 1000 ms of jitter, the wait meant for a failed attempt.

**Who calls `scheduleReconnect` and why** (read before touching it, as the architect asked):
- `close` handler: a socket this side did not end (far side, or the path; 1006 = no frame).
- pong timeout: this side ends a link that stopped answering.
- `doConnect` construction throw, connect watchdog, `handleConnectionError`: failed attempts.
- `handleAuthError` transient branch (not rate-limited): a refused sign-in.
- `resetCircuitBreaker`: the way out of `auth_failed`.
- Guards inside it, in order: `destroyed`; displaced → slow curve; parked (`auth_failed`,
  `deregistered`, `displaced`) → nothing. Rate limit has its own timer in `handleAuthError`;
  the 5-minute floor lives in `calculateBackoff`.

**Plan.** The immediate try needs no guard touched: `scheduleReconnect` takes an `immediate`
option that only changes the delay *after* all its guards ran, and only the `close` handler
passes it, only when the connection reached `connected` and its stable timer already fired
(the flapping rule's own boundary). A failed immediate try leaves `consecutiveFailures` at 1,
so the next failure waits `calculateBackoff(2)`: the curve where it would have been. One per
stable connection by construction (the next connection has to last a minute in turn).

Missed pong stays on the curve: the issue scopes the immediate try to closes Tower did not ask
for, and a missed pong is this side ending a link that has gone quiet.

The close line: one INFO line per end of a socket that opened (sign-in sent), delivered through
a new `onClose` client option so `tower-tunnel.ts` logs it with the rest of the tunnel lines.

Tests that assert the old 2–3 s after a *stable* close (three in the #2180 file) change their
expectation for that one close; the guards they exist for are untouched and asserted as today.

## Fix (2026-12-18)

- `scheduleReconnect({ immediate })`: the delay becomes `random() * IMMEDIATE_RETRY_SPREAD_MS`
  (300 ms) only after the `destroyed` / displaced / parked guards ran; nothing else in it moved.
  Only the `close` handler passes it, as `wasStable` = state `connected` and stable timer already
  fired, read before `setState` clears the timer.
- Close line: `onClose` client option → `describeTunnelClose` → `_deps.log('INFO', …)` in
  `tower-tunnel.ts`. `cleanup()` now hands back the opened-socket record (when it opened, last
  pong) so each path reports after it scheduled its next try. Paths: far-side `close` (incl.
  displaced), pong timeout, connect watchdog, refused sign-in (all three branches), connection
  error, `disconnect()`. A socket that never opened gives no line.
- An option, not an `onClose()` registration method: `tower-tunnel.test.ts` mocks the client
  class, and an option leaves that mock as it is.
- #2180 tests changed: three expectations for the close of a connection that *lasted* (now
  `AT_ONCE`, 150 ms with random 0.5). "resets the curve…" gained two steps so it still proves the
  reset: the immediate try's connection, closed inside the minute, waits step 2, not step 5.
- Surprise: my first missed-pong test flaked 1 in 5, a 10 s `afterEach` timeout. `stopAnswering()`
  pauses the stand-in's socket, so `server.stop()` waited out `ws`'s close timeout. Teardown now
  calls `disconnectAll()` first, as the #2193 tests do; 10 in 10 green since.

## Trial on built Towers (2026-12-18)

Ran once, from a temporary e2e file (deleted, not committed): the two-Tower harness (built
Towers, scratch `CODEV_AGENT_FARM_DIR` / `SHELLPER_SOCKET_DIR` / `HOME`, their own loopback
ports, the stand-in relay; never the live Tower or a real cloud), Tower a with
`AF_TEST_TUNNEL_STABLE_MS=5000` so "lasted" takes seconds. Teardown left no processes.

| Close | New session after |
|---|---|
| far side 1012 "service restart", connection 6 s old (stable) | 282 ms |
| far side 1006 (relay dropped it), 6 s old (stable) | 174 ms |
| far side 4000, 0.5 s old (inside the window) | 4923 ms (curve step 2) |
| missed pong (relay socket paused), stable | 36 s (30 s ping + 10 s pong timeout + 2.4 s curve) |

Tower a's own log lines, verbatim:

```
[INFO] Tunnel closed by the far side: code 1012 "service restart", close frame arrived; lived 6.4 s, no pong on it; next try at once (in 268 ms)
[INFO] Tunnel closed by the far side: code 1006, no close frame arrived; lived 6.0 s, no pong on it; next try at once (in 170 ms)
[INFO] Tunnel closed by the far side: code 4000 "closed by the stand-in", close frame arrived; lived 0.5 s, no pong on it; next try in 4.9 s
[INFO] Tunnel closed by this side: no pong within 10000 ms; lived 40.0 s, no pong on it; next try in 2.4 s
[INFO] Tunnel closed by this side: disconnected on purpose; lived 1.0 s, no pong on it; no next try scheduled
```

Each follows its `Tunnel: connected → …` state line at the same millisecond. "no pong on it"
on the missed-pong line is right: the relay was paused before the first ping at 30 s.

Without the fix (`immediate` dropped from the close handler), 7 of the 16 new tests fail, all of
them ones that rest on the immediate try. The guard tests (flapping window, displaced, missed
pong, deregistered park) pass both ways.

## CMAP, PR #2445 (2026-12-18)

- **codex: REQUEST_CHANGES.** Says a displaced close should log as *this side*'s, as the issue's
  parenthetical reads ("whether this side ended it (a missed pong, a stop, a displaced or refused
  sign-in) or the far side did"). Rebutted, and left to the architect at the gate: the service
  sends the 4409 close frame and Tower only answers it, so "this side" would make the line false
  on the one fact it exists to record. The line still names the displacement (`code 4409
  "displaced"`) and the slow-curve next try. Added the missing test of that line.
- **claude: APPROVE**, with non-blocking notes:
  - 1013 "try again later" got the immediate try. Fixed: a stable close with 1013 stays on the
    curve (`TRY_AGAIN_LATER_CLOSE_CODE`), with a test that fails without the condition.
  - The displaced line had no test. Added (see above).
  - The 300 ms spread is denser than the old 1 s jitter for a fleet-wide release. Kept: the issue
    asks for "a few hundred milliseconds at most".
  - `handleConnectionError`'s parked early return skips the line. Left as is: no socket is open
    while parked, because parking runs `cleanup()` first, and the half-open and slow retries leave
    the parked state (`disconnected` / `connecting`) before they open one.

## Architect's word on the gate (2026-12-18)

- Displaced stays the far side's: the architect's ruling, which declines codex's point (the
  issue's parenthetical was loose).
- One change asked: a socket error on a connection that had opened logged "closed by this side:
  connection error: …", but this side did not close it. It is now its own end, `socket error`:
  "Tunnel ended by a socket error: <error>; lived …". Only the socket's `error` event takes it;
  `handleConnectionError`'s other callers are this side refusing a bad sign-in answer (unreadable
  response, an `auth_ok` repeating its secret), and those still read "closed by this side". Timing
  unchanged: an error on a working connection still waits the curve. One test: the stand-in writes
  a frame with RSV1 set, `ws` fails it ("Invalid WebSocket frame: RSV1 must be clear"), and the
  line and the `curve(1)` wait are asserted. It fails without the change.

## Gate approved (2026-12-18)

The owner approved PR #2445 on head e9c729711 through the Attention page; the architect relayed
it, and I recorded it with `porch approve bugfix-2444 pr --a-human-explicitly-approved-this`. Next:
porch's final record, `codev check pr` CLEAR on that head, then the merge commit the architect
asked for. The install after the merge is the architect's. Nothing of this project runs from my
folder or the scratch dirs (the trial's teardown left no processes).
