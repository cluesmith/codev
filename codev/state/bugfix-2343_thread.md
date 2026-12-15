# bugfix-2343 thread

Issue #2343: Tower's launch (`POST /api/launch`, the Workspaces tab's Add, `afx workspace start` via
`/api/workspaces/:path/activate`) adds any existing directory as a workspace: the home directory, a
filesystem root, the agent-farm directory, the Machine Manager's home, a directory inside or holding
a known workspace. `afx workspace remove` refuses exactly these for deletion.

## Investigate (2026-12-15)

- `launchInstance` (`servers/tower-instances.ts`) refuses only: builder worktree (#1809), a missing
  path, a non-directory. Then `npx codev adopt --yes` when there is no `codev/`, `registerKnownWorkspace`,
  and the `main` architect. Nothing else stands between the path and those three steps.
- Removal's list: `protectedRefusals()` in `commands/workspace-remove.ts` (root; home or holding it;
  agent-farm dir and Machine Manager home: is, inside, holding) plus the nesting loop against
  Tower's `otherWorkspaces` (`getRecordedWorkspacePaths`, builder worktrees excluded).
- All three Tower callers of `launchInstance` (activate, `/api/launch`, `/api/create`) and the held
  sign-in restart reach it, so the check belongs in `launchInstance`.

- Reproduced at the route on a throwaway Tower (own port, HOME, agent-farm dir, socket dir; MM off;
  architect stub; every directory pre-seeded with `codev/` so no adopt ran): `POST /api/launch` with
  the Tower's HOME → 200, registered; a workspace, then a directory inside it → 200, both
  registered. Afterwards no process or scratch dir remained.
- Scope: a shared module (moved code), one check in `launchInstance`, tests. Fits BUGFIX.

## Decisions

- One list: `protectedRefusals` and the nesting check move, unchanged, to a shared
  `agent-farm/lib/workspace-places.ts`; removal and launch both call it. Removal's wording and
  behaviour stay as they are (architect: do not change what removal refuses).
- The check guards ADDING: a path Tower already knows as a workspace starts as before. Refusing a
  known one would strand it: listed, not startable, and not removable either (removal refuses the
  same places), and there is no other way to forget a workspace. Mine, to flag at the gate.
- `/api/create` (no client in the repo) runs `codev init` before its launch; its launch step is
  refused by the same check, but the init runs first. Left as is; named in the PR.

## Fix (2026-12-15)

- `lib/workspace-places.ts`: `protectedRefusals` and `nestingRefusals`, moved verbatim from
  `commands/workspace-remove.ts` (which now calls them; its refusal tests pass unchanged), plus
  `defaultProtectedPlaces()` (os.homedir, AGENT_FARM_DIR, machineManagerHome).
- `launchInstance`: `addWorkspaceRefusal` after the existence/directory/worktree checks, before the
  main-launch check, adopt, registration and the architect. Skipped for a path Tower already knows.
  `InstanceDeps` gains optional `protectedPlaces` and `adopt` so a test hands Tower a home and never
  runs `npx`.
- Test `bugfix-2343-launch-refused-places.test.ts`: through the real `handleRequest` and real
  `launchInstance` over an in-memory global.db, no Tower, no port. 9 cases. With the refusal
  disabled: the 7 refusal cases fail, the 2 guards (ordinary dir adopts; known nested workspace
  starts) pass. With it: 9/9. Neighbouring files (removal, purge route, tower-instances, #1809,
  2178 relaunch): 205/205. `tsc --noEmit` clean.
- Real path: `tsc` into dist, scratch Tower (own port/HOME/agent-farm/socket dir, MM off, architect
  stub, every dir pre-seeded with `codev/`): home, holder of home, agent-farm dir, inside it, MM home,
  activate of home, inside a workspace, holder of it → all 400 with the sentence; two ordinary
  workspaces → 200; restart of a known one → 200. Registered: only the two. Nothing left running.

- Browser (scratch Tower, Playwright, cached Chromium): Add with `~` at 390 px and a directory
  inside a running workspace at 1280 px both show `Could not add it: <the refusal>`. The sentence
  named the path twice and wrapped badly at phone width, so it was shortened to
  `Refusing to add a workspace: <path> <why>.` (commit "name the refused path once"). The first
  screenshots carried the per-user temp folder path, so they are not committed; they are retaken from
  a `/tmp` scratch root once dist is rebuilt.
- The architect said wait for their "go" before the whole suite (one at a time across builders).

- Architect's "go" given; `porch done` ran build (ok) and the whole package suite (ok) on the first
  run. Told the architect the slot is free.
- Screenshots retaken from the rebuilt dist with the scratch root under /tmp, committed in
  `codev/reviews/bugfix-2343/`. PR #2359 opened. CMAP (codex, claude) running.

## CMAP round 1

- codex: REQUEST_CHANGES, only that the Windows workflow (path comparisons) was not yet dispatched
  and linked. No code issues. Dispatched below.
- claude: REQUEST_CHANGES, one real bug. The known-workspace exemption did not cover the nesting
  list: a home recorded through #2343 stayed in it, so every add under home was refused as lying
  inside another workspace, and removal refuses the home, so nothing could clear it. Fixed: protected
  places are left out of the nesting list. New test case; it fails without the filter. 10/10, and the
  neighbouring files 206/206. Claude's non-blocking notes: stale rows (a recorded workspace whose
  directory is gone still counts, as for removal) and `/api/create` leaving its init'd directory go
  in the PR body; `_deps?.` kept, since the helper stands alone.

## CMAP round 2

- claude: APPROVE. Suggests a follow-up for a records-only "forget", since a protected place
  recorded through #2343 can never be removed (removal refuses it).
- codex: REQUEST_CHANGES. The known-workspace exemption let a recorded home, root or agent-farm dir
  still start an architect. Re-weighed my own decision: a recorded home is unremovable whether or
  not it can start, so the exemption bought nothing but the harm the issue names. Changed: protected
  places are refused on every start ("Refusing to start a workspace: …" when Tower knew it); the
  known-workspace exemption now covers only the nesting check, so pairs recorded nested still start.
  New case (recorded home refused through both routes) fails with the old exemption. 11/11;
  neighbours 207/207; tsc clean. The module comment now names export/import's separate list.
- The two workflow runs dispatched on the round-2 head were still queued; cancelled, to re-dispatch
  on the final head.
- The whole suite ran (first run, passed) before the review fixes. Since then: the regression file,
  the neighbouring files and tsc. CI's own test job runs the suite on the PR head.

## CMAP round 3 (head f22909678)

- claude: APPROVE. Non-blocking: file the "forget" follow-up (a protected record can also arise
  from repointing HOME or CODEV_AGENT_FARM_DIR under a recorded workspace); `/api/create` answers 500
  on the refusal (now named in the PR body); no symlink-to-protected-place case (covered by
  construction: the check runs on the real path).
- codex: REQUEST_CHANGES: wants a pair recorded nested refused on start too. Rebutted, not changed:
  the issue scopes nesting to adding; refusing a recorded nested pair strands both (removal refuses
  nesting as well, and there is no forget), breaking a setup people may rely on; unlike a home, a
  nested pair is not harm in itself. A one-line change (drop the `isKnown` branch) if the owner
  wants it, best after a forget path exists. Put to the architect at the gate.

## Gate requested, then the architect's decision (2026-12-15)

- PR recorded with porch, `pr` gate requested (head 6114ef74d), both workflows dispatched there.
- Architect's decision before the gate: (1) codex's request (refuse a start for a pair recorded
  nested) is declined: it would strand them. (2) Nesting comes out of launch altogether: the issue's
  "same places removal refuses" should not have included nesting; a parent workspace with workspaces
  under it is an established, real pattern. The architect is correcting the issue text. (3) Removal
  keeps its nesting refusals unchanged, from the same file. (4) The "forget" follow-up for a recorded
  protected place: the architect files it; not in this PR. (5) One push.
- Done: `workspacePlaceRefusal` is the protected places only (still refused for a recorded one,
  "Refusing to start a workspace"); the nesting check and the recorded-place filter are gone from
  launch. Tests: the nesting refusals became the guard (inside and holding a known workspace each add
  and adopt). 10/10. With nesting refused again, that guard fails; with the refusal disabled, the 7
  refusal cases fail. Neighbours 206/206, tsc clean. Scratch Tower: protected places refused; a
  directory inside a workspace and one holding it both add and register. The 1280 px picture now
  shows a refusal that remains (a directory inside the agent-farm directory).

## At the gate (2026-12-15, before the owner's restart)

- Head 11c218ee4, first runs, all green: 11 PR checks (Unit, CLI macOS and Ubuntu, CLI and Tower
  integration, package install, tunnel, artifact-canvas and web-terminal browser), dashboard-e2e
  run 49565060972 success, windows run 49565068467 success. Superseded runs on 6114ef74d cancelled.
- The architect read the head, said it is what they asked, and put it to the owner (main-315).
- `pr` gate requested, not approved. This thread commit is the only change after 11c218ee4.

## Approved and merging (2026-12-15)

- The owner approved PR #2359 on head ce06e2a22 (relayed by the architect, main-315). The builder ran
  `porch approve bugfix-2343 pr --a-human-explicitly-approved-this`. No code changed after that head:
  only porch's records and this entry.
- Next: porch's final record, pushed once; `codev check pr 2359` CLEAR on the new head (first runs,
  nothing pending); `gh pr merge 2359 --merge --admin --match-head-commit <that head>` (no branch
  delete, main not merged in); one line to the architect with the merge commit.
