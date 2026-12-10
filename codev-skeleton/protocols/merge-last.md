## Merge last

The merge is the project's last act. Everything the default branch needs, porch's final record
and your thread alike, is on the PR's head before it merges. After the merge, porch records
nothing that reaches the default branch.

1. **Record the approval.** When the architect relays the human's approval of the gate that
   decides the merge, run `porch approve <id> <gate> --a-human-explicitly-approved-this`.
2. **Run `porch next`** and do what it hands you. Where a phase is still due before the merge
   (SPIR and ASPIR: `verify`), that comes first. Then porch writes the project's final record,
   pushes it, and hands the merge task: the PR, the head that carries the record, and the merge
   command for exactly that head.
3. **Your thread's last entry goes in before the merge too.** Commit and push it before the
   `porch next` that hands the merge task. Anything committed after that task moves the head:
   run `porch next` again, and it names the head as it now is.
4. **Wait for `codev check pr <N>` to report `CLEAR` on that head.** On anything else, do not
   merge: resolve what it names, then run `porch next` again.
5. **Merge exactly the head porch names**, with the command its task gives: a merge commit,
   never a squash, and never `--delete-branch` (your worktree has the branch checked out). If
   the task says this workspace disables `pr-merge`, you do not merge; the maintainers do.
6. **After the merge, there is nothing left to record.** Tell the architect what the task gives
   you: `afx send architect "Project <id> complete. PR merged. Ready for cleanup."`

No one merges before porch's merge task: not on a message asking for the merge, and not on a
reviewer's approval.
