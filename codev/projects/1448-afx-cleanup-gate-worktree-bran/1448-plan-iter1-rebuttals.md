# Plan 1448 — iteration 1 rebuttal

Codex asked for changes and Claude commented. Every point was checked against the code and is
answered below. Each one was taken, apart from one that is taken in part (codex 6). The plan was
revised in the commit that carries this file.

## Codex (REQUEST_CHANGES)

1. **Every `WhoamiError` mapped to `human`.** Agreed, and verified: `resolveIdentity()` throws
   the same `WhoamiError` for an invalid `CODEV_SITE_MANAGER` (`whoami.ts:192`), for Site Manager
   and architect set together (`:198`), and for no signal at all (the final throw).
   - **Change:** `WhoamiError` gains `kind: 'none' | 'invalid'`. Only `none` maps to `human`;
     `invalid` refuses with exit 2.
   - **Tests:** both conflicting cases and the no-signal case. The two existing whoami suites
     assert `kind`.
2. **CLI argument exits.** Agreed, and verified at `cli.ts:593-604`: the three pre-flight exits
   (invalid issue id, no selector, combined selectors) become 2.
   - **Change:** the action sets `process.exitCode` rather than calling `process.exit`, so output
     flushes.
   - **Tests:** new `spec-1448-cleanup-cli.test.ts` covers each exit path.
3. **No stable identity for a rowless target.** Agreed.
   - **Change:** `CleanupTarget.key` is the worktree's directory name under `.builders/`, with or
     without a row. The kept folder and its record use it, so a `--keep-worktree` builder later
     cleaned rowless meets the same folder.
   - **Tests:** a rowless end-to-end case, covering copy, a failure, then a resume.
4. **File-tab cleanup dropped.** Agreed. `deleteFileTabsByPathPrefix` (`cleanup.ts:458`) is kept
   in action step 10 and in `--keep-worktree`, and is covered by a test.
5. **Hold lifecycle end to end.** Agreed. Added the case hold → cleanup exits 1 unchanged →
   setter unholds → the same cleanup exits 0.
6. **The four `codev` skill edits are cuttable.** Agreed for the skills: checked, and they only
   recommend `codev check worktree` before cleanup, which stays true. They are now edited only if
   the grep sweep finds a false statement. The `codev.md` command references (both trees) do
   carry the stale `--keep-ignored` advice (lines 421-489), and are still corrected.

## Claude (COMMENT)

1. **Two unlisted test files.** Agreed, and solved by keeping contracts rather than editing the
   tests:
   - `killShellperProcesses(path)` keeps its signature. The pid restriction is an optional second
     argument. As a result `windows-sweeps.test.ts` and `cleanup-shellper-kill.test.ts` pass
     unchanged.
   - `hasUncommittedChanges` stays exported with its contract unchanged, and the re-check
     reuses it, so `spec-1951-builder-scaffold.test.ts` passes unchanged.
   - The plan now lists every suite that must pass as it is.
2. **Pid set loses Windows teardown data.** Agreed, and verified at `cleanup.ts:153-178`. The
   classifier returns census entries, not pids, and the kill keeps `creationTime` and
   `sessionId` (Spec 1658 job teardown).
3. **Exit codes.**
   - Bad arguments: the same fix as codex 2.
   - Kept-folder mismatch: the verdict now reads the record, so the mismatch joins the `Kept …`
     block (exit 1, nothing changed, session not stopped). Action step 1 re-reads it as the guard.
4. **Detached HEAD.** Agreed. It is refused at resolution with a named message, exit 2. There
   are cases in phase 1 (resolution) and phase 3 (cleanup changes nothing).
5. **Submodule toggle in the signature.** Agreed. The signature is now
   `assessWorktree(..., { honourSkips, submodules })`. `checkWorktree` passes `submodules: false`,
   so its output is unchanged by construction.
6. **`UNPRINTABLE` is `/g`.** Agreed, and verified at `builder-activity.ts:65`.
   `builder-activity.ts` now also exports a non-global `UNPRINTABLE_CHAR`. There is a test that
   validates two bad reasons back to back.

Smaller points, all taken:
- **`--force` stricter than plain cleanup** on a squash-merged lane with an auto-deleted remote
  branch. This follows from the spec. The reason line now carries a hint, and there is a test.
- **Allow-list reason for `submodule status`.** It now records that `status` re-enters git per
  submodule, read-only.
- **`listKeepCandidates`.** It is unchanged. Cleanup uses a new selector beside it,
  `cleanupKeepList`.
- **`--keep-worktree` skips the cwd refusal.** The plan now says so on purpose: nothing is
  removed.
- **Phase 3 size.** It is kept as one phase, per the architect's "keep the phases few". The seam
  the reviewer names (action core / resume, kept record and VS Code) is noted for use if it
  slips.
