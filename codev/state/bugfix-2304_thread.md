# bugfix-2304: consult --type pr and the workspace's forge settings

## Investigate

Reproduced with a scratch workspace whose config names its own `pr-search`, `pr-view` and `pr-diff`, and a stand-in `gh`
first on PATH that logs its command line and fails. No reviewer was run: only the prompt was built.

- The workspace's `pr-search` found the PR. Then all four reads (`pr-view`, `pr-diff` names, `pr-view` comments, `pr-diff`)
  went to `gh`. All four failed, and the prompt was still built: PR info `null`, 0 changed files, a 0-byte diff file.
- **Cause 1, wrong command.** `fetchPRData` and `fetchPRDiff` pass neither `workspaceRoot` nor `cwd`, so
  `resolveForgeConfig` returns null and the github defaults are used. The two `pr-search` calls pass `cwd`, which loads the
  config, so those resolve correctly.
- **Cause 2, silent failure.** `executeForgeCommandSync` returns null for a failed, timed-out or disabled command and never
  throws, so the `try/catch` around each read in consult is dead code. Null then becomes `''`, or the text `null`.
- The `pr-search` calls have cause 2 as well: a failed search is reported as "No PR found".

What fixing cause 1 exposes, all in the same read:

- The bundled GitLab `pr-diff` (and the Gitea `pr-diff` example in forge.md) ignores `CODEV_DIFF_NAME_ONLY`, so its "changed
  files" would be every line of the diff, in the prompt.
- `--type integration --base` takes its diff from git, because the host's diff may be too large to read (#1113), but still
  asks the host for the file names and throws them away. Once failures are loud, that unused read would stop the review.

## Fix

- Every forge read of a review goes through `executeForgeCommandDetailed` with the workspace root, as porch's and `codev check`'s
  do. It keeps the reason of a failure; the sync variant drops it. The query builders became async for that.
- **An empty diff** is accepted only when `pr-view` reports `changedFiles: 0` (new optional field, GitHub and Gitea).
  Additions and deletions do not answer it: a rename or a binary change has zero of both.
- **The file list is read from the diff**, not asked for in a second call. Checked against `git diff --name-only` in a test and
  against `gh pr diff --name-only` on 13 real merged PRs: the same list each time.
- Comments that cannot be read do not stop a review, but the prompt says so instead of "(No comments)".
- **What the real PRs showed, and stand-ins did not.** `gh` refuses the diff of 4 of this repo's last 60 merged PRs, so their reviews
  ran on an empty diff and nobody was told: two contain terminal escape sequences, two are over GitHub's 20,000 lines. A loud stop
  alone would have left such PRs with no way through porch's PR review. So the GitHub script asks for the diff verbatim, and
  `--type pr` takes `--base`, as `--type integration` does; the error names it, with the PR's own base branch. (Agreed with the
  architect.)
- Two faults next to it, fixed here: a re-run that stops before a reviewer starts left the earlier verdict at its `--output` path,
  where porch reads it; and codex's role file was named by the millisecond in the shared temp folder, so two reviews started
  together could read or delete each other's. A test run hit the second one.

Left as they are: GitLab's and Gitea's `pr-view` give no comments, so a review there shows the PR's JSON under "Comments". And
in a builder worktree the PR is searched with `head:<branch>`, GitHub's search syntax, so on GitLab the review stops with "No PR
found". Both are loud or harmless, and neither can be checked here without `glab` and `tea`.

## Review

PR #2308. Codex: APPROVE, no issues. Claude: APPROVE, notes only. Taken up: the concept table says that `pr-view` prints JSON
and that nothing sets `CODEV_DIFF_NAME_ONLY`; CRLF file headers; a test of the "no file header" text; the PR body says that an
integration review with `--base` stops on an empty diff too. Left: an option error still leaves an earlier verdict at
`--output`, as before this change.

Checks on the reviewed head: all CI checks and the dashboard browser suite are green. The Windows run fails the same eight
tests in two files as `main`'s own run does (#2298 has them); this change's tests pass there.

## Merge

The owner approved the `pr` gate on head `0a5769784`. What follows it on this branch is porch's record and this entry. PR #2305
(temp folders) conflicts with this one in `consult/index.ts` and merges after it, so its builder resolves that.
