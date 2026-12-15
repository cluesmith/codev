# bugfix-2347: a nested git checkout in the keep list

## Investigate

Reproduced in a scratch repository with a worktree whose ignored `tmp/` held a clone.

- `git ls-files --others --ignored --exclude-standard -z -- ':(glob)tmp/**'` prints a nested
  repository as one path ending in `/`: a clone, a repository with no commit yet, and a linked
  worktree alike. `checkIgnored` (`commands/check/worktree.ts`) puts every listed path that is not
  a link into `keep`, so the check counts the repository as one file. `keepFiles` then calls
  `copyFile` on it, which fails. That is step 4 of `removeFinished`; the session stops at step 2.
- Nothing else in that listing ends in `/`. Without `--directory` git recurses into every other
  directory, and prints nothing for an empty one, an unreadable one or a submodule. The listing
  with `--directory` is only counted ("regenerable"), never copied. A bare repository is printed
  file by file and copies as files.
- Two more entries cleanup cannot copy reach the copy or pass it unseen: a file that cannot be
  read (counted as a keep file, fails at the copy), and a directory that cannot be read (git
  warns on stderr, exits 0, and lists nothing under it).

## Decision: keep the worktree, do not copy the repository

A nested repository is a reason to keep, found by the shared check, so `codev check worktree`
and `afx cleanup` give one answer and nothing is stopped. Why not copy it out:

- It can hold work of its own (uncommitted, unpushed, stashed). Whether that matters is for a
  person, and while the builder still runs it can be asked.
- A copy would often not be a working repository: cleanup never copies links, a linked
  worktree's `.git` is a pointer that a move breaks, and a clone made with `--shared` borrows
  objects from elsewhere.
- It is what cleanup already does for a submodule and for a keep-list symlink.

The architect agreed: keep and name it, and the reason must say what the person can do.

## Fix

- `checkIgnored` lists nested repositories apart (`details.nestedRepositories`), and they make the
  verdict NOT REMOVABLE, so cleanup's evaluation refuses before it stops anything. The re-check
  after the stop reads the same rule.
- A keep-list file, a keep-list folder or one of spawn's files that cannot be read is now a reason
  too. Git reports an unreadable folder only as a warning with exit 0, so the check reads that
  warning, and the runner asks git for it in one language (`LC_ALL=C`).
- A clone whose own name is a build-output name (`tmp/build/`) is named; one inside dependency
  output (`node_modules/x/`) stays regenerable.
- Seen before the fix: the check said `removable-after-keeping`, and cleanup exited 2 at the copy.

## Suite run

- First whole-suite run through porch: 17789 passed, 1 failed. `packages/codev/src/__tests__/team-cli.test.ts`,
  "auto-detects author when not provided", timed out at 5 s. It asks the forge who the user is over
  the network, and this change does not touch it. It passes alone. Left running; it goes under
  Flaky Tests in the PR.
- Windows, first dispatch: the targeted job failed because its filter takes one string and I gave
  it two names, so it matched no file. A clean run follows on the final code.
- Second whole-suite run passed; porch moved to the PR phase.

## Review (PR #2348)

- Codex: REQUEST_CHANGES. It said a FIFO, socket or device could pass the readable check and hang
  the copy. Checked: git lists neither FIFOs nor sockets, ignored or not, so they never reach the
  copy. No code change; a test now runs the real cleanup with a FIFO under `tmp/` and one named
  `.builder-pipe`. It also asked for the completed Windows run, which follows on the final code.
- Claude: APPROVE, nothing blocking. Two small points taken: the reason now says "ignored files
  could not be read" (an unreadable folder need not be under the keep list), and a stale comment in
  `keep-files.ts` no longer gives a nested repository as something cleanup expands. Left as is: only
  the first unreadable folder is named per run, as every other failed read in this check.

## At the gate

Windows full suites, the dashboard browser suite and the PR's own checks passed. What a person will
notice: a worktree with a clone under `tmp/` is now kept, with the folder named and what to do about
it, until someone moves or deletes that clone. `--force` does not override it.

## Approved

The owner approved the pr gate (main-308, relayed by the architect) for PR #2348 at 521311a. This is
the last entry: the merge follows porch's merge task, and nothing is recorded after it.
