### Scope of this iteration (written by the builder)
The change under review is commit 36df05c3f (`git show 36df05c3f`), which answers iteration 1; iteration 1
reviewed 8b5eda8a9 and phase 2's c2d47f9ab. Point 4 below is settled by the architect's ruling in words.

### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Phase 3 is largely aligned and well tested, but an established stream silently freezes if its record becomes unreadable or disappears.
- claude: APPROVE — Phase 3 meets its deliverables and acceptance criteria with unusually strong tests; four non-blocking findings, two of which (unknown-version `verified`, `record-unreadable` banner wording) should be settled before phases 7–8.

### Builder Response to Iteration 1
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

4. **(c2d47f9ab) a `tool_result` without `content` as a misfit** — NOT CHANGED. Corrected record of what
   happened: this was codex's REQUEST_CHANGES in phase 2's third round (R4.3 defines `content` as part of the
   block; R11.2 makes a block missing a required field a misfit). I made the change and told the architect it
   existed; the architect did not answer then, and an earlier draft of this file wrongly said the architect had
   accepted it. The architect ruled on it in words on 2026-12-09 at 07:26 UTC: a `tool_result` without
   `content` stays a misfit, because the spec makes `content` part of the block and failing loudly on drift is
   this project's rule; a silent "no output" would hide a format change. Two conditions:
   1. The release contract check (phase 9) exercises the cases where `content` is most likely absent or empty
      and asserts it is present in each: a command with no output, a tool call that errors, a tool call
      interrupted with Esc, and a result that is an image only. If any of them has no `content` in real
      Claude Code, the builder stops and tells the architect: the misfit would then hit ordinary sessions and
      the rule must change.
   2. The PR lists it under choices a reviewer questioned, with Claude's argument stated fairly: `content` is
      optional in the Messages API, and when it is missing the whole session falls back to the terminal,
      while treating it as zero parts would cost nothing the page needs (the card would show a call with no
      result); keep the misfit for a `content` that is present but neither text nor a list.
   Supporting measurement: every `tool_result` in this workspace's own records carries `content`.

5. **Nits** — no change: the unreachable `refused === 'invalid'` branch in the entries route stays as a guard
   against a reader that refuses a cursor the route accepted; an exhausted attach and an I/O failure share one
   log line but carry different codes (`Error` vs the errno); `towerDeps` keeps the first logger, and Tower has
   one.

## Verification

- `conversation/` suite: 244 tests, passed 5 runs in a row.
- `spec-2136-stream.e2e.test.ts` (scratch Tower, after a fresh build): 7 passed.
- `tsc --noEmit` clean in `packages/types` and `packages/codev`.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
