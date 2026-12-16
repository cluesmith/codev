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
