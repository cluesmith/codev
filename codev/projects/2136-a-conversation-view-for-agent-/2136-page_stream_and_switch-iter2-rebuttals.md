# Phase 7 (`page_stream_and_switch`), iteration 2: responses to the reviews

Codex asked for changes on one point; Claude approved. I agree with Codex's point and fixed it in
commit 0a7e53243.

## Codex (REQUEST_CHANGES): a read after a gap could reuse a read begun before it

**Agreed; fixed.** `ConversationSettingStore.load()` shared any read in flight. Say the page's first
read was still out when the stream came back after a gap. The post-gap `connected` then reused that
read, whose answer could predate a change made in the gap, and the page stayed stale.

- `load(begunNow)`: a caller that needs a read begun after now gets one more read, begun once the
  one in flight answers. The post-gap `connected` asks for this. Two gaps while one read is out share
  that one further read, since it begins after both. Any other load (`retry`) still shares the read
  in flight.
- The test that kept the old behaviour ("a read already out is shared, not repeated") now covers only
  a plain load sharing a read.
- New test, as asked: a read begun before the gap answers `off`, the read after it answers `on`, and
  the page ends on `on` after two reads. It fails when the post-gap `connected` shares the read in
  flight.
- Added in porch's iteration-3 pass (its checklist: every new error path has a named test): a read out
  at the gap that *fails* is still followed by the read after the gap, and the page ends ready with
  Tower's value. It fails if a failed read stops the follow-up.
- apps/web: vitest 87 files, 1426 passed and 1 skipped; `pnpm check-types` clean.

## Claude (APPROVE)

No changes asked for.
- On the open question, Claude agrees to leave the load-time window as it is. SC1.1 requires one
  read of the setting on a normal load, and reading on every `connected` would make it two.
- Its one note, for the PR: a cut in an option or todo past the 20th row is marked only after
  "Show all", as the value it belongs beside is hidden too. That is unchanged from before this
  iteration (`todos.*.content` behaved the same way). It will be named in the PR.
