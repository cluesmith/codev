# air-2376: the tabs take the whole width, and the Machine Manager is the first row of Workspaces (#2376)

## Implement

- **The page's default is the tabs alone.** `paneMode()` now returns `tabs` for no `?pane=`, for `?pane=tabs`
  and for any unknown value; `manager` and `both` are the two named modes. The markup is served as
  `data-pane="tabs"`. The CSS needed no change: the divider and the phone's switch already showed only
  with `data-pane="both"`.
- **The row reaches the tree through the view's input**, a new key `machineManager: { state, href } | null`,
  not through the pane's store. In the tabs-alone mode the pane is never mounted, so its store is never fed.
  The page hands the key over on each status poll and when the view mounts. With `?pane=both` it hands
  `null`, so no row appears beside the Machine Manager's own pane.
- **One address for the Machine Manager's page**, `machineManagerPageUrl()` in `tower.html`:
  `new URL('./?pane=manager', location.href)`. The row, the footer, the empty line and the Add hint use it,
  and so does a stuck Machine Manager's Open. It is built from the page's base and keeps nothing else of
  the address. Before, Open kept the rest of the query. That would have carried a notification's
  `?workspace=&item=` into the new tab if the row was drawn before the notifications stripped them.
- **`machineManagerStateWord` moved** to `pane/machineManagerWord.ts`. Importing it from
  `MachineManagerPane.tsx` pulled xterm into the tree's module graph (the tree's jsdom tests showed
  canvas errors). The tree is also the prop surface #2344 builds on.
- **The row is drawn whatever the agents read says.** It shows before the first read and after a failed one.
  With the left pane gone, it is the tabs' only way to the Machine Manager.
- **A decision the issue does not make:** a notification pressed on the `?pane=manager` page used to turn it
  into the two panes, by deleting `pane`. With the new default the same deletion makes it the tabs
  alone. I kept that (the page as served), and changed the 2296 suite's last assertion to match.
- **Browser suites that start from two panes now open `?pane=both`** (two-pane, parity's test 25, the
  prefix suite's test 26, machine-tab's narrow case, first-run, machine shells, the conversation pane,
  the 2253 keyboard case, and the 2296 phone case). The prefix suite's Start test opens `?pane=manager`.
  The suites that read the tree expect "Machine Manager" as its first row, and the keyboard walk starts on it.

## Verified in a browser

- Trial Towers from the machine-manager config on their own port and folders (never the live Tower).
  `spec-2041-two-pane`: 9 passed. `spec-2041-proxy-prefix`: 6 passed. `spec-2045-machine-view`: 34 passed
  (5 skipped: existing screenshot-only tests gated on an environment variable). The first two cover the new row at 390 px and
  1440 px: the default page is the tabs alone, the row is first, and the page it opens shows the pane,
  its state and its terminal. Under the prefix, the row's address and the opened page's terminal socket
  stay under `/t/<tower>/`.
- The pictures of the Workspaces tab, local and under the prefix, phone first, are in
  `codev/reviews/air-2376/`. The pictures of the Machine Manager's page are not committed: the stub
  harness's state line names a path on this machine.
- The architect agreed on the pressed notification: the `?pane=manager` page becomes the tabs alone with
  the item open. The Machine Manager page that was open in that browser tab is replaced, and the row
  brings it back.

## PR review (CMAP)

- codex: APPROVE, no issues. claude: COMMENT. Its points, and what I did:
  - Seven edited browser suites had no pass claim, and 2296's last assertion changed meaning. I ran
    each one locally, one at a time (results below and in the PR body).
  - A doc comment in the machine shells suite had come loose from its function: put back.
  - `MachineManagerRow` was declared in the host-input module but is the tree's prop: moved to
    `machineTree.ts`, beside the tree's other types, and re-exported from `machineInput.ts`. #2344 builds on it.
  - Nits taken: the icon label is now declared before its use, and the stuck item's `pane="right"` comment
    now says it is only `?pane=both` where the Machine Manager's pane is `left`.
  - Not built, and put to the architect: `?pane=manager` has no way back to the tabs on the page itself.
    The issue keeps that page as it is, and the row opens it in another tab, so the tabs stay open in theirs.
- The seven suites, run locally one at a time on a trial Tower: machine-tab 8 passed, parity 14, first-run 2,
  2296 notifications 26, 2245 machine conversation 16, 2253 keyboard 8. Machine shells: 6 passed, 1 failed:
  in the 390 px journey, the last step's "Shell 1 has ended." note was not seen within 8 s. The 1-minute load
  then was about 20. The same steps passed at 1280 px and at 390 px behind the prefix in that run, and
  the test passed twice when re-run alone at a load near 9. My edit to that suite only opens `?pane=both`,
  which was the page's default before. I name it as flaky rather than skip it, and told the architect.

## Second review round, and the pane taken down

- My first CMAP run wrote the reviews to a scratch file (`--output`), so porch saw none at the gate. I re-ran
  both exactly as porch printed them, on the pushed head: codex COMMENT, claude APPROVE.
- Both raised the same point: a notification pressed on the `?pane=manager` page turned it into the tabs
  but left the Machine Manager's pane mounted and hidden, so its terminal's connection and the shells'
  five-second reads kept running unseen. This came from my change (before, that page became two panes, so
  the pane was visible). Fixed: the pane API gained `unmount()`, like the Machine view's, and the page calls
  it, guarded, when it turns a manager page into the tabs. That matches the page as served, which does not
  attach the terminal on the tabs alone. The 2296 browser test now also checks that the pane is gone and
  its terminal's socket is closed.
- Claude's nits taken: three test file headers no longer say "left pane". Left as they are: the shared
  `machineManagerWord.ts` stays in `pane/`, and the tree's label "Workspaces" and its count leave out the
  Machine Manager's row (as the issue has it).

## Main merged (pages that update themselves, #2375)

- PR 2379 merged into main while my gate was being prepared; the architect asked me to take main once. Git
  merged it without conflict. It touches the same two files: the pane API now takes the page's build watch
  and hands it the stream's frames through `towerEvent`, and the page names the build in the `connected`
  frame it hands over. My `unmount()` takes the pane's React root down and leaves `towerEvent` in place,
  so a manager page turned into the tabs keeps its build watch (the Machine view, mounted then, keeps the
  hand-off going).
- New browser case in the two-pane suite: "a page loaded from another build loads itself again, the tabs
  alone as before, and ?pane=manager as ?pane=manager". Each case uses its own tab, because the page
  reloads once per build value, remembered for the tab. The first document is served saying another
  build, then the page is marked hidden so it may reload at once. The reloaded page has the Tower's build,
  the same address, and the same page: the tabs alone with the Machine Manager first in Workspaces, or the
  Machine Manager's page with its terminal attached.

## The reload case in CI

- The first dashboard run on the merged head failed my new case once: in CI the reload never came.
  Nothing on the page held it. The page subscribes to its stream inline, while still parsing; the deferred
  pane script mounts at DOMContentLoaded; and a `connected` frame that arrives before anything is mounted
  is dropped (`handToPane`). So the build watch never heard the Tower's build. Reproduced locally by holding
  the pane script back 3 s: no dialog, no text, no request in flight, the page hidden, `sessionStorage` empty.
- A person meets it only when the first frame is the one that differs (the page's shell older than the
  Tower when the stream first connects), and only with the bundle running late. The ordinary update is
  heard: the stream comes back after the page is drawn. This is in #2379's path, not changed by mine.
  The architect decides whether to fix it here (about five lines in tower.html).
- The case now holds the page's first stream request until the page is drawn. It passes as written and
  with the bundle 3 s late. When the case fails, it now reports what the page held.
- Test 24 failed on the group's retries 1 to 3, not on its own: it ends by stopping the off Tower, so a retry
  of the serial group finds that Tower "Stopped", not "Off". My change does not touch what it reads.
- The architect: fix it in this PR. The page now keeps a `connected` frame it had to drop because no pane was
  mounted (`handToPane`), only the last one and no other frame, and hands it once as the panes mount
  (`handMissedConnected`, called last in `mountPanes`). The notifications need no such hand-off: they ask
  for what waits as they start.
- The browser case now has five runs, each in its own tab. Three have the frame before mount: `/`,
  `?pane=manager` and `?pane=both`. The page logs "SSE connected:" in the same step that hands the frame on,
  and the pane script is let through only after that log, so the order is exact, not timed. Two hold the
  stream until the page is drawn: `/` and `?pane=manager`. Each reloads as the page it was.
- Test 24 is not made retry-safe: no route turns a Tower back to "Off" short of restarting it.
