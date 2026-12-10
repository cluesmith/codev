# bugfix-2188 thread

Issue #2188: a relay call on a kept-alive connection the far side has just closed fails with a
reset, and the message is held 5 s or more, its peer's whole queue behind it.

## Investigate (2026-12-10)

**Reproduced** in a scratch script on Node 26.15 (bundled undici 8.14.1): a loopback server that
closes a connection when a second call arrives on it. Node's fetch rejects with `TypeError: fetch
failed`, cause `UND_ERR_SOCKET` "other side closed" for a plain close, and `ECONNRESET` for a TCP
reset. Nothing retries it.

**Root cause.** `peer/cloud-client.ts` `call()` turns every fetch rejection into
`{ answered: false }`. `classifyRelayAnswer` reads that as `unavailable` / `cloud-unreachable`,
`outbox.ts` `decide()` holds it, and `hold()` waits `backoffDelayMs(1)` = 5 s. The head of the
queue holds, and so does every row behind it.

**Is a repeat safe? From this repo's code, yes, for a message.** The receiving Tower dedupes on
(sending Tower id, message id) with the payload hash, at step 9 (`receiver.ts` `decide()`, using
`getAccepted`), before the switch, grant and rate checks. A second arrival gets the first one's
current state with `duplicate: true`. Two arrivals at once are caught too: everything up to the
persist is synchronous, and `enqueueRemote` checks the accepted-once row in the same transaction.
The cloud issues a new statement for every call, so the statement-replay check does not trip. The
outbox already retries the same message id with the same payload bytes after a hold; the new retry
is the same thing, just sooner. A query stores nothing at R (`discovery.ts`); a repeat costs one
count of R's query limit and of C's per-pair limit. The listing (GET) and the switch report (PUT of
one state) are idempotent.

**Reused or fresh.** Node's fetch does not say which connection a call used. undici's documented
diagnostics channels do: `undici:request:create` (tied to our call through AsyncLocalStorage) and
`undici:client:sendHeaders` (which carries the socket; counting calls per socket tells reused from
fresh). Checked in the scratch script: it is exact.

**"On a fresh connection."** Forcing one needs a dispatcher of our own, which is undici's `Agent`,
and undici is not a dependency of codev (only transitive, through cheerio and jsdom). So the retry
goes through the same pool. The dead socket is already out of it, and the retry waits one
event-loop turn first, so another idle socket that was closed at the same moment is dropped too.
The log line says whether the retry used a new connection or another kept-alive one.

**Scope.** About 280 lines: `cloud-client.ts` (the retry rule and its log), the stand-in's switch,
pipeline tests and unit tests. Fits BUGFIX.

## Architect rulings (2026-12-10)

- Repeat ONLY when the diagnostics show a reused socket and no byte of an answer. A new connection,
  a timeout, any HTTP answer, or diagnostics missing or of another shape: today's hold, with one
  log line saying why. At most one repeat per call.
- From the service (relayed): it never reads a message id and has no replay check; there is no
  per-pair in-flight rule; a repeat counts against its rate limits, and so does the first if it
  arrived. The first call may already have reached the receiver even though the sender saw a reset
  before any byte. So the receiver's dedupe is what makes the repeat correct.
- Therefore a refusal the receiver did not give, answering a repeated call (the cloud's 429 among
  them), never ends the row: it stays held and is sent again with the same id. The receiver's own
  verdict is read as before.

## Fix (2026-12-10)

- `cloud-client.ts`: undici's `request:create` and `client:sendHeaders` channels, tied to each
  fetch through AsyncLocalStorage, give the socket and how many requests it had carried. The
  socket's `bytesRead` at send time against its value at failure shows whether any of an answer
  arrived. Over TLS that count is cleartext: a close_notify does not move it (measured).
- `outbox.ts`: `decide(answer, fresh, repeated)`.
- Stand-in: a `drop-connection` fault (`on` reused or any, `how` reset or close, `taken`).
- The tests fail without the fix: 10 of the 13 new pipeline and outbox cases. The 3 that pass pin
  what did not change: a 5xx or no answer to a repeat already holds, and the receiver's own
  verdict is read as before. Ten repeat runs of the #2188 cases were green.
- Node versions: 26 on this Mac and in CI's tunnel job; 22 in CI's unit job and the Windows
  workflow. Nothing runs 24.

## PR review round (2026-12-10)

- CMAP on `5b72a29`: codex APPROVE, claude APPROVE with minor points, fixed in `e6c0ca3`. Porch
  showed codex as missing because the first codex run went to `--output` in the scratchpad, not the
  project folder; re-runs fixed that.
- The architect's integration review asked for two changes:
  1. The record. Contract section 8 is one row per relay call. My repeat made two calls and wrote
     one row, and the query pipeline test pinned that mistake. Now `RelayCall` carries
     `repeat: { at }`, and the outbox and the query path each write two rows: the dropped call as
     `unavailable (connection-dropped)` (`DROPPED_CALL` in `records.ts`), then the repeat's
     answer. Without the change, all 8 record assertions fail.
  2. The contract's words. Spec 1967 now states the C4 exception (the first call's fate is
     unknown) in section 6, in the resolve table, in the retrying rule, in section 8 and in the C4
     departures row. arch.md's sender summary no longer says retries start at 5 seconds.
- The porch commit `dfc2b29` touched only status.yaml, so 9 checks were skipped on it. The final
  head must be a code commit whose checks ran.
- Second integration review of `cafdbad`, three fixes:
  1. The repeated query's answer row now takes the repeat's time, as the outbox does; a test
     delays the answer.
  2. The shared timeout firing in the one-turn wait before the repeat: the client now checks it
     after the wait. If it fired, no repeat is made or reported (so no second row) and the call
     ends as the timeout; a test fires it in that wait.
  3. An unfinished phrase in Spec 1967 section 8.
  Each new test fails without its fix.
