# Review: Porch's Records Reach the Base Through the PR; Merged Work Never Shows as Waiting

## Summary

Porch now writes everything a merge needs before the merge. It writes the final record, then hands a merge task bound to that head. SPIR and ASPIR verify on the PR's head before the merge, and ask the human only on the architect's request. Every reader judges a gate by its PR's state on the forge, so merged work no longer shows as **Blocked**. Porch refuses to commit on a base branch, and pushes to the branch's own push remote. The new `porch repair` lists the projects already stranded on the base and, with `--apply`, prepares one records PR for a human to open. Eleven plan phases, each one commit, in one PR.

## Spec Compliance

- [x] **S1**: merged/closed gate not reported blocked; `PR #N merged`/`closed`; `pr.merged` and `MachineBuilderPr.merged` are the forge's word (phases 4, 5)
- [x] **S2**: a failed read is shown as blocked with `PR state not checked: <reason>`; when Tower is down, `afx status` reads the forge itself (phase 4)
- [x] **S3**: a PR in the lists already fetched costs no extra call; otherwise one `pr-view` per PR per Tower run; `codev doctor` states the bound (phase 4)
- [x] **S4**: `porch pending` hides and counts gates on merged or closed PRs, shows not-checked reads, and reads each distinct PR once; `porch status` and `--json` report the same (phase 3)
- [x] **S5**: a non-`pr` gate requested after the merge, or less than 5 min before it, stays waiting (phases 2, 3, 4)
- [x] **S6**: every gate requested with a PR on record carries `pr`; a `pr` gate with no PR still goes out with a warning; no merge task is handed without a PR (phases 2, 6)
- [x] **S7**: the merge task names the PR and head, requires `CLEAR` for that head, and is refused while local head, push-remote tip and forge head disagree (phase 6)
- [x] **S8**: GitHub/GitLab/Gitea presets bind `CODEV_PR_HEAD_SHA`; only a full hexadecimal id is handed (phase 6). GitLab and Gitea are checked against stubs only (no live forge here), as their sibling scripts already say.
- [x] **S9**: all six protocols run end to end in a scratch repository (SPIR/ASPIR with and without an ask); the base reads `verified` with no commit after the merge (phase 8)
- [x] **S9a**: `porch verify --ask` is recorded, pushed and shown by status; it is refused with an empty reason, on a protocol with no verify phase, and on a finished project (phase 7)
- [x] **S9b**: with no ask, `porch done` in verify writes `verified` + `not requested` in one commit; with an ask, it waits at `verify-approval` (phase 7)
- [x] **S9c**: the verify task and the SPIR/ASPIR text require the head shown running and a thread entry before `porch done` (phases 7, 11)
- [x] **S10**: `porch done --merged` writes nothing, exits 0, and prints the notice (phase 6)
- [x] **S11**: a write after the PR reads merged still lands, and prints that it will not reach the base (phase 6)
- [x] **S12**: refused on a base branch, a fork's base, a detached HEAD and no recorded default (both fixes printed) (phase 1)
- [x] **S13**: pushes follow git's push-remote precedence; a fork needs no change to `origin` (phase 1)
- [x] **S14**: the dry run changes nothing and lists every stranded project with its outcome or the reason it was left alone (phase 9). On the main checkout it currently leaves every merged project alone because remote `waleedk` answers "Repository not found" (see Follow-up Items). A preview on a scratch clone listed the full repair.
- [x] **S15**: `--apply` refuses unless the tree is clean and the branch is at the base's live tip; one commit, push, printed `pr-create` (phase 10). Finished records change more than `phase` and `context.repair` (change 3 below).
- [ ] **S16**: met in the fake-forge end to end (a fresh clone after the merge waits only on real open asks). On this repository it needs the repair PR, which is the owner's call after this PR merges.
- [x] **S17**: one `merge-last.md` partial is byte-identical in both trees and included by all six protocols. Roles, prompts and skills agree with it, and nothing says "merge" before porch's task or names `--merged` as a step (phase 11)
- [x] **S18**: the follow-on rule and #2167 are in both trees' builder and architect roles (phase 11)
- [x] **S19**: porch's build and test checks passed at every phase. Every git-effect criterion (S9, S11, S12, S13, S15) is tested against real git with `CODEV_PORCH_TEST_REAL_IO=1`. The Windows workflow run is linked in the PR.
- [x] **S20**: a follow-on PR gets its own row with its own age; no row carries the earlier gate (phase 5)

## Changes from the spec's wording

Every call made along the way that changed or went beyond the approved spec's wording, with who made it and why.

1. **The Idle note** (mine, step 5): a builder card whose gate's PR merged or closed shows `PR #N merged`/`closed` in place of **Idle** and the PTY-silence wait. Needs-input and dead still come first. *Why:* an agent left at its gate sits idle, so "Idle" would hide the merge in exactly the case S1 is about.
2. **The dropped real-`gh` test** (architect's ruling, 09:55): test scenario 10's check against `gh`'s own argument parsing was removed. The preset's comment records `--match-head-commit` as present in gh 2.102.0, checked 2026-12-10. *Why:* a unit test should not depend on which gh a machine has. An older gh fails the merge loudly on the unknown flag and never merges another head.
3. **Finishing records with no open ask** (architect's ruling C, 11:12): contract 9 said a branch record is restored byte for byte. A newest branch record that holds no open ask is now *finished*: `phase: verified`, `context.repair`, and `verify_skip_reason: not requested` when it sits at verify never asked. Every gate and approval is kept. Such records are listed as "Restored and finished: no open ask" (723, 778, 786, 823, 987, 1552, 700, 1789 among them). *Why:* restored as they are, they would leave merged work non-terminal on the base with nothing for anyone to decide, which is the defect being repaired.
4. **The 14-day rule and its extension to synthesised records** (rule: architect, 11:51; extension: mine, approved by the architect at 12:26): a record whose verify is undecided is written terminal only if its PR merged 14 or more days before the run; younger, it is left alone. A decided verify is written at any age. *Why:* under the old flow SPIR/ASPIR verified after the merge, so a recent project's verify may be open with the owner (2125's was). The same doubt holds whether or not the branch recorded anything after the merge, hence the extension.
5. **The gate tie for exactly one merged PR** (architect's ruling, 11:51): a `pr` gate naming no PR counts as decided by the repair's PR only when that PR is the one merged PR from the project's branch (`recently-merged`). A PR tied by `pr-search` alone leaves the gate waiting. *Why:* a gate decision needs certainty about which PR it was for. One merged PR from the project's own branch gives that; a search hit does not.
6. **The one-line PR body** (architect's ruling, 11:51): the repair PR body has one line per record. The full listing goes in the commit message, and the 65,536-character refusal stays as a last guard. *Why:* the full listing was 60,749 characters, 93% of GitHub's cap. That is unreadable as a body, and one more project would break it.
7. **Refusing a branch behind the tip** (mine, step 10): `--apply` refuses a branch behind the base's live tip as well as one ahead of it. *Why:* its listing would show the base's records as they were, so it could write over a record the base has changed since.
8. **The shared verify-before-merge file** (mine, approved by the architect at 12:26): contract 6's text is a second partial, `protocols/verify-before-merge.md`, included by SPIR and ASPIR. *Why:* ASPIR does not inline SPIR's `protocol.md`, so one source keeps their verify text from drifting.

Smaller calls, each also reported in the thread:

9. **`-u` only without an upstream** (contract 8, amended in the spec; accepted at plan review). *Why:* `-u` toward a fork rewrites the branch's upstream, which is the user's configuration.
10. **Contract 11 read narrowly** (accepted at plan review): a linked open PR lists on its own terms only if it is not the PR the builder's `pr` gate decides. *Why:* the literal reading would list every PR still under review and undo #927.
11. **"Stranded" needs the merge-deciding phase** (mine, step 3; `porch status` and the repair share the rule): the file must have reached that phase. *Why:* a checkpoint PR merged mid-implement would otherwise tell a live builder its file "stops before the merge".
12. **A base copy edited after the merge is left alone** (mine, step 10, found by the preview): *Why:* restoring over it would have reverted 0120's approval, which was recorded by hand on main.
13. **An unreadable remote leaves alone every project whose branch it might hold** (mine; the architect agreed to keep it strict): *Why:* that remote's copy could hold the newest record, and with it an approval. This is also why the main checkout's dry run currently lists no repairs.
14. **PIR `review.md` loses its unbound `{{pr_merge_command}}` block** (mine, under retirement R11). *Why:* a merge command without the head would let a merge take another head.
15. **`porch rollback` to verify drops `verify_skip_reason`** (mine, step 7): *Why:* if the reopened verify is later approved, keeping the skip would leave the record showing two outcomes.
16. **S3's bound for a PR read as open** (codex, PR review round 1; recorded here after codex's delta review noted the spec still reads the old way): S3 says one `pr-view` per distinct PR per Tower run. A PR outside the overview's lists whose answer is `open` is now read again once an hour (`OPEN_PR_STATE_TTL_MS`). Merged and closed keep S3's rule, and `codev doctor`'s bound text states the hourly read. *Why:* an `open` answer held for the Tower run would show a gate as waiting for the rest of the run after its PR merged, the very defect S1 is about.
17. **The merge task prints `codev forge pr-merge`, not the `pr-merge` command** (the architect's ruling at the integration review, 2026-12-10 14:54 UTC): the spec says the task gives the forge's `pr-merge` command with `CODEV_PR_NUMBER` and `CODEV_PR_HEAD_SHA`. The task now prints `codev forge pr-merge CODEV_PR_NUMBER=<N> CODEV_PR_HEAD_SHA=<sha>`, and `porch repair --apply` prints `codev forge pr-create` with its four inputs. `codev forge` (`commands/forge.ts`) reads the forge configuration inside the process and runs the concept through `executeForgeCommandDetailed`, the path porch's own forge calls take. *Why:* any printed command that runs the concept raw must carry the configured settings it needs on the line. A concept script may use a token-holding key, so its value would reach the task JSON, the terminal, Tower's state and the logs. Six rounds of narrowing which keys to print kept that fault; a dispatcher that reads the configuration itself removes it.

## Deviations from Plan

- **Phase 1 (state_write_safety):** none. `real-io.ts` started under `porch/` and moved to `lib/` in phase 2, so Tower can share it.
- **Phase 2 (gate_pr_tie):** none beyond that move.
- **Phase 3 (porch_readers):** the stranded line needs the merge-deciding phase (change 11). `--all` makes no forge read; it is the file's raw view.
- **Phase 4 (tower_readers):** three choices.
  - An older porch's `--merged` record counts only when the forge gave no answer (contract 12, "readers prefer the forge").
  - The latest PR is read even when no gate waits, so that `pr.state` and `pr.merged` say what the forge says. This is inside the stated bound.
  - `afx status` trusts a row only when Tower judged it (`prGatePr` present), so an older Tower's file-only rows cannot hide a merge.
  - After the PR review (codex): an `open` answer from `pr-view` is held for an hour, not for the Tower run as the plan said, and a PR in both lists counts as merged.
- **Phase 5 (dashboard_views):**
  - the Idle note (change 1);
  - the Playwright test runs in the throwaway-Tower `PEERS_SUITE`, not the default config, which uses the repository's own workspace;
  - on the architect's follow-up, the not-checked label is clipped (`builder-state-clipped`) so card titles keep main's width. A 1600px e2e case checks it.
- **Phase 6 (head_bound_merge):**
  - the real-`gh` test was dropped (change 2);
  - the post-merge notice is kept once per project and PR, not once per process;
  - the handed `pr-merge` line carries the forge settings the command reads (at first every setting; narrowed after the architect's integration review, since a key may hold a secret).
- **Phase 7 (verify_before_merge):**
  - rollback drops the skip (change 15);
  - a legacy record whose verify was requested with no ask shows `verify: asked — verify-approval requested at T, no reason recorded`, not "not asked".
- **Phase 8 (six_protocol_e2e):** none.
- **Phase 9 (repair_listing):** five choices.
  - "A worktree holding the project" is read as a builder worktree named for the project, or any worktree with the PR's branch checked out. Read literally, every worktree cut from the base qualifies.
  - A PR merged before the file reached the merge-deciding phase is left alone.
  - A branch record identical to the base's copy counts as no later record.
  - An unreadable remote is strict (change 13).
  - A shallow clone is refused.
- **Phase 10 (repair_apply):**
  - two bugs found by the preview were fixed (change 12; "still waiting" now uses `porch pending`'s own rule);
  - rulings C and 11:51 (changes 3–6);
  - a branch behind the tip is refused (change 7);
  - a failed commit puts every file back;
  - the body cap is checked.
- **Phase 11 (protocol_text):**
  - the second partial (change 8);
  - PIR's unbound merge block was removed under R11 (change 14);
  - `workflow-reference.md` and `risk-triage.md` were fixed in place for "Architect tells builder to merge".

## Consultation Feedback

This project ran under the owner's review trial (main-106, main-192): one spec round and one plan round, no review per plan phase, the review at the PR. Lanes: codex and claude (`.codev/config.json`); there is no Gemini lane in this project's configuration. Full answers are in `codev/projects/1229-*/1229-*-iter1-rebuttals.md`.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: the repair synthesises `verified` + a skip over a live post-merge ask → **Addressed**: live worktrees are left alone, branch records are restored as they are, and nothing writes a skip on the repair's own say.
- **Concern**: the overview call budget → **Addressed**: reads are deduplicated per PR and single-flight; merged and closed answers are kept; failures back off; doctor states the bound. Corrected the scale: the overview reads live builders only.
- **Concern**: `repair --apply` on an arbitrary branch → **Addressed**: clean tree, a branch at the fetched base, validated branch records, retry printed on a failed push.
- **Concern**: head identities → **Addressed**: local head, push-remote tip and the forge's `headRefOid` must all agree.
- **Concern**: fork and remote semantics → **Addressed**: the base is any remote's recorded default; detached HEAD and push remote `.` are refused; the repair looks at every remote.
- **Concern**: `afx status` when Tower is down → **Addressed**: it reads the forge itself.
- **Concern**: Open Question 1 unresolved → **Rebutted** at the time: the owner's decision at spec-approval. Then resolved by ruling main-190.
- **Concern**: missing edges → **Addressed** (contract 12).
- **Concern**: automatic `pr-create` → **Addressed**: removed; the command is printed for a human.

#### Claude (REQUEST_CHANGES)
- **Concern**: a follow-on PR vanishes from the attention list → **Addressed** (contract 11, S20).
- **Concern**: `pr.merged` rots → **Addressed**: it is now the forge's word.
- **Concern**: git-effect criteria pass vacuously under the vitest short-circuit → **Addressed**: they run on real git.
- **Concern**: the base guard diverges from `resolveDefaultBranch` and offers only an online fix → **Addressed**: the difference is stated, and an offline fix is printed.
- **Smaller points**: two asks before the merge, clock skew, the write-path read, an invented skip, S6's hard refusal, Gitea binding, SHA shape → **Addressed**. On S6, the refusal moved to the merge task, and no `pr-search` lookup was added because the query is provider-specific.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `-u` departs from contract 8, and the upstream check was wrong → **Addressed** (the check is now `@{upstream}`). The departure was kept for the architect, who accepted it.
- **Concern**: no cache rule for an `open` answer → **Addressed**: it is kept for the process, and the merged list upgrades it at no cost.
- **Concern**: `porch status` lacks `PR #N closed` → **Addressed**.
- **Concern**: test-mode ordering → **Addressed**: target resolution runs only with git IO on.
- **Concern**: phase 8 dependency and size → **Addressed**: split into phases 8, 9 and 10.
- **Concern**: quoting the printed `pr-create` → **Addressed**: `shellWord`, run through `sh` in a test.
- **Concern**: the 20-write timing → **Addressed**: cut.

#### Claude (COMMENT)
- **Concern**: `status --json` file-only → **Addressed**: it gains `gate_pr`, `gate_pr_state`, `gate_pr_reason` and `gate_waiting`.
- **Concern**: a late `verify-approval` after a skip → **Addressed**: `approve` refuses.
- **Concern**: the repair's forge budget → **Addressed**.
- **Concern**: no bound on `pending` reads → **Addressed**: 10 s per read, a 30 s pass.
- **Concern**: discovery pairing → **Addressed**: `discoverBuildersWithStatus`.
- **Concern**: guard inside the IO skip → **Addressed**.
- **Concern**: no-remote refusal → **Addressed**.
- **Concern**: protocols with no PR → **Addressed**: they get `complete` with no task.
- **Concern**: MAINTAIN's 5-minute asymmetry → **Addressed**: stated as deliberate.
- **Concern**: a checkpoint PR after phase 5 → **N/A**: left to the architect, who chose one PR (main-192).

### Implement Phases

No review per plan phase (trial ruling). In its place, each step ran a mutation check: every guard was broken by hand and its tests had to fail. Every mutant in every step was killed (e.g. 22 of 22 in the repair's final step).

### PR Review (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: the overview held an `open` `pr-view` answer for the whole Tower run. A merge the recently-merged list never showed (no build for a day, or the list failing) would leave the builder falsely blocked. Also, a PR in both lists read `open`.
  → **Addressed** (`f3646a113`): an `open` answer is held for one hour (`OPEN_PR_STATE_TTL_MS`), then read again, and a PR in both lists is merged. Two regression tests were added and both mutants killed. The doctor bound now reads "once per Tower run, or hourly while it reads open".

#### Claude (APPROVE)
- **Concern**: a closed PR ends any gate with no margin → **Rebutted**: that is contracts 2 and 12 as approved. The replaced-checkpoint case is in Follow-up Items under #2167.
- **Concern**: the latest PR is read with no gate waiting → **N/A**: disclosed, and stated in the doctor bound.
- **Concern**: `recordedBaseNames` lists every remote ref on each write → **Addressed**: it now lists `refs/remotes/**/HEAD`. A single `*` would miss a remote whose name holds a slash; a new test pins that case.
- **Concern**: `porch init` refuses in a repository with no remote → **Rebutted**: this is not a regression, since every transition there already failed at the push. A local-only mode is a follow-up.
- **Concern**: the forge settings are echoed in the merge command → **N/A** at first: I called them non-secret keys from a committed file. **The architect's integration review overruled that**, since an adopter's key may hold a token. Fixed in `b4af884ed`, and tightened in round 2.
- **Concern**: the tree moved during the review → **Explained**: my own commit of codex's fix.

### Commits after the last review round

Porch requested the `pr` gate after round 1, so every commit below came after the reviewers' last look. On the architect's instruction, both reviewers ran again on this delta (round 2, below).

- `f3646a113` (codex, round 1): in the overview, a merged list entry beats the open list, and an `open` `pr-view` answer is held for one hour (`OPEN_PR_STATE_TTL_MS`) instead of for the Tower run. This also updates the doctor bound text and its docs.
- `078485cea` (claude's observation 3, round 1): the base guard lists only `refs/remotes/**/HEAD`, with a test for a remote whose name holds a slash.
- `de69ff4e5`: a fix for a Windows failure in this PR's own text tests.
  - The Windows workflow failed 28 cases, in `spec-1229-merge-last-text` and in the line this PR changed in `bugfix-1902-prompt-sweep`.
  - The cause: a Windows checkout has CRLF line endings, and those cases compared whole lines and paragraphs written with `\n`.
  - Both tests now read with LF line endings. They pass against CRLF copies of every protocol and role file (84 of 84), and on the files as they are.
- `b4af884ed`: the architect's integration review (REQUEST_CHANGES, two points).
  - **Forge settings in printed commands.** The merge task printed every non-concept forge key into the task text, so an adopter's key holding a token would reach the terminal, Tower's state and logs. The repair's printed `pr-create` line did the same. Both now print only the `CODEV_*` names the command reads (`forgeEnvForPrintedCommand`, now in `lib/forge-printed-env.ts`; rounds 2 and 3 below settled what "reads" means). A name the command reads that nothing sets is named in the task, never printed empty.
  - **The verify task's branch.** It was decided by `context.verify_ask_reason` alone. It now uses `verifyAsked`, the rule `porch done` applies, so a legacy `verify-approval` request with no reason reads "already requested: porch done keeps the request" instead of "nobody is asked". `porch next` itself returns `gate_pending` for that state, so no builder saw the wrong text; the function is consistent anyway, and a test pins both.
- `692ab5fc2` (round 2), `7cc22a91d` (round 3) and `86c8a6f63` (round 4) refined what "reads" means for that scan. The architect's first ruling replaced the scan with a rule by name (`473322972`, `a6173a635`). The second ruling, at the integration review of `8ec5f0e86`, replaced the printed settings altogether with `codev forge` (below).

Each has regression tests and a mutation check.

### PR Review (Round 2: the delta since round 1)

Both reviewers were given `ca223cf2a..b4af884ed` and asked to review it alone. Their full outputs sit beside round 1's in the project directory, which is not committed (`codev/projects/*/*.txt` is ignored); every point they raised is answered below. Each flagged a working-tree change during its run: those were my own edits answering the other lane.

The fixes in this round (`692ab5fc2`) were regular expressions; round 3 replaced them with a lexer, so where this round says "only a shell read counts", round 3 says how.

#### Codex (REQUEST_CHANGES)
- **Concern**: the scan counted any `CODEV_*` text as a read. A comment, a literal argument or a data file naming a key would print that key's value.
  → **Addressed**: only a shell read counts: `$CODEV_X`, `${CODEV_X…}` or `${#CODEV_X}`, with comment lines skipped. This matches how every shipped script reads its inputs; they name variables bare only in `#` comments. Tests cover a comment naming the token, one reading it, a bare name, a literal argument and a data file, and the merge-task test's script now carries such a comment. The mutant (bare names count, comments read) fails 2 tests.
- **Concern**: stat-then-read left a window, and the read was uncapped.
  → **Addressed**: the file is opened once (`O_NONBLOCK`, so a FIFO swapped in cannot block), checked on the descriptor (`fstat`: a regular file within 1 MiB), and read only to the size checked. A file that changes meanwhile is skipped. A test shows a FIFO neither blocks nor counts, and that a symlinked script is followed.
- **Concern**: the spec's S3 still says one `pr-view` per PR per Tower run.
  → **Recorded**: item 16 under "Changes from the spec's wording". The approved spec's text is left as approved.

#### Claude (REQUEST_CHANGES)
- **Concern (blocking)**: the Gitea `pr-merge.sh` sources `"$(dirname "$0")/_lib.sh"`, which reads `CODEV_REPO`. The scan saw only the command's own words, so for a Gitea workspace with `forge.repo` set the printed line dropped `CODEV_REPO`, with no note.
  → **Addressed**: the scan follows what a scanned script sources (`. file` / `source file`, at most 16 files, each once).
  - A path with no expansion is taken as written.
  - Each plain name on the line is also looked for in the script's own directory. This catches the `dirname "$0"` and `"$DIR/lib.sh"` idioms.

  Tests cover the shipped Gitea preset, which reads `CODEV_REPO`, and a merge task on a Gitea workspace, where `CODEV_REPO=acme/widgets` is printed and a configured token is not. A unit test covers the dirname idiom, a variable directory, a plain path, a sourcing loop and an unnamed sibling, which is not read. The mutant (sourced files not followed) fails 3 tests.
- **Concern**: the S3 bound is looser than the spec's checkbox. → **Recorded**: item 16, as for codex. It is for the architect to accept.
- **Question**: is a remote named `up/stream` accepted by every CI git? → **Answered**: the test has no skip, and it passed on Linux, macOS and Windows. On Windows run 48552741459 (head `de69ff4e5`), `spec-1229-base-guard` ran all 15 tests and passed.
- **Noted, not changed**:
  - The unquoted preset path breaks the scan for an install path with a space. It breaks execution the same way, and that is pre-existing.
  - The verify text for an approved gate with no `requested_at` is unreachable at this task.
  - A `/proc` pseudo-file is skipped: its stat size is 0, so the read-to-size check rejects it.

### PR Review (Round 3: the round-2 fix alone, `b4af884ed..692ab5fc2`)

#### Claude (APPROVE)
All five round-2 points are resolved, and no shipped preset reads a secret, so no leak path runs through them. Its non-blocking notes:
- a trailing comment on a source line could pull in a sibling script;
- the caps bounded reads, not path probes;
- `'$CODEV_X'` still counted;
- no test covered the 16-file cap;
- the repair's `pr-create` note would routinely name `CODEV_PR_DRAFT` and `CODEV_PR_REPO`.

All but the last are fixed below. That last one is accurate, so it stays: the architect asked for unset variables to be named.

#### Codex (REQUEST_CHANGES)
Gitea sourcing and the bounded read are fixed, but the scan still was not shell-aware:
- `'$CODEV_X'`, `\$CODEV_X` and `true # "$CODEV_X"` counted;
- `$CODEV_API_TOKENsuffix` counted as `CODEV_API_TOKEN`;
- every plain token on a source line was probed as a sibling, so a file named `dirname` would be read;
- a computed source path outside the script's directory was dropped in silence.

→ **Addressed**: the regular expressions are replaced by a small shell lexer in its own module, `lib/forge-printed-env.ts`.
- `shellReads` tracks single and double quotes and backslash escapes, and treats a `#` that starts a word as a comment. It takes the whole identifier after `$`, `${` or `${#`.
- Only what receives the command's environment is read:
  - the program word when it is a path;
  - a shell's script argument, or its `-c` string;
  - what that script sources or runs (also past `exec`, `env` and similar wrappers), transitively.

  An argument that is a data file, and a program found on PATH, are never read.
- A sourced or run word is the path as written when it has no expansion. Otherwise it is its final literal segment, in the script's directory. A source porch cannot find is **named in the task**. So is a scan cut short by its caps (16 files, 256 paths).
- Tests (`spec-1229-printed-forge-env`, 18 cases):
  - every adversarial form above;
  - a `-c` string;
  - a data-file argument and a PATH program, neither read;
  - `exec`, the 16-file cap, and the unfound report;
  - all six shipped `pr-merge`/`pr-create` scripts followed to the end with nothing unfound.

  A merge-task test shows the unfound note end to end.
- Mutants, each failing tests:
  - single quotes ignored: 2 tests;
  - every plain token probed: 1;
  - unfound never reported: 2.

### PR Review (Round 4: the lexer, `692ab5fc2..7cc22a91d`)

Both reviewers asked for changes. They agreed that the round-3 points were resolved and that the scan cannot hang. Each of their new cases is answered in the next commit, and the lexer now handles all of them:

- **Codex**:
  - a quoted heredoc's body (`<<'EOF'`) counted as reads;
  - a computed path (`"$HOME/helpers/_lib.sh"`) was guessed to be a sibling of the script, so a colliding sibling could both leak an unread value and hide a real read;
  - an executed script porch could not resolve, an oversized entry script, and the `-c` depth cutoff were all dropped with no note.
- **Claude**:
  - **blocking:** on Windows a preset command is a native backslash path, so the "is it a path?" test (`/`) never matched, nothing was scanned, and `CODEV_REPO` dropped in silence;
  - a source inside a `case` arm was missed, and `sh -o errexit x.sh` took `errexit` as the script;
  - the probe cap was mislabelled "a stat each" (each candidate was read twice);
  - three guards had no test.

→ **Addressed**:
- The lexer now:
  - gives `$(…)` and backticks their own quote context;
  - skips arithmetic;
  - reads a heredoc body as expanding only when its delimiter is unquoted;
  - blanks heredoc bodies from the code, so they are never taken for commands.
- A nesting-aware word splitter replaces the regular expression: `"$(cd "$(dirname "$0")" && pwd)/x.sh"` is one word, and `(`, `)` and newlines separate commands.
- A file is located only when:
  - its path is written out, or
  - it is named beside a script by a recognised idiom: `dirname "$0"`, `${0%/*}`, `$(cd … && pwd)`, or their `BASH_SOURCE` forms. `$0` resolves to the running script's directory, and `BASH_SOURCE` to the sourced file's own.

  porch never guesses where another expansion points.
- Every word the command sources or runs that porch cannot read is named in the task: not located, missing, not a regular file, or over 1 MiB. A compiled binary is a stated limit, not reported. The `-c` depth cutoff marks the scan as cut short.
- Shell options are parsed properly: `-o`/`-O` take an argument, `--` ends options, and a `c` in an option cluster makes the first operand a command string.
- On Windows a backslash in a path word is a separator.
- A candidate is classified by stat alone and read once.
- Tests: 24 unit cases. They include:
  - every adversarial form above;
  - `$0` against `BASH_SOURCE`;
  - the 256-path and depth caps;
  - exact variable sets for all six shipped `pr-merge`/`pr-create` scripts.

  Windows itself is checked by the Windows workflow on the final head.
- Mutants, each failing tests:
  - quoted heredoc read as expanding: 1;
  - any expansion guessed beside the script: 3;
  - unlocated run scripts not reported: 1;
  - depth cut not reported: 1;
  - an option's argument taken as the script: 1.

### The architect's ruling after round 4: by name, not by shell meaning

*Superseded by the ruling at the integration review (next section). The by-name module and its tests are deleted.*

The architect ruled (2026-12-10, 14:11 UTC): stop growing the lexer. Four rounds on shell cases showed the rule was wrong, not the parser. The leak was printing keys the command never *names*, so:
- a key's variable is printed **if and only if** `CODEV_<KEY>` occurs as a whole word in the command's text, whatever the quoting or escaping;
- everything else is never printed;
- a command that builds a name indirectly gets no value, and the task says so in one line: "This pr-merge command reads forge settings the task cannot see: export them yourself."

Over-inclusion is harmless: a name inside single quotes prints a value the command's own author named. Under-inclusion cannot happen for any spelling that names the variable.

The next commit deletes the lexer (`lexShell`, the word splitter, the path idioms, `unfound` and `truncated`) and its 24 cases. In their place:
- one whole-word regular expression;
- the same bounded, device-safe file read;
- notes for unset names and for hidden reads.

Two readings of the ruling are mine. The architect confirmed both at 14:18:
- **"The command's text".** It is the command line, each script a word of it names, and each `*.sh` helper such a script names outside a comment line, beside it or in the checkout. This is **one level** deep, as the architect confirmed at 14:18: a helper's own helpers are not read, and a `.`/`source` line naming a file porch did not read gets the note. My first commit followed helpers transitively; the next commit makes it one level, and a test pins the depth. A preset's command line is a bare path, and the Gitea preset names `CODEV_REPO` only in its sourced `_lib.sh` (claude's blocking point in round 2), so the command line alone would drop it.
- **What counts as "indirect".** `eval`, `${!x}`, and a `.`/`source` line naming no file porch found.

The "unset" note counts names outside comment lines only. Gitea's helper documents `CODEV_SINCE_DATE` in a comment, so counting comments would make every Gitea merge task claim an unset variable.

Tests:
- an unnamed key's value appears nowhere in the task JSON;
- a key named by `$NAME`, `${NAME}`, inside double quotes, inside single quotes, or bare, is printed;
- a whole word only (`CODEV_REPOSITORY` does not name `CODEV_REPO`);
- the indirect cases: the note, and no value;
- the Gitea preset's `CODEV_REPO`;
- a script mentioned only in a comment is not read;
- a device, binary, directory or FIFO is not read.

The three mutants fail 11, 2 and 2 tests: every key printed; no word boundary; hidden never reported.

### The architect's ruling at the integration review: print no configured value

The integration review of `8ec5f0e86` came back REQUEST_CHANGES on one point, and the architect checked it in `lib/forge-printed-env.ts` before ruling (2026-12-10, 14:54 UTC). The by-name rule still printed a configured value whenever its name occurred in the command or a script it named. A concept script that legitimately uses, or merely documents, `CODEV_API_TOKEN` would put the token into:
- the task JSON;
- the terminal;
- Tower's state;
- the logs.

The repair's `pr-create` line had the same fault. The ruling: a printed line carries no configured value at all, so the design changes rather than narrowing again.

- **`codev forge <concept> [CODEV_NAME=value ...]`** (`commands/forge.ts`, wired in `cli.ts`):
  - reads the forge configuration inside the process and runs the concept through `executeForgeCommandDetailed`;
  - passes the concept's stdout, its stderr on failure, and its exit code through;
  - refuses, with exit 2 and nothing run, an unknown concept, a disabled one, and an input whose name is not `CODEV_*`;
  - checks unknown against the concept list, not the configuration, so a token's key is never run as a command;
  - prints no environment, no resolved command and no configured value. A configuration that cannot be parsed is reported without the parser's message, which can quote the file.
  - Its time limit is 10 minutes, not porch's 30-second probe limit, so a merge run by hand is not cut short.
- **The merge task** prints `codev forge pr-merge CODEV_PR_NUMBER=<N> CODEV_PR_HEAD_SHA=<sha>`.
- **`porch repair --apply`** prints `codev forge pr-create` with its title, body, head and base.
- **Deleted:** `lib/forge-printed-env.ts`, its notes ("unset", "hidden") and its tests.
- **Changed:** `ForgeCommandError` gains an optional `stdout`, so a failing concept's output can pass through.

Tests:
- the dispatcher (`spec-1229-codev-forge.test.ts`, eight cases, on every platform except the time-limit case);
- the built binary (`cli/forge.e2e.test.ts`);
- the merge task and the repair, which run the printed line as pasted: the shell parses it and this checkout's `codev forge` runs it (`helpers/printed-line.ts`). With a token-holding key the concept script uses, the task JSON, porch's printed output and the repair listing hold the value nowhere and the name in no assignment, and the concept still receives the value;
- a failing concept exits non-zero through the command;
- the six-protocol end to end, which now merges through `codev forge`.

Mutants and how many tests each fails:

| Mutant | Tests failed |
|---|---|
| Configuration not read | 5 |
| Any configuration key runs | 1 |
| Any input name accepted | 1 |
| Exit code flattened | 2 |
| A disabled concept runs | 1 |
| A token printed on the line | 6 |

## Lessons Learned

### What Went Well

- **Real git with a fake forge.** Real git against temporary bare remotes, plus a fake forge of `sh` scripts and a `gh` trap, let every git-effect claim be tested for real without touching the live forge. The six-protocol end to end killed both mutants that restore the old ordering, each on exactly the runs it targets.
- **One pure rule module.** `lib/pr-state.ts`, consumed by every reader, made "porch says waiting, the panel says merged" impossible by construction.
- **Previews on a scratch clone.** Two read-only preview runs against a clone of this repository's real records found two bugs, and the cases the owner then ruled on, before `--apply` could write anything.

### Challenges Encountered

- **The repair's edge cases came from real data, not the spec.** The spec's contract 9 assumed a stranded file is either restorable or synthesisable. Real history adds:
  - hand-made restores (0120, 1210);
  - records finished in every way but the phase (ruling C);
  - SPIR verifies still open under the old flow (2125);
  - PR-less `pr` gates requested after their PR merged (700).

  Each case needed a ruling, and the architect gave four within the step.
- **An unreadable remote** (`waleedk`) on the main checkout makes the strict rule leave everything alone. The rule is right, but the repair on this repository waits on the owner's word about that remote.
- **Load.** Shared-machine load made two `stub-bin` cases time out (see Flaky Tests). Full suites ran one at a time, checked with `uptime`.

### What Would Be Done Differently

- Run the preview on a copy of real data before writing the repair's apply step, not after: the listing's categories (finished, under way, tie rules) would have been in the plan.
- Put the "what outranks Idle" question in the spec. Every new card state meets it.

### Methodology Improvements

- A data-repair command should ship with a required preview on real data, and its outcome counts should be in the review.
- The review trial (one spec and one plan round, no review per phase, mutation checks per step) held up over eleven steps. What replaced the per-phase reviews was each step's mutation table and the architect's rulings as they came up.

## Architecture Updates

- Routed: **hot** — `arch-critical.md`: "Nothing a merge needs is written after it". Porch's records ride the PR; merged, closed and deployed are read from the forge; readers judge gates by PR state; porch never commits on a base branch. **Demoted** to stay at 10 facts: "CLAUDE.md and AGENTS.md MUST stay byte-identical". It is already arch.md Invariant 4, and CLAUDE.md's own body states it.
- Routed: **cold** — `arch.md` § Core Components › Porch: a new "Records reach the base through the PR" subsection covers the merge-last ordering, verify before the merge, post-merge facts read not stored, the display rule, `git-target.ts`, the real-IO opt-in and `porch repair`. Also `gates.pr` in the state fields, and the new files in Key Files.
- Routed: **cold** — `arch.md` § Integration Points › Forge Concept Commands: the overview's gate PR-state overlay, its cache rules, the doctor bound and the fields it sets.

## Lessons Learned Updates

- Routed: **cold** — Protocol Orchestration — an ephemeral branch is not durable storage for facts that arrive after it merges; remove the post-merge writer rather than giving it a second path.
- Routed: **cold** — Protocol Orchestration — a one-time data repair needs a dry run against a copy of the real data before `--apply` exists.
- Routed: **cold** — Testing — a claim about git effects needs real git; a test-mode short-circuit makes it pass vacuously; a trap `gh` catches stray forge calls.
- Hot tier unchanged: `lessons-critical.md` is at its cap of 10, and none of these outranks an existing entry.

## Flaky Tests

- `packages/codev/src/commands/check/__tests__/stub-bin.test.ts`: two cases (e.g. "refuses fetch without the housekeeping overrides…") timed out at about 5.4 s against their 5 s limit at load ~26. Alone, all 51 pass. This branch does not touch `commands/check`. Left running.
- `stand-in-relay.test.ts` crashes under node 26.15.0, the default on this machine's PATH (#2161, an environment issue, not this change). Porch's checks were run with node 26.3.1 first on PATH.

## Follow-up Items

- **The repair PR on this repository**: the owner's decision, after this merges. On the main checkout, remote `waleedk` (`git@github.com:waleedk/codev.git`, "Repository not found") must first be removed or pointed at a readable URL, which is also the owner's call. Until then the dry run leaves every merged project alone. The preview listed 60 restores, 10 finished, 131 synthesised and 14 left alone (before the 11:51 rulings moved some to left alone). Look hardest at 2125, 1273 and 700.
- **`codev doctor` check for a gh too old for `--match-head-commit`**: not built, because the release that introduced the flag is unknown and a minimum version would be a guess.
- **#2167**: per-PR gates for a project holding several PRs (contract 11 is the interim rule). Its edge, which claude noted at PR review: a closed PR ends any gate tied to it at any timing (contracts 2 and 12). So a checkpoint PR closed and replaced while a non-`pr` gate waits hides that gate until the new PR is recorded and the gate is requested again.
- **A local-only mode for porch**: a repository with no remote cannot record state. That was already true at the push; it is now a refusal before the write.
- **Open Question 4**: a doctor warning when a `pr-merge` override ignores `CODEV_PR_HEAD_SHA`.
- **GitLab and Gitea head binding** checked against a live forge.
- **#801 and #802** become rare (only merges that overtake porch) but are not closed. **#1732** is resolved by this spec; **#1733**'s merge-time half is covered by the head-bound merge task (contract 4).
