# bugfix-2101 thread

Issue #2101 — `afx spawn <n> --resume` needs the forge even when the worktree and porch record exist.

## Investigate (2026-12-08)

**Reproduced** with the installed `afx` in a throwaway workspace (isolated HOME, `forge.issue-view`
set to a command that exits 1, a `bugfix-9999` worktree with a porch record):
`afx spawn 9999 --resume` → `Failed to fetch issue #9999`, exit 1, before any Tower contact.

**Root cause** — both issue-based handlers in `packages/codev/src/agent-farm/commands/spawn.ts`
fetch the issue fatally before they look at `--resume`:

- `spawnIssueDrivenBuilder` (BUGFIX/PIR with `--protocol`): `fetchGitHubIssue` unconditionally.
- `spawnSpec` (everything else, incl. a resume without `--protocol`): fatal fetch whenever no
  spec file exists (the reporter's spike); non-fatal only when a spec exists.

On a resume the issue is only context: the builder's display name, and the prompt, which is
rewritten only when no harness conversation can be resumed. Nothing in the resume needs it.

**Differs from the proposal ("skip the fetch on resume")**: a resume with no resumable
conversation (session-less harness, or no transcript) regenerates `.builder-prompt.txt`, and that
prompt carries the issue body. Skipping the fetch would drop it even where the forge works. So:
on `--resume`, fetch non-fatally, warn on failure, and name the builder from the worktree's porch
project dir (`codev/projects/<porchId>-<slug>/`), which is the slug a fresh spawn derived from the
same title.

**Adjacent bug** — `getSpawnMode` dispatches on `options.protocol` only, so `afx spawn N --resume`
without `--protocol` sends a BUGFIX or PIR worktree to `spawnSpec` (wrong project id in the prompt,
row typed `spec`); for PIR (`input.required: true`) it dies with `Spec not found` — reproduced.
This is the remaining live case of #782 (open since 2026-05). Small: infer the protocol before
dispatch on resume. Taking it in this PR as its own section.

## Fix (2026-12-08)

The architect revised the fetch plan (fail fast, no silent degradation): fetch only when the answer
is needed.

- **Resumable conversation** → no fetch at all. It keeps the prompt it was spawned with
  (`startBuilderSession` never rewrites `.builder-prompt.txt` then). The builder is named from the
  worktree's porch project dir (`porchProjectName`), else the bare issue / worktree name.
- **No conversation** (prompt rebuilt) → fetch as today; failure stays fatal where it was
  (no spec file), and now says `needed to rebuild the builder prompt…` and names the `issue-view`
  command. A spec-backed builder keeps today's non-fatal fetch, same as a fresh spawn: the spec is
  its input.
- Order: both handlers now validate the resumed worktree and look up the session *before* the
  fetch. Fresh spawns still fetch before creating the worktree (test pins: no orphan worktree).
- #782 dispatch: `spawn()` resolves the protocol from the worktree before `getSpawnMode` on a
  resume without `--protocol`.

Regression test `bugfix-2101-resume-without-forge.test.ts` drives the real `spawn()` against a temp
git workspace with a fake forge that logs calls: 7 of 9 fail on the old source, 2 guard the
reordering. `spawn-retirement.test.ts` fails locally until the package build creates the embedded
skeleton (`Roles directory not found`), before any spawn code runs — environmental.
