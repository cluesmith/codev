### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Phase 5 is well tested and aligned with the plan, but its error logging can violate the required secret/body non-logging invariant.
- claude: APPROVE — Phase 5 delivers the handshake, the TLS-gated session secret and the verified `/__tower/peer` entry point exactly as the contract and plan specify, with steps 1–8 each failing alone on the real tunnel path and strong secret-leak and interception coverage; only cosmetic and follow-up items remain.

### Builder Response to Iteration 1
# Phase 5, review iteration 1: response

Codex: REQUEST_CHANGES (HIGH). Claude: APPROVE (HIGH). Nothing is disputed.

## Codex

**Accepted: a handler error's message could quote the statement or the payload, and it was
logged.** `Tunnel: peer entry point failed: <message>` is now
`Tunnel: peer entry point failed (<class>); the request was reset unanswered`. Only the
error's constructor name is logged. That name is program text and cannot carry data. The
audit hook's failure line follows the same rule, `peer entry event not recorded (<class>)`,
and so does a failure while handling `auth_ok`, `auth response not handled (<class>)`.
Test: a handler throws a `TypeError` whose message quotes the request id, the sender's
email and the body. The log has the fixed line and none of the three.

**Accepted: an unparseable auth response was echoed unless it contained exactly
`sessionSecret`.** Its text is now never echoed, only its size:
`invalid auth response (<n> bytes, not shown: it may carry a session secret)`. An auth
response of an unknown type shows the type only when it is `[a-z_]{1,32}`, and otherwise
`(not shown)`. Test: a cloud of the test's own answers `auth` four ways, each carrying a real
32-byte secret without the exact label:
- text that is not JSON;
- truncated JSON with the label spelled `SessionSecret`;
- a JSON array;
- an object whose `type` is the secret.

For each, neither the state reasons nor the console contain the secret in base64url, base64
or hex. The existing bound test in `tunnel-client.test.ts` (an oversized response gives a
reason under 200 characters) still holds.

## Claude

1. **Taken:** the stale "pushes to codevos.ai" comment in `tower-tunnel.ts`
   `startMetadataRefresh` now says it refreshes the cache `GET /__tower/metadata` serves.
2. **Carried to phase 6, in the thread:** `readCappedBody` has no deadline of its own. When
   phase 6 adds the 5 s answer deadline, the body read shares that budget.
3. **Taken:** the http2 session in `startH2Server`'s `'session'` handler is now
   `h2Session`. Doing this rename turned up the exact hazard the review named: the
   `setLocalWindowSize` call inside the handler would have referred to the outer
   `TunnelSession`. It now uses `h2Session`, and the type-check is clean.
4. **Taken:** `useStatementId` now says that a clock stepping back keeps some ids past
   10 minutes, which only refuses more and ends with the session.
5. **Done:** the Windows result is recorded in the thread.
   - Run 45929432410: both probe legs green, including all six `afx://` argv steps. Unit
     tests were red on one suite's teardown: `bugfix-1871-cloud-identity`, EBUSY unlinking
     its own test.db.
   - Cause: since phase 5 every `auth_ok` reads the switch from the real global db, which
     that suite left open.
   - Reported to the architect before any rerun. Per the ruling, the suite now closes the db
     in `afterEach` after `shutdownTunnel` and before its `afterAll` removal, and
     windows.yml is dispatched again on the head with both fixes.
   - No other file drives the real tower-tunnel through `auth_ok` with a real db:
     - seven mock `tower-tunnel.js` outright;
     - `tower-tunnel.test.ts` mocks `TunnelClient`;
     - `peer-entry-point.test.ts` mocks the db and the switch;
     - `tunnel-integration.test.ts` builds `TunnelClient` without peer options;
     - `tower-cloud-cli.test.ts` only reads the source as text.
6. **Not now, noted:** an injectable back-off would cut the file's ~14 s, but it is well
   inside the plan's budget. If a later phase needs more reconnects, it adds one.


### Iteration 2 Reviews
- codex: REQUEST_CHANGES — Phase 5 is otherwise well implemented, but a valid auth response can still persist and log the session secret.
- claude: APPROVE — Phase 5 delivers the handshake, TLS-gated session secret, and the verified `/__tower/peer` entry point faithfully to contract sections 1, 5 and 10, with steps 1–8 each failing alone on the real tunnel path, strong secret-leak coverage, and the iteration-1 logging fixes verified in code.

### Builder Response to Iteration 2
# Phase 5, review iteration 2: response

Codex: REQUEST_CHANGES (HIGH), a new point. Claude: APPROVE (HIGH). Nothing is disputed.

## Codex

**Accepted: a valid `auth_ok` could repeat its session secret in a field Tower keeps.**
`towerId`, `slug` and `name` reach `onAuthOk`, and tower-tunnel then persists them to
`cloud-config.json` and logs them. Now the tunnel client checks each of those three fields
before it uses anything from an `auth_ok`. The check compares against the secret as sent
(`relay.sessionSecret`, when it is a string of 16 characters or more) and against the
decoded secret written as base64url, base64 with and without padding, and hex in either case.

If any field repeats it, the response is not used at all:
- no session is opened;
- no identity is emitted;
- `towerId` is not adopted;
- the attempt fails as `auth_ok not used: a field repeats its session secret (not shown)`.

This holds whether or not the secret would have been taken. An offer the client refuses
(malformed, or over an insecure transport) still carries the secret, and that copy must not
be persisted either.

Test: a cloud of the test's own answers `auth` with a clean `auth_ok` first, as a control
that is used, and then with each of these:
- the secret in `name` (base64url, and hex upper-cased);
- in `slug` (hex, and unpadded base64);
- appended to `towerId` (base64);
- a malformed (padded) secret repeated in `name`.

None emits an identity, and no state reason, console line or identity contains the secret
in any form. With the check disabled, the test fails.

## Claude

1. **Not changed; put to the architect:** an unreadable switch fails the connect attempt.
   Stating `off` with a WARN would also be fail-closed for messaging and would keep the rest
   of the tunnel up, but it is a fallback, and the owner's standing rule is fail fast with no
   fallbacks. That makes this an explicit decision for the architect, and the phase report
   asks for it. Until a ruling it stays as built: design choice 5, tested in
   `peer-entry-point.test.ts`.
2. **Taken:** a test now shows the old session's secret going to `null` and its id memory
   being cleared, both on a reconnect (the drop path) and on a disconnect. It holds the
   session object across the change, so deleting the nulling in `cleanup()` fails it.
3. **Done:** Windows re-dispatch 45930869011 at 94b6bd1a2 is green. Both probe legs passed
   with all six `afx://` argv steps, and so did Unit tests (bugfix-1871's teardown included),
   CLI tests and install verification. Recorded in the thread.
4. **Taken:** bugfix-1871's comment and the thread now say the switch is read when the client
   sends `auth`.
5. **No change, as the review says:** a statement that MACs correctly but is not JSON is
   refused `unsupported-version` at step 3, as contract section 5 says.

## Architect ruling on claude's point 1 (2026-11-27T03:05Z)

Keep failing the attempt: Tower states only what it knows, and the back-off recovers by
itself once the read works. Two conditions, now built:

1. **An ERROR line naming the cause.** `tower-tunnel.ts` reads the switch through
   `readSwitchForAuth`. On a failure it logs
   `Cloud connection not made: the remote-messaging switch is unreadable: global.db could not be read (<class> <code>). Retrying on back-off.`
   at ERROR, once per failing run, so a 60-second back-off does not repeat it. It shows the
   error class, plus its SQLite code when the code has the shape of one, but never the
   message. The fixed text it throws becomes the tunnel's state reason.
2. **`afx tower status` shows the reason while it lasts.** `TunnelClient.getLastFailure()`
   keeps the last failed attempt's reason (already sanitized) until the tunnel connects again
   or is disconnected on purpose. `GET /api/tunnel/status` carries it as `lastFailure` (null
   when connected), the SDK's `TowerTunnelStatus` has the optional field, and
   `afx tower status` prints `Last failure` under `Connection` when it is set.

Tests:
- Through tower-tunnel's real wiring:
  - a switch that throws a `SqliteError` with `SQLITE_CORRUPT` gives exactly one ERROR line
    over two failing attempts;
  - no handshake is sent;
  - the status reports the reason;
  - once the read works, the back-off connects and the status clears it;
  - the error's message never appears in the log.
- The client's own test checks `getLastFailure()` while the switch is unreadable, and checks
  it is cleared on `disconnect()`.
- The CLI prints `Last failure` while the connection is down, and nothing when connected or
  for a Tower that predates the field.



### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
