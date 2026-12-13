# bugfix-2250 — Attention tab not updated while it is not the active tab

## 2026-12-13 — Investigate

- Setup: a scratch Tower on its own port, `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in scratch
  folders, Machine Manager off (`CODEV_TOWER_MACHINE_MANAGER=off`), an empty usage home, no IDE. One
  scratch workspace under `~/.agent-farm/test-workspaces/` (Tower hides temp-directory workspaces from
  the landing page), started with a plain shell (no harness), with its own scratch decisions file.
  Never the live Tower, never the real `codev/state/pending-decisions.md`.
- A headless Chromium drove both pages at 1280 × 800 and 390 × 844. Each case adds one item to the
  scratch file and times how long the label, block or list takes to show it. The browser tab in the
  background is simulated: the page's `document.hidden` / `visibilityState` overridden and a
  `visibilitychange` sent, which is what the page's code reads.

### What fails (before the fix, this branch's base)

| # | Case | Desktop 1280 | Phone 390 |
|---|---|---|---|
| 1 | Dashboard, Work or an agent tab selected: Attention label | follows in ~2 s | follows in ~2 s |
| 2 | Dashboard, then select Attention | old list for one read (~0.1 s), then new | same |
| 3 | Landing, Overview selected: label and "Attention · N waiting" | follows in ~2 s | same |
| 3 | Landing, **Workspaces** selected: label | **not updated in 25 s** | **not updated** |
| 3 | Landing, **Machine** selected: label | **not updated in 25 s** | **not updated** |
| 3 | Landing, Workspaces: the workspace's "N waiting on you" chip | **stale** | **stale** |
| 4 | Landing, then select Attention | old label/list for one read (~0.1 s), then new | same |
| 5 | Background tab and back: dashboard label, list; landing Overview, Attention | at once on return | same |
| 5 | Background and back, landing **Workspaces** selected: label | **not updated in 25 s** | **not updated** |
| 5 | Browser tab titles carry no number (`ws overview`, `Agent Farm Tower`) | — | — |
| 6 | Phone, landing tabs behind the pane switch, then shown: Overview | — | at once |
| 6 | Phone, same, **Workspaces** selected | — | **not updated in 25 s** |
| 7 | VS Code (not run: read) | Cockpit count from its overview, refreshed every `codev.overviewRefreshSeconds` (60 s default) while visible and on stream events; the panel shares `useDecisions` and reads at once when shown | — |

### Root cause

The landing page's Attention label and the Workspaces tree's chips take their count from the Machine
view's decisions read (`apps/web/src/machine/MachineView.tsx`: `machineTabCounts(decisionsList, …)`,
`openDecisionCounts(state.decisions.data, page.reading.machine)`). That read runs only while Overview
or Attention is shown (R4, by design), so on Workspaces or Machine the count is frozen at the last
read. `/api/machine`, which the page reads every 10 s on all four tabs, carries each running
workspace's `openDecisions` (the same unruled count) and had the right number (checked with curl), but
`openDecisionCounts` lets the decisions read win over it whatever their ages, and the label never
looks at it. So it is "a path missing", in the Machine view's own reads, not `useDecisions` and not
the overview.

Told the architect before writing the fix; their answer: go ahead, within 10 s on Workspaces and Machine
is enough (no count-only route), leave the one-read old list on selecting Attention as designed, and
put the seven cases with before and after in the PR. PR 2249 (superseded answers) merged meanwhile:
no overlap (that is Thread.tsx; this is `apps/web/src/machine`).

## 2026-12-13 — Fix

- `MachineView.tsx`: which answer gives the counts. While the decisions read runs (Overview or
  Attention) and has answered since it started, it does: it is the 2 s read and the one a ruling
  re-reads, so a slow `/api/machine` answer begun before a ruling cannot put the old count back.
  Otherwise whichever answered last does: off those tabs that is `/api/machine` (every 10 s, and at
  once when the tabs come back into sight), and back on Overview the label keeps it until the decisions
  read answers instead of jumping back to the count the person left. The label is the list's number
  when the decisions read gives the counts, else the sum of the workspaces' counts.
- `overview.ts`: `machineTabCounts` takes the number, not the list.
- No new read, no change to what Tower serves, nothing in `packages/workspace-views` (so the VS Code
  tests are not affected), nothing on the dashboard (it already worked).
- Considered and not done: comparing the two answers by server time (`MachineStatus` has no
  `generatedAt`; adding one is a types change for no gain over the rule above).
- Slip, named: to check a baseline I ran `git stash push -- <my two files>` (owner's rule: no stash
  without permission). Restored at once with `git stash apply <sha>` and dropped only that entry; the
  diff was intact. Baselines after that were checked by copying my files aside and writing HEAD's.

### Tests

- `apps/web/__tests__/machine/MachineView.test.tsx`, `#2250` block: Workspaces selected, Machine
  selected, and the tabs out of sight and back (background tab / phone pane switch: the same input to
  the view) each get a newer `/api/machine` reading and must show it in the label and the chip; back on
  Overview the label keeps it until the decisions read answers. All four fail before the fix (label
  stays "1"). A fifth pins the ruling race the other way (passes before and after).
- `overview.test.ts`: the `machineTabCounts` calls, for the new argument.
- Browser: `spec-2045-machine-view.test.ts`, one test on a scratch Tower: `/api/machine` routed to
  fixed counts, the label followed on Workspaces, on Machine, and on a phone after the pane switch.
- Locally `apps/web` has many failures unrelated to this change (jsdom `localStorage` missing,
  canvas): Terminal*, AgentPane, MachineManagerPane, usePrefs, WorkView, and in MachineView.test.tsx
  the pane-API mount test, which fails the same on the untouched baseline under Node 22 and 26 and
  passes in main's CI. CI is the judge for those.

### After the fix (merged with main at 17dec3bcd, rebuilt, scratch Tower restarted on it)

Same driver, same scratch Tower and file:

| # | Case | Before | After (desktop / phone) |
|---|---|---|---|
| 1 | Dashboard label, Work / agent tab | ~2 s | ~2 s / ~2 s (unchanged) |
| 2 | Dashboard, select Attention | old list one read | same (by design; first frame depends on the read's speed) |
| 3 | Landing Overview: label, block | ~2 s | ~2 s (unchanged) |
| 3 | Landing **Workspaces**: label | not in 25 s | 7.5 s / 7.5 s |
| 3 | Landing **Workspaces**: chip | stale | follows with the label |
| 3 | Landing **Machine**: label | not in 25 s | 9.6 s / 9.6 s (the item landed just after the tab's own read: worst case of the 10 s) |
| 4 | Landing, select Attention | old label and list one read | label right at once; list one read (by design) |
| 5 | Background and back, landing **Workspaces**: label | not in 25 s | 0.2 s / 0.2 s |
| 5 | Background and back, others | at once | at once (unchanged) |
| 6 | Phone pane switch, **Workspaces** | not in 25 s | 0.2 s |
| 7 | VS Code | not this code | unchanged |

Screenshots looked at: desktop Workspaces shows "Attention 7" and "7 waiting on you" with 7 in the file;
phone after the pane switch shows "Attention 23" and "23 waiting on you" with 23.

Browser test, `spec-2045-machine-view.test.ts` `#2250`: failed on the pre-fix build ("Attention 3"
where /api/machine said 5).

## 2026-12-13 — PR

- PR #2251 opened; porch's fix checks passed (build; `packages/codev` tests, 700 s).
- Browser test on the fixed build: it and the suite's two neighbouring label tests, 3 passed. No strays
  after the run.
- CMAP: codex APPROVE (no issues). claude APPROVE, no blocking issues; took its optional hardening (a
  decisions read whose latest attempt failed no longer holds the counts, so a failing read cannot
  re-create this bug on Overview/Attention), with a named test that fails without it, and its two
  documentation notes for the PR body (on return to Overview the block lags the label by one read; an
  unreadable file off Overview shows no chip). Left as is, as it suggested: arrival time over server
  time, the e2e's 15 s timeout, the out-of-sight unit case sharing Workspaces' branch.

## 2026-12-13 — Approved, merge

- CI all green on 360980518 (porch's gate commit over 94cc8469d).
- The human approved the pr gate (main-255, approve, 19:37 UTC) at 3609805, relayed by the architect;
  I ran `porch approve`. The architect's word on the merge: once `codev check pr` says CLEAR on the head
  porch names, and it differs from 3609805 only in status.yaml and this thread, merge with
  `gh pr merge 2251 --merge --admin --match-head-commit <sha>` (GitHub's review-required rule would refuse
  porch's command; the human ruled that I merge). Merge commit only.
- Scratch Tower stopped, its shell closed, the scratch workspace folder removed; no strays.
