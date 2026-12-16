# bugfix-2409 — Tower page: a new builder or architect must not take over the view

## Investigate (2026-12-16)

Root cause, three places:

1. `apps/web/src/hooks/useTabs.ts`, the "Auto-switch to genuinely new tabs" effect: every tab id not
   seen on the previous render becomes `activeTabId`, whatever its type. A spawned builder takes the
   right pane (desktop) or the one pane (phone) away from what the person had.
2. `apps/web/src/components/App.tsx`: when `activeTab` lands on an architect, an effect copies its name
   into the left pane's `activeArchitectName`, so a newly added architect also takes the left pane.
3. `App.tsx` left pane: one architect renders its terminal bare in the left pane; two or more render a
   strip plus a body. Going from one to two changes the tree shape, so React unmounts and remounts the
   first architect's terminal: focus is lost (and the socket reconnects), even with no tab switch.
   Also: an architect remembered in localStorage from an earlier visit, absent when the page opened,
   takes the left pane back when it reappears.

Keyboard focus: the dashboard moves focus only in the Attention tab's Open (architect, desktop). When a
tab switch hides the pane holding the focused terminal, the browser drops focus, so the next keys go
nowhere.

Attention tab's Open (`openSession`) on an agent this page has not heard of: calls `refresh()` and
relies on the auto-switch. Needs its own pending tab.

Files and shells: the page's own opens (terminal link, file tree, Work view's + Shell and artifact
links) rely on the same auto-switch. Telling them apart from files/shells that another window or a
command (`afx open`) created means threading the returned tab id through Work view and file tree, and
would also stop `afx open` from showing its file. Decision: leave files and shells exactly as they are
(the issue allows this) and say so in the PR.

Plan for the fix:
- useTabs: the new-tab switch only for `file` and `shell` tabs.
- App: Open on an unheard-of agent remembers that one tab and opens it when it arrives; dropped when
  the person goes to another tab first.
- App: left pane keeps one tree shape for one or more architects (strip only when 2+), so the first
  architect's terminal is never remounted; the left pane pins to the architect it shows.

Regression test: `apps/web/__tests__/App.new-agent-tab.test.tsx`, written from the person's actions
(type in a terminal, an agent appears, type again).

## Fix (2026-12-16)

- `useTabs.ts`: the new-tab switch now only for `file` and `shell` tabs. Side effect, intended: the
  Attention and Team tabs appearing after load no longer take the page either.
- `App.tsx`: the Attention tab's Open on an agent the page has not heard of remembers that one tab and
  runs the same Open when it arrives (so a desktop architect still goes to the left pane, uncollapsed,
  with the cursor in it); dropped when the active tab or the left pane's architect changes first.
- `App.tsx` left pane: one tree for one or more architects (strip only at 2+). Verified separately: with
  only the useTabs half, the one-architect test still fails (terminal remounted, focus lost). A solo
  architect without a terminal now says "No terminal session", as each one in a strip already did.
- `App.tsx`: the left pane pins to the architect it shows, so one remembered from an earlier visit
  does not take the pane when it reappears.
- Regression tests fail on the old code (8) and pass with the fix. Four older tests changed with the
  behaviour (Issue #2349's added-architect case, #2357's ordinary-layout case, Spec 786's two
  fallback tests now select the sibling by hand).

Browser check on a trial Tower (own port, scratch state and socket dirs, Machine Manager off, empty
usage home; stand-in agents that echo what they receive, no real harness): typed in the architect's
terminal, created a builder with `afx spawn --task`, kept typing; on a desktop also added an
architect with `afx workspace add-architect`. Phone (390) and desktop (1440): the selected tab and
the left pane's architect stayed, focus stayed in the same terminal, the lines typed after arrived
there. Screenshots in `codev/reviews/bugfix-2409/`. Trial Tower and its terminals stopped afterwards.

## Tabs that go away and come back (2026-12-16, the architect's check)

The architect asked: with the switch gone, does a person whose tab goes away for a moment stay on the
fallback when it returns? Tried on a trial Tower with a phone page and a desktop page open, recording
each page's tabs and selection every 50 ms:

- Tower restart: no. The page keeps its last state while Tower is down, and the restarted Tower answers
  only after reconnecting its terminals, listing every agent. Both pages stayed (on `web`, on a builder).
  (A workspace under /tmp is not reconnected on restart; the trial workspace has to live elsewhere.)
- A builder's or an architect's process ending: its tab stays; both pages stayed.
- `afx spawn --resume`: builder rows are upserted under the same id and removed only by cleanup or a
  workspace stop, so the tab never goes away.
- Workspace stop, then start: yes. Every agent tab goes, the page falls back to Work, `main` returns on
  start, others when re-added or resumed. The old switch brought the person back to theirs; the new
  code left them on Work. And the left pane's pin wrote `main` over the picked `web`.

Fix, as the architect set it: the tab the person was on, and the left pane's architect, are shown again
when they return, unless the person pressed or typed somewhere in the meantime (keys landing on the
page's body, as after their terminal was hidden, do not count). `usePersonActs` is the one listener
for that. The left pane's pin now applies to the first state only (the earlier-visit case).
Tests for both halves, each failing with its half taken out.

Browser check on the trial Tower, on the commit carrying this: round 1, nobody touches anything: phone
back on `web`, desktop's left pane back on `web`, right pane still on Analytics. Round 2, the person
presses in the Work view (phone) / types in `main` (desktop) once `main` is back: they stay there when
`web` returns. Screenshots 4 and 5 in `codev/reviews/bugfix-2409/`. Trial Tower stopped, the
experiment workspace removed.

## PR #2413

Porch's checks (build, packages/codev tests) and the full apps/web suite (130 files, 2,600 passed,
1 skipped) passed in the suite slot.

CMAP, first round: claude APPROVE, with one point taken: a file or shell tab shown while the person's
tab is away now counts as where they are, as a press would (clicks inside the file viewer's frame are
not seen by the page), so the returning tab does not take them from it. Test added; it fails without
the line. Two comments brought up to date. codex REQUEST_CHANGES only for the missing dashboard run.

Dashboard browser suite, first run (on the CMAP commit): the decisions step failed on one test, Spec
2269's held request on a phone. It waited for main's Architect tab to be selected by itself when main
started again, then pressed Attention to go back: the very jump this issue stops. Run here on its own
port and scratch folders: 84 passed, that one failed. The architect agreed the test changes, not the
page: it now waits for main's tab back in the strip, with Attention still selected and nothing pressed
(the desktop half already waited on the left pane alone). No other browser test waits for a switch.
Every other step of that run passed. Fresh run on the test change: every step passed, no retries.
codex, second round: APPROVE.
