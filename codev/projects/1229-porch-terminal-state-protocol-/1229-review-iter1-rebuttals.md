# PR review, iteration 1: answers (codex REQUEST_CHANGES, claude APPROVE)

Two commits answer this round:

- `f3646a113`: codex's point;
- a second commit: claude's observation 3.

## codex

**A stale `open` state defeats the central guarantee. Agreed; fixed.** Codex is right on both halves.

- **An `open` answer held for the whole Tower run.** The plan kept an `open` answer from `pr-view` for the life of the process, relying on the recently-merged list to upgrade it. That list covers 24 hours and is refreshed only when an overview is built. If no overview is built for a day after the merge, or the list keeps failing, the answer stays `open` until Tower restarts, and the builder shows as falsely blocked.
  - Fix: an `open` answer is now held for `OPEN_PR_STATE_TTL_MS` (one hour, `lib/overview-budget.ts`), then read again. The hour sits well inside the list's 24-hour window, so a merge during the hold is still caught by the list at no cost. Past the hold, one read settles it, and `merged` is final.
  - Cost: an `open` PR is normally in the open list and never read at all. Only a PR outside that list (the list failed, or was truncated) pays this, at one `pr-view` an hour while it stays open.
  - The `codev doctor` bound now says so: "once per Tower run, or hourly while it reads open". The same wording is in `codev.md` (both trees), `forge.md` and `arch.md`.
- **Both lists hold the PR.** `prStateFromLists` checked the open list first. The two lists are held on their own clocks, so the open list can predate a merge the merged list already shows. The merged list now wins: a merge is final.
- **Tests** (`spec-1229-gate-pr-overlay`, `spec-1229-pr-state`):
  - an `open` read, then a merge the merged list never shows: the gate waits within the hour with no re-read, ends exactly at the hold, and is never read again;
  - a PR in both lists reads merged at no cost, in the overview and in the pure function.
- **Mutation check:** restoring the old open-first order fails the two both-lists tests; holding `open` forever fails the hold test.
- Neighbouring suites (machine read, `afx status`, `porch pending`, overview, doctor plan): 276 + 113 pass; `tsc --noEmit` is clean.

## claude

1. **A closed PR ends any gate with no margin.** **Not changed:** this is contract 2 and contract 12 as approved ("A closed, unmerged PR ends its gate whenever the gate was requested; if the PR is reopened, it is open again and the gate waits again"). The case claude describes is a checkpoint PR closed and replaced while a non-`pr` gate waits. The remedy is to record the replacement PR (`porch done --pr`) and re-request the gate. It is now in the review's Follow-up Items, under #2167, where a project holding several PRs gets per-PR gates.
2. **The overview reads the latest PR with no gate waiting.** **N/A:** this was disclosed in phase 4 and is stated in `describePrViewBound`. Claude agrees the budget sentence is the contract.
3. **`recordedBaseNames` lists every remote ref on each state write.** **Agreed; fixed.** It now lists `refs/remotes/**/HEAD`.
   - Checked with real git 2.50.1 before changing it: a single `*` does not cross `/`, so `refs/remotes/*/HEAD` would miss a remote whose name holds a slash (`up/stream`), which today's code handles. `**` matches exactly the set the client-side filter already kept.
   - New test: on `main`, with the only recorded default belonging to remote `up/stream`, the write is refused as the base. The single-`*` mutant fails it.
4. **No-remote and base-branch refusal is absolute, including `porch init`.** **Not changed, and not a regression.** Before this PR, a repository with no remote committed and then failed on `git push -u origin HEAD` at every transition, `init` included (claude said the same at plan review). It now refuses before writing and says porch needs a remote to carry the record. A local-only mode would be a new feature; it is noted as a possible follow-up.
5. **The forge settings are echoed in the merge command.** My first answer here was N/A: I said the keys are non-secret settings from the committed `.codev/config.json`. **The architect's integration review overruled it, and it is fixed in `b4af884ed`.** An adopter's custom key may hold a token, and the task text reaches the terminal, Tower's state and logs. The merge task and the repair's printed `pr-create` line now carry only the `CODEV_*` names the command reads (`forgeEnvForPrintedCommand`). A name the command reads that nothing sets is named in the task, not printed empty.
6. **The tree moved during the review.** **Explained:** that was me. I committed codex's fix (`f3646a113`) while the claude lane was still reading. Claude read the fixed `readBuilderPr` and found it consistent with `overview-budget.ts`. The PR head now carries both fixes.

## After the gate: review rounds 2 to 4 on the printed forge settings, and the architect's ruling

After the architect's integration review (the fix to point 5 above), both reviewers ran on each delta. Over rounds 2 to 4, they asked the scan that picks which forge settings a printed command carries to follow shell meaning more closely. They raised:
- comments and literal names;
- the stat-then-read window;
- the Gitea preset's sourced `_lib.sh`;
- single quotes, escapes and heredocs;
- computed source paths;
- Windows paths;
- `case` arms and shell options.

Each round fixed what it found, and the next found more.

**Rebutted on the architect's ruling (14:11 UTC):** "STOP growing the lexer. Four rounds on shell cases says the rule is wrong, not the parser." The leak was printing keys the command never names. The rule is now by name: a key's variable is printed if and only if `CODEV_<KEY>` occurs as a whole word in the command's text, whatever the quoting. The reviewers' shell-meaning points therefore no longer apply:
- a single-quoted or heredoc name is printed: harmless, since the author named it;
- an escaped or commented name is printed: likewise;
- path resolution, `case` arms and shell options no longer decide anything.

The lexer and its cases are deleted.

Still addressed under the new rule:
- the Gitea preset's `CODEV_REPO`, through its sourced helper (claude, round 2);
- the bounded, device-safe read (codex, round 2);
- no silent loss: `eval`, `${!x}` or an unfound sourced file gets the one-line note "This pr-merge command reads forge settings the task cannot see: export them yourself."


## The integration review of `8ec5f0e86`: accepted, and the design changed on the architect's ruling

The integration review (REQUEST_CHANGES, one point) found that the by-name rule still printed a configured value whenever its name occurred in the command or a script it names. A concept script that uses or documents `CODEV_API_TOKEN` would put the token into the task JSON, the terminal, Tower's state and the logs. The same applies to the repair's `pr-create` line.

**Accepted.** The architect checked it in `lib/forge-printed-env.ts` and ruled (14:54 UTC): a printed line carries no configured value at all. The printed line is now `codev forge <concept>` with the caller's own `CODEV_*` inputs, and that command reads the configuration inside the process, as porch does. The by-name module, its notes and its tests are deleted. The review's "Changes from the spec's wording" item 17 and its last Consultation Feedback section say what changed and how it is tested.

I found no reason the dispatcher is wrong. One choice is mine, and I say so here: its time limit is 10 minutes, not porch's 30-second probe limit, so a merge run by hand is not cut short; a run past it exits 124 and says the forge may have acted.
