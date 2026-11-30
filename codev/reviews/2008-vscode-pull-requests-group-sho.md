# PIR Review: Pull Requests group shows a PR's changed files and opens read-only diffs (lane 1)

Fixes #2008

## Summary

Each row in the VS Code **Pull Requests** view now expands into the PR's changed files and opens the same native per-file diff the Builders group uses. The left side is the merge-base of the PR's base branch and its head; the right side is the PR's **head commit**, the diff the forge shows. The head commit is fetched by SHA into the main checkout under a Codev-owned hidden ref namespace (`refs/codev/pr/<id>/{head,base}`). Nothing is checked out, no branch or worktree is created, and the refs are pruned once the PR leaves a successful PR list (the list is capped, 30 on the GitHub preset, so an open PR beyond the cap is pruned too).

The builder diff stack (resource planning, cache, rows, decorations, navigation) was generalised to a second diff source rather than copied. Builder behaviour is unchanged.

## Files Changed

- `apps/vscode/package.json` (+39 / -2)
- `apps/vscode/src/__tests__/__snapshots__/contributes-cockpit.test.ts.snap` (+28 / -0)
- `apps/vscode/src/__tests__/contributes-commands.test.ts` (+2 / -1)
- `apps/vscode/src/__tests__/pr-git-fixture.ts` (+106 / -0)
- `apps/vscode/src/__tests__/pr-refs.test.ts` (+140 / -0)
- `apps/vscode/src/__tests__/pull-request-diff.test.ts` (+250 / -0)
- `apps/vscode/src/__tests__/pull-request-nav.test.ts` (+173 / -0)
- `apps/vscode/src/__tests__/pull-requests-provider.test.ts` (+249 / -0)
- `apps/vscode/src/commands/diff-nav.ts` (+109 / -7)
- `apps/vscode/src/commands/view-diff.ts` (+101 / -39)
- `apps/vscode/src/diff-query.ts` (+71 / -0)
- `apps/vscode/src/extension.ts` (+73 / -8)
- `apps/vscode/src/pr-refs.ts` (+211 / -0)
- `apps/vscode/src/views/architect-tree.ts` (+3 / -30)
- `apps/vscode/src/views/builder-diff-cache.ts` (+151 / -6)
- `apps/vscode/src/views/builder-file-tree-item.ts` (+40 / -18)
- `apps/vscode/src/views/builder-folder-tree-item.ts` (+12 / -4)
- `apps/vscode/src/views/file-path-tree.ts` (+30 / -0)
- `apps/vscode/src/views/pull-request-file-tree-item.ts` (+83 / -0)
- `apps/vscode/src/views/pull-requests.ts` (+215 / -25)
- `codev/plans/2008-vscode-pull-requests-group-sho.md` (+362 / -0)
- `codev/resources/arch.md` (+1 / -0)
- `codev/resources/lessons-learned.md` (+4 / -0)
- `codev/state/pir-2008_thread.md`
- `packages/types/src/api.ts` (+5 / -0)

## Commits

- `f97aa7bd2` [PIR #2008] types: declare optional PRView.headRefOid
- `feef9dd69` [PIR #2008] Generalise the builder diff stack to a pull-request diff source
- `dfe86016b` [PIR #2008] Pull Requests rows expand into changed files with read-only diffs, navigation and reveal
- `1af233009` [PIR #2008] Tests: real-git PR ref lifecycle and diff source, PR rows, PR navigation
- `accb8185a` [PIR #2008] PR row label leads with the author so truncation never hides the owner
- plus the plan, the review, and porch bookkeeping commits

## Test Results

- `porch` build and tests checks: ✓ pass at `dev-approval` and again at its approval.
- `apps/vscode` vitest: ✓ 2031 passed, 1 skipped (50 new across 4 new test files plus a shared real-git fixture). `tsc --noEmit` is clean. eslint shows 0 errors; its 2 warnings are pre-existing in `issue-id.test.ts`.
- The real-git tests use a bare upstream whose PR head is reachable only from a hidden ref (`uploadpack.hideRefs`) and which accepts SHA wants. They cover:
  - fetch by SHA under `refs/codev/pr/`, with no new branch and `git status` / `HEAD` unchanged;
  - no refetch while the head is unchanged, and a refetch when it moves;
  - a merge-base file list (base-branch commits made after the PR branched don't show);
  - A/M/D/R/binary entries;
  - pruning only closed ids;
  - `shallow`, `base-missing`, `fetch-failed` and `invalid-input` (refspec-injection) results.
- The fetch by SHA was also verified against GitHub with fork PR #1896, in a scratch bare repo during planning.
- The Electron `vscode-test` harness couldn't launch locally (VS Code downloaded, then `ENOENT` on the Electron binary). That's an environment problem, not a test failure.
- **Owner verification at `dev-approval`** (dev host, real open PRs in another workspace):
  - The rows expand, and the author-first label renders.
  - Every PR showed "Diff unavailable: this forge preset does not report the PR head commit". The globally installed codev package at the time had a GitHub `pr-view` script that predates Spec 1951 (#1958) and didn't request `headRefOid`.
  - The owner then local-installed current `main` (2026-12-01, 08:11 local). Its `pr-view` returns `headRefOid`: running it for a real PR in that workspace returned a full SHA and `baseRefName`.
  - A local install from `main` still reports version 3.3.8, so the version string can't tell the two builds apart.
  - The owner approved `dev-approval` at head `accb8185a`.
  - **End-to-end confirmed by the owner on 2026-12-01.** On the refreshed install, in the dev host, he expanded open PRs, which list their changed files, and the diffs open. This closes the issue's "verified by the owner running the extension in the dev host against real open PRs" criterion.

## Change made at the dev-approval gate

**The owner (Amr) asked for it on 2026-11-30, in the builder pane while reviewing at `dev-approval`.** He asked for the PR owner's name in the row title. The row already ended with `@author`, but long titles truncated it out of view. Commit `accb8185a` moves the author to lead the row (`#<id> @<author> <title> (draft) (<status>)`) and adds a `by @author` line to the tooltip. It was committed about 14 minutes before the owner's `dev-approval` word, which covered head `accb8185a`.

## Architect integration fixes (after `pr` gate approval, before merge)

Requested by architect vscode on 2026-11-30, after the owner approved the `pr` gate at `7c3135cde`. Merge was held until they landed.

1. **Stale base ref:** a PR retargeted to another base, or a force-pushed base, kept diffing against the old base while the head was unchanged. The base is now refetched on every load (each 60s cache reload or refresh), and the base name is part of the in-flight dedupe key. Real-git regression tests cover a retarget and a force-push.
2. **Placeholder identity:** empty and binary sides of a PR diff now carry their side's commit (merge-base or head), so every PR document's (PR, commit, path, side) is recoverable for lane 2. Builder placeholders stay byte-identical, and tests assert both.
3. **Base-fetch label:** the row now reads "Could not fetch base branch `<name>` from origin", which is cause-neutral; git's stderr stays in the tooltip.
4. **Prune frequency:** the open-set dedupe is restored. Instead of pruning on every update, the cache fires `onDidLoadClosedPullRequest` when a load finishes for a PR that closed mid-load, and the view prunes again on that signal.
5. **`no-merge-base`** now has a real-git test (an unrelated root commit on a hidden ref).
6. **Prune wording** in the plan, the review and the PR body now says "leaves a successful PR list".

## Follow-ups (filed, not in this PR)

- **#2030:** a pruned or unlisted PR's diff tab renders empty with no explanation, and an open PR not in the list refetches on every navigation step.
- **#2031:** source-neutral names for the cache and the shared settings (`BuilderDiffCache`, `codev.builders*`).
- **#2029:** local-install leaves both editors on a stale same-version sidebar (found during verification).

## Architecture Updates

COLD `codev/resources/arch.md`, VS Code Extension section: one entry, **"Pull-request diffs: a second diff source on the builder stack (#2008)"**. It covers:
- the fetch-by-SHA hidden-ref namespace and its prune rule;
- how the builder pieces were generalised;
- the structural isolation from builder-only surfaces (never in the diff-inject registry, `codev-diff:` on both sides);
- the URI-recoverable document identity that lane 2 anchors on.

Nothing went to the hot tier. It's a single-subsystem fact and doesn't change how contributors elsewhere decide.

## Lessons Learned Updates

COLD `codev/resources/lessons-learned.md`:
- **Testing:** a fork-PR fetch can be tested with plain git (`hideRefs` + `allowAnySHA1InWant`), with no forge involved.
- **Process:** an extension feature that consumes a newer Tower/forge field can't be verified on a released Tower. Name the minimum Tower in the test plan and decide in advance how the owner gets one at `dev-approval`.

Nothing went to the hot tier.

## Things to Look At During PR Review

- **Consultation (single pass, not independently re-reviewed):** Codex REQUEST_CHANGES, Claude COMMENT, Gemini skipped (`agy` not signed in). Full dispositions are in `codev/projects/2008-vscode-pull-requests-group-sho/2008-review-iter1-rebuttals.md`.
  - **Real defect, fixed in `b7aefc1ad`:** a PR closing while its load was in flight could leave a cache entry, decorations and hidden refs behind. Loads for PRs outside the last open set are no longer cached; the cache then asks the view to prune again, so the late load's refs are removed. Regression tests were added.
  - **Branch currency:** `origin/main` was merged in (`120a7d813`) and the checks re-run.
  - **Claude's smaller items** were fixed in `b145761e5`.
  - **Codex's "end-to-end verification pending":** closed. The owner confirmed real PR diffs work on 2026-12-01.
- **Contract item:** `PRView.headRefOid?` in `packages/types/src/api.ts`. Architect main confirmed it with four conditions, all honoured:
  - it's optional, with the server type's doc comment;
  - nothing degrades to guessing a commit from the branch name;
  - it's the only field declared;
  - it's a type only.
- **Forge neutrality:** `src/pr-refs.ts` fetches `+<sha>:refs/codev/pr/<id>/head` and `+refs/heads/<base>:refs/codev/pr/<id>/base` from `origin`. There's no `refs/pull/*` and no `refs/merge-requests/*`. A host that refuses SHA wants (possible on some Gitea configs) shows "Fetch failed" with git's stderr. The optional `headFetchRef` contract item was named in the plan and ruled out of scope.
- **Input validation before any refspec:** the PR id must be `[A-Za-z0-9_-]+`, the head must be a full hex SHA, and the base must pass `git check-ref-format --branch` and not start with `-`. Git runs through `execFile` with `GIT_TERMINAL_PROMPT=0`.
- **Pruning** runs only when the overview's PR list succeeded (`errors.prs` absent), and only once per distinct open-PR set, plus once more whenever a load finishes for a PR that closed mid-load. A forge outage never deletes refs. The rule is "the PR left a successful PR list", not "the PR closed": the list is capped (30 on the GitHub preset).
- **Freshness:** a PR entry lives 60s, and each miss re-reads the PR from the forge through Tower. The view's refresh button invalidates PR entries. An open diff tab embeds its SHAs, so it's never swapped under the reader.
- **Builder regression surface:**
  - `planResources` defaults to the old right side;
  - builder `codev-diff` query JSON is byte-identical (the PR fields are added only when `prId` is set);
  - `BuilderFileTreeItem` keeps its fields, id, `contextValue` and command;
  - `findParentNode` moved to `file-path-tree.ts` and is re-exported from `architect-tree.ts`.
- **Intended changes to existing tests:**
  - The `diffNextFile` / `diffPreviousFile` keybinding `when` became `codev.activeEditorIsBuilderFile || codev.activeTabIsPullRequestDiff`, so `contributes-commands.test.ts` was updated.
  - The `contributes-cockpit` snapshot gained the new menu entries.
- **Row click:** a click now toggles expansion, so the browser open moved to an inline `$(link-external)` action and the context menu.

## How to Test Locally

- **Needs a codev install built from `main` after #1958.** An older one shows "Diff unavailable" on every PR (see Test Results). A local install from `main` still reports version 3.3.8.
- **Run dev:** `afx dev pir-2008`.
- **What to verify:**
  - Expand a PR, including a fork PR. Check the file list, status letters, rename `↤` source and binary placeholder against the forge.
  - Open a file and confirm left = merge-base, right = head, both read-only.
  - Confirm `git branch` and `git status` are unchanged, and `git for-each-ref refs/codev/pr/` lists the refs.
  - `Ctrl+Alt+]` / `Ctrl+Alt+[` walk the visible order and wrap. Toggle tree vs list and repeat.
  - With `codev.buildersAutoReveal` on, the sidebar row follows the active PR diff without taking focus.
  - No Forward to Builder lens, comment gutter or review-queue entry appears on a PR diff.
  - Push to a PR, then refresh: the list follows the new head, and an open tab stays as it was.
  - Close a PR, then refresh: its refs are gone.
  - The Builders group behaves as before.
