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
