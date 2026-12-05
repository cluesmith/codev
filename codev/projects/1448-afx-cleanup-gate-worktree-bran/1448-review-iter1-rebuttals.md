# Spec 1448 — PR review, iteration 1: rebuttal

Codex asked for changes on two points. Claude approved, with five minor notes and one nit. The
changes are in `214706e0e`.

## Codex (REQUEST_CHANGES)

1. **`parseHold` accepts any `at` that `Date.parse` reads.** Agreed and changed. A Codev hold's
   `at` must be spelled exactly as `afx hold` writes it (`YYYY-MM-DDTHH:MM:SSZ`). It must also
   name a real instant: it round-trips through `holdTimestamp`, so `2026-02-30` is refused.
   These six shapes are now tested as foreign locks:
   - a number;
   - a bare date;
   - a time with no zone;
   - an offset;
   - milliseconds;
   - a day that does not exist.

   This makes "Codev's record when it is exactly that shape" true. It does not change the trust
   model: anyone who can write a lock can also write a valid time. The hold guards against
   mistakes and is not a security boundary.

2. **The Windows run was still in progress.** It has finished: run 47528741828 on
   `7e8d8d412`.
   - Every Spec 1448 suite passes there. The 14 fixture failures from the earlier run are gone.
   - Install verification, CLI tests and both probes are green.
   - The unit job failed on two tests, neither this branch's:
     - `bugfix-2084-workspace-file-headers.test.ts` came from main today. It compares a
       `path.relative` result against a forward-slash path. PR #2092 fixes it on main, and
       main will be merged in again once that lands.
     - `peer-pipeline.test.ts` "a backlog of held mail" is a known Windows flake, issue #2069.
       It passed in this branch's earlier Windows run.

## Claude (APPROVE): minor notes

1. **A failed removal leaves the worktree without its write guard, unannounced.** Changed.
   After step 5, a failure that leaves the worktree on disk now prints this line under "What
   remains": `spawn's files, its write guard among them, were deleted from the worktree; copies
   are in <kept folder>`. It is tested in the Windows-seam removal failure.
2. **Hold visibility needs git 2.31 or later.** Documented in both `agent-farm.md` trees and
   the four skill copies. Not changed in code: `afx hold` already fails loudly on such a git.
   The residual needs both a lock set outside Codev and a Git for Windows older than 2.31
   (March 2021).
3. **The `codev check worktree` hint changed.** Already declared in the review as a partial
   (`[~]`), for the architect to confirm. The old hint recommended a flag that is now a no-op.
4. **The skills name the kept folder by builder id.** Corrected to the worktree directory in
   all six docs, including the example path (`kept/my-project/air-2071`).
5. **`afx status` reads `git worktree list` on every call.** Kept as is, by design. A read that
   fails must show, not hide a hold.
6. **(nit) `selectorOf` with an empty `issue`.** Changed: an empty value is "not given" in the
   count and in the branches. Tested (`{ project, issue: '' }` removes the project's builder).

The Claude lane's "working tree changed" warning names `worktree-hold.ts` and its test. I made
those edits, for the Codex point above, while the lane ran.
