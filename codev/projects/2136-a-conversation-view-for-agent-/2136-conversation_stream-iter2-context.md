### Scope of this review (written by the builder)

This is iteration 2 of plan phase 3, `conversation_stream`. Iteration 1 reviewed commit 8b5eda8a9 (and
phase 2's c2d47f9ab). This iteration's change is commit 36df05c3f (`git show 36df05c3f`), answering
iteration 1's reviews; the rebuttal is `2136-conversation_stream-iter1-rebuttals.md` in this folder.

What 36df05c3f changes:

- `record-reader.ts`: when a check of the tail throws (the record removed, or no longer readable), the reader
  logs once (code only), tells every follower `{ type: 'failed', error }`, drops them and stops polling. It
  also reads the Claude Code version from the newest whole line before the tail when it opens the record.
- `stream.ts`: on `failed`, a record gone (`ENOENT`) is `session { recordFound: false }` and the one-second
  session check finds it again when it returns; any other error ends the stream with
  `misfit { reason: 'record-unreadable' }`. One `AGENT_LIFECYCLE_EVENT` and one `AGENT_STATE_CHANGED` listener
  on the store for all streams, fanned out by `ConversationStreams`. `announce` falls back to the stream's
  known version for the same session.
- `packages/types`: `CONVERSATION_RECORD_UNREADABLE` exported, documented as not a format misfit.
- Tests: reader (removed and locked while followed; version learned on opening, whole lines only; a phase-2
  test that asserted the old behaviour, a follower kept after a failed check, replaced); stream (removed
  mid-tail then back; locked mid-tail; a reconnect served by a new reader names the version; twelve streams
  hold one listener pair).

Settled, not open for this review: whether a `tool_result` without `content` is a misfit (c2d47f9ab). The
architect ruled in words on 2026-12-09 at 07:26 UTC to keep it a misfit, on condition that phase 9's
contract check asserts `content` is present in the likeliest cases (now in plan phase 9) and that the PR
lists it as a choice a reviewer questioned.
