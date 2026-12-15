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
