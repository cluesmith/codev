### Scope of this review (written by the builder)

This review covers plan phase 5, `page_model`: commit 01b5230da (`git show 01b5230da`). It is the
page's first code, pure modules with no drawing, under `apps/web/src/conversation/` (nothing in the
dashboard imports them yet):

- `model/items.ts`: allowlisted entries → the items of R5.1. `EntryLog` deduplicates by `uuid` before
  expansion (the initial window, a reconnect and "Show earlier" can carry the same entry);
  `buildConversation` makes the items, with ids derived from their source; `layoutConversation` adds the
  session divider and the time lines and applies Hide messages; `primaryArgument` is the lifecycle
  reporter's rule.
- `model/messages.ts`: Tower's frames (every header form `utils/message-format.ts` writes, inside
  `<pasted_content>` or typed bare), task notifications, prompts of other origins as injected (R5.8),
  and the agent's own `afx send` read from its Bash call, with the verdict from the lines
  `commands/send.ts` prints.
- `model/defaults.ts` (R5.14's table as data, and each kind's closed line), `model/fold.ts` (Default /
  Expand all / Collapse all, per-item overrides), `model/teamwork.ts` (R7.1's twenty words, FNV-1a of the
  agent's id and the turn's start), `storage.ts` (per-device keys under `codev.conversationView.v1.`).
- Tests in `apps/web/__tests__/conversation/` (97, jsdom). The count agreement with phase 1's
  `ConversationItemCounter` (the count Tower bounds windows by) is tested over every fixture, each
  prefix and suffix of a session holding every kind, and 300 seeded random runs.

Choices the plan left open, made here:

- One user entry is one item, as the counter counts: an entry carrying several messages is one message
  item ("From b1: one (and 1 more)"); the person's text with a message in one entry is one prompt.
- One message's text blocks are one item wherever they fall (the counter's rule), joined by a blank line.
- popAll's "Returned to Claude Code's input box in the terminal" is model state
  (`returnedToTerminal`), not an item, since the counter counts none for it; it clears at the next
  prompt or enqueue.
- A prompt with no `origin` is the person's (records from before origins); any other origin kind is
  injected.
- Moving the fold control clears the items opened or closed by themselves.

**Please also review commit 76151dba9** (`git show 76151dba9`). It is phase 4's last commit, made after
phase 4's third and final review round; porch closed phase 4 at its iteration ceiling, so no reviewer
has seen it. In `packages/codev/src/agent-farm/servers/conversation/live/tracker.ts`:

- `describeError`: a failure's log line now names only the error's class, and its `code` when that is a
  plain identifier (`ERR_STREAM_DESTROYED`), never its message, since an error thrown by a stream or a
  parser may carry the text it was handling and Tower never logs live-card or screen text (R4.6).
- `openUnseenTurn`: a page joining (or a state change arriving) while the agent is working with no turn
  known (the setting turned on mid-turn, Tower restarted mid-turn) opens an unmarked turn whose card is
  the fallback until the next turn starts (R6.2, R6.3).

Its tests are in `live/__tests__/tracker.test.ts` ("what a failure's log line says", "a turn whose start
Tower did not see"); it also adds a comment in `terminal/session-screen.ts`. Findings on it belong in
this review: please say explicitly whether you reviewed it and what you found.
