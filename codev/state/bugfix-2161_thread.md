# Builder thread: bugfix-2161

Node 26.15: HTTP/2 over a WebSocket stream raises ERR_INTERNAL_ASSERTION (JSStreamSocket.doWrite) (issue #2161).

## Investigate

**Reproduced.** `stand-in-relay.test.ts`: 7 assertions on Node 26.15.0, 0 on 26.3.1, 53/53 pass on both.

**Step 1: is Tower exposed? No, not reproduced in the real TunnelClient.** A harness drove the real
`TunnelClient` against the stand-in relay on 26.15.0. It ran 510 cycles across 15 scenarios: clean
close from each side, h2 close then ws close, relay reset, reset/close mid-response, Tower
ws.terminate, a session replaced on the same key, rotateKey, relay.stop mid-request, the relay or
Tower cutting the tunnel 0-5 ms after auth_ok, peer answers (incl. the unread-body
`stream.close(NO_ERROR)` path) during four kinds of drop, and an 8-Tower reconnect storm (~720 session
drops). Result: 0 assertions and 0 writes-after-shutdown on either side. A positive control in the
same process, with the same detector and the test's bare fake-Tower pattern, caught 8 in 60 cycles,
so the zero is real. Reported to the architect before root-cause work, as asked.

**Which side raises it in the stand-in file:** all 7 come from the test's own fake Tower
(`connectFake`: an h2 server over the ws stream, with nothing reacting to the socket closing). None
come from the stand-in's `http2.connect`.

**Mechanism:** `createWebSocketStream` pushes EOF a tick after the WebSocket's `'close'`. If the h2
session is still alive then, the wrapping net socket (JSStreamSocket, `allowHalfOpen: false`)
auto-ends its writable side, so a shutdown is pending. The session's next write lands on it: a
SETTINGS ACK deferred to a scheduled write, or the GOAWAY of a later `destroy()`. That write trips
`assert(this[kCurrentShutdownRequest] === null)`, which is uncaught.

**What is load-bearing in TunnelClient.** Variants on 26.15, 100 cycles each:
- sync teardown with the close listener registered before `createWebSocketStream`: 0
- sync teardown with the listener registered after it: 0
- destroying only the duplex synchronously: 0
- destroying only the session synchronously: 0
- teardown deferred to `setImmediate`: 110 (asserts at every cut delay)

So the rule is: **tear down the h2 session/duplex synchronously in the ws `'close'` event.**
TunnelClient's `cleanup()` does. The listener's registration order does not matter. (I first told
the architect it was the order; corrected.)

**Node side:** the JS change to `JSStreamSocket.isClosing` (in commit 67fdae0b5e, CVE-2026-144283)
is NOT the cause: reverting it on 26.15 leaves the repro at 10/10. Traces show that on 26.15 the
Tower session's first write is still in flight when the relay's SETTINGS arrive, so the ACK is
deferred past EOF. On 26.3.1 the ACK hits the closing socket, gets EPIPE, and the session is
destroyed before EOF. The security release of 2026-12-09 (22.24.0 / 24.24.0 / 26.15.0) carries
several http2 changes. The first bad version per line is being bisected in a throwaway CI matrix
(the architect objected to local Node downloads; I had already downloaded five tarballs before the
objection arrived, then stopped and deleted them).

**Other users of the bare pattern found:** `peer-cloud-fixtures.ts` `connectBareSession` (5 peer-*
test files) and `mock-tunnel-server.ts` `startH2Client` (no ws `'close'` handler; sessions
destroyed only in `stop()`, which is the deferred-destroy shape). The stand-in relay is already safe
(sync `h2.destroy()` in ws `'close'`).

**CI:** pins node `'22'` and today resolves 22.23.5 from the runner cache. 22.24.0 (same security
release) arrives with the next runner image.

Fix plan: a shared test helper for h2-over-ws Towers that tears down in `'close'`; use it in
`connectFake` and `connectBareSession`; a sync teardown in the mock tunnel server; a load-bearing
comment at TunnelClient's ws `'close'` handler; a bounded real-client test that fails if teardown
stops being synchronous; and a CI job on the current Node line for the tunnel/relay files.

**Correction to the Node side above.** CI bisect (setup-node, ubuntu + macos, a minimal repro of the
bare pattern) put the first bad version at 22.24.0, 24.22.0 and 26.9.0, so NOT the 2026-12-09 security
release. Then a second measurement from another party with the same shape of code showed the bare
pattern asserting at high rates on 26.3.1 too, and rarely on 22.22.0. The honest statement is a
**race in the bare pattern that newer Node versions lose often**, not a clean first-bad version.
Wave 3 measures rates per version at 3,000 cycles per style. The pinned test's mutant (teardown
deferred to setImmediate) also raised a real ERR_INTERNAL_ASSERTION on 26.3.1, which fits.

## Fix

- `helpers/h2-over-websocket.ts` (new): `serveHttp2OverWebSocket(ws, onStream)` tears the session(s)
  and the duplex down in the ws `'close'` event. Used by the stand-in test's `connectFake` and
  `peer-cloud-fixtures.ts`'s `connectBareSession`.
- `mock-tunnel-server.ts` `startH2Client`: sync destroy of session and duplex in ws `'close'`.
- `stand-in-relay.ts`: already safe; a comment saying why.
- `tunnel-client.ts`: comment only, at the ws `'close'` handler: the synchronous `cleanup()` is
  load-bearing, and why. No behaviour change.
- `bugfix-2161-tunnel-teardown.test.ts`: the step-1 harness as a bounded test (~2 s). Its detector
  wraps `JSStreamSocket.prototype.doWrite` (reached through an h2 session's socket proxy, without
  `--expose-internals`) and records every write taken while a shutdown is pending, by frame. This is
  the assertion's precondition, so the test fails on any Node, not only one that throws.
  Mutation-checked: deferring `cleanup()` with setImmediate fails 3 of 4 tests on 26.15 and 1 on
  26.3.1; removing the helper's close teardown fails the helper test.
- CI: `tunnel-current-node` job in test.yml runs `vitest run tunnel stand-in-relay` on
  `node-version: current` with `check-latest`. It takes vitest's exit code as is: the unit job's
  "worker crashed during cleanup" tolerance is not copied, because an unhandled error must fail it.

Local results, 26.15.0: the 16 files built on the changed helpers give 411 passed, 21 skipped, 0
unhandled errors, exit 0 (before the fix, `stand-in-relay.test.ts` alone exited 1 with 7).

**Architect's over-limit check (no 26.15 exposure).** A scratch Tower (`startTower`) on 26.15.0 and
26.3.1 got over-limit bodies, declared and chunked, on paste-image, send, notify, decisions rule, peer
grants, inbox release, agent-lifecycle and tunnel connect. Nothing hung, nothing reached the
process-level handlers, Tower stayed up and answered the next request. A pre-existing wart, the same on
both versions: the shared readers `req.destroy()` at the limit, so the client gets a reset, never the
413. The architect ruled: fix it in this PR as a separate commit after the main fix (one shared helper:
stop reading, 413 with Connection: close, then close; tests that the client receives the 413).

**Rates (CI wave 3, 3,000 cycles per style, ubuntu + macos).** In the minimal repro (a bare Tower
cutting its own socket 0-12 ms after auth_ok), the bare pattern asserts at one cut delay only, on every
cycle from 22.24.0, 24.22.0 and 26.9.0, and on none before them. That is one window, not where the race
starts: a teardown deferred past `'close'` asserts 270/300 on 26.3.1 and 297/300 on 26.15.0 locally, and
the pinned test's mutant raised the real assertion on 26.3.1. Synchronous teardown: 0 in about 60,000
cycles across 22 versions. Wording settled with the architect: a race in the pattern on every version,
which newer Node opens more windows on, and which the rule makes impossible. Rule posted on the issue.

## Tunnel: a Tower-down path through the cloud link (pre-existing)

Condition 3 of the reader fix was to run the over-limit case through the stand-in relay into a scratch
Tower (its own TunnelClient, cloud-config.json pointed at the relay). On main's code, a fast over-limit
paste-image killed the scratch Tower on the second send: `proxyReq.on('error')` called
`stream.respond(502)` after the 413 was already relayed (paste-image answered 413 and then
`req.destroy()`), so `ERR_HTTP2_HEADERS_SENT` was thrown uncaught. With the reader fix the 413 arrives
through the tunnel every time (fast and slow uploads). The architect approved fixing the handler in this
PR, plus an audit of every write to a tunnel stream.

Audit of tunnel-client.ts:
- `sendPeerAnswer` and the peer path's `.catch` close: guarded, one answer path. Safe; now uses
  `canRespond`.
- Blocklist and metadata answers: synchronous in the `'stream'` event. Safe; `canRespond` for
  consistency.
- WebSocket CONNECT: `wsReq.on('error')` had the same respond-again shape after a relayed non-upgrade
  `'response'`. Fixed. The `'upgrade'` and `'response'` responds checked only `destroyed`; now
  `canRespond`.
- HTTP proxy: the confirmed bug. Also, `proxyRes` `'error'` destroyed the stream with no error, which
  the far side saw as a clean, truncated answer. Fixed.
- No `'error'` listener on a stream before the WebSocket upgrade: a far-side reset with an error code
  was an uncaught `ERR_HTTP2_STREAM_ERROR` (measured). Every stream now gets a listener in
  `handleH2Stream`.

Measured on 26.15.0 and 26.3.1: `stream.close(INTERNAL_ERROR)` and `stream.destroy()` both send a clean
END_STREAM first, so the far side sees a truncated answer that looks whole. Only `destroy(error)` reaches
it as a failure. Hence `failTunnelStream`: nothing sent yet, the 502 as before; an answer already started,
`destroy(error)`; a stream already gone, nothing.

`bugfix-2161-tunnel-stream-failures.test.ts` (in-process TunnelClient, stand-in relay, stub local server):
seven cases, each followed by the next request on the SAME tunnel session. Against the old client it fails
with 2 ERR_HTTP2_HEADERS_SENT and 3 ERR_HTTP2_STREAM_ERROR uncaught, plus 2 failed assertions; with the fix,
7/7 clean.

## Reader fix (over-limit bodies)

The readers `req.destroy()`ed at the limit, so a client still sending got a reset and never a 413, the
same on 26.3.1 and 26.15.0. Measured strategies (plain server, 20-30 tries each): 413 then destroy
loses it 18-28 of 30; "stop reading, 413, close" loses it 14-28; "drain, 413, close" loses it 14-29.
What works (30/30, both Nodes, declared and chunked): write the whole 413 at once with Content-Length
and `Connection: close`, drop what still arrives, and end the response (Node then closes) when the
upload ends or at a 2 s cap. That is `refuseOversizedBody` in server-utils.ts. The readers reject with
`BodyTooLargeError`. Call sites with a response and an error shape answer with the helper; sites without
one rethrow, and `handleRequest`'s catch answers. The architect accepted the deviation from "stop reading"
in words. A client still sending at 2 s gets the 413 at once and then a closed connection (a reset for its
remaining writes); Tower stays up (e2e).

Merged origin/main after PR #2158 (#2156) landed; it touched tower-routes.ts, decisions/routes.ts and
tower-tunnel.ts, with no conflicts and no new reader call sites. Every local catch around parseJsonBody in
tower-routes.ts still rethrows BodyTooLargeError (audited after the merge). Two consequences:
- The decisions rule now answers `workspace-stopped` before reading a body, so the e2e starts its
  workspace with a plain shell (the #2156 helper's way) and closes the shell before Tower stops.
- The decisions rule keeps its own documented refusal for an oversized body, 400 invalid-request plus a
  WARN log, pinned by its own tests. It is now delivered through refuseOversizedBody, which therefore takes
  an optional status (default 413). Every other reader answers 413.
- main brought tsdown; `pnpm install --offline --frozen-lockfile` took it from the local store, with
  nothing downloaded.

Pre-existing, macOS only, not this change: canvas-relay.test.ts "matches the same file spelled
differently" fails on main's code too, because `${tmpdir()}/nested/../doc.md` resolves lexically to
/var/... while the real file resolves to /private/var/... Linux CI does not see it.

## Peer early refusals (architect's measurement request, after the push of 13159dc5f)

Real TunnelClient through the stand-in relay, 26.15. Wrong-path refusals (answered before any read) were
clean: 3,000 in a row, and the session window settles where Node's batching leaves it, with no leak. The
over-cap and deadline path was not clean. readCappedBody `pause()`d the stream, and sendPeerAnswer closed
it, so the unread rest stayed held. Results: 1 MB bodies in a row stalled the session at the 16th
(ordinary GET/POST timed out, the session still "connected"). 200 KB in a row gave ENHANCE_YOUR_CALM after
116, then GOAWAY, and the tunnel dropped. 100 of 1 MB at once were answered only at the 5 s deadline, then
the session stalled.

Fix (the architect's words: discard the rest, bounded, then close): readCappedBody never pauses, and
sendPeerAnswer's discardRestThenClose discards until the body ends. Past PEER_DISCARD_MAX_BYTES (1 MiB,
one stream window) or PEER_DISCARD_MAX_MS (1 s) it closes with NO_ERROR. I first tried resetting
right after the answer: clean on 26.15, but on 26.3.1 at 102,400 B it timed out 73/100 at once in a
plain h2-over-ws repro, where bounded drain gave 100/100.

Node 26.3.1, measured with a plain h2-over-ws repro and no tunnel code: over a WebSocket stream it
refuses concurrent bodies of 200 KB and more with ENHANCE_YOUR_CALM even when the server reads them whole
(35/100 at 200 KB, 86/100 at 1 MB, about 13 concurrent 1 MB is the most it carries). 26.15 carries all of
it. That limit is Node's own, so the tests use sizes every Node measured carries: serial 1 MB and 200 KB
over-cap (fails without the fix), 110,000 B x100 at once, and wrong path 102,400 B.

Far past the bound (architect's question, 26.15, real client): over-cap 4 MiB bodies, fast and slow, 50 in a row
and 20 at once. Each is closed at the byte bound (fast) or the 1 s bound (slow), and after each case a GET and an
8 MiB POST (twice the session window) are answered on the same session. So bytes that arrive after the close are
not left charged.

Shape matrix (throwaway workflow run 48433403580, removed): answer-then-drain (shipped) against drain-bounded-then-answer,
1 MiB and 4 MiB, fast and slow, 50 in a row and 20 at once, plus a GET and an 8 MiB POST. 22.23.5, 22.24.0, 24.21.0,
24.22.0, 26.3.1: both shapes 5/8 clean, failing in the same cells; 26.15.0: 8/8 both. So no shape change (the architect's
rule: ship B only if it is cleaner). The remaining cells, a Node limit stated in the PR:
- fast 1 MiB x20 at once: 7-8 ENHANCE_YOUR_CALM; that Node refuses ordinary concurrent bodies that size too, and the
  session recovers.
- fast 4 MiB, in a row or at once: after ~4 refusals the session refuses every new stream until the tunnel reconnects.
  Ordinary 4 MiB uploads in a row are clean there.
The relay refuses over-limit peer payloads before forwarding, so honest traffic never sends these.

## Paste limit before sending, and a hang the paste cell found (2026-12-10)

Architect asked (23:56Z): the page and SDK refuse an over-limit paste before sending, and one CI cell for
an over-limit paste through the stand-in relay into a scratch Tower.
- Paste limit: codev-types `PASTE_IMAGE_MAX_BYTES` (literal 10_485_760) and `pasteImageTooLargeMessage`; Tower's
  route uses them. The SDK's import-boundary test forbids runtime imports from codev-types, so the SDK
  mirrors the limit with a `typeof` pin (as `MAX_REQUEST_BODY_BYTES`); a test pins its wording to codev-types'.
  The architect accepted the mirror in words (00:15Z).
- The cell, run locally first on 26.15, was NOT clean, and the cause was this PR: Tower's complete refusal
  (Content-Length, Connection: close) arrives while the upload goes on; Node's HTTP client then counts the
  answer complete, ends its socket, and closes the local request with no error. `stream.pipe(proxyReq)`
  unpipes, the rest of the upload is never read, and the tunnel stream hangs half-open for good
  (instrumented: response 413, response-end, close after 11 MiB of 40; no finish, no error). Node only
  auto-closes (NO_ERROR) a server stream it answered whole and NEVER read; the pipe had read.
- Fix: on the local request's 'close' with the upload unread, 502 if nothing was answered, then the peer
  path's bounded discard-then-close. failTunnelStream no longer resets a stream whose answer was relayed
  whole (discard instead), and the bounded close waits for the answer's 'finish'.
- The WebSocket path: the upgraded pipe destroys the stream on a local close; the non-upgrade answer
  never reads the stream, so Node closes it itself. No change there; a guard test pins it.
- Tests (stub routes through the stand-in relay): 11 fail on the old client (Tower-shaped 413 refusal
  fast/slow at 12 and 40 MiB; an early 400 with Connection: close at the same four; a local reset after a
  whole answer, fast 40 MiB and slow 12 MiB; a local request timeout). Guards that pass on both: a
  keep-alive early 404 (Node's server drains an unread body) and the WebSocket non-upgrade case.
- e2e through a scratch Tower, 26.15: over-limit paste 12 and 40 MiB x10, fast and slow, each a whole 413
  closed NO_ERROR, then GET and POST answered on the same session; Tower's early 404 likewise.
- CI cell (run 48440607271, fixed code, 3 runs per Node): 26.15.0 clean in every cell. 22.23.5: fast 12 MiB, slow 12 and
  40 MiB, slow early 404 clean; fast 40 MiB paste and fast early 404 (12 MiB): ENHANCE_YOUR_CALM from the first
  request, then the GET and POST too, every run. The architect's ruling: a Node limit, stated in the PR, not chased.
- The PR's unit job (Node 22) then failed on the new stub tests' fast cells (status null, ENHANCE_YOUR_CALM); 26.3.1
  locally fails the same seven, and also the WebSocket guard when its far side sends fast. So
  `helpers/node-limits.ts` (NODE_CARRIES_FAST_EARLY_ANSWERS, 26.15 on) gates every fast early-answer cell; the slow
  ones run everywhere; the WebSocket guard sends slowly. The paste e2e is now a kept guard; the current-Node job
  builds codev and runs it.
- The current-Node job had failed at install on every PR head: `node-version: current` with check-latest now
  resolves to v27.0.0-alpha.0.3.0 (top of nodejs.org's index), and better-sqlite3 cannot build for it. Pinned to
  '26' with check-latest (newest 26.x). Missed until now because test.yml only runs on pull requests.
- CMAP round 2 on 3b672b1db: codex APPROVE, claude APPROVE (its three small items fixed in 8faded88c).
- Windows (22.23.5) on 3b672b1db and 8faded88c failed only the keep-alive early-404 guard's SLOW cells (rst 11):
  the local server drains the whole upload, so it keeps arriving for seconds after the answer, which trips the
  limit on Windows even when slow (Linux 22 carries it). The helper is now NODE_CARRIES_EARLY_ANSWERS and gates
  that guard at both paces; the slow refusal cells still run everywhere (their stream closes within a second).
- The local-timeout case got 502 instead of 408 once in 6 locally: Node writes its 408 and destroys the socket under
  the upload, and the reset can discard the 408 first. It accepts either now (8/8 alone, 28/28 x3 whole file).
- Flaky, not mine: issue-2126-retired-names.e2e.test.ts failed once in Tower Integration on 3b672b1db (reads
  Tower's output as soon as the port opens); named in the PR, told the architect.
- Architect's integration review on cfe74679c: APPROVE; asked to SEE the paste limit in a browser. Wrote
  e2e/bugfix-2161-paste-limit.test.ts (Playwright, decisions config: scratch Tower, own port/state/socket dirs) and a
  VS Code unit test of the command's message (real SDK client, stubbed fetch).
- The browser test found an EXISTING bug: an image pasted by a paste event (context menu, phone long-press) was never
  uploaded. xterm.js's paste handler on its focused textarea calls stopPropagation, so Terminal's bubbling listener on
  the container never saw a real paste, and only the clipboard's text went in. The jsdom tests dispatch on the container
  with xterm mocked, which hid it. Architect said fix in place: capture-phase listener, stopPropagation only when
  Terminal takes an image (sent or refused). Text paste unchanged; image+text now pastes the image on both paths
  (before: the shortcut pasted the image, the paste event the text).
- Suite: 10 cases (2 paths x image over/at the limit, text only, image+text at/over the limit). Mutations, each run on
  a rebuilt dashboard: old Terminal -> the 4 paste-event image cases fail; no page size check -> the 4 over-limit cases;
  text pasted twice -> the text case (2 vs 1); no stopPropagation -> the 2 image+text paste-event cases.
- Load rule (architect, 01:32Z): heavy runs one at a time, only under a 1-minute load of 18; waited for it twice.
- Windows Unit on cfe74679c: only peer-pipeline (#2069) failed, twice; reran.
- CMAP round 3 on 24c8118a7: claude APPROVE, codex COMMENT (PR body lacked the template's Root Cause / Fix / Test
  Plan headings: added). Claude's advisories fixed in 97db79126: the kept paste e2e no longer patches http.request;
  the discard's comment no longer claims a bound. Not done, the architect agreeing: a debug log for swallowed
  stream errors (no debug level here; a warning per far-side reset would flood the log).
- 97db79126: every gh check, the Windows workflow (Unit included) and the dashboard e2e (28 in the decisions step,
  the 10 paste cases included) green. Flaky, not ours: spec-823 builder attribution, passed on retry.
- Issue #2069 probe (architect's ask: two Windows passes before the half-open change, four failures after).
  peer-pipeline alone on windows-latest, 8 jobs per arm: main 8/8, this head 8/8, stop() wait reverted 7/8 (a
  different case: "twenty sends at once ... never two in flight"), half-open reverted 8/8. Alone, the backlog cases
  passed 32 of 32: they fail only inside the full suite. In the full suite on this branch since the change, 2 of 6
  passed. The arms match; numbers posted on #2069. The four throwaway probe branches were deleted.
- zsh trap: `$c:refs/...` in a push refspec is read as the `:r` modifier; write `${c}:refs/...`.
