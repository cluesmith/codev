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
