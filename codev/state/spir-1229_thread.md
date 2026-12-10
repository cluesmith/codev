# spir-1229 thread — porch's records reach the base through the PR

## 2026-12-10 — Specify

Spawned on issue #1229 (filed 2026-07-22). The architect's brief (01:10Z) and addition (01:11Z):
options table with costs, recommend one; constraints (no direct push to base, one source of
truth, status.yaml only by porch, protected base + other forges, builder folder may be cleaned
right after merge, small); stranded-project repair; ordering rule in both trees via the resolver;
what the panel / afx status / porch pending show for a merged PR's gate; ordering enforced;
follow-on PR. Single-review default: one spec round, stop at spec-approval and tell the architect.

What I measured on the branch base (`1d22c8675`):
- 419 projects; `porch pending` shows 42 gates, 21 of them with no PR number anywhere in the file.
- `merged` is almost never recorded (`porch done --merged` is post-merge by definition).
- Since 2026-10-15 the `pr` approval always reaches main here (approve-before-merge habit), but
  ~a quarter of BUGFIX/AIR still stop at `pr` (final record raced by the merge), and all six
  SPIR projects that reached `verified` on main did so through hand-made records PRs (~20 such
  PRs exist: #2046, #2019, #1983, …).
- Already moved since July: #1759 (file-only stale filter in `porch pending`), Spec 1448
  (cleanup keeps the remote branch), Spec 1951 / #2073 (porch-only heads cheap in CI).
- Hazards found: porch run from the main checkout with no worktree commits on `main` and pushes
  it; the state push is hard-coded to `origin` (forks).
- The overview already fetches the open-PR list and recently-merged list (cached 3 / 10 min), so
  the "is this gate's PR merged?" read is free in the common case.

Recommendation in the spec: option (a), nothing written after the merge. Every record rides the
PR under a head-bound ordering (the merge task names PR and head SHA; pr-merge presets bind it),
merged/closed/deployed are read from the forge, `porch done --merged` writes nothing, and
SPIR/ASPIR's verify moves before the merge. The cost the owner must weigh: he verifies on main
after the merge today (1951, 1963, 1647 threads); under (a) that check runs on the PR head. (b), a
porch-opened records PR, is specified as the drop-in if he wants verify to stay post-merge.
Critical open question 1 is exactly that.

Filed #2167 (per-PR gates) as the follow-up for the brief's item 8; the spec carries an interim
rule. Related open issues found: #1732 (same failure, adopter) and #1733 (porch writes move the PR
head; the merge-time stale-green half is covered by the head-bound merge).

### Spec review round (one round, codex + claude, both REQUEST_CHANGES)

Both lanes found real gaps; I agreed with almost everything and changed the spec (answers in
`codev/projects/1229-*/1229-specify-iter1-rebuttals.md`). The ones that mattered most:
- claude: the Work view drops an open PR linked to a builder unless that builder is `prReady`,
  so clearing the stale gate would have made a genuine follow-on PR vanish (new S20);
  `OverviewBuilder.pr.merged` / `MachineBuilderPr.merged` would rot once `--merged` stops writing
  (now read from the forge); git-effect criteria would pass vacuously under the VITEST
  short-circuit (now real git).
- codex: the repair must never synthesise over a live post-merge ask (now restores branch
  records as they are, leaves live worktrees alone, never writes `verify_skip_reason`); head
  binding must check the forge's PR head too; base/push remote semantics for forks; repair
  `--apply` only on a fresh branch and it no longer opens the PR itself.
Not changed: Open Question 1 (a vs b for verify) stays the owner's to decide at spec-approval, as
the brief asked. The "working tree changed" warning on the claude lane was my own edits.

### Owner's ruling at spec-approval (main-190, 2026-12-10 01:56:24 UTC): "default-skip"

Option (a) with (a-iii), not my (a-i). Revised the spec for it before approval, on the
architect's instruction (no new review round unless the architect finds the revision goes beyond
the ruling). Contract 6 now: the builder always shows the PR's head running and writes it in its
thread before `porch done`; the human's `verify-approval` is asked only when the architect asks,
recorded by the builder with `porch verify <id> --ask "<reason>"` (`context.verify_ask_reason`,
committed and pushed on the PR branch, shown by `porch status`); with no ask, `porch done` in
verify writes `phase: verified` + `verify_skip_reason: "not requested"` and never touches the
gate. Changed: Desired State 3, the options table's (a) cells, Approach 1, the contracts preamble,
contracts 6 and 10, S9 (+ new S9a-c), S17, OQ1 (resolved), tests 11/11a, one Risks row.

## 2026-12-10 — Plan

Wrote `codev/plans/1229-porch-terminal-state-protocol-.md`: nine phases, one commit each —
(1) base guard + push remote + real-git test opt-in (`CODEV_PORCH_TEST_REAL_IO=1`, since the VITEST
short-circuit would make every git-effect criterion pass vacuously); (2) `GateStatus.pr`, one
`requestGate` for all five request sites, pure `lib/pr-state.ts` (contract 2 incl. the 5-min
margin) + `lib/pr-state-read.ts`; (3) `porch pending`/`status`; (4) overview overlay with a
per-Tower PR-state cache, `afx status`, machine read, doctor bound; (5) BuilderCard + attention
list (S20) + one Playwright test; (6) head-bound merge task, presets, `--merged` no-op, post-merge
notice on stderr; (7) SPIR/ASPIR verify before merge + `porch verify --ask` + six-protocol
scratch-repo e2e with a fake `sh` forge; (8) `porch repair`; (9) one `protocols/merge-last.md`
partial included by all six protocol.md in both trees, roles, prompts, skills (+ hash regen).
Plan-level choices flagged for review: `-u` only when the branch has no upstream (avoids
rewriting a fork's `branch.<b>.remote`); contract 11 read narrowly (a linked open PR lists on
unaffiliated terms only when it is not the PR the builder's `pr` gate decides — the literal
reading would list every PR under CMAP, undoing #927); repair fetches with
`--refmap= --no-write-fetch-head` so the dry run moves no ref (S14 vs "after a fetch").
Architect's contract-10 note is in phase 9 (when to ask: "the change's real test is the human's
own use of it: something they see or operate").

## 2026-12-10: plan review, iteration 1

Codex asked for changes (REQUEST_CHANGES, 7 points). Claude commented (COMMENT, 9 points plus
scope). Every point is answered in `1229-plan-iter1-rebuttals.md`. The plan now has **eleven
phases**:

- the old phase 7 is split into verify semantics (7) and the fake forge plus the six-protocol
  end-to-end (8);
- `porch repair` is split into the dry run (9) and `--apply` (10);
- the protocol text is now phase 11.

What changed:

- **The upstream check.** It is now `@{upstream}`, not `branch.<b>.remote`.
- **The write-target order.** Resolution runs only when git IO is on, so the existing non-git
  fixtures are untouched.
- **Remotes.** A checkout with no remote at all gets its own refusal.
- **The PR-state cache** keeps an `open` answer for the life of the Tower process. Without that,
  S3 could repeat `pr-view` on every build.
- **`porch status`.** It shows `PR #N closed`. `--json` carries `gate_pr_state`,
  `gate_pr_reason` and `gate_waiting` (claude: agents read `--json`).
- **Read bounds.** `porch pending` has a 10 s bound per read and a 30 s deadline for the pass.
- **`approve()`** refuses `verify-approval` on a `verified` or `complete` project. Without that,
  a late approval would contradict the "not requested" skip.
- **No-PR protocols.** EXPERIMENT and RESEARCH get `complete` with no merge task.
- **`porch repair`'s forge budget.** `pr-search` runs one at a time, and the first rate-limit
  answer stops the remaining searches, which are listed as left alone. The dry run prints its
  call counts.
- **Quoting.** The printed `pr-create` command is single-quoted, and a test runs it through `sh`.
- **The MAINTAIN 5-minute asymmetry** is stated as deliberate.
- **The 20-write timing** is cut.

Kept for the architect's word at `plan-approval`:

- **`-u` only without an upstream.** This departs from contract 8's wording. The named fallback
  is always `-u`.
- **The narrow reading of contract 11.** Claude agreed with both choices.
- **A checkpoint PR after phase 5,** which claude suggested. It is named in the plan as the
  architect's choice, and not taken.

## 2026-12-10: Implement, step 1 (state_write_safety)

Plan approved (owner ruling main-192, one PR, no checkpoint PR). Context refreshed at the
implement boundary, then started step 1.

Built:

- **`porch/git-target.ts`.** `resolveWriteTarget(checkout)` decides, before anything is written,
  whether a state record may land. It refuses a detached HEAD, a repository with no remote, a
  repository where no remote records a default branch (both fixes printed: offline
  `git symbolic-ref`, online `git remote set-head`), a branch that is a default branch recorded by
  any remote, and a push remote of `.`. Otherwise it returns the push remote by git's own
  precedence (`branch.<b>.pushRemote`, `remote.pushDefault`, `branch.<b>.remote`, `origin`) and
  whether `<b>@{upstream}` resolves. A git read that fails for any other reason throws naming
  the command, never reads as "no branch". `StateWriteRefusedError` carries the reason.
- **`porch/real-io.ts`.** `porchRealIoEnabled()`: off under vitest unless
  `CODEV_PORCH_TEST_REAL_IO=1`. Phase 2's forge reads will use the same switch.
- **`writeStateAndCommit`.** With real IO off it writes the file and returns, as before. With it
  on, the target is resolved first (a refusal writes nothing), then write, add, commit, and
  `git push [-u] <pushRemote> HEAD` (`-u` only without an upstream).
- **`__tests__/helpers/real-repo.ts`.** Scratch repositories (bare `origin`, a clone with
  `origin/HEAD` recorded), isolated git config, fake HOME, the opt-in set per test.

Found on the way: the worktree had no `node_modules`; installed with `pnpm install --offline`
(local store only, nothing downloaded).

Tests (`spec-1229-base-guard.test.ts`, 14, real git against bare remotes, driven through
`porch approve` and `porch done`):

- **S12:** refusals on `main` (the only copy), on `main` in a fork layout (`origin/HEAD` upstream,
  `remote.pushDefault=fork`), on a detached HEAD, with no remote HEAD recorded (both fixes printed;
  after the offline fix the write lands and is pushed), and with no remote at all (no
  `origin/HEAD` fix offered). Each asserts the file's bytes, HEAD, `git status --porcelain` and
  every remote's refs are unchanged. A remote HEAD pointing outside its remote fails naming
  `set-head`, and writes nothing.
- **S13:** `branch.<b>.pushRemote=fork` lands on fork, origin untouched, `branch.<b>.remote` and
  the upstream (`origin/main`) unchanged; nothing configured pushes to origin and sets
  upstream; `remote.pushDefault=fork` on a branch tracking `origin/main` pushes to fork and keeps
  the upstream; `pushRemote` beats `pushDefault`; `branch.<b>.remote` alone is used; `.` refused.
- **Opt-in:** without it, a non-git directory still gets its `status.yaml` (no git, no target
  check); with it, a non-git directory fails naming the git command and writes nothing.

Mutation check: disabling the base-branch refusal fails 2 tests; always passing `-u` fails 3
(the upstream-preservation ones). Porch's 47 test files (764 tests) pass unchanged.

## 2026-12-10: Implement, step 2 (gate_pr_tie)

Context refreshed at the plan-phase boundary; workspace deps rebuilt after the main merge.

Built:

- **`GateStatus.pr`** (`porch/types.ts`), with its doc comment (contract 1).
- **`porch/gate-request.ts`.** `requestGate(state, gate, { reviewers })` writes a fresh pending,
  requested gate and stamps `pr` from the last `pr_history` entry. A `pr` gate with no PR on
  record still goes out; the helper returns a warning naming
  `porch done <id> --pr <N> --branch <branch>`. All five request sites call it: `next`'s
  architect review gate and build_verify gate (warning on stderr, stdout stays JSON), `done`'s
  auto-request, `gate`, and `approve`'s upgrade creation.
- **`lib/pr-state.ts`** (pure, no imports): `PrState` as a union (merged always carries
  `mergedAt`, not checked always carries a reason), `normalizePrState` (moved from
  `check/pr.ts`; `check pr`, `check deploy`, `check worktree` import it), `prStateFromView`,
  `prStateFromLists` (membership only), `gatePrNumber`, `gateEnded` with the 5-minute margin,
  `prStateWords`, `isFullCommitId` (40 or 64 hex).
- **`lib/pr-state-read.ts`.** `readPrState(n, { workspaceRoot, cwd, timeoutMs })`: one bounded
  `pr-view`, never throws. Timeout, rate limit, disabled concept, any other failure, non-JSON
  output and an unreadable forge config each become `not checked` with their own reason.
  `setPrStateReaderForTests` is the seam phases 3 and 4 inject through.
- **Moved `porch/real-io.ts` to `lib/real-io.ts`** (step 1 put it under `porch/`): the forge
  reader lives in `lib/` for Tower's use in phase 4, and `lib/` imports nothing from `commands/`.
  Same function, same switch.

Tests:

- `src/__tests__/spec-1229-pr-state.test.ts` (40): S5's table (after the merge, 4 min before:
  waiting; exactly 5 and 10 min before: ended; `pr` gate ended at any timing; closed ends any;
  open and not checked end none; unreadable request time waits), each forge's view (GitHub
  `MERGED`, GitLab `merged`, Gitea `closed` + merge time, `OPEN`/`opened`, closed unmerged,
  merged without a time, bad time, missing state, unknown word, malformed), the lists, the
  gate's PR, and `readPrState` against a local `pr-view` override for each failure.
- `porch/__tests__/spec-1229-gate-pr-tie.test.ts` (17): each of the five sites with a PR on record
  writes `pr: 41`; a `pr` gate with none is still requested and warns with the `--pr` command; a
  non-`pr` gate with none gets no `pr` and no warning; an already requested gate keeps the PR it
  was asked for when a follow-on PR is recorded later.

Mutation check: dropping the `pr` stamp fails 10 of the 17; dropping the warning fails 4.

`src/commands/check` and `src/commands/porch` (69 files, 1,597 tests) pass with these changes.

## Step 3 (plan phase porch_readers): porch pending and porch status read the PR state

Built:

- **`porch pending`.** After the file-only filter (`isStalePendingGate`, unchanged), each
  surviving gate's PR (`gatePrNumber`) is read once per distinct PR through the new
  `readPrStates` (4 at a time, 10 s per read, no read starts after 30 s; a PR not reached is
  `not checked: timed out: the 30s forge pass ended before this read`). A gate the forge says
  ended (contract 2, `gateEnded`) is hidden and counted under its own reason; the hidden line
  names both, e.g. `(5 stale pending records hidden: 3 on finished or advanced projects, 2 on
  merged or closed PRs; …)`. A waiting gate shows `PR #N open`, `PR #N merged <time>` (a legacy
  post-merge verify) or `PR #N — PR state not checked: <reason>`; a `pr` gate with no PR shows
  `(no PR on record; porch repair checks it)`. `--all` is the file's raw view: no forge read,
  `PR #N (state not read: --all lists records as filed)`.
- **`porch status`.** One bounded read: the gate's PR when the gate is pending, requested and
  tied to one, else the PR on record when the file is not terminal. A gate the PR ended shows
  `Gate pr is not waiting: PR #N merged <time>` / `closed`; a failed read shows the note under
  the waiting gate; a stranded file shows `PR #N merged <time> on the forge — this file stops
  before the merge; porch repair lists its repair`, and NEXT ACTION says nothing waits on a human.
  `--json` adds `gate_pr`, `gate_pr_state`, `gate_pr_reason` (only with `not checked`) and
  `gate_waiting` (null when the phase has no gate); `gate_status` is still the file's word.
- **`readPrState` applies its bound to an injected test reader too**, and turns a rejected read
  into `not checked: unavailable: <first line>` (it never throws). `readPrStates` lives in
  `lib/pr-state-read.ts` so phase 4's `afx status` fallback can reuse it.
- **`prStateLine`** in `lib/pr-state.ts`: the one-line form both listings print.
- Docs that describe what `pending` hides: the porch skill (four copies, both trees) and
  `resources/commands/overview.md` (both trees).

Decision, recorded for the PR review: **"stranded" is narrower than "non-terminal file whose PR
on record merged".** It also needs the file to have reached the phase whose gate decides the
merge (the first phase carrying `pr`, or the last phase for a protocol with none, i.e.
MAINTAIN). Without that, a checkpoint PR merged mid-implement would make `porch status` tell a
live builder its file "stops before the merge" and that `porch repair` lists a repair, which
repair (live worktree) would not. Such a file still gets the plain `PR #N merged <time>` line.
A legacy post-merge `verify-approval` on a stranded file stays waiting (S5) and the stranded
line is shown beside it.

Tests: `porch/__tests__/spec-1229-pending-forge.test.ts` (27): S4's three gates (open, merged,
unreadable), `--all` with no read, one read per distinct PR, no read for file-hidden gates, a
closed PR ending a non-`pr` gate, a thrown read listed as not checked, S5's legacy verify (no
`pr`: no read; with `pr`: after and 4 min before the merge listed, 10 min before hidden), the
legacy `pr` gate tied to the last `pr_history` entry, test 7's no-PR note, the per-read bound on
a hanging reader and the 30 s deadline (fake timers: 16 of 20 read, 4 timed out, done within
deadline + one bound); `porch status` stranded (approved and pending `pr` gate), closed, failed
read, open, legacy post-merge verify (waiting, stranded line, NEXT ACTION still "wait"),
checkpoint PR (not stranded), no read for no-PR or terminal files; `--json` for merged, closed,
open, unreadable, no gate, and a gate not yet requested. `pending-stale-gates.test.ts` asserts the
new hidden line.

Mutation check (7): no PR hiding (5 fail), no stranded narrowing (1), next-action order (3), no
bound on the injected reader (1), no deadline (1), no dedupe (2), `gate_waiting` ignoring the PR
(4).

`src/commands/porch` + `src/commands/check` + the pr-state test (71 files, 1,664 tests): one
failure, `check/__tests__/stub-bin.test.ts` › "refuses fetch without the housekeeping overrides…"
timed out at 5.4 s against its 5 s limit with load ~26; alone it passes (51/51). This branch does
not touch `commands/check`. Flaky under load, named for the review.

Real path, read-only (built `porch`, this checkout's records = main's at the branch base, the
real forge): `porch pending` took 4.7 s and printed `21 gates pending approval` with
`(21 stale pending records hidden: 21 on merged or closed PRs; …)`; every listed gate carries
`(no PR on record; porch repair checks it)`, none is "not checked". That is the spec's "about
half of today's 42". `porch status 1001` / `bugfix-1645`: `Gate pr is not waiting: PR #1002
merged 2026-06-06T06:14:40Z`, the stranded line, NEXT ACTION "Nothing here waits on a human";
`--json` `gate_pr: 1002, gate_pr_state: merged, gate_waiting: false`. 1220 and 1210 have no PR on
record on main, so `status` reads nothing for them; `porch repair` (phase 9) finds theirs.

porch done's full suite then failed `skill-refresh.test.ts`: the porch skill edit needs the
shipped-skill hash history regenerated (`pnpm --filter @cluesmith/codev generate-skill-hashes`,
which adds the new hash for `.claude/skills/porch` and `.codex/skills/porch`). Any later skill edit
in this project (phase 11) has to do the same.
