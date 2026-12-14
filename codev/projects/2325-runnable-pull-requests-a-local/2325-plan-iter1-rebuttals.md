# Plan 2325: answers to the first review round

Verdicts: Gemini and Codex requested changes, Claude approved. Claims about the code were checked first.
Every requested change was accepted.

## Codex

| Point | Answer |
|---|---|
| The `forge` skill must ship, as the spec says | Accepted. Phase 13 adds the two missing skeleton copies. It overlaps open issue #1318, so main is told |
| Dead-lock takeover is racy | Accepted. See Gemini's first point |
| Refs are written before the row | Accepted. Phase 2 now fetches without writing a ref, writes the row, then the refs |
| `.gitignore` entry would reach existing projects | Accepted. Only the text `codev init` writes changes; a test checks that `adopt` and `update` add nothing |
| `find` outcomes are missing from the route | Accepted. See Gemini's second point |
| The live post and the overview timing can be cut | Kept. The live post already needs the owner's word and has a fallback. The timing is cheap, and the overview is built on Tower's event loop |

## Gemini

| Point | Answer |
|---|---|
| Dead-lock takeover is racy | Accepted. The lock is no longer moved before it is proved dead. A clearer holds a separate exclusive file, re-reads the lock's token, and then competes like any writer. The interleaving you gave is a test |
| `find` on `POST /api/pr/review` | Accepted. Phase 10 defines it: key only, no head, base or limit checks, its own answers, the same one-at-a-time rule |
| `tea api -d @file` on Windows | Accepted. All three CLIs read the body from stdin |
| GitLab's publish returns no body | Accepted. The script reads the notes for its marker |
| GitHub rejects `start_line` equal to `line` | Accepted |
| A PR that is already checked out | Accepted. It says so and exits 0, rather than refusing: nothing went wrong |
| Look for strays before and after the question | Accepted |
| `check-ref-format` needs `--branch` | Accepted |
| `assessWorktreeLocal` path | No change. The plan gives `commands/check/worktree.ts`, without the `AF/` prefix |
| Base ref on refresh, and a retargeted PR at the same head | Accepted |
| Use `review-loss.ts` in `afx workspace remove` | Accepted, with queue files found even when the folder is gone |
| Extension Run Dev skips rule 4 | Accepted. It checks presence and rule 4 first |
| Navigation on merged rows; missing labels; redraw | Accepted |
| Whole-file comments | Accepted. Made from the top-of-file lens |
| Remote names must be addressable | Accepted. A shared workspace name is reported, not guessed. The two-Tower test sends to the returned address |
| Snapshot check and `submission` write in one locked change | Accepted |

## Claude

| Point | Answer |
|---|---|
| Use `processes().startTime` and `PID_REUSE_TOLERANCE_MS` | Accepted. No column beyond D2's |
| Find `info/exclude` through git | Accepted, with a test where `.git` is a file |
| Split Phase 2 | Accepted in part. The `pr-view` slice moves to Phase 1, which holds the other facts checkout needs, instead of becoming a phase of its own |
| Do Phase 9 earlier | No change. It already comes before phases 10 and 12, the two that use its contract |
| Name the exceeded limit; "account unknown"; failed `postSpawn` test | Accepted |
| Guard against drift from `check worktree` | Accepted. Cross-references and a test |
| Watcher outside the open folder | Accepted, stated |
| Anchor the path rule | Accepted, stated |

## From the architect (main), not a reviewer

- `pr-review` leaves room for a verdict and for thread replies. Phase 9 says how; neither is built.
- `builder-diff-cache.ts` and its shared settings keep their names (#2031).
- Phase 12 gives the reason for a panel of its own over the Codev panel's Code Review body.

Phase 4's title no longer says "shared", which read as if PR comments used the builder's queue file.
