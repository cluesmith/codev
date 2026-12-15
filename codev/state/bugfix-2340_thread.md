# bugfix-2340 thread

Issue #2340: two "Claude Code is writing" cards open at once in the conversation view, each counting,
and a state line naming a later turn start than either.

## Investigate

- Read the tracker (`servers/conversation/live/tracker.ts`), the page's feed (`apps/web/src/conversation/streams.ts`),
  `LiveCard.tsx`, `StateLine.tsx`, and the agent-state store. The architect's brief: the cause from a
  reproduction on my own session, never the other workspace's; a scratch Tower on its own port and
  folders, a real `claude --model haiku` as the test subject (the architect's word for this project).
- Harness: `packages/codev/scripts/bugfix-2340-two-cards-harness.mts`, on the existing scratch-Tower
  library. It follows the conversation stream, applies the page's card rules to every event, and logs
  each moment two or more cards are open, beside a project hook log of every hook Claude Code fired.

### Real-session runs (haiku, scratch Tower on its own port and folders)

No two open cards in any of: a background command that ends the turn and its notification's turn; a
background command plus a long reply; a line queued mid-reply; a prompt within 5 s of a turn's end; a
background command finishing during a foreground one; a line queued during a tool; a page that leaves
mid-turn and comes back by cursor (after the turn's 5 s ran out with no stream open, and during the next
turn). In the reconnect legs the page let go of its card each time (Tower did not send it again, the first
`state` dropped it).

What the hooks showed:
- A line typed while Claude Code works fires `UserPromptSubmit` when it is typed. Taken into the running
  turn (during a tool) there is one `Stop` at the end; typed during a reply, the line runs after `Stop` as
  a turn of its own with no `UserPromptSubmit` at its start. A task notification arriving mid-turn does the
  same. The tracker keeps its turn (by design); the store moves `turnStartedAt`, so the state line's clock
  restarts while the card keeps the turn's. That is the issue's "state line disagrees", on its own.
- `SessionStart` fires with the same session id after a compaction (and for a typed `/compact`).
- Auto-compact is off in this machine's Claude Code config and haiku here has a 1M window, so I could
  not get a compaction mid-turn; the architect reports that their own session on this Mac was compacted
  on running out of context, so it does happen here.

### The cause found

`LiveCards.lifecycle` calls `tracker.sessionStarted()` for every `session-started`, including one for the
session the cards are already in (a compaction, a typed `/compact`). `sessionStarted()` empties
`this.cards` with no `live-end` to any stream. The page keeps a card until Tower ends it (or a session
change, or a reconnect), so the card stays on the page, its fallback clock ticking from its last event.
Tower's turn is gone too (`closeTurn`), so when the turn goes on the store's next `working` opens an unseen
turn and a new fallback card: two cards, each counting. A tracker-level probe with the real store
confirmed it: card-1 sent, `session-started` (same session), `tool-activity` -> card-2, card-1 never ended.

Sibling drops checked: `sessionStarted()` for a new session also clears `pendingEnds` (a `recorded` end
waiting for its entry is never sent); `dropCard` (settle, no stream holds it; a joining page drops it at
its first `state`); `closeTurn`'s removal of never-sent cards; `dispose` (setting off ends the streams).
Only the `sessionStarted` paths reach a page that holds the card.

### The reproduction (run `compact-queued`)

`/compact` typed while a command ran, so it went in at the turn's end. Times mm:ss.ms:
- 34:56.2 turn starts, card A (fallback); 35:00.5 A swapped by the reply "ok" (`live-end recorded`).
- 35:02.8 fallback card B. 35:05.2 the queued `/compact` shows; B takes the rows of "ok" (already recorded):
  Claude Code drew the reply again on another row, where its kept bullet marker no longer pointed, and
  the "recorded before any reading" guard only knew replies no card had taken. So B never swapped.
- 35:20.7 Stop: state idle; B waits its 5 s. 35:25.6 `SessionStart` source=compact, same session id:
  `sessionStarted()` empties the cards, no `live-end`. B stays on the page for good.
- 35:50.5 next prompt: card C opens beside B. Two open cards to the end of the run.

Architect (02:37Z): cause accepted; fix all three parts here; the page guard says so on the console when
it drops a card Tower never ended; a Tower test that fails without part 1 alone; do not move
`turnStartedAt` (the interrupt watch, PR 2319 in flight, reads it); give the redraw re-take a bounded
look and fix it here if plain.

## Fix

Tower (`live/tracker.ts`):
- A same-session `session-started` (compaction, `/compact`, resume) ends the turn as a turn end does: its
  cards wait for their reply, then end on every stream; the session's frozen cards stay. A turn that goes
  on after a compaction goes on as an unseen turn with its own card.
- A new session (`reported` with another id) ends every open card and sends every end still owed.
- A new turn's first card ends the last turn's fallback at once (`addCard`); a text card still waits.
- The redraw re-take: a turn remembers the keys of the cards its replies replaced (`taken`); rows holding
  all of one are that reply, never a new card. Prefix the other way (`key.startsWith(taken)`), so a new
  reply that merely begins like an earlier one ("Let me ...") still gets its card.
Store/stream: `turnBeganAt`, served as the state's `turnStart`: a `turn-started` while the same turn is
under way (working or asking, no background hold) leaves it. `turnStartedAt` unchanged.
Page (`streams.ts`, `LiveCard.tsx`, `ConversationList.tsx`): a new card drops an older open fallback
(not one a reconnect has yet to confirm); idle stops open cards' clocks, and a card Tower has not ended
15 s later goes; each drop is a `console.warn`; only the newest open card shows the ticking facts.

Tests: tracker (5 new, each failing on the old tracker; the 3 session ones fail with part 1 alone
removed), store (3), stream (1), page feed (5: 2 fail on the old page, 3 guard against over-dropping),
LiveCard (2, both fail on the old page). Two old tracker tests named a new session but reported the same
session id; they now report another one.

## Verification

- porch's fix checks: build, and the whole codev suite (845 s), passed.
- The reproduced sequence re-run on the fixed build (`compact-queued`, haiku, scratch Tower), with the view
  open in a browser at phone width: `/compact` queued at 8.9 s as before; card B stayed a fallback (the
  redraw re-take is gone), the turn's last reply replaced it at the turn's end, so the compaction found
  nothing open; the next prompt's card was the only one drawn, its clock and the state line both 8 s; no
  moment with two cards; the page's console said nothing of dropped cards (only WebGL driver noise). That
  run did not reach "compaction while a card waits": the tracker tests pin it.
  Screenshots: `codev/reviews/bugfix-2340/bugfix-2340-compact-queued-*-phone-390.png`.
- A stub-Tower browser test sends the old Tower's sequence: one card drawn, the console warning, idle
  stops the clock; fails on the page before the fix. Screenshots `bugfix-2340-page-guard-*.png`.
- apps/web: the conversation tests pass and `check-types` passes. The whole apps/web unit suite fails
  here in files this change does not touch (`localStorage` undefined, no canvas under this machine's
  Node), so CI's run is the one that counts for it.
