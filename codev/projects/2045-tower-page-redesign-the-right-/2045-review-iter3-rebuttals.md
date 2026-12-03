# Review (PR), iteration 3: responses

PR: #2059, the Tower page's Site view. Codex asked for changes: CI evidence on the head, and current
figures in the review. Claude left COMMENT notes.

## Codex (REQUEST_CHANGES)

1. **Windows and dashboard-e2e had no successful run on the current head.** Taken.
   - The Windows run on the head after merging `main` (47052758797) failed in one file only:
     `air-2057-pre-review-lists.test.ts`, from the pre-review lists `main` gained in PR #2058. It
     compares checked-out Markdown with LF, and a Windows checkout is CRLF.
   - By the architect's ruling (3 Dec) it is fixed here, test only, in its own commit (9cb274745):
     the list files and the prompt porch renders are compared as LF. Porch's rendering and the
     files' line endings are unchanged.
   - Checked locally with every protocol Markdown file in both trees converted to CRLF: 85 of 85
     pass.
   - On 6a54a845b, the head carrying every code change, all are green: Windows run 47055145791
     (unit tests, CLI tests, install verification, both probes), dashboard-e2e run 47055149871, and
     the PR's own checks. Later commits touch only docs and porch's `status.yaml`.
2. **The review document's verification section and change statistics were stale.** Taken. The
   review now gives this branch's commits and diff as they stand on the final code head, the bundle
   sizes re-measured on it, and the run ids with their results. Commits after that head touch only
   docs and porch's `status.yaml`, and the review says so.

## Claude (COMMENT)

1. **`class` was allowed on any element, so an item could take one of the page's own classes**
   (the dashboard's fixed, full-screen `.confirm-dialog-backdrop`) and overlay or imitate it.
   Taken, by the architect's own rule for the list, "only what markdown writes". Markdown writes one
   class: a fenced block's `language-*`, on `<code>`. Any other class is now dropped after the pass.
   A new test shows a `confirm-dialog-backdrop` div, a `language-*` class on a `<span>`, and an
   extra class on `<code>` all lose their class, while `language-ts` and `language-c++` on code
   blocks stay. With the filter taken out, two tests fail.
2. **Presentational raw-HTML tags outside the list** (`b`, `i`, `u`, `mark`, `small`, `abbr`,
   `figure`, `dl`/`dt`/`dd`) are dropped with their text kept. No change: nothing uses them today
   (this workspace's Decisions file, the fixtures, the protocol doc), and the list is what markdown
   writes, as ruled. The review says it in a line: adding any of them later is a one-word,
   security-neutral change.
3. **CI on the head.** As Codex 1.
4. **Commit format, count and freshness could not be checked from the lane.** Checked here:
   - every code commit carries `[Spec 2045]`;
   - `main` was merged at dcf3b0b95;
   - the branch is up to date with `origin/main` as of the final push.
