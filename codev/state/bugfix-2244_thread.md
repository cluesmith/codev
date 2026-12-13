# bugfix-2244 thread

## Investigate (2026-12-12)

**What tripped it was the owner's own ruling, not the architect's edit.**

- The held card's reason (`ruled`, "Text has been written under …") comes only from the page's
  `reconcile` (`rulingState.ts`): a typed question is held when the item's `currentRuling` is not
  empty. Tower's ask route never saw the second question: its log has question #1 recorded, its
  answer, then the ruling 25 minutes later, and no refusal between them. So the page held the
  question itself; it was never pressed to Tower.
- The architect's edits (a new bullet, the recommendation, the word line) were two whole-file
  rewrites a few seconds apart, about a minute after question #1. Neither put anything under the word
  line: the item stayed open and askable, and the owner's ruling went through on it afterwards.
- The ruling at the end was the owner's: the owner typed the second question in the Ask box (its
  words read as the "say what to dig into" text of the word `more`), chose `more` and pressed Submit. The
  ruling went through; the document it returned shows `more` under the word line; on that render
  `reconcile` moved the unsent question to a held card reading "Text has been written under …
  since you started this question", Discard only. The text "written under" was the owner's own word.
- Reproduced in the scratchpad: a 59 KB file shaped like the real one, rewritten in a loop with the
  same non-atomic `open(p, 'w').write(s)` while a reader ran Tower's `parseDecisions` on it. About
  129,000 reads: the item was never read as ruled. 8% of the reads caught the file empty in between
  (truncated, not yet written), which a poll turns into a `gone` hold ("no longer under ## Open"):
  a real way an ordinary edit holds a question, with a different message, and also Discard only.
- So the issue's prescribed test (start a question, change body, recommendation and word line, send:
  it arrives) passes on main today: a question was never refused for a changed item. It goes in as a
  guard. The test that fails first is the real path: type a question, rule the item.

Plan (client only, `packages/workspace-views` and the Tower page's Attention list):
1. A held question gets **Send** beside Discard while its item is open and someone can be asked now
   (the condition is read against the current document, not the hold's reason).
2. Submitting a ruling first sends the item's unsent question (typed in its box, or held) to the
   item's architect, then the ruling, unchanged. A question that cannot go stays (in the box until
   the ruling lands, then held, visible). Ruling drafts: no change.
3. Server routes unchanged: the ruling's fingerprint check stays as it is.

## Fix (2026-12-12)

The architect confirmed the plan (client only) and added: Send is judged against the item as it stands
now, not the reason recorded; a question sent with a ruling arrives first and the page says in few
words that both went; a question that fails stays held and visible while the ruling still goes.

- `rulingState.ts`: a held question keeps its request id and its last refusal; `heldSend` offers Send
  while `questionTarget` finds the item askable in the latest document (a `gone` hold from an empty
  mid-write read becomes sendable once the item reads as open again). `onSubmit` first sends the
  item's held questions, then the one in its box, through the ask route, then the ruling, unchanged.
  Tower's inbox delivers each architect's mail oldest first, so the question arrives before the
  ruling's notice. A ruling that carried questions adds one line at the top ("main-1: your question
  went to main, then your word."), dropped once the item leaves `## Open`: on the Tower page's
  Attention list the ruled row disappears at once, so the card cannot say it.
- `HeldDrafts.tsx`: Send beside Discard while sendable (Sending… while in flight), the refusal when a
  send did not go, and the sent lines. Both pages that render it pass the new props.
- Tests: 8 new page-level tests fail on main and pass with the fix (the real path among them: type a
  question, rule). Guards that pass either way: a question after the architect rewrote body,
  recommendation and word line (page and route), a ruling on the old text still `item-changed`, a
  held ruling draft keeps Discard alone.
- Pre-existing, unrelated: `apps/web/__tests__/machine/MachineView.test.tsx` "mounts the view once,
  into its three panels…" fails here on main as well (no Workspaces treegrid within 1 s).

## The empty line, and the Tower page (2026-12-12)

A second report of the same incident: the held card sat under "Attention · 0 waiting" and "Nothing
needs your attention." The architect asked that the line not show while anything is held, with no new
control. It was a few lines in the same components: the workspace's tab reads its own store; on the
Tower page each workspace's store reports whether it holds anything, and the list leaves the line
out while any does. The count is unchanged. 3 Tower page tests (send before the rule route, Send
through the workspace's ask route, the empty line) and 1 more workspace-tab test fail on main and
pass with the fix. Porch's build and the `packages/codev` suite passed.

Two browser tests at phone width on a scratch Tower (own port and state, stub architect, temporary
workspaces) take the screenshots for the PR: type then rule; and a question held through an empty
mid-write read, sent once the item is back.

The first held-card screenshot showed the old reason ("main-12 is no longer under ## Open …") above
"takes questions again", with the item open right below it: a contradiction. Send is judged by the
item as it reads now, so the notice is too: a sendable held question reads "This question was not
sent. main-12 takes questions again, so you can send it." Browser suite on the scratch Tower: 24/24
before this change, the two #2244 tests again after it. Screenshots in `codev/reviews/bugfix-2244/`.

## CMAP (2026-12-12)

codex APPROVE (no issues). claude APPROVE, with comments, all checked against the code:
- Fixed: a question asked a moment before Submit and still on its way was skipped, so the ruling could
  reach Tower first (worse than the cosmetic undercount the review named). The ruling now waits for it,
  and for a held question's Send in flight. A held question typed again in the box went twice; now once.
  The "went to main" lines piled up while ruled items sat under `## Open`; one line now, a later one
  replaces it. The Tower page learns a workspace holds something before paint (`useLayoutEffect`), so
  the empty line cannot show for a frame. Three tab tests fail before these fixes and pass after.
- Added: the browser test reads main's held mail on the scratch Tower (the stub holds it): the question,
  then "RULED main-12: rework", the order main drains it in.
- For the architect, not changed: Submit sends the Ask box's text without a word before the press. That
  is the confirmed design; a hint near Submit would be new UI, so it is the architect's call.

Second CMAP round, on the fixes above. codex COMMENT: a held question typed again, asked, and ruled
while that ask was on its way went twice; fixed (the ruling waits for the box's question first, then a
held copy of a text that just went is dropped). claude APPROVE: two held copies of one text both went
(covered by the same fix, test added); a send body that never awaits settled before its in-flight
entry was recorded (unreachable today; fixed, cleared after it is recorded). Not changed, for the
architect: the question's request has no timeout, so a hanging one holds the ruling back; the Ask
button and the ruling request had the same shape before. A `mockClear` in the tests let a ruling a
failed test queued answer the next test; now `mockReset`. Workspace views 376/376, Tower page list
27/27, Attention browser suite 24/24 and the #2244 browser tests again on the final head.

## CI: the VS Code extension (2026-12-13)

Unit Tests failed on the head named at the gate: `apps/vscode` `DecisionsApp.test.tsx` "posts one ruling…"
read the posted messages right after the press and saw none. A real change, though small: Submit awaited
`sendUnsent` even with nothing to send, so the ruling went out a microtask later than before. The issue
says ruling behaviour must not change, so the code is fixed, not the test: with no question on its way,
held, or in its box, Submit requests the word in the same press, as before (a test pins it; it fails on
the previous head). The VS Code view shares the store and has an ask path (webview `decisions/ask` →
the extension host's bridge → Tower's ask route), so two VS Code tests through the real postMessage host:
a typed question posts `decisions/ask`, then `decisions/rule` once it has gone, and the page says both
went; a refused question stays held and visible with why, and the ruling still posts. Both fail on main.
CI's only failure was that one; `apps/web`'s MachineView test passes there (it fails only on this machine).

Correction: the `MachineView.test.tsx` failure named earlier is not a failure on main. This machine has
Node 26, whose own web storage replaces jsdom's `localStorage` (CI's unit job runs Node 22); the whole
`apps/web` suite here failed 192 tests that way. With `NODE_OPTIONS=--no-experimental-webstorage` it passes
1742/1742 (1 skipped), MachineView included. VS Code: check-types clean, unit 2226/2226 (1 skipped).

## Gate and merge (2026-12-13)

The human approved the `pr` gate (relayed by the architect) at head 791b1c3, with every check green.
Approval recorded with porch; merge by merge commit on porch's merge task, once `codev check pr` says
CLEAR on the head porch names, which differs from 791b1c3 only in porch's status and this thread.
