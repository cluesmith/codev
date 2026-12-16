# air-2344 thread: Machine views: optional Start/Stop/Add, workspaceBase, ideFor

## 2026-12-15: implement

Built as the issue says, in `apps/web/src/machine/`:

- **Tree (`MachineTreeView.tsx`)**: `onStartWorkspace?`, `onStopWorkspace?`, `onAddWorkspace?` are each
  optional alone. Absent: no Start on stopped rows; no Stop and no confirmation on running rows; no Add
  button and no Add form. The line shown when nothing runs ("To start one, use Add above or ask the Machine
  Manager, or use its Start button below.") drops the part that points to a missing button. Its words
  are unchanged when all three are given.
- **One base (`targets.ts`)**: `dashboardBase(path, pageBase = './')` is the only place a workspace's
  base is built. Every dashboard target now takes the base it is given. The tree's default is
  `dashboardBase(path)`; the panel's is `dashboardBase(path, baseUrl)`, which replaces the old
  `.replace(/^\.\//, baseUrl)`.
- **Panel (`DecisionsPanel.tsx`)**: `workspaceBase?` feeds `baseFor`, which builds the hosts, the stuck
  session's routes and every row's link (item rows, request rows, tracked rows). Hosts are now cached by
  base rather than by path, so a workspace whose base changes gets a host on its new routes.
  Notifications point at the Tower page's own address (`./?workspace=…&item=…`), not at a workspace
  route, so nothing there needed to follow. The Stuck group's card has no link; its Open shows the
  session, which already took its base from `baseFor`.
- **IDE**: `ideFor?` in both views, through one function, `ideAvailability` (`MachineParts.tsx`).
  Given, it replaces `ide` for every workspace; null means not known yet.

Changed behaviour on purpose (named in the issue): with `baseUrl` given and no `workspaceBase`, the
panel's row links now follow `baseUrl` as its routes always did. Codev's own page passes no `baseUrl`.

Checks run:
- All 883 existing machine tests passed unchanged before the new tests were added.
- Byte comparison: a throwaway test rendered the tree (three IDE states, the Stop question, the Add form,
  the empty states) and the panel (a row open, a stuck session open) with main's four source files and
  with mine. 17 of 20 renders were identical. The other 3 are the scenario that passes `baseUrl`, and
  differ only in row hrefs, which now follow it. The throwaway test was deleted.
- Dropping any one of the three acts from `MachineView.tsx` fails the new test that Codev's own page gives
  all three (tried each, then put the file back).
- Dependencies were installed with `pnpm install --offline` (from the local store; nothing downloaded).

## 2026-12-15: PR #2399 and CMAP

Ran the checks in the suite slot the architect gave me: the web app's whole unit suite (129 files, 2584 passed,
1 skipped), then `porch done` (codev build, and its unit suite in 569 s), both green.

CMAP (codex, claude):
- codex: REQUEST_CHANGES, only because the dashboard browser suite had not run yet. It runs on the gate head.
- claude: APPROVE, with notes. Acted on three:
  - A cross-origin `workspaceBase` would lose its origin in the stuck session's terminal socket
    (`StuckSession.tsx` takes only the base's pathname). The issue does not ask for cross-origin bases, so
    the panel's prop doc now says the socket takes only the base's path, on the page's own origin.
    `StuckSession.tsx` itself is left alone, since PR 2398 is changing it.
  - The no-Stop test's `.codev-machine-confirm` half could never fail: dropped.
  - The no-path sweep now also checks the base64url form paths take in links. Checked by taking
    `workspaceBase` out of that test: it then fails on the default hrefs.
- Kept: `ideFor` returning null means "not known yet", with no fallback to `ide`. Documented and tested.

## 2026-12-16: gate approved; merge

The architect relayed the owner's approval of the `pr` gate for PR #2399 on head 08942063e, and I recorded it
with `porch approve 2344 pr --a-human-explicitly-approved-this`. No code changed after the gate. Next:
porch's final record, then the merge of exactly the head porch names, once `codev check pr 2399` says CLEAR.
