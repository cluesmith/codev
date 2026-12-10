# Spec 1229 — iteration 1 answers (codex REQUEST_CHANGES, claude REQUEST_CHANGES)

Both reviewers asked for changes. I agreed with almost every point and changed the spec; one
point is answered rather than changed (codex 7, first half). Claude's "working tree changed
during the review" warning names the spec file: that was me, editing the spec to answer codex
while the claude lane was still running, not the reviewer.

## codex

1. **Repair contradicts S5/S16 (synthesises `verified` + `verify_skip_reason` over a live
   post-merge ask).** Agreed. Contract 9 now: a project whose builder worktree still exists is
   left alone; a branch record is restored byte for byte *as it is*, so an open legacy verify ask
   reaches the base and shows as waiting (S5); a synthesised record sets only `phase: verified`
   and `context.repair` and never touches gates, approvals or `verify_skip_reason`.
2. **Overview call budget.** Agreed on the mechanism, with one correction of scale: the overview
   reads only *live* builders' files, not the base's 419 projects, so the 42 phantom gates are a
   `porch pending` count, not an overview one. Contract 3 / S3 now: dedupe by PR, one read in
   flight per PR, `merged` kept for the Tower process (final), `closed` kept until the PR is open
   again, failed reads retried no sooner than the next list period, and `codev doctor`'s hourly
   projection states the bound (one call per such PR per Tower run).
3. **`repair --apply` on an arbitrary branch.** Agreed. It now refuses unless the tree is clean
   and the current branch has no commit beyond the freshly fetched base; branch records are
   validated (parse, same id and protocol, not an earlier phase) before restore; a failed push
   leaves the commit and prints the retry.
4. **Head identities.** Agreed. Contract 4 / S7: local head, push-remote branch tip and the
   forge's `headRefOid` for PR N must agree; any disagreement names the two that differ; an
   unreadable `pr-view` hands the task marked `forge head not checked` (the forge-side binding
   still holds).
5. **Fork and remote semantics.** Agreed. Contract 8: base names are the default branches git
   records for *any* remote (`refs/remotes/*/HEAD`; in a fork, `origin/HEAD` is the upstream's);
   detached HEAD refused; a push remote of `.` refused. Repair looks for branch records on every
   remote (`refs/remotes/*/<branch>`), not only `origin`.
6. **`afx status` Tower-down conflict.** Agreed. Tower down → `afx status` reads the forge itself;
   "not checked" only when that read fails or exceeds its few-second bound. S2 no longer lists
   "Tower not running" as a failure.
7. **The selected behaviour is not settled (Open Question 1; Open Question 2 vs S15).**
   - OQ1: not changed. The architect's brief makes this exact choice the owner's, at
     `spec-approval`; the spec recommends (a) and writes every criterion for it, and says
     precisely which contracts change if the owner picks (b). Resolving it myself would take the
     decision from the person it belongs to.
   - OQ2: agreed and resolved — see 9.
8. **Missing edges.** Agreed. New contract 12: mixed versions (`GateStatus.pr` is additive; old
   porch writes, old readers), closed PRs (end the gate at any timing; reopening re-arms it),
   restart, forge unreachable at the merge task, concurrent porch commands. Malformed forge
   answers are failed reads (contract 3). Repair discovery when a provider cannot search merged PRs
   by head branch: those projects are listed `no PR found` (contract 9).
9. **Cut automatic `pr-create`.** Agreed. `--apply` pushes a dedicated branch and prints the
   `pr-create` command; OQ2 marked resolved.

## claude

1. **Contract 11's follow-on PR claim is false (`NeedsAttentionList` drops an affiliated PR unless
   `prReady`).** Verified at `NeedsAttentionList.tsx:90-98` and `:126`; agreed. Contract 11 now
   lists an open PR linked to a builder with no gate waiting on that PR on the same terms as an
   unaffiliated PR, with the PR's own age; new criterion S20, test 4a, and a Risks row.
2. **`pr.merged` rots in `OverviewBuilder.pr` and `MachineBuilderPr`.** Verified
   (`types/src/api.ts:272-276`, `machine-reads.ts:111-117`); agreed. Contract 3: both become "the
   forge says merged", from the overlay's read; `OverviewBuilder.pr` gains `state`; S1 and test 4b.
3. **Git-effect criteria pass vacuously under the `VITEST` short-circuit.** Agreed. S19 now
   requires real git for S9, S11, S12, S13, S15; Assumptions name the existing real-git fixtures
   and leave the runner mechanism to the plan.
4. **Base guard vs `resolveDefaultBranch`; online-only fix.** Agreed. Contract 8 states the
   divergence and why (a guess there costs a wrong diff; here it could push to the base), and the
   refusal prints an offline fix (`git symbolic-ref refs/remotes/origin/HEAD
   refs/remotes/origin/<branch>`) beside the online one. Risks row updated (CI and `git init`
   checkouts).

Smaller points:

- **Two serialized gates before the merge.** Agreed that the owner must see it. OQ1 now says the
  number of asks is unchanged (two today, two under (a)) but both precede the merge, and offers
  (a-i) two gates (recommended), (a-ii) one gate, (a-iii) verify skipped by default.
- **Clock skew.** Agreed. A `pr` gate ends with its PR's merge at any timing; any other gate only
  when requested at least 5 minutes before `mergedAt` — the margin only ever errs toward showing.
  S5 and test 4.
- **S11's read on the write path.** Agreed. Contract 7: attempted only once the `pr` gate has
  been requested, bounded to a few seconds, never blocks or fails the write. Test 9a.
- **Repair invents a verify skip.** Agreed (also codex 1); removed.
- **S6's hard refusal.** Agreed in part: the human's ask is no longer refused — the `pr` gate goes
  out with a warning and the `--pr` command. The enforcement moves to where it is needed: porch
  hands no merge task without a PR on record (it cannot bind a merge to a head without a number).
  I did not add a `pr-search` lookup: its query is provider-specific (GitHub's `head:` syntax has
  no GitLab/Gitea equivalent in the presets), so it would work on one forge only.
- **Gitea head binding.** Agreed. Contract 5 and the Assumptions: the Gitea preset moves to `tea
  api` (as its `pr-view` does) to pass `head_commit_id`.
- **Validate the SHA.** Agreed. Contract 4 / S8: only a full hexadecimal commit id (40 or 64
  characters) is handed to a script.
