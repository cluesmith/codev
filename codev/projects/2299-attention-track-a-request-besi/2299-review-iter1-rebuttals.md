# Project 2299, PR review, iteration 1: answers

## Codex (REQUEST_CHANGES)

1. **The dashboard and Windows workflow runs had not finished.** Agreed. `porch done` for this step, and so
   the `pr` gate, waits until both have passed. They were started again on `2251b3e57`, which holds the one
   code change below: dashboard run 49400377463, Windows run 49400382821. The PR names both.
2. **The review's checklist line for `dashboard-e2e.yml` was not ticked.** Agreed. It is ticked when that run
   has passed.

## Claude (APPROVE), its minor points

1. **The workflow runs.** As above.
2. **A workspace whose `requests` were null would be reported as an older Tower.** No change. The type has no
   null: `requests` is absent only from another Tower's read or an older Tower's, and `afx attention tracked`
   reads this machine's Tower, which fills it for every workspace (`withMachineThreads`).
3. **`afx attention tracked` sorts by a time that is only to the minute.** Fixed in `2251b3e57`. The spec says
   oldest first, and a request back on the open list was printed before one started earlier in the same minute.
   It sorts by the exact instant Tower sends with each entry. The new test failed before the fix.
4. **A Track line is not checked against the 48 KB message limit.** No change. Its title is cut at 120
   characters, its id has a fixed form, and the rest is a workspace's name or path, which the system limits to a
   few KB.
