# air-2138 thread

## IMPLEMENT phase

Issue #2138: the Tower page's Workspaces tab lists workspaces alphabetically.

### Course correction (before any code)

The first issue text pointed at the server's `getInstances()`. I had mapped the readers (server sort,
address book, machine report, VS Code sidebar) but changed nothing when the architect wrote that the
owner meant the Workspaces tab, ordered by `apps/web/src/machine/machineOrder.ts` (Spec 2045 R8a), and
rewrote the issue. Nothing to undo. Worked to the new text only: the server order and `afx` output
are untouched.

### Decisions

- One comparator, `compareWorkspaces` (name the row shows, then path, via `compareText`), for both the
  running rows and the stopped group. `compareStoppedWorkspaces` is removed rather than kept as a
  second function answering the same question.
- `workspaceActivityTime` is still needed by the "idle 2 d" note (R5), so it is kept, moved from
  `machineOrder.ts` to `machineTree.ts` beside its only user. The node fields only the old order read
  (`MachineWorkspaceNode.activityAt`, `MachineStoppedWorkspaceNode.lastUsed`) are removed. The
  report's `lastUsed` (server, codev-types) is left as it is.
- The Overview table's stopped rows sorted with a case-sensitive `<`; they now use `compareWorkspaces`.
- The row shows the directory name (the machine report's `name`); a name given with
  `afx workspace name` is not shown on this page, so the order is by directory name, as shown.

### Testing notes

- Local Node is v26 (CI uses 22; Homebrew's `node@22` link points at 26). Node 26's built-in
  `localStorage` global hides jsdom's, which breaks 108 web tests (Terminal, VirtualKeyboard,
  MachineView mount…) that this change does not touch. With
  `NODE_OPTIONS=--no-experimental-webstorage` all 1037 web tests pass.
