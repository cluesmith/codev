# bugfix-2349: two spec-2269-requests browser tests that fail first and pass on the retry

## Investigate

The dashboard-e2e workflow uploads no traces, so the evidence is its text logs: 34 runs read, the
"Decisions tab …" step of each.

| Runs | Tests in the step | `on a phone: a sent request counts…` failed first | `with main offline…` failed first |
|---|---|---|---|
| 12, before `spec-2299-track` joined the config | 74 | 0 | 1 |
| 22, since it joined | 78 or 80 | 22 | 3 |

Two failures with two causes, not one flake.

**The count test is not flaky: it has failed its first try in every run since the track suite joined.**
It asserts the Tower page's counts of the whole machine ("Attention 1, 1 responding"). Playwright gives
the second worker `spec-2299-track`, on the same Tower, whose tests each open two more workspaces that
the Tower page lists, with an open item in each. The logs that print a value print theirs: 2, 3 and 4
waiting where the test's own workspace has 1. It passes on the retry because retries run last, when the
track suite is over. Run alone on a scratch Tower it passes; with one other listed workspace open it
fails at the same line with the same message. A fault in the test's isolation: the page counted right.

**The offline test shows a fault a person can see.** The owner is on the dashboard's Attention tab with
`main` offline, and `main` starts. `useTabs` makes the returning architect the active tab (Spec 761: a
new architect is shown, as a new builder is). On a phone that shows main's terminal, as meant. On a
desktop the architects are in the left pane, and the right pane, which had nothing to draw for an
architect, went blank with no tab selected, until a tab was clicked. The test clicks Attention as soon as
main has its message; when the page's 1 s poll sees main only after that click, the pane blanks behind
it and the card never comes back. Reproduced on a scratch Tower on every try, by not clicking.

## Fix

- `App.tsx`: on a desktop the right pane stays on the tab it had when an architect becomes the active tab,
  or on Work once that tab is gone. The same blank pane followed a second architect being added, closing
  the shell or file tab being looked at, and a link to an architect; one cause, one fix. The phone is as
  it was: it shows the architect's terminal.
- The offline browser test waits for main's terminal to appear in the page before it looks at Attention.
  On a desktop it no longer clicks back to Attention, since the owner no longer has to. Against the old
  page that now fails every time.
- `playwright.decisions.config.ts`: the suites that list a workspace on the Tower page share one worker;
  the other suites run beside them. A unit test fails if a suite that lists one is left out.

Local: the requests file alone, three runs, retries off: 13 of 13 each time.

## PR #2352 and review

- Opened PR #2352. CMAP round 1: claude APPROVE (findings: a config guard tied to the config's spelling,
  a guard that could miss a helper's listed workspace, a stale comment in `useTabs.architects.test.ts`,
  one unguarded `contentTab.id`); codex REQUEST_CHANGES, its one issue the dashboard-e2e runs still
  pending. All of claude's fixed in `[Bugfix #2349] CMAP: …`; the guard was checked to fail on the track
  suite moved out, on a second worker and on the old config, and to pass with the project written across
  lines.
- dashboard-e2e on the fix (a6ddcaff1), four runs (49489192676, 49489201534, 49489210385, 49489220021):
  every test of every step passed on its first try, none flaky. The step holding both tests: 77 of 77
  each time. It is about 1.5 min longer (6.5 to 6.7 min against 5.0 to 5.2).
- Main merged in (59fb6938e): Spec 2294's Open on a stuck terminal changed the same lines of `App.tsx`;
  both kept. The web unit suite passes on the merge (2165), run with `NODE_OPTIONS=--no-experimental-webstorage`:
  this machine's Node 26 otherwise leaves jsdom's localStorage undefined (CI runs Node 22). The requests
  file alone passed 13 of 13 on the merge. That run was started with the 1-minute load at 50, over the
  architect's limit of 30: my slip; nothing heavy has run locally since.
- `repro/` beside the screenshots holds the two probes: `main-started-on-attention.mjs <worktree> <label>`
  (a scratch Tower on 14191, main closed and started again with the dashboard on Attention, screenshots
  after) and `another-listed-workspace.mjs <port> <agent-farm-dir>` (opens one more listed workspace while
  the count test runs; with it the test fails at the Overview line, alone it passes).

## State at the restart notice (2026-12-15, 08:35 UTC)

- Running, on GitHub only: dashboard-e2e on the merge (59fb6938e), runs 49498272664 and 49498285546.
  The second codex review finished before the restart: APPROVE, no issues. CMAP is complete: codex
  APPROVE (round 2), claude APPROVE (round 1).
- Nothing runs from this worktree or a scratch folder; no scratch Tower is up.
- Next step: read both runs' logs for first-try failures and flaky tests per step (the "Decisions tab…"
  step must be 77 passed, 1 skipped, nothing flaky), add them to the PR body's Test Plan and this thread,
  then `afx send architect` the gate report (Problem / Root cause / Fix / Testing, with CMAP verdicts and
  first-try passes in a row) and `porch done bugfix-2349`, which requests the `pr` gate. Then stop.

## The runs on the merge, and the gate (2026-12-15, 09:35 UTC)

- dashboard-e2e on the merge (59fb6938e), runs 49498272664 and 49498285546: every test of every step
  passed on its first try, none flaky; the step holding both tests 77 passed, 1 skipped, each time.
  With the four on a6ddcaff1, six first-try passes in a row on this branch. The PR's Test Plan says so.
- Gate report sent to the architect; `porch done bugfix-2349` requests the `pr` gate. Waiting there for
  the human's word.
