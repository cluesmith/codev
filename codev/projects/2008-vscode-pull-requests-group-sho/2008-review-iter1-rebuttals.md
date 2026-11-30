# PR #2028 (PIR #2008): consultation iteration 1, dispositions

Verdicts:
- **Codex:** REQUEST_CHANGES.
- **Claude:** COMMENT.
- **Gemini:** COMMENT, but the lane was skipped because `agy` exited 1 (not signed in), so it didn't actually review.

All three files carry a "working tree changed" warning naming `.consult-gemini.log`. The builder wrote that file, not a reviewer: I mistakenly redirected the Gemini lane's console output into the worktree root. It's deleted and was never committed.

## Codex (REQUEST_CHANGES)

1. **"Branch is 299 commits behind `origin/main`; update it and rerun affected tests."**
   **Fixed.** I merged `origin/main` (merge commit `120a7d813`, no conflicts; I merged rather than rebased to keep history). After the merge:
   - `apps/vscode` `tsc --noEmit` is clean;
   - eslint shows 0 errors (the 2 warnings are pre-existing);
   - vitest: 138 files, 2031 passed, 1 skipped.

2. **"A PR closing during an in-flight load can leave refs/cache behind."**
   **Real defect, fixed in `b7aefc1ad`, with regression tests.** The finding is correct as stated:
   - `retainPullRequests()` ignored a load still in flight, so when it completed it re-populated `prCache` and the decoration map;
   - the provider's `lastPrunedKey` dedupe then skipped every later prune for the same open set, so refs the late fetch wrote stayed behind.

   Changes:
   - `BuilderDiffCache` now remembers the open set last passed to `retainPullRequests`. A load that finishes for a PR outside that set returns its result to the caller only: it's not cached, and its decorations are cleared.
   - `PullRequestsProvider.pruneClosed` drops the `lastPrunedKey` dedupe and prunes on every **successful** PR list. It's still never run on a failed list (`errors.prs`). The cost is one `git for-each-ref` per overview update, plus `update-ref -d` only when something is stale. Refs a late fetch writes after one prune are removed by the next.
   - Tests:
     - `pull-request-diff.test.ts`, "does not cache or decorate a PR that closed while its load was in flight": real git, with a gated `loadPR` and `retainPullRequests(new Set())` called mid-load.
     - `pull-requests-provider.test.ts`, "prunes again when a load finishes for a PR that closed mid-load".
   - **Revised at integration review (architect vscode):** pruning on every update was replaced. The open-set dedupe is restored, and the cache's `onDidLoadClosedPullRequest` re-triggers the prune at the source of the leak.

3. **"The PR body says successful end-to-end diff verification is still pending; document completion before merge."**
   **Agreed. It's the owner's step and still open, so it stays documented as pending.**
   - The owner approved `dev-approval` at `accb8185a`.
   - The first dev-host run showed "Diff unavailable" because the installed codev package predated Spec 1951's `headRefOid` in `pr-view`.
   - The owner has since local-installed `main`, and its `pr-view` returns `headRefOid` for a real PR (checked).
   - **Update, 2026-12-01: the owner confirmed it works.** On the refreshed install, open PRs list their files and the diffs open. The review and the PR body record it.

## Claude (COMMENT): what was acted on

- **`'head'` side with no head commit read the index** (`git show :<path>`). Fixed in `b145761e5`: it now becomes an empty placeholder, and a test was added.
- **`pullRequestNodeItem` used `node.file!`.** It now guards like its builder twin (`b145761e5`).
- **`git-failed` rendered the generic row.** It now has its own row, "Git failed: could not read the PR diff" (`b7aefc1ad`), and it's in the provider's failure-row table test.
- **Setting description** for `codev.buildersFileViewAsTree` now mentions the Pull Requests rows and their toggle.
- **`export { findParentNode }` sat between imports.** It's now a re-export at the file end, and the stray blank line is gone.
- **The Open in Browser action returned silently on an empty URL.** It now shows a status-bar flash.

## Claude (COMMENT): noted, not changed

- **`prCache` is keyed by `prId` without the repo.** That's safe today because the PR source is single-repo per window (`connectionManager.getWorkspacePath()`); the Cockpit shares the cache only for builder rows. I'm leaving it as is and recording it for a future multi-repo PR source.
- **Coverage:**
  - The `too-large` threshold isn't driven by a real >3000-file diff; only the row is tested.
  - `no-merge-base` isn't exercised through real git.
  - `invalidateAllPullRequests` and the context-key wiring have no assertion.

  These are accepted gaps. The paths are small and were read in review.
- **Hunk stepping (`alt+f5`) is still builder-only.** That's out of lane-1 scope, as the reviewer says, and noted for lane 2.
