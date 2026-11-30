# pir-2008 thread — PR review lane 1 (read-only PR diffs in the Pull Requests group)

## 2026-11-28 — plan phase
- Contract item 1 (PRView.headRefOid?) confirmed by architect main via architect vscode, with four conditions (optional + same doc; degrade, never guess from branch name; only this field; types-only). Folded into the plan.
- Fetch mechanism: by SHA from origin into refs/codev/pr/<id>/{head,base}. Verified on GitHub with fork PR #1896 (scratch bare repo). No forge ref layout in extension code; an optional `headFetchRef` pr-view field is named as a possible second contract item but NOT requested.
- Isolation from builder-only surfaces relies on PR diffs never entering the diff-inject registry (right side is codev-diff:, not file:).
- Plan at codev/plans/2008-vscode-pull-requests-group-sho.md; waiting at plan-approval.

## 2026-11-28 — implement phase
- plan-approval approved by the owner (relayed by architect vscode); headFetchRef explicitly out of scope.
- Shape as built: diff-query.ts (codev-diff identity + PR decoder, kept git-free so nav/reveal don't import the git layer); pr-refs.ts (fetch-by-SHA into refs/codev/pr/<id>/{head,base}, validation, prune); BuilderDiffCache.getPullRequestDiff (60s TTL, in-flight dedupe, shared decoration map); ChangedFileTreeItem base shared by builder + PR rows; PullRequestsProvider rows collapsible; diff-nav position is builder|pr.
- findParentNode moved to file-path-tree.ts (pure) and re-exported from architect-tree.ts so builders.ts/tests keep their import.
- Tests: real-git fixture (bare upstream with hideRefs + allowAnySHA1InWant = fork-PR simulation) backs pr-refs + cache tests. Two test expectations I wrote were wrong (head == base tip diffs to nothing; uncompacted `src` folder) — code was right.
- Updated contributes-commands keybinding assertion + contributes-cockpit snapshot (intended package.json changes).

## 2026-11-30 — dev-approval gate
- Owner asked (in the builder pane, 2026-11-30) for the PR owner's name in the row title: author was at the row's end and truncated away. accb8185a moves it to lead the label. Owner approved dev-approval at accb8185a (relayed by architect vscode, 2026-11-30T21:14Z).
- Owner saw "Diff unavailable" on every PR: installed Tower v3.3.8 predates Spec 1951's headRefOid in the github pr-view script. Version skew, not a defect; recorded as a lesson.

## 2026-12-01 — review phase
- Review written; arch.md entry + two lessons-learned entries (cold tier).

## 2026-12-01 — review phase / pr gate
- Asked architect to file the local-install same-version sidebar skip: filed as #2029 (area/tower).
- CMAP: codex REQUEST_CHANGES, claude COMMENT, gemini skipped (agy not signed in). Real defect fixed (b7aefc1ad): PR closed mid-load re-populated cache/decorations and its refs survived the deduped prune. Merged origin/main (120a7d813). Claude nits in b145761e5. Rebuttal in codev/projects/2008-*/.
- My own stray .consult-gemini.log redirect tripped the reviewers' "working tree changed" warning — write consult logs to the scratchpad, never the worktree.
- Owner confirmed end-to-end on his refreshed local-install of main: open PRs list files and diffs open.
- pr gate approved by the owner (2026-11-30T21:34Z, relayed). Merge held for architect vscode's integration findings 1-6: base refetched every load (retarget/force-push), commit on PR placeholders, neutral base-fetch label, prune dedupe restored + re-triggered by closed-PR loads, real-git no-merge-base test, "leaves a successful PR list" wording. Follow-ups #2030 #2031 (and #2029).
