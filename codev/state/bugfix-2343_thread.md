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

## Next step

Offline `pnpm install` in the worktree, then the fix.
