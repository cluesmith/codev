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

## Step 4 (plan phase tower_readers): the overview, afx status, the machine read and doctor apply the PR state

Delivered:
- **The overlay** (`overview.ts`, `applyGatePrOverlay`). The parser reads each gate's `pr:`
  (`gatePr`). Discovery now returns each row with its parsed file (`discoverBuildersWithStatus`;
  `discoverBuilders` maps over it, so its output and callers are unchanged). The overlay scans the
  pending, requested gates in `findBlockedGate`'s order and takes the first one `gateEnded` leaves
  waiting; it sets `blocked`, `blockedGate`, `blockedSince`, `prReady` (the `pr` gate still
  waiting), `gatePrNote`, `prGatePr`, and the latest PR's `state`, `reason` and `merged`.
- **The overview build** discovers, fetches the lists, resolves the PR states of the waiting
  gates' PRs and the latest PR, then applies the overlay. Order: the open list (`open`; a held
  `closed` entry is dropped), the recently-merged list (`merged`, held for the process), the
  PR-state cache, else one `pr-view` (`readPrState`, 10 s). That read is single-flight per
  workspace and PR, on the backend's budget (`budgetKeyFor(backend, 'pr-view')`). While the budget
  is suspended no read is made, and the state is `rate-limited until <T>` (not held). A
  rate-limited answer suspends the budget through the new `onForgeError` hook on `readPrState`.
  `merged`, `closed` and `open` answers are held for the process (`closed` until the open list
  holds the PR again); a failure, or `pr-view disabled`, for `LIST_TTL_MS`.
- **`peekForgeFacts`** gains `prStates`, built from the cache, then the held merged list, then
  the held open list. It never dispatches.
- **The machine read** reads the held facts before listing builders and passes them as the
  overlay's lookup, so `blockedGate`, `blockedSince` and `MachineBuilderPr.merged` come from the
  same judgement. The PR row is built field by field, so `state` and `reason` do not leak into
  `MachineBuilderPr`.
- **`afx status`.** It uses the overview row's gate and note when Tower judged that row (the row
  carries `prGatePr`). Otherwise (Tower down, an older Tower, a builder Tower does not list) it
  reads each waiting gate's PR itself with `readPrStates`: 5 s per read, 4 at a time, a 10 s
  deadline. The Gate column shows `PR #N merged` / `closed`, or `<gate> (<age>) — PR state not
  checked: <reason>`; `--json` adds `gatePrNote`.
- **Doctor.** The `overview` line ends with `plus at most one pr-view per builder PR outside those
  lists, once per Tower run (a failed read retries after 3 min)` (`describePrViewBound` in
  `overview-budget.ts`). `forge.md`, and `codev.md` and `agent-farm.md` in both trees, say the
  same.
- **Types.** `OverviewBuilder.pr` gains `state?` and `reason?`, and its `merged` doc says it is the
  forge's word. `OverviewBuilder` also gains `gatePrNote?` and `prGatePr?`. The doc of
  `MachineBuilderPr.merged` and `blockedGate` changes.

Decisions, recorded for the PR review:
- **An older porch's `--merged` record (contract 12)** counts only when the forge gave no answer
  (not read, or the read failed), and then it ends only the `pr` gate tied to that entry; no forge
  merge time is known to judge any other gate by. A forge answer overrides it. `pr.merged` follows
  the same rule: the forge's word when there is one, otherwise the file's flag.
- **The latest PR is read even when no gate waits**, so that `pr.state` and `pr.merged` (4b) say
  what the forge says. This costs at most one `pr-view` per PR per Tower run, which is the bound
  doctor states.
- **"Tower judged it" is decided by the presence of `prGatePr`**, not by Tower being up, so an
  older Tower's file-only rows never hide a merged PR from `afx status`.
- The reads within one build are not concurrency-limited: their number is bounded by the live
  builders' distinct PRs, at most once per Tower run each, and the list fetches already allow 30 s.

Tests:
- `agent-farm/__tests__/spec-1229-gate-pr-overlay.test.ts` (37). The pure overlay: S1 merged and
  closed; S2 unavailable, `rate-limited until T` and no usable state; 4b; adopter shape 2; S5
  after, 4 min before and 10 min before the merge, plus a `pr` gate at any timing and a legacy
  `verify-approval` with no `pr`; the first waiting gate after one that ended; the `--merged`
  record's three cases; `prGatePr`; and with nothing known, exactly the file-only pass.
  `OverviewCache` with an injected clock and a counting reader (S3): the open list (0 reads); the
  merged list (0 reads, still merged after it leaves the list); neither list (1 read, then 0);
  `open` held, then turned `merged` by the list at no cost; a failure re-read only at
  `LIST_TTL_MS`; `closed` held until the PR is open again, then read again; one read for two
  builders and three concurrent builds; adopter shape 2 with #2 in `pendingPRs`; S5 in the
  overview; the latest PR read with no gate waiting; no PR, no read; `pr-view` disabled; the
  budget suspended by a list, and by the read itself; `peekForgeFacts`.
- `agent-farm/__tests__/spec-1229-afx-status-pr.test.ts` (6): Tower up uses the judged row with no
  read, and `--json` carries the note; an older Tower's rows lead `afx status` to read for itself;
  with Tower down, a merged PR and an open one, a failed read with the note, one read per distinct
  PR, and no read for a gate with no PR.
- `machine-agents.test.ts`: 4b on a warm cache (merged list → `merged: true`, no gate, no fetch,
  no process); the cold cache shows the gate as the file says. Also updated: the
  `peekForgeFacts` expectations (`spec-1647-overview-bundle-cache`), the lookup argument
  (`tower-routes`), the doctor line (`spec-1647-overview-plan`), and the `forgeFacts` stub
  (`pir-1914`).

Mutation check (13 mutants, all killed): the overlay never ends a gate (21 failures); no
`--merged` evidence (1); lists not consulted (6); merged expires (1); failure held forever (3);
closed never dropped (1); no limiter pre-check (2); no single flight (1); status ignores the
Tower row (2); status makes no read of its own (4); machine read without lookup (1); peek
ignores the cache (1); `prReady` not re-derived (12).

Run: 23 files touched or adjacent (961 tests) green; `tsc --noEmit` clean.

## Step 5 (plan phase dashboard_views): the builder card and the attention list

The Work view now shows phase 4's verdicts.

- **Card (S1 display, S2).** `BuilderCard` has a new card state, `pr-ended`, for an unblocked row
  whose `gatePrNote` is set. Tower sets that note only when no gate waits, so it is always
  `PR #N merged` or `PR #N closed`, and the card shows those words in place of the phase. A blocked
  card shows `Blocked: <label> — <note>` when the waiting gate's PR could not be read.
  **Decision:** the note also replaces **Idle** and the PTY-silence wait. An agent left at its
  gate sits idle, so "Idle" would hide the merge in exactly the case S1 is about. Needs-input and
  dead keep priority, because they are agent alerts (Spec 1595 SC7). A `pr-ended` card uses the
  existing running-card classes (no new CSS), since it asks nothing of the human.
  Checked: Tower's served `blocked` agent state is computed from the row after the overlay
  (`applyLiveAgentFacts` runs after `getOverview`), so a cleared gate never comes back as a served
  `blocked`.
- **Attention list (S20, contract 11 as read at plan review).** The PR loop groups builders by
  issue. An open PR is "decided" by a linked builder when that builder's `prGatePr` names it, or
  is null or absent (a legacy row or an older Tower). If any linked builder decides it, the PR gets
  a gate-aged row only when one of those builders is `prReady`; a PR still in review gets no row.
  If no linked builder decides it (a follow-on PR, or a PR with no builder), it is listed only when
  a review is outstanding, aged from its own `createdAt`. For builders without `prGatePr` this is
  the old rule exactly. The SDK's `deriveAttention` lists no PR rows, so nothing there changes.
- **Playwright suite home.** The new `e2e/spec-1229-merged-gate.test.ts` joins `PEERS_SUITE`, run
  by `playwright.peers.config.ts` (fresh Tower on a throwaway port, its own state, socket and home
  directories, a throwaway workspace). The default config's global setup activates the repository
  workspace and starts an architect shell, which is not a throwaway Tower. Updated the comments in
  both configs and the `dashboard-e2e.yml` step name and comment.

Tests:
- `BuilderCard.test.tsx` +8: merged, closed, merged over Idle and over the silence wait,
  needs-input and dead ahead of the note, blocked with the not-checked note (both parts), plain
  blocked with a null or absent note, and the phase with no note.
- `NeedsAttentionList.test.tsx` +7: S20 (one row, #2 at #2's age, no #1 or gate row); a follow-on
  PR beside a gate still waiting on #1; a follow-on with no review outstanding gets no row; still
  in review gets no row; a prReady builder's own PR keeps its gate-aged row; a null or absent
  `prGatePr` is treated as legacy; two builders on one issue.
- Mutation check (10 mutants, all killed): note ranked below idle; note never shown; blocked
  label ignores the note; note ranked above needs-input; `pr-ended` styled as waiting; gate decides
  every PR (the old rule); null `prGatePr` not legacy; follow-on ignores review status; affiliated
  row uses `createdAt`; a PR still in review gets a row.
- Playwright: `TOWER_TEST_PORT=14112 npx playwright test --config playwright.peers.config.ts
  spec-1229-merged-gate`. 2 passed (1.6s) against the freshly built bundle; the throwaway
  workspace was removed. The screenshot shows #61 `PR #1601 merged`, #62
  `Blocked: PR review — PR state not checked: forge unavailable`, and attention rows #1602 (3d)
  and #1621 (5h).

### Step 5 follow-up: the not-checked label squeezed card titles (architect main, 09:23 UTC)

The architect saw every card title cut to `T…` in the step-5 screenshot. Measured with realistic
titles, before any fix (title cell width / State column width):

| viewport | main's states | with the new not-checked label |
|---|---|---|
| 1280 | 47 / 240 | 47 / 417, and the table overflows its pane (803 > 625) |
| 1600 | 188 / 240 | 47 / 417, overflows (803 > 766) |
| 1920 | 348 / 240 | 171 / 417 |

At 1280px main itself cuts titles to about 47px, so the original screenshot was mostly the
fixture's width. At normal widths, though, the new label did squeeze the titles, because the
State cell is `nowrap` with no cap.

Fix, as the architect directed: a blocked label carrying the not-checked note gets
`builder-state-clipped`, which shares Spec 1595's needs-input rule (an inline-block capped at
220px, with an ellipsis). The full text stays in the `title`. The State column keeps main's 240px.

New e2e case: at 1600px, adding that row leaves the title cell within 1px of main's width, the
table fits its pane, and the label is clipped with its full text as the tooltip. It failed on the
unfixed bundle (title 141px narrower) before the rebuild. The card's unit test also asserts the
class.

## Step 6 (plan phase head_bound_merge): the head-bound merge task, the presets, no post-merge records

After a context refresh at the phase boundary. `porch next` handed phase 6 as expected.

What landed:

- `porch/merge-task.ts` (new): `buildMergeTask`, which `porch next`'s terminal branch now hands to
  every protocol. The `hasVerifyPhase` early return is gone (phase 7 moves SPIR/ASPIR's verify
  before the merge). Order: the PR on record, then the forge's state (merged → `complete`, no
  task: contract 7; closed → `complete`, "nothing to merge"), then the local head
  (`rev-parse --verify HEAD`, must be a full commit id), then the push remote's tip of the branch
  (`resolveWriteTarget` + `ls-remote`, 15s). Any disagreement or failed read returns
  `status: tasks` with one "Before the merge: …" task, which names what differs and ends with
  `porch next`, and gives no merge command. An unreadable forge, or a `pr-view` answer with no
  head, still hands the task, marked `forge head not checked: <reason>`. The command line is
  `<forge settings> CODEV_PR_NUMBER=N CODEV_PR_HEAD_SHA=S <pr-merge>`. The forge settings
  (`buildForgeEnv`, now exported) are included so a pasted command runs like porch would run it,
  and values are single-quoted where needed. When `pr-merge` is disabled, the maintainer wording
  replaces the merge step.
- No PR on record: a protocol with a `pr` gate gets "Before the merge: record the PR"
  (`porch done <id> --pr N --branch B`). A protocol without one (EXPERIMENT, RESEARCH, a MAINTAIN
  run that never recorded a PR) returns `complete`, with the one-line note in its summary and no
  task.
- Presets: GitHub `--match-head-commit`, GitLab `--sha` (UNVERIFIED: no glab here), Gitea
  `tea api -X POST -d @- repos/<r>/pulls/N/merge` with `{"Do":"merge","head_commit_id":S}`. The
  `-X POST -d @-` form is the one `pr-create.sh` verified against tea 0.14.2. An empty answer
  counts as the merge; anything else is a refusal, printed with exit 1, since `tea api` exits 0
  on HTTP errors. Unset, all three behave as before.
- `porch done --merged N` writes nothing and says the merged state is read from the forge. Help
  text updated. The porch SKILL.md line ("Record a merge", both trees) is left for phase 11, which
  owns skill text in the plan.
- `porch/post-merge-notice.ts` (new): after `writeStateAndCommit` pushes, if the merge-deciding
  gate has been requested with a PR on record, one bounded read (5s) per project and PR per
  process. If the PR reads merged, stderr says the record stays on the branch and reaches the base
  only through `porch repair`. No answer means no notice, and the write is already complete
  before the read.
- Shared rules, so the readers cannot drift: `protocol.ts` `mergeDecidingPhaseIndex`,
  `mergeDecidingGate`, `mergePrOnRecord` (used by the merge task, the notice and `porch status`);
  `pr-state.ts` `prOnRecord` (now under `gatePrNumber`).
- `helpers/real-repo.ts` now installs a "no forge in this test" reader and resets the notice's
  memory for each test, so no real-git test can reach `gh`.

Decisions:

- The notice's "at most once per process" is kept per project and PR, not one flag for the
  process: a process that writes for two projects must not skip the second one's read.
- Under test with git off, the terminal branch says "git reads are off under test" and hands no
  merge command, matching `readPrState`'s "forge reads are off under test".
- `ls-remote`'s 15s timeout path has no test of its own (it would take 15s). It is execFile's
  `killed` flag, mapped to "timed out after 15s".

Tests: `spec-1229-merge-task` (20 cases, real git, injected forge; three use a stub `git` on PATH,
POSIX only, for answers real git never gives), `spec-1229-post-merge-notice` (8: S11 and S10,
S10 through the CLI with `-C`), and `spec-1229-pr-merge-presets` (8: recording `gh`/`glab`/`tea`
stubs under `sh`, plus `gh pr merge --help` run in an empty config directory). Updated:
`next.test.ts` and `done-verification.test.ts` for the terminal task and `--merged`, and the two
Spec 1470 full-protocol drivers (`spec-1470-full-protocol`, `agent-farm/spec-1470-integration`):
they now do what a compliant builder does at the end (record the PR when asked), and the forge
reads that PR merged.

Mutation check, 16 mutants, all killed: no "push first" check; no forge-head comparison; a short
local head accepted; a merged PR still handed a task; a protocol with no `pr` gate told to record
a PR; forge settings not quoted; disabled `pr-merge` ignored; notice read before the gate is
requested; notice read on every write; one read remembered for the whole process; the PR on
record ignoring the merge-deciding gate; notice printed for an open PR; `--merged` writing again;
GitHub without `--match-head-commit`; GitLab without `--sha`; Gitea accepting any answer.
Touched suites (porch directory, both Spec 1470 drivers, the presets, forge, doctor, Gitea):
59 files, 1106 of 1107 passed. The one failure was my own new test's fixture (a dangling symref,
which git skips, so porch refused for "no default branch" instead of the throw the test meant);
fixed, and that file then passed 20/20.

### Step 6 follow-up: the real `gh` check dropped (architect main, 09:55 UTC)

The architect ruled: drop the test that ran the real `gh pr merge --help`. A unit test should not
depend on which gh a machine has, and a skip would hide exactly what it is there for. The flag's
absence already fails loudly where it matters, because the merge command errors on an unknown
flag and never merges another head. The GitHub preset's comment now records the check by hand:
`--match-head-commit` is present in gh 2.102.0 (2026-09-30), checked 2026-12-10. The presets
test is down to 7 cases, all stubbed.

A `codev doctor` line for "your gh is too old for head-bound merges" is not added: I do not know
which gh release introduced the flag, so the minimum version would be a guess. It goes in the
review as a possible follow-up.

### Step 7: verify before the merge (plan phase verify_before_merge)

SPIR and ASPIR now verify on the PR's head before the merge, and the human's `verify-approval`
is asked only on the architect's request (contract 6, ruling main-190).

- `porch verify <id> --ask "<reason>"` records `context.verify_ask_reason` in one commit
  (`chore(porch): <id> verify asked: <reason>`), pushed. Accepted in any phase until verify's
  outcome is written. Refused, writing nothing, for an empty reason, a protocol with no `verify`
  phase, and a finished project (naming the outcome: `skipped: <reason>` / `approved at T`, and
  `porch rollback <id> verify`). `--ask` and `--skip` are mutually exclusive; `--skip` no longer
  says "The PR must be merged first", and on a finished project it names the outcome too.
- `porch done` in `verify` with no ask writes `phase: verified` and
  `verify_skip_reason: "not requested"` in one commit and leaves the gate exactly as it was. With
  an ask, or a gate already requested (a legacy record), it requests or keeps `verify-approval`
  through `requestGate` (so `pr: N` is stamped), and the project waits.
- `porch approve <id> verify-approval` on a `verified`/`complete` project is refused before any
  write, naming the outcome and the rollback. Without this, a late approval after the
  "not requested" skip would invent an approval.
- `porch status` prints `verify: …` under PHASE for verify-phase protocols; `--json` gains
  `verify` (the same text after `verify: `, null otherwise).
- The verify task (`next.ts`) is the pre-merge task: show the head running, write what was run and
  seen in the thread, commit and push, then `porch done`; then the verify line and what `done`
  will do. It no longer contains a merge command; the merge task comes from the terminal branch
  (step 6).
- The four `protocol.json` verify descriptions (both trees) now say "Pre-merge verification on
  the PR's head; the human's verify-approval only when asked (porch verify --ask)".

One shared module, `porch/verify-outcome.ts`, answers every verify question (has a verify phase,
the gate, asked or not, the outcome, the status line, the refusal), so status, the task, `done`,
`approve` and `verify` cannot disagree.

Two decisions beyond the plan's text:
- **`porch rollback` drops `verify_skip_reason`** when it rolls back to `verify` or earlier. The
  skip is verify's outcome, as an approval is, and rollback already resets the gate. Kept, it
  would make a re-opened verify that later gets approved show two outcomes. An ask is kept: it
  adds a human decision, and the re-opened verify still owes it.
- **A legacy record** with `verify-approval` requested and no ask shows
  `verify: asked — verify-approval requested at T, no reason recorded`, rather than "not asked
  (recorded as skipped…)", which would be false: it keeps waiting.

Left for phase 11 (text): the porch skills (both trees, `.claude`/`.codex`) still say
`verify --skip` "Skip post-merge verification"; `codev-skeleton/resources/commands/overview.md`
says the same (not named in phase 11's file list, but its "post-merge" grep covers it); the
SPIR/ASPIR `builder-prompt.md` "Verify Phase" sections.

Tests: `spec-1229-verify-ask` (18 cases, real git, injected forge; the CLI flag checks through
`cli()` with `process.exit` mocked, error paths only so no Tower call). `done-verification`'s
"done in verify auto-requests verify-approval" now carries an ask, and a sibling case checks the
no-ask skip. Mutation check, 3 mutants, all killed: no "not requested" branch in `done` (3
failures), no approve guard (1), rollback keeping the skip (1). Porch directory: 52 files, 854
tests; the one failure was the `done-verification` case above, updated.

## 2026-12-10 — Step 8 (six_protocol_e2e): the six protocols end to end, real git, fake forge

`__tests__/helpers/scratch-forge.ts` (new) is the fake forge phases 9 and 10 reuse: one `sh`
script per PR concept (`pr-view`, `pr-merge`, `pr-list`, `recently-merged`, `pr-search`,
`pr-exists`, `pr-create`), each running a small `forge.mjs` over a JSON file of PRs, with branch
tips read from the bare remote. `pr-merge` merges the PR's head into the bare base with
`git merge --no-ff` in a temporary clone, and refuses when `CODEV_PR_HEAD_SHA` is not the branch
tip. Its `config` sets every other known forge concept to `null`, so nothing falls through to the
GitHub default; a `gh`/`glab`/`tea` trap first on PATH records any call, and every test asserts
the record is empty.

`spec-1229-scratch-e2e.test.ts` (new, POSIX only) runs the shipped protocol.json of BUGFIX, AIR,
PIR, MAINTAIN, SPIR and ASPIR (copied from codev-skeleton/), SPIR and ASPIR twice (no ask; with
`porch verify --ask`). Each project is seeded at the phase carrying its PR, earlier gates
approved. A driver then does what a builder and a human do: the change and review pushed, the PR
opened through the forge and recorded with `porch done --pr`, `porch done`, a gate approved only
when `porch next` waits at one, and in verify a thread entry pushed (the ask first, in the asked
runs). It runs the merge line exactly as the merge task hands it. Asserted from git and the forge:
the merge commit's parents are [old base, handed head]; the base's status.yaml is byte-identical to
the head's and reads `verified`, with the last gate approved and tied to the PR; for SPIR/ASPIR
the thread entry is on the base, and either `verify_skip_reason: "not requested"` with
`verify-approval` exactly `{status: pending}`, or the ask reason with `verify-approval` approved;
a `porch next` after the merge returns complete, writes nothing, and leaves a clean tree. A ninth
case pushes after porch's head: the handed merge is refused naming both heads, the base does not
move, and the next `porch next` names the new tip.

No check is overridden: the PR phases' checks all run as shipped (`pr_exists` goes through the
forge's `pr-exists` concept regardless of overrides; the review checks read the review the driver
writes). Consultation is `none`.

Mutation check, 2 mutants of next.ts, both killed on exactly the runs they target:
the old last-gate ordering (merge task handed before `protocol complete` is written) fails BUGFIX,
AIR, PIR and MAINTAIN with the base at `pr`/`review`; the old "merge first, then verify" fails the
four SPIR/ASPIR runs with the base at `verify`. 9 cases, ~38s.

## 2026-12-10 — Step 9 (repair_listing): `porch repair`, the dry run

`porch/repair.ts` (new): `planRepair(workspaceRoot)` returns the listing, `formatRepairPlan` prints
it, and `porch repair` (no arguments; `--apply` is step 10 and is a usage error until then) runs
both. It is not a mutating command. It reads and fetches only: a remote branch whose tip is not
local is fetched as objects (`git fetch --refmap= --no-write-fetch-head --no-auto-maintenance
<remote> refs/heads/<b>`), which moves no ref and writes no `FETCH_HEAD`. Scope, the PR (file →
one `recently-merged` list → `pr-search` per project), the forge budget (`pr-view` four at a time,
10s each; `pr-search` one at a time, skipped after the first rate-limit answer), the two sources
and the left-alone reasons follow the plan. The listing ends with the forge and git calls made.

Decisions beyond the plan's text:
- **"A worktree holding `codev/projects/<dir>`"**, read literally, is every worktree cut from the
  base, so everything would be left alone. Read as: a builder worktree whose path names the
  project (`detectProjectIdFromCwd`, the rule porch already uses), or any worktree with the PR's
  head branch checked out.
- **A PR that merged before the file reached the phase that decides the merge** is left alone,
  "whether it ended the project is for a human (it may be a checkpoint PR)". Same rule as
  `porch status`'s stranded line: `isTerminalPhase` and `mergePhaseReached` moved from index.ts to
  protocol.ts so both share one function.
- **A branch's newest record byte-identical to the base's** (a branch kept at the merged head,
  nothing recorded after) is no later record: the record is synthesised.
- **A remote that cannot be listed** leaves alone every merged project whose branch it might hold:
  its copy could hold the newest record, and with it an approval. The listing names each such
  remote once, at the top, with git's answer and what removing it would do.
- **An answer that can't support "exactly one"** is a read failure: a `recently-merged` item
  without a number and head branch fails the list; a `pr-search` match without a state fails
  that search.
- `pr-search` is used only where PRs live on GitHub (github, linear, jira); elsewhere the entry
  says `no PR found (… pr-search cannot search by head branch on <provider>)`.
- A shallow clone is refused (missing history would make every record look unrelated).
- The branch stem is `builder/<protocol>-<n>`: the id less a `<protocol>-` prefix, leading
  zeros stripped, as `afx spawn` names it.
- `lib/pr-state-read.ts` gains `readPrView` (state and head branch, the same bounded,
  never-throwing read); `readPrState` wraps it. `state.ts` exports `STATE_YAML_OPTIONS`, which
  `writeState` and the synthesised record share.

Tests: `spec-1229-repair.test.ts`, 9 cases, real git with two bare remotes and the step-8 fake
forge (concepts wrapped in `sh` where a case needs a failing `pr-view`, a list missing a PR, or a
rate-limited search). The main case strands 18 records in one checkout: restored from origin,
from a second remote only, the newest of two remotes, and an open legacy verify ask (written back
afterwards, it shows in `porch pending` as waiting); synthesised with no branch (found by the
list, and by `pr-search`), a branch kept at the merged head, and a reused branch name not
descending from the merge; left alone for an earlier-phase branch record, open PR, closed PR, no
PR, two PRs, a worktree on the branch, a builder worktree, a failed `pr-view`, an early merge and
an unreadable file. Refs, HEAD, FETCH_HEAD and status are snapshotted before and after and equal.
Other cases: each branch-record check (other id, other protocol, unknown phase, unparseable, file
removed), no head commit from `pr-view`, unknown protocol and phase; GitLab with no head search,
and its failed list; the rate limit; an unreadable remote; a shallow clone; the CLI usage error.
Mutation check, 10 mutants, all killed: no descent filter, no equal-to-base rule, oldest first,
no fetch, no rate-limit skip, no worktree-by-id, no early-merge rule, no id check, no phase-order
check, no worktree-by-branch.

**The dry run on this repository** (from this worktree, branch built, real forge, once, 50s):
410 records, 194 terminal, 216 not terminal. Forge calls: 1 `recently-merged`, 210 `pr-view`,
2 `pr-search`. Git: 3 `ls-remote`, 0 fetches. Refs, `git status` and `FETCH_HEAD` were identical
before and after. **All 216 were left alone:**
- 199: `remote waleedk could not be read`. `git@github.com:waleedk/codev.git` answers
  "ERROR: Repository not found", and under the rule above every merged project waits on it. The
  repair cannot list a restore or a synthesis on this repository until that remote is readable
  or removed, which is the owner's call.
- 11: an early merge (PR merged while the file was at `fix`/`investigate`/`implement`/`specify`/
  `hypothesis`): 0124, 1280, 1782, 494, 495, 694, bugfix-1137, -401, -472, -725, -774.
- 4: live worktrees (1229, 1967, 2045, 2125).
- 2: no merged PR found (671 from `builder/spir-671`; `builder-task-nhnj`).
The run predates the listing change above (git's error was then repeated in each entry rather
than named once); the outcomes are the same.

## 2026-12-10 — Step 10 (repair_apply): the preview dry run, its two bugs, the finish ruling, `--apply`

**The preview dry run** (architect's word, once, read-only): a `git clone --shared` of this
repository under my scratchpad. The clone's `origin/*` refs map the source's LOCAL branches, so
they were replaced with the main checkout's own `refs/remotes/origin/*` and `nharward/*`. The
URLs point at GitHub, and there is no `waleedk` remote. The main checkout's refs, status,
FETCH_HEAD and config were byte-identical before and after. 56s; 1 `recently-merged`, 213
`pr-view`, 2 `pr-search`, 2 `ls-remote`, 0 fetches. 409 records, 194 terminal, 215 not terminal:
69 restore (57 to verified, 12 not terminal), 132 synthesise, 14 left alone (11 early merges, 2
no PR, 403's branch record has no status.yaml). The clone has no worktrees, so 1967 and 2125
(live builders) were listed; in the main checkout they are left alone. All 132 synthesised files
round-trip through YAML byte for byte: their diff is `phase` and `context.repair` only.

**Two bugs it found, fixed (fc1f2ddee):**
- **A restore that reverts the base.** 0120's newest branch record was the merged head itself.
  Main had since marked its `pr-ready` gate approved by hand (a0aaeeb3a), so "differs from the
  base's copy" was read as a later record, and the repair would have written the older file over
  a recorded approval. Now a branch record is later only when it differs from the copy the PR
  carried. A base copy changed after the merge to something none of the branch's records holds
  is left alone for a human. 1210 still restores: main's copy is #1228's restore of an earlier
  branch record.
- **"Still waiting" said too much.** 746 (finished, verify skipped, gate still requested) and pr
  gates on merged PRs (700, 1789) were listed as waiting, which `porch pending` hides. Now it is
  `porch pending`'s own rule: `isStalePendingGate` (moved from index.ts to protocol.ts) and
  `gateEnded` against the merged PR.

**Ruling (architect main, 11:12 UTC), a change from the spec's "restored byte for byte":** an
unfinished newest branch record holding no open ask is *finished*: `phase: verified` and
`context.repair` naming its commit. Every gate, approval and skip reason is kept, and a record
in `verify` never asked gets `verify_skip_reason: not requested`, as `porch done` writes. A
record with an open ask (by `porch pending`'s rule, plus an undecided `verify --ask`) is
restored and waits. A gate porch cannot classify (a status it never writes, or tied to another
PR) leaves the project alone. When the base already holds the newest record: finished if no ask
is open, else left alone ("which waits on …"). These are listed in a group of their own,
"Restored and finished: no open ask". In this repository: 723, 778, 786, 823, 987 (verify,
never asked), 1552 (pir review, all approved), 700 (air pr), 1789 (spir review). The review names
this for the owner at the PR gate.

Also: the source line names the branch once (`builder/x on origin, nharward`; a remote holding the
commit only in its tracking ref says so), which shortens the listing. The unreadable-remote
remedy adds `git remote set-url <r> <url>`. The strict unreadable-remote rule is kept (architect
agreed): a narrower rule cannot see a branch pushed from another clone, or a pruned tracking ref.

**`porch repair --apply`** (`applyRepair`, `formatRepairApplied`, `repairApply`). It refuses,
before anything is written:
- `resolveWriteTarget` failing (base and detached get a repair-specific message with the
  cut-a-branch remedy);
- a working tree that is not clean (`git status --porcelain`, untracked files included: the
  listing reads the working tree);
- a branch not at the base's live tip, read with `ls-remote` from each remote recording a default
  branch and fetched with no ref moved. **Beyond the plan's `rev-list --count <tip>..HEAD` == 0**,
  a branch *behind* the tip is refused too. Its listing would be the base's records as they were,
  so it could write over a record the base has since changed. The remedy: `git merge --ff-only`.
- a body over 65,536 characters (GitHub's PR body cap), checked after the plan, before writing.

Then it writes only the listed files and checks each one really changes. It stages them by path
and makes one commit, `chore(porch): repair <n> stranded project records`, then checks that the
commit holds exactly those files. It pushes with `writeStateAndCommit`'s `-u` rule. A failed push
keeps the commit, prints `git push [-u] <remote> <branch>` and fails the command. A failed commit
(a pre-commit hook, say) puts each file back byte for byte and unstages it, since the tree was clean. It prints
`CODEV_*=<word> … <pr-create>` with title, body (the listing, headed for a PR, without the
checkout's path), head and base. Each value goes through `shellWord`, now in `lib/shell-quote.ts`
on `shellEscapeSingleQuote` and shared with merge-task's `pr-merge` line. Nothing to repair: no
commit. Not a Tower-mutating command: the records reach the base only when the PR merges.

Tests (`spec-1229-repair.test.ts`): the dry-run case for A/B/C (one project per kind: verify
never asked, all approved at review, pr gate on a merged PR; the open ask that must not finish;
base edited after the merge with and without a later branch record; a hand-restored
intermediate; the base holding the newest record with and without an open ask; both
unclassifiable kinds; a finished record with a requested gate). Written back, `porch pending`
lists exactly the two open asks. `--apply`: each refusal (base, detached, dirty, own commit,
behind, body cap) leaves refs, HEAD, FETCH_HEAD, status and the forge as they were. On success:
one commit with exactly the listed files, pushed with `-u`, base untouched. The printed command
run by `sh` gives the fake forge's `pr-create` the title, the body (with `'`, `$` and a backtick,
from a directory name) and the head byte for byte. Merged by the fake forge, a fresh clone's
`porch pending` waits only on 803's restored verify ask and 805's open PR, and a second repair
there writes nothing. The failed push goes through the CLI; a failed commit leaves the checkout as
it was; nothing to repair makes no commit.

Mutation check, 14 mutants, all killed: no merged-head rule, no base-edited guard, no stale
filter in the classifier, `gateEnded` ignored, no `verify --ask` rule, no `not requested` skip,
another PR's gate counted open, a base-held open ask restored, a branch behind the base allowed, a
dirty tree allowed, `-u` never passed, the checkout's path kept in the body (it survived at first:
no case had a path in the listing, so the success case gained a live worktree under the checkout),
no put-back on a failed commit, no body cap.

The actual repair PR for this repository is a human act after this feature merges (not done).

## 2026-12-10 ~12:10 UTC: preview 2, and three rulings on the repair (follow-up to step 10)

Preview dry run 2 (same scratch clone, read-only, once): 409 records, 215 not terminal: restore 60,
restored and finished 10, synthesise 131, left alone 14. 0120 (bug A) is now synthesised from
main's own copy, keeping main's hand-recorded approval. 746 restores to verified with no waiting
line. 1789 finishes (its pr gate is on merged PR #1806). 700 stayed restored and waiting on its
pr gate: requested 4 minutes after PR #701 merged, naming no PR. The listing is 60,749 characters
as a PR body, 93% of GitHub's cap. Listing kept in the scratch folder, not in the repository.

The architect's rulings (main, 11:51 UTC), all in `repair.ts`:

1. **A pr gate naming no PR** (the merge-deciding gate) is taken as decided by the project's PR
   only when that PR was tied as the one merged PR from the project's branch
   (`recently-merged`). Tied by `pr-search` alone it stays open, with the reason in its waiting
   line. Two candidates already leave the project alone (`several merged PRs`). Tests: 714
   finishes, 715 waits; 209 is the two-candidate case.
2. **`VERIFY_UNDER_WAY_DAYS = 14`.** Under the flow before this spec, SPIR/ASPIR verified after
   the merge, so a record deciding nothing about verify may be a verify under way (2125 is one:
   merged this morning, its verify open with the owner). The repair writes a terminal record for
   such a project only when its PR merged 14 or more days before the run; younger, it is left
   alone: "merged N days ago under the earlier flow; its verify may be under way: finish it with
   porch, or run the repair again later". I applied it to the synthesised records as well as the
   finished ones, since the same ambiguity holds whether or not the branch recorded anything after
   the merge. A record whose verify is decided (approved, or a skip reason) is written at any
   age. Tests: 716 (13 days) left alone, 717 (15 days) finished, 718 (13 days, nothing recorded)
   left alone, 719 (13 days, verify approved) synthesised.
3. **One body format.** The PR body is one line per record under the group headings (project,
   phase before → after, PR and merge time, source commit). The full listing goes in the repair
   commit's message (`--cleanup=whitespace`, as a listing line may begin with `#`). The over-cap
   refusal stays as the last guard. A failed commit names the listing as `<the listing>` in its
   error rather than printing it. With `pr-create` disabled, the body is printed for a PR opened
   by hand.

Mutation check, the 14 earlier mutants plus 8 for these rules: all 22 killed (search tie decides the
gate; branch tie ignored; no under-way rule; the rule off by one day; a decided verify still held;
no under-way rule on synthesise; the body is the listing; the listing not in the commit).


## 2026-12-10 ~12:30 UTC: step 11 (protocol_text), merge-last text in both trees

Contract 10's ordering is one partial per tree, `protocols/merge-last.md`, byte-identical,
included with `{{> protocols/merge-last.md}}` in the `protocol.md` of BUGFIX, AIR, PIR, SPIR,
ASPIR and MAINTAIN. Contract 6 is a second partial, `protocols/verify-before-merge.md`, included
by SPIR and ASPIR ahead of it. The second partial is my addition to the plan: ASPIR does not
inline SPIR's protocol.md, so one source keeps the two from drifting. Both resolve through
`resolveCodevIncludes` at spawn and in porch's prompts, so no agent is told to read a path.

Elsewhere, both trees:
- BUGFIX/AIR `pr.md`, PIR/SPIR/ASPIR/MAINTAIN `review.md` and the BUGFIX/SPIR/ASPIR
  builder-prompts: the merge follows porch's merge task. PIR's step 9 loses its
  `{{pr_merge_command}}` + `porch done --merged` block: an unbound copy of the merge command
  would let a merge take another head. SPIR/ASPIR "Verify Phase" now states contract 6.
- `roles/builder.md`: one ready-for-cleanup row for every protocol, the merge-last and verify
  paragraphs, the follow-on PR rule naming #2167; no `--merged`.
- `roles/architect.md`: relay the approval, the builder merges the head porch names; the verify
  ask and its when-to-ask sentence; the follow-on rule and #2167.
- `templates/lifecycle.md`: verify sits between `pr` and the merge.
- Porch skill (four copies): `repair`, `verify --ask`, the `--merged` no-op, a merge-last section.
  afx skill: its "please merge" example now relays an approval. Skill hashes regenerated.
- `resources/commands/overview.md`, `risk-triage.md`, and `workflow-reference.md` (fixed in place:
  "Architect tells builder to merge" and a bare `gh pr merge`).
- Two stale comments: the VS Code overview refresh comment and the CSS one calling
  `verify-approval` a post-merge gate.

Guards: R11 in `codev/resources/1280-retirements.md` re-baselines the SPIR/ASPIR builder-prompts
and PIR review.md (lines deleted on the approved plan's word); the guard's anti-vacuity string for
PIR review.md moves from `{{pr_merge_command}}` to `merge task`. #1903's test now pins "no unbound
merge command". #1902's sweep pins the single ready-for-cleanup row. New
`spec-1229-merge-last-text.test.ts` (S17, S18) renders each protocol through the include and
scans both trees' protocols and roles.

Repo-wide grep after the edits: the hits left are intentional (`codev check deploy`'s "after
merging", the porch skill's `--merged` no-op row, historical analyses, release notes, specs, and
porch's own `--merged` handling and its tests).

## 2026-12-10 ~12:35 UTC: Review phase

Context refreshed at enter:review. The architect's 12:26 word arrived as the refresh ran: the
14-day extension to synthesised records stands, the shared verify-before-merge file is approved,
and the review must carry a "Changes from the spec's wording" section listing every call made
along the way, each with one line of why.

Wrote `codev/reviews/1229-porch-terminal-state-protocol-.md`. Its "Changes from the spec's
wording" lists the architect's eight items first (Idle note, dropped real-gh test, ruling C, the
14-day rule and its extension, the one-merged-PR tie, the one-line PR body, refusing a branch
behind the tip, the shared verify file), then seven smaller calls from the thread (`-u`, contract
11's reading, the stranded narrowing, the base-edited guard, the strict unreadable remote, PIR's
unbound merge block, rollback dropping the skip). S16 is left unticked: on this repository it
needs the repair PR, the owner's call after the merge.

Governance routing (update-arch-docs, diff mode):
- hot `arch-critical.md`: "Nothing a merge needs is written after it". To stay at 10 facts I
  demoted "CLAUDE.md and AGENTS.md MUST stay byte-identical", which arch.md Invariant 4 and
  CLAUDE.md's own body already state.
- cold `arch.md`: porch's "Records reach the base through the PR" subsection, `gates.pr`, new key
  files; the overview's gate PR-state overlay beside the Spec 1647 fetch paragraph.
- cold `lessons-learned.md`: the ephemeral-branch lesson and the preview-before-apply lesson
  (Protocol Orchestration); real git for git-effect claims (Testing).
hot-tier, governance-sweep, spec-1280 measurement and review-prompt-routing tests: 54/54 pass.

### PR review, round 1 (codex REQUEST_CHANGES, claude APPROVE)

- **Codex:** the overview held an `open` `pr-view` answer for the whole Tower run. If no build
  happened for a day after the merge, or the recently-merged list failed, the builder stayed
  falsely blocked. A PR in both lists also read `open`.
  - Fixed in `f3646a113`: `open` is held for `OPEN_PR_STATE_TTL_MS` (1 h), then read again, and
    the merged list wins over the open list.
  - The doctor bound and docs now say "once per Tower run, or hourly while it reads open".
  - Two regression tests; both mutants killed.
- **Claude, observation 3:** `recordedBaseNames` listed every remote ref on each write. It now
  lists `refs/remotes/**/HEAD`.
  - Checked first with real git 2.50.1: a single `*` does not cross `/`, so it would have missed
    a remote named `up/stream`.
  - New base-guard case for that remote; the single-`*` mutant fails it.
- **Claude, everything else:** rebutted or N/A, in `1229-review-iter1-rebuttals.md`. Two new
  follow-ups in the review: the closed-PR edge (under #2167) and a local-only mode for porch.

### Windows run: this PR's text tests failed on CRLF (fixed)

All of the PR's CI checks passed on `bce802742`. Both Windows runs failed only `Unit tests`: 28
cases, all in `spec-1229-merge-last-text` and the #1902 sweep line this PR changed. Windows checks
out CRLF, and those cases compare whole lines and paragraphs written with `\n`. Both now read with
LF line endings. Checked locally by converting the 136 protocol and role files the tests read to
CRLF (backed up and restored byte for byte, status clean): 84/84 pass, and 84/84 on LF.

### The architect's integration review (main, 13:32 UTC): REQUEST_CHANGES, two points, both fixed

The architect's gate-check: CLEAR on `de69ff4e5`, Windows green there, and the demoted hot fact is
safe.

1. **Forge settings in printed commands.** `merge-task.ts` printed `buildForgeEnv(forgeConfig)`,
   which is every non-concept forge key, into the task text. `repair.ts`'s printed `pr-create` line
   did the same. Both now print only what the command reads, through `forgeEnvForPrintedCommand`
   in `lib/forge.ts`:
   - the `CODEV_*` names in the command line;
   - the names in any word of it that names a regular text file (stat first, so no device is
     read; 1 MiB cap; binaries skipped);
   - nothing the caller sets itself.

   A name the command reads that nothing sets is named in the task ("does not set … leaves it
   unset"), never printed empty. Tests:
   - an unreferenced `api-token` value is absent from the whole task JSON, while referenced keys
     are present;
   - the preset prints no configured key;
   - the unset note;
   - the repair fixture now carries an unread token that the printed output never shows;
   - new `spec-1229-printed-forge-env.test.ts`.
2. **The verify task's branch.** `verifyTaskDescription` now uses `verifyAsked`, the rule
   `porch done` applies. A legacy request with no reason reads "verify-approval is already
   requested: porch done keeps the request and the project waits". Found while writing the test:
   `porch next` returns `gate_pending` for that state, so no builder ever saw the old text. The
   function is exported for the test, which pins both.

Mutation check: printing every configured key fails 6 tests across the merge task, the unit file
and the repair; the old ask-only branch fails the legacy test. `tsc` is clean. 9 files, 233 tests
pass (merge task, verify, repair, the six-protocol e2e, presets, next, done, forge).

### Round 2: both reviewers on the delta since round 1 (`ca223cf2a..b4af884ed`)

Both returned REQUEST_CHANGES, and both were right, about the printed-env scan only. They agreed
the overview, base-guard, CRLF and verify-text changes are correct.

- **codex**: a bare `CODEV_*` name (a comment, a literal argument, a data file) counted as a read,
  so it could print a token the command never reads. Also, stat-then-read left a window and the
  read was uncapped.
  - Fix: only shell expansions count (`$CODEV_X`, `${CODEV_X…}`, `${#CODEV_X}`), and comment
    lines are skipped.
  - The file is read through one descriptor (`O_NONBLOCK`, `fstat`) up to the size checked.
- **claude**: a blocking regression. The Gitea `pr-merge.sh` sources
  `"$(dirname "$0")/_lib.sh"`, which reads `CODEV_REPO`, so the narrowed line dropped it with no
  note.
  - Fix: the scan follows `. file` / `source file`: the path as written when it has no expansion,
    and each plain name on the line in the script's directory (at most 16 files).
  - Tests cover the shipped Gitea preset and a merge task on a Gitea workspace.
- **Both**: S3's "one pr-view per PR per Tower run" no longer holds for an open PR, which is now
  re-read hourly. Recorded as item 16 in the review's changes from the spec, for the architect to
  accept.
- **claude's question** on `git remote add up/stream` portability: Windows run 48552741459 ran
  `spec-1229-base-guard`, 15/15 passed. Linux and macOS ran it unskipped.

Mutation checks:
- bare names count and comments are read: 2 tests fail;
- sourced files not followed: 3 tests fail.

`tsc` is clean. The reviewer outputs are kept locally as `1229-pr-delta-{codex,claude}.txt`, gitignored like round 1's.

### Round 3: both reviewers on the round-2 fix (`b4af884ed..692ab5fc2`)

- **claude**: APPROVE, with non-blocking notes:
  - a trailing comment on a source line could pull in a sibling script;
  - path probes were unbounded;
  - `'$CODEV_X'` still counted;
  - no 16-file cap test;
  - the repair's note names `CODEV_PR_DRAFT`/`CODEV_PR_REPO`. That one is accurate, so it stays.
- **codex**: REQUEST_CHANGES. The regex scan was still not shell-aware:
  - single-quoted, escaped and inline-commented expansions counted;
  - there was no identifier boundary;
  - every plain token on a source line was probed as a sibling;
  - a computed source path was dropped silently.

Regexes kept losing to the next case, so I replaced them with a small shell lexer in its own module,
`lib/forge-printed-env.ts`. `forge.ts` is back to its state before the delta.
- `shellReads` tracks quotes, escapes and word-start comments, and takes the whole identifier.
- Only what receives the environment is read:
  - a path program;
  - a shell's script or `-c` string;
  - what it sources or runs, also past `exec`/`env`, transitively.

  Data-file arguments and PATH programs are never read.
- A sourced or run word is the path as written, or its final literal segment in the script's
  directory. A source porch cannot find, or a scan cut short (16 files, 256 paths), is named in
  the task.

18 unit cases, plus a merge-task test for the unfound note, and a check that all six shipped
`pr-merge`/`pr-create` scripts are followed with nothing unfound. Mutants (single quotes ignored;
every token probed; unfound never reported) fail 2, 1 and 2 tests. `tsc` is clean, and 11 suites
(262 tests) pass.

### Round 4: both reviewers on the lexer (`692ab5fc2..7cc22a91d`)

Both asked for changes. Codex:
- a quoted heredoc's body counted as reads;
- a computed path was guessed to be a sibling of the script (a collision both leaks and hides);
- unresolved executed scripts, oversized scripts and the `-c` depth cutoff were all silent.

Claude, blocking: on Windows the preset command is a native backslash path, so nothing was
scanned and `CODEV_REPO` dropped in silence. Also from claude: a `case`-arm source and
`sh -o errexit x.sh`.

Fixed in the next commit:
- the lexer handles quote contexts inside `$(…)` and backticks, arithmetic, and heredocs (quoted
  ones don't count, and bodies are blanked from the code);
- a nesting-aware word splitter;
- files are located only by a written path or the `dirname "$0"` / `${0%/*}` / `BASH_SOURCE`
  idioms ($0 = running script, BASH_SOURCE = own file);
- every unreadable sourced or run word is named in the task;
- shell options are parsed properly;
- on Windows a backslash is a path separator.

24 unit cases, including exact reads for all six shipped scripts. Five mutants each fail tests.

Also: the architect found a stray node-pty `spawn-helper` (pid 75817) from one of my test runs:
cwd this `packages/codev`, parent launchd, 3 h old, holding `sh -c sleep 300`. I sent one SIGTERM
and it is gone. Main (with PR 2175's leak fix) is merged before the next push.

### The architect's ruling: by name, not by shell meaning (14:11 UTC)

"STOP growing the lexer." Four rounds on shell cases meant the rule was wrong, not the parser.
- A key's variable is printed if and only if `CODEV_<KEY>` occurs as a whole word in the
  command's text, whatever the quoting.
- Indirect builds get a one-line note and no value.

The lexer and its 24 cases are deleted. `lib/forge-printed-env.ts` now has one whole-word regex,
the same bounded, device-safe file read, and two notes: unset names, and settings the task cannot
see.

My readings, sent to the architect to confirm:
- **The command's text** is the line, the scripts it names, and the `*.sh` helpers those name
  outside comment lines. Without the helpers, Gitea's `CODEV_REPO` in `_lib.sh` would drop.
- **Indirect** means `eval`, `${!x}`, or a `.`/`source` line naming no file porch found.
- **Unset names** are counted outside comment lines, so Gitea's documented `CODEV_SINCE_DATE` is no
  false note.

Mutants (every key printed; no word boundary; hidden never reported) fail 11, 2 and 2 tests.
Rebuttals and review updated.

The architect confirmed both readings (14:18), the text being "one level, as you have it". My code
followed helpers transitively, so it now stops after one level:
- the line;
- the scripts it names;
- the `*.sh` helpers those name.

A helper's own `.`/`source` line names a file porch does not read, so it gets the
"cannot see" note. Gitea's `_lib.sh` sources nothing, so the preset is unaffected. A test pins the
depth, and the transitive mutant fails it.

## The integration review of 8ec5f0e86: codev forge (2026-12-10)

The architect's integration review came back REQUEST_CHANGES on one point. The by-name rule still
printed a configured value whenever its name occurred, so a concept script using
CODEV_API_TOKEN would put the token into the task. Their ruling (14:54): print no configured value;
the printed line runs a Codev command that reads the configuration inside.

What changed:
- **The command.** `codev forge <concept> [CODEV_NAME=value ...]` (commands/forge.ts) runs the
  concept through executeForgeCommandDetailed and passes output and exit code through.
- **Refusals** (exit 2, nothing run): an unknown concept, checked against the concept list so a
  token's key never runs; a disabled concept; a non-CODEV_* input, named without its value.
- **Time limit**: 10 minutes, not 30 s, so a merge run by hand is not cut short.
- **The printed lines.** The merge task prints `codev forge pr-merge` with its two inputs, and
  the repair prints `codev forge pr-create` with its four.
- **Deleted:** forge-printed-env.ts and its tests.
- **Docs:** the codev, porch and forge skills, both trees' codev.md, forge.md and arch.md.
- **Tests:** the dispatcher, on Windows too; the built binary; the merge task and the repair,
  each running the printed line as pasted through a shell-parse helper; the six-protocol e2e
  merging through it. All six mutants are killed.

## Verify on the installed build (2026-12-10, 20:52 to 21:05 UTC)

PR #2190 merged at 19:24:59Z as 19e4bee1a (old order: the old porch's approve, verify transition
and `--merged` records came after it). The owner installed main c4657188a at 20:51 (main-214):
codev 4.0.0, with `dist/commands/forge.js`, and `lib/forge-printed-env.js` gone. What I ran, from
the user's side, and what I saw:

- **porch pending** (`porch -C <main checkout> pending`): 24 gates pending, then "(21 stale
  pending records hidden: 21 on merged or closed PRs; porch pending --all shows them)". With `--all`:
  45. Finished projects such as 1789 (PR #1806 merged) appear only under --all. PR #2172 (2136)
  is still listed as "PR #2172 open".
- **porch status on a stranded file** (1789): "Gate pr is not waiting: PR #1806 merged
  2026-10-22T23:33:35Z"; "this file stops before the merge; porch repair lists its repair";
  "Nothing here waits on a human: PR #1806 merged."
- **afx status and the dashboard card.** From my worktree afx status says "Workspace: not active
  in tower" (it resolves the worktree), and a builder does not run afx from the main root.
  Instead I read the overview the same way afx status does, through afx's own Tower client, for
  the main workspace. I also rendered the workspace dashboard in headless Chromium.
  - Overview rows: bugfix-1813 (PR #2194 merged) and 1229 (PR #2190 merged) have no blocked gate.
    2136 (PR #2172 open) is blocked at pr.
  - Dashboard Work view: #1813 "verified", #1229 "verify", #2136 "Blocked: PR review",
    #2120/#2202 "Blocked: spec review".
  - No live builder has a gate pending over a merged PR, so the overlay's "waiting → not waiting"
    case was not on screen. It is the case porch pending shows above.
- **A builder at its pr gate** gets the new tasks: a scratch repo (bare origin, fake forge, a
  gh/glab/tea trap) and the installed porch.
  - BUGFIX at an approved pr gate: `porch next` wrote and pushed the final record (protocol
    complete) and handed "Merge PR #9001 at <head>" with
    `codev forge pr-merge CODEV_PR_NUMBER=9001 CODEV_PR_HEAD_SHA=<head>`. The task JSON holds
    neither the configured token nor the script path.
  - SPIR at an approved pr gate: "Verify: show the PR head running, before the merge", saying
    "Do not merge it yet".
  - The trap caught one call: `gh issue view 9002`. That is the SPIR phase prompt's issue read,
    which my fake forge did not serve; porch went on without it.
- **codev forge runs**: the printed line, run as handed in the scratch repo, exit 0. The fake
  pr-merge received the configured token, the PR and the head, and its output passed through.
  `codev forge api-token` and `codev forge pr-merge REPO=acme` both exit 2.
- **porch repair, dry run only**, on the main checkout: "421 records, 196 terminal, 225 not
  terminal". Restore 0, finish 0, write 0, left alone 225:
  - 208 because remote waleedk cannot be read; the listing names it and both fixes;
  - 4 live worktrees;
  - PRs merged before the merge-deciding phase, left for a human;
  - one project with no merged PR found.
  Forge: 1 recently-merged, 219 pr-view, 2 pr-search. Git: 3 ls-remote, 0 fetches. No ref moved;
  the one ref that changed meanwhile was spir-2202's own push (reflog: "update by push").

Not checked: VS Code; afx status run from the main root; the overlay on a live builder card
with a gate pending over a merged PR (none exists); `codev check pr` in the scratch repo;
`porch repair --apply` (the owner's).
