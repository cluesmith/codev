# Plan 1229, iteration 1: answers (codex REQUEST_CHANGES, claude COMMENT)

I agreed with every point except two, and changed the plan for each one I agreed with:

- **Codex 1 (`-u`):** I agree with the upstream-check half. The other half stays a declared
  departure, which the architect decides at `plan-approval`.
- **Claude's checkpoint PR suggestion:** I named it in the plan as the architect's choice, and
  did not take it myself.

There are now eleven phases, because phases 7 and 8 were each split in two, as both reviewers
suggested.

## codex

1. **`-u` departs from contract 8, and "has an upstream" checks the wrong thing.**
   - **The check: agreed.** "Has an upstream" is now `git rev-parse --abbrev-ref
     --symbolic-full-name <b>@{upstream}` succeeding, not `branch.<b>.remote` being set.
   - **The departure: kept, and stated as needing the architect's word.** Contract 8 says "with
     `-u`". With `pushRemote` or `remote.pushDefault` set to a fork, `-u` rewrites the branch's
     upstream to the fork, which changes the user's configuration. That runs against S13's
     intent, which is to push where git would push, without touching the user's setup.
   - Claude's review independently agrees with the departure. The plan's Executive Summary now
     says that this departs from the spec's wording and needs the architect's word at
     `plan-approval`.
   - **If the architect declines,** the fallback is named: always `-u`, a one-line change, and
     S13's "upstream unchanged" assertion is dropped.
   - A new S13 case covers the shape that matters: a branch tracking `origin/main` with
     `remote.pushDefault=fork` pushes to `fork`, and its upstream stays `origin/main`.
2. **No cache rule for an uncovered PR that `pr-view` reads as `open`.** Agreed; this was a real
   gap in S3. Phase 4 now keeps an `open` answer for the life of the Tower process.
   - Because the lists are consulted first, the entry gives way to `merged` as soon as the
     recently-merged list holds the PR, at no extra call.
   - The one change it can miss (closed without a merge while outside the open list) leaves the
     gate shown as waiting, which is the safe direction.
   - A call-count criterion is added: an `open` answer is not re-read, and it becomes `merged`
     through the list with no extra call.
3. **`porch status` does not render or test `PR #N closed`.** Agreed. Phase 3's `status()` now
   shows an ended gate as `PR #N merged <time>` or `PR #N closed`, and the criteria test the
   closed case.
4. **Test-mode ordering is ambiguous.** Agreed. Phase 1 now states the order in three numbered
   steps:
   1. With git IO off (`VITEST` set and the opt-in not set), porch writes the file and returns,
      exactly as today, with no target resolution.
   2. With git IO on, resolution runs before the write.
   3. Then the write, commit and push.

   A criterion asserts that a non-git temporary directory, without the opt-in, still gets its
   file written. Claude's point 6 is the same point.
5. **Phase 8 omits its dependency on phase 7's `scratch-forge.ts`, and is too large.** Agreed on
   both counts.
   - The fake forge moved to its own phase with the six-protocol end-to-end (new phase 8).
   - Repair is split into the dry run (phase 9, which depends on phase 8) and `--apply`
     (phase 10).
   - The fake forge gains `pr-search` and `pr-create`, which the repair phases use.
6. **The printed `pr-create` command needs safe quoting.** Agreed.
   - Phase 10 single-quotes each value with the existing `shellEscapeSingleQuote`
     (`lib/shell-quote.ts`).
   - A criterion runs the printed command through `sh` against the fake forge's `pr-create`. It
     asserts that the title, the head and a multi-line body containing `'`, `$` and a backtick
     arrive byte for byte.
7. **The 20-write performance measurement is not required.** Agreed, and cut. The plan's
   measurement section now covers forge calls only, and says that the guard's git calls are not
   timed.

## claude

1. **`porch status --json` stays file-only, which narrows S4.** Agreed. Agents read `--json`, so
   it now carries the same read's result:
   - `gate_pr`;
   - `gate_pr_state` (`open`, `merged`, `closed` or `not checked`);
   - `gate_pr_reason`;
   - `gate_waiting` (contract 2's verdict).

   The existing fields keep their meaning. The read happens only in the cases where the human
   output reads, so a project with no PR on record pays nothing.
2. **`porch approve <id> verify-approval` after a "not requested" skip is unguarded.** Agreed;
   checked against `index.ts` ~856-872, and there is no terminal-phase guard there.
   - Phase 7 now refuses `verify-approval` on a `verified` or `complete` project. The refusal
     names the recorded outcome and `porch rollback <id> verify`, and writes nothing.
   - S9b gains the criterion: a byte-identical file and no commit.
3. **`porch repair`'s forge calls are unbudgeted.** Agreed. Phase 9 now states the budget:
   - `pr-view` runs four at a time, each bounded to 10 seconds.
   - `pr-search` runs one at a time, each bounded to 10 seconds.
   - A rate-limited or failed call lists the project as "left alone: forge read failure" and
     does not fail the run. After the first rate-limit answer, the remaining searches are
     skipped and listed the same way.
   - The upper bound on calls is stated, and the dry run prints the counts it actually made.
   - A fixture case covers the rate-limited search.
4. **`pending`'s read bound has no number.** Agreed. Each read is bounded to 10 seconds, and the
   whole pass has a 30-second deadline. PRs still unanswered at the deadline are listed
   `not checked: timed out`. A criterion covers a hanging reader, and the risk row is updated.
   `porch status`'s single read is also bounded to 10 seconds.
5. **The discovery pairing's shape, and the order in `machine-agents.ts`.** Agreed on all three
   parts.
   - **The pairing.** A new `discoverBuildersWithStatus` returns `{builder, parsed}` pairs.
     `discoverBuilders` keeps its signature and becomes a `map` over it, so its ~30 `toEqual`
     assertions and `afx status`'s call are untouched.
   - **The order.** `machine-agents.ts` reads `forgeFacts` before listing the builders.
   - **One source for `merged`.** `builderRow` keeps taking `merged` from `builder.pr`, which the
     overlay sets, instead of looking it up a second time.
6. **Say that write-target resolution sits inside the git-IO skip.** Agreed. This is the same
   point as codex 4, and it is answered there.
7. **The refusal text when there is no remote at all.** Agreed. A checkout with no remote gets
   its own refusal, which says porch needs a remote to carry the record. The `origin/HEAD` fixes
   are offered only when a remote exists, with the remote's name filled in. Phase 1 adds the test
   case.
8. **The terminal branch for protocols that open no PR.** Agreed. I checked EXPERIMENT and
   RESEARCH in `protocol.json`: neither has a `pr` gate.
   - Phase 6 now hands `buildMergeTask` only to protocols with a `pr` gate, or to a project with
     a PR on record.
   - Anything else returns `complete` with no task. Its summary line says how to record a PR if
     one was opened.
   - S6's criteria cover both.
9. **State the MAINTAIN asymmetry as deliberate.** Agreed. Phase 4 now says that
   `maintain-complete` is "any other gate" under contract 2's 5-minute margin, why that only
   matters for legacy or out-of-band merges, and that the resulting "still waiting" is the safe
   direction.

**Scope: a checkpoint PR after phase 5, and splitting phases 7 and 8.**

- **The splits: done** (see codex 5).
- **The checkpoint PR: not taken on my own.** The standing order is one PR with phases as
  commits, unless the architect asks for an earlier one. The plan's Executive Summary now names
  phase 5 as the natural cut, because phases 1 to 5 alone remove the false **Blocked** rows. It
  leaves that choice to the architect.

**Declared deviations.** Claude agreed with both: `-u` only without an upstream, and the narrow
reading of contract 11. Both stay in the Executive Summary for the architect's explicit word.
