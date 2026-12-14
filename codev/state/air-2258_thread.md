# air-2258 — Conversation view: hide by type

Issue #2258. AIR, strict mode.

## 2026-12-13 — implement

**Design check against the code, before building (architect ruled the same day):**
- `slash` is the person's own command at the terminal, and a line sent from the box that starts with `/`
  is matched to that slash item (`input/pending.ts`), so hiding it under Tool calls would make the
  person's own line vanish. Ruled: shown always; Tool calls = `tool`, `subagent`.
- A queued line that is only another agent's message was hidden with Hide messages
  (`isMessageItem`); shown always it would appear while queued and vanish once taken. Ruled: it goes
  with Messages between agents; the person's own queued lines stay shown always.
- Failed tool calls hide with Tool calls; `terminal-only` stays shown always. Accepted as proposed.

**What was built:**
- `model/alsoShow.ts`: the four groups, kept out of the item model so the dashboard's main bundle
  (which loads `storage.ts`) does not pull the model in.
- `model/items.ts`: `showGroupOf(item)` is the one kind→group table (`isMessageItem`, its earlier form, removed after CMAP).
  `layoutConversation` takes `alsoShow` and `opened` and draws each run of hidden items as one
  `hidden` row ("N steps hidden") carrying the run's item ids and first uuid (so a frozen live card is
  placed after it, `cards.ts`). Opened items are drawn by id (as revised after CMAP, below).
- `storage.ts`: `show.<group>` keys. With no `show.messages`, a stored `hideMessages` carries over
  turned round: `true` → hidden, `false` → shown (the device chose to see them). Nothing stored → all
  four hidden.
- `usePrefs.ts`: `alsoShow`/`setAlsoShow`; opened runs are page-lifetime module state (until reload,
  shared by every view on the page, never stored).
- The hidden-run line is a quiet button (time-line style); pressing it shows the run in place, brings
  the first item into view and moves the focus to its first control (the line it was on is gone). Done
  in a passive effect after the scroller has placed the reader, so ScrollKeeper is unchanged.

**Tests:** model (every one of the 16 combinations, the carry-over, counts, opened runs), storage,
prefs hook. Browser: the drivers' devices now start with every box ticked (Playwright `storageState`,
applied once at context creation, in both the stub-Tower and real-Tower drivers), so the scenarios
written before keep drawing every kind; the new scenarios forget that (`firstVisit`) and reload.

**Verified locally (Chromium, stub Tower):** conversation unit tests 547/547; items spec 13/13 (one
assertion of mine corrected: a reply row's text includes its fold chevron); view + live + input specs
89/89 with the seeded devices.

**Screenshots** (`codev/reviews/air-2258/`, phone 390 and desktop 1280): `before-*` are main's code
(checked out from `origin/main` over the nine source files after committing this work, then restored
from HEAD, diff verified empty); `defaults-*`, `defaults-view-options-*`, `everything-shown-*`,
`run-opened-*` are this branch. Main's default and this branch's everything-shown are identical, as
they should be. Retake with `CONVERSATION_SCREENSHOTS=<dir>` and `playwright/conversation-screenshots.spec.ts`.

## 2026-12-13 — PR #2262, CMAP round 1

Architect looked at the phone pictures: nothing to change; state in the PR that a failed tool call is
hidden with the rest (a red Error no longer shows by default). Done in the PR body.

CMAP: codex REQUEST_CHANGES, claude COMMENT.
- Both: opening a run whose items have no control (a queued agent message alone) left the focus on
  `<body>`. Fixed: the first item takes it (`tabIndex = -1`). New scenario; confirmed it fails
  without the fix.
- Claude: an opened run swallowed whatever joined it, so opening the top line and pressing "Show
  earlier" would draw a whole earlier page at once. Changed: opened is by item id, so a line opens
  exactly the items it counted; what joins later (either end) is a line of its own. Simpler code too.
- Claude: the run row's `uuid` (frozen live card placement) was untested. Added a `cards.test.ts` case;
  confirmed it fails without the `uuid`.
- Claude: `isMessageItem` had no production caller. Removed; tests use `showGroupOf`.
- Not adopted: a touch affordance on the run line beyond the button itself (claude: on a phone it reads
  as static text). The architect approved the look, and the issue asked for the time-marker style.
  Raised with the architect instead.
- Codex: the CI link was a placeholder. That was the PR body at creation. Dispatched and linked since.

**Phone cue (architect, 2026-12-14):** the run line now begins with the folded items' closed triangle
(`▸`, `.cv-chevron`, muted), in the same left gutter, so the words do not move and the row is no
taller. The hover underline is gone (no underline, as asked; folded lines have none either). Browser
checks read the line's words without the triangle (`runWords`). Screenshots retaken.

## 2026-12-14 — the pr gate and the merge

- dashboard-e2e passed on 99e185e9b (run 49192689951): real-Tower conversation 104 passed (16 skipped),
  Machine Manager pane 16/16, page scenarios in Chromium, Firefox, WebKit. One unrelated flaky test,
  Spec 823 builder attribution "three sibling architects" (failed once, passed on retry); named in the PR.
- Gate message sent; `pr` gate requested.
- PR 2255 (phone keyboard) merged to main as 3fdcf12e6. The trial merge was clean, but three files were
  changed on both sides (ConversationView.tsx, conversation.css, input.scenarios.ts), so I merged main
  into the branch: cc681cfe9, no conflicts. Re-run locally after the merge: typecheck, apps/web unit
  1907 passed (1 skipped), conversation browser specs 104/104. dashboard-e2e run 49197635200 dispatched on cc681cfe9.
- The human approved the `pr` gate (relayed by the architect, 02:36 UTC); `porch approve` run by me.
  Merge per the architect: only once run 49197635200 has passed and `codev check pr` is CLEAR, with
  `gh pr merge --merge --admin --match-head-commit` (GitHub's review-required rule refuses porch's own merge).
