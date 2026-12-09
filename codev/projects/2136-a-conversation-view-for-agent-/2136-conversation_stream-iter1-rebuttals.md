# Rebuttal — Spec 2136, phase 3 (`conversation_stream`), iteration 1

Reviews: codex REQUEST_CHANGES (one issue), claude APPROVE (four non-blocking findings, nits).

## Codex: an established stream freezes when its record becomes unreadable or disappears — FIXED

Agreed; this was a real gap. `RecordReader.pollTick` caught a failed check, logged it once and kept its
followers, so a stream stayed open, pinging, on a tail that could no longer move.

Changed:

- `record-reader.ts`: a new `RecordEvent` `{ type: 'failed'; error }`. When a check of the tail throws, the
  reader still logs once (code only), then drops every follower and tells each `failed`, and stops polling.
  No follower is left on a tail that does not move.
- `stream.ts`: on `failed`, a record that is **gone** (`ENOENT`) is `session { recordFound: false }`, and
  the stream's one-second session check keeps looking for it (R3.9): when it returns, `session` found and a
  new window follow. A record that **cannot be read** (any other error) ends the stream with
  `misfit { reason: 'record-unreadable', version }` and a warning naming the code only, as on every other
  path where the record cannot be read.
- Tests: `record-reader.test.ts` "a record that cannot be checked while it is followed" (removed → every
  follower told `failed` ENOENT and dropped, one warning; directory locked → `failed` EACCES). The
  phase-2 test "logs a tail read that fails once, without stopping" asserted the very behaviour flagged
  (follower kept) and is replaced by these. `stream.test.ts`: removed mid-tail → `recordFound: false`, then
  found again with a new window and the tail; locked mid-tail → misfit with the version, the warning, the
  end.

## Claude's findings

1. **Per-stream listeners on the agent-state store (MaxListenersExceededWarning past 10 streams)** — FIXED.
   `ConversationStreams` now holds one `AGENT_LIFECYCLE_EVENT` and one `AGENT_STATE_CHANGED` listener and
   fans out to its open streams; each stream hears them only after its first events are sent. Test: twelve
   open streams leave the store's listener counts unchanged, each still hears its agent's turn, and `stop()`
   removes the pair.

2. **`verified: false` when the version is merely unknown, including on a reconnect** — FIXED for the
   reconnect, which was the real case. The reader now reads the Claude Code version from the newest whole line
   before the tail when it opens the record (one chunk, from the tail, so phase 2's rule that only a tail read
   names the version holds), so a reconnect served by a new reader sends `hello` and `session` with the
   version. `announce` also falls back to the stream's `knownVersion` (cleared when the session changes).
   Tests: a reconnect after the reader stopped names the version, `verified: true`; the reader learns the
   version on opening, from whole lines only. `verified` stays `false` when no line names a version at all:
   the page's note says "not yet checked" in both cases, which is true.

3. **`misfit { reason: 'record-unreadable' }` overloads R11.2's event** — PARTLY. The reason is now a constant
   exported from `packages/types` (`CONVERSATION_RECORD_UNREADABLE`), documented there as "not a format the view
   does not understand: the page words it on its own, and its `version` may be `unknown`". Phase 8's banner
   will switch on it. A full union of reasons is not made: the allowlist's reasons are diagnostic strings
   (logged, never shown), and the page needs only this one distinction.

4. **(c2d47f9ab) a `tool_result` without `content` as a misfit** — NOT CHANGED. This was codex's
   REQUEST_CHANGES in phase 2's third round (R4.3 defines `content` as part of the block; R11.2 makes a block
   missing a required field a misfit), the architect accepted it on measurement (every `tool_result` in this
   workspace's records carries `content`), and the runtime fit check is the mechanism meant to catch exactly
   this drift: if Claude Code starts omitting it, the misfit names the version and the reason once in the log.
   Recorded for the PR as a choice a reviewer questioned.

5. **Nits** — no change: the unreachable `refused === 'invalid'` branch in the entries route stays as a guard
   against a reader that refuses a cursor the route accepted; an exhausted attach and an I/O failure share one
   log line but carry different codes (`Error` vs the errno); `towerDeps` keeps the first logger, and Tower has
   one.

## Verification

- `conversation/` suite: 244 tests, passed 5 runs in a row.
- `spec-2136-stream.e2e.test.ts` (scratch Tower, after a fresh build): 7 passed.
- `tsc --noEmit` clean in `packages/types` and `packages/codev`.
