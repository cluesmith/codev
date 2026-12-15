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
- The redraw re-take: a turn remembers each reply that replaced one of its text cards (`taken`: the
  card's key and the recorded reply's key); rows whose key equals either are that reply drawn again,
  never a new card. (First written as `key.startsWith(taken)`; review showed that swallowed a later
  reply first read as "ok, here is ..." after "ok", so it is equality: see PR review below.)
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

## PR review (CMAP)

Round 1 (head 3f51ca83e): codex REQUEST_CHANGES, claude APPROVE.
- codex: `key.startsWith(taken)` took a later reply first read as "ok, here is ..." for the redrawn
  "ok". Fixed: a reply drawn again is whole at once, so its key equals the taken card's key or the
  recorded reply's first 200 normalised characters; anything longer is a new reply. Test added; it
  failed on the prefix match.
- claude (minor): the page's 15 s check is now a tracked timer, replaced by each state and cleared when
  the feed is forgotten or the page goes away; `newest` covers the fallback branch, and an older card
  keeps Open terminal; the warning says "Tower had not ended it on this page" (also true of an end
  still pending for a slow stream); the harness's inert `--keep` is gone.

Round 2 (head 29870db0b): codex REQUEST_CHANGES, claude APPROVE.
- codex: arch.md still listed the state-line restart as a limitation. Fixed; the limitation left is a
  lost turn end (both clocks keep counting from the old turn, in agreement).
- codex: "a new turn's card ends whatever was open before it" should cover an earlier text card too.
  Not done. A text card waiting for its record shows the reply's text, not the writing clock (facts only
  when truncated, and only on the newest open card). Ending it `not-recorded` freezes it on the page
  (`liveEnd`), and when the record lands the reply shows twice. It waits at most its 5 s. Spec 2136
  already shows two text cards within one turn (block 1 waiting, block 2 writing). For the architect to
  rule on at the gate.
- claude: the served `turnStart` had changed meaning, and the page's "not taken yet" word
  (`turnStartedSince`, `pending.ts`) reads it moving as a typed line going in. Fixed: `turnStart` is
  as before; the state gains `turnBegan` (when the turn under way began), which the state line counts
  from. Also: the 15 s check does nothing while no stream is open (the reconnect settles those cards),
  so the warning is never said without a stream.

Round 3 (head 66feaf94d): codex REQUEST_CHANGES.
- codex: the redraw match compares 200-character keys, so two replies of one turn alike for their first
  200 characters count as one. Kept: that is the swap's own identity for a reply (`matchesCard` takes a
  recorded reply sharing a card's 200-character key as that card's reply). A whole-text comparison
  against the record fails on a long reply whose screen rendering differs from its markdown, which
  would give it a second card and show it twice; the narrow case as it stands costs one reply's live
  preview, and its entry still comes. The `taken` comment now says so.
- codex: the PR body still said `turnBeganAt` was served as `turnStart` (it had read the body before
  that round's edit). The body is current.

## Second cause: a tool call's line read as a reply (2026-12-14)

The owner's second picture showed five live cards in one turn, each holding a Web Search call's line. The
compaction cause leaves one card per compaction, so it does not explain that. Reproduced on the scratch
Tower (haiku, Claude Code 2.1.347, harness scenario `web-tools`): five web searches in one turn left five
open text cards, one per search, up to 5 s after the turn; then all five ended `not-recorded`, which a
page shows as "Claude Code did not record this reply".

Cause: `TOOL_LABEL` told a tool call by its letters (one word running into `(`), and 2.1.347 draws
`Web Search("...")`. Its comment named this gap. `other-tools` found a second shape, `Stop Task`, with no
bracket at all; that card then kept the turn's real reply from replacing it. WebFetch is drawn `Fetch(`.
The session had no Glob, Grep or task-list tools, so how those are drawn was not seen.

Fix: a tool's name is drawn bold whatever the name (2.1.340's captures and 2.1.347 alike), and runs
straight into `(`; that is a label. A bold row standing alone may be a label or a reply's heading, so it
is held back until more is drawn under it. Replaying the run's 442 real frames: the old rule found the
five searches and `Stop Task` as replies, the new one only the two real replies. The release contract
check has an item for the bold name (not run yet: it needs a session of its own).

Page guard widened: any card still open when a newer one begins goes, said on the console. Two reply
blocks in one turn, the first not recorded yet when the second's card begins: the first's text goes, and
is back as its entry when the record comes, with "Reply complete" said then.

Issue 2345 (the owner's word): no Open terminal button on the live card.

The rule was checked against: all 11 committed captures (2.1.340 and 2.1.345), where it agrees with the
old one on every bullet row, though only two of them show a tool's label and both are `Bash`
(`live-captures.test.ts` pins that); and the real 2.1.347 run (`Web Search`, `Fetch`, `Bash`, `Stop Task`).
Glob, Grep and the task-list tools were not seen drawn in 2.1.347.

What a person sees while a bold row standing alone waits: the fallback ("Claude Code is writing", its
clock) when it would open the reply, or the card without that one last line when it would end it. It
shows within about half a second of the next row being drawn under it. With nothing ever drawn under it
(a reply that is one bold line), it comes as the formatted reply when recorded.

Re-run on the fixed build (`web-tools`, haiku, 2.1.347, the architect's word for one more session): the same
five searches left one card, the fallback, for the whole turn; the reply replaced it; no moment with two
open cards (31 before); the page's guard dropped nothing. Screenshots `bugfix-2340-web-search-*.png`.
The notice in them ("Claude Code's input box holds text this view cannot show") is the harness typing in
the terminal as the page opened, not this fault. `bugfix-2340-compact-queued-next-turn-phone-390.png` is
removed: it showed the button.

Round 4 (head 16ff9e209, main merged): codex REQUEST_CHANGES, claude APPROVE.
- codex: Tower may still hold two open cards when the last turn's text card waits for its record (at most
  5 s) as the next turn's card begins; it asks for a new "superseded" end on the wire. Not done here, for
  the architect to rule on: the page already draws one card then, and `not-recorded`, the only early end
  there is, would freeze a real reply and show it twice.
- both: the guard's warning blamed Tower when a record was only late. Fixed: a dropped text card says its
  reply was not recorded when the next card began; a fallback, and a card left 15 s after idle, say Tower
  had not ended it.
- claude: the contract item no longer expects an MCP label to be bold (not seen drawn). A text card the
  guard dropped that Tower then ends `not-recorded` is not shown as "did not record this reply" on that
  page; named in the PR.

Gate: the owner approved the pr gate (relayed by the architect, for head c7bda5847); recorded with
porch approve. The architect's ruling, filed with it: merge without Tower ending the older text card early.

Merge of main (Stuck, PR 2330; Background tasks, PR 2346). Git's conflicts, all three kept both sides:
- `apps/web/src/conversation/streams.ts`, the header comment only: this branch's paragraph on one open
  card, then main's wording of the URL sentence (Spec 2294). No code conflicted.
- `packages/types/src/conversation.ts`: both new fields, `turnBegan` and `backgroundWork`.
- `apps/web/__tests__/conversation/StateLine.test.tsx`: both new tests.
One that git did not see: Stuck's `servedActivity` (an ask the screen shows past) served the turn's start
but not `turnBeganAt`, so the state line lost its start while an ask was past. It now goes with
`turnStartedAt`. Main's tests that compare the whole state event now expect `turnBegan` (stream.test,
ask-past.test). Focused tests: Tower 499 pass, web 62 pass; both type-check.

Next, if picking this up cold: porch next writes the final record; push; send the architect the full
head, the conflicts and the streams.ts resolution; run `apps/web/playwright/conversation-live.spec.ts`
once from that head (fresh process) and report it. Merge only on the architect's confirmation:
`gh pr merge 2342 --merge --admin --match-head-commit <that sha>`, then tell the architect it is
complete. Nothing runs on this machine for this project; CI runs on GitHub.
