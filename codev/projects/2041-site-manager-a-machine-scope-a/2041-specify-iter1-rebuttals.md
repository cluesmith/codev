# Spec 2041 — iteration 1 rebuttal

Every point from both reviews was checked against the code before acting. All were accepted; none
are disputed. The revised spec is committed as `[Spec 2041] Specification with multi-agent review`.

## Codex (REQUEST_CHANGES)

1. **What removal does to workspace-scoped `global.db` data.** Accepted. Open point 5 now lists
   them: after the tree is gone, Tower purges the registry entry, architect and builder records,
   terminal-session rows, file tabs, cron task state and peer grants. Held mail to the workspace's
   agents is dismissed (kept as history, never delivered), delivered history is kept, and nothing
   is left that could later resolve to an agent of the removed workspace.
2. **Path and race hazards.** Accepted. The target must not itself be a symlink; refusals are
   judged on the real path (home, root, the Site Manager's home, `~/.agent-farm`); a target that
   lies inside another known workspace is refused as well as one that contains one; deletion never
   follows a link out of the tree; with `--yes` every check runs again immediately before
   deletion, and an earlier dry run is never trusted.
3. **"Commits not on any remote" is ambiguous.** Accepted, now defined from local state only (no
   fetch, and the report says so): commits reachable from any local branch or a detached HEAD that
   are not reachable from any locally known remote-tracking ref. With no remote, every commit
   counts as unsaved. Builder worktrees and initialized submodules are checked the same way. A
   non-git directory or a failed git inspection counts as unsaved work. A stale-ref risk row was
   added.
4. **Setup and removal failure recovery.** Accepted. Setup: a failed clone leaves nothing and
   registers nothing; a clone that fails to launch is left in place, and the command exits non-zero
   with the path and the error. Removal: records are purged only after the tree is gone, and a
   deletion that fails part-way exits non-zero, lists what remains, and keeps the records.
5. **Landing-page recovery for stale or malformed remembered tabs.** Accepted. Added to R5, the
   success criteria and test 22: malformed storage is ignored, a tab for a removed workspace is
   dropped on load, a tab for a stopped workspace shows Start and Close, and Home always works.

## Claude (COMMENT)

1. **The address book has no slot for a workspace-less agent.** Confirmed (`AddressBookAgent.kind`
   is a closed union, api.ts). The response gains an additive machine-scope slot.
   `AddressBookAgent.kind` is unchanged, so existing clients are unaffected.
2. **More of the address contract than the parser.** Confirmed: `completeAddress` would give
   `codev:manager`, and `tryFormatAddress` throws for a Tower with no workspace. R3 now adds a third
   agent kind, `site-manager`, and the grammar revision covers parse, complete, format (with Spec
   1940's read-back invariant) and compare. Kind-switching consumers are updated; no extension UI.
3. **Session holder (#1224).** Confirmed (it proves ownership by cwd + `CODEV_ARCHITECT_NAME`).
   Added to Current State, as an R1 requirement for a machine-scope identity (cwd = its home + its
   identity variable), as a risk row, and as test 15b.
4. **A pre-existing id `manager`.** Ids are generated today (`<protocol>-<n>`, `task-…`,
   `shell-<n>`), so none can be `manager`. The spec says so, and covers the defensive case: the bare
   word goes to the Site Manager and a legacy agent stays reachable workspace-qualified.
5. **Disk dedup key.** Accepted: volumes are told apart by `stat().dev`.
6. **Off in test Towers must be a requirement.** Accepted, now in R1: Towers started by the test
   helpers never start a real-harness Site Manager, whatever the ambient user config says.
7. **Scope slicing.** Accepted. A "Delivery: two pull requests" section (Site Manager, then the
   landing page) was added, and the success criteria are grouped by the pull request that delivers
   them. In the first PR the Site Manager is reached by `afx manager attach` and mail.

Smaller notes, all taken: `/api/site` sits behind the local key and reveals nothing `/api/status`
does not already reveal; the R1/R3 wording on `afx workspace list` was clarified (listed apart
from the workspace rows); `afx machine` became `afx site` (and `/api/site`) so it is not confused
with `afx manager`; the Site Manager has no attention state and carries no lifecycle reporter in
this project; opencode idle cost is marked unverified.
