# aspir-2303: a kept log of every decision and request

## Specify (2026-12-14)

Read the Attention routes and thread store (PR 2285), the approved spec and plan of 2296, and the specs of
2299 and 2294.

**Where this store meets 2296's.** 2296's plan compares through `towerRunningDecisions`, the same
`DecisionsParseCache` the landing page, the overview and `afx machine` read through. So the log records at
that shared read, and 2296 feeds it with no call of its own. No table is shared: 2296 holds digests, titles
and changes not yet told, deleted after 30 days; this holds the texts, rulings and times, for good. 2296
compares only while the Machine Manager is on and told of changes, so with it off the log still depends on
something reading.

Choices the spec makes, worth a look by anyone nearby:

- Each different text of an item is kept, not only the last. An id used again makes a new entry.
- A ruling given in chat never reaches Tower: only `main`'s closing line does. That line is kept, and such an
  item is listed as "closed".
- A list is recorded once the file has read the same for a second; the ruling route records at once.
- `afx workspace remove` keeps the log, under a key no folder can have, so a new workspace at the same path
  gets none of it. This changes the shipped rule, under which threads were deleted.
- `afx workspace export` carries it as an optional part of `rows.json`. An older Codev refuses an archive
  that has the part.

**Scope cut by the owner, same day**: "It does not have to be visible in the ui." The History group and every
page change are dropped. What is left is the record, `afx attention history` (with `--json`), `afx attention
show` for a closed item, and the workspace export. No page file changes, so this no longer meets 2294 or 2295,
and meets 2299 only at the migration number and the removal report.

**Built ahead, then back to porch in order.** The plan and phases 1 to 3 were written in the worktree while
pushing was on hold. Pushing is open again since 15:02 UTC, so porch's steps run in order from the spec, and
what the reviews ask for changes the work already written.

**A correction.** The spec says recording adds no read. It adds no read of the file, and one extra parse for
each changed file (none for an unchanged one): the shared cache drops the parts the log needs, and changing
what its `parse` returns would break the tests of 2296 that count its calls.

## Both reviews are in, and what they changed

Spec: Codex asked for changes, Claude commented. Plan: both commented. Every point is taken but one.

- New: `afx attention show <id> --workspace <name>` reads the log alone, so it reaches a stopped or a removed
  workspace. Without it a removed workspace's items could be listed but never opened.
- New: `afx workspace export --no-attention-history`. An archive's rows may be 64 MiB and the log has no limit, so
  an export over that is refused before anything is written, naming the option. It also makes an archive an older
  Codev takes.
- Kept, against one review: the log travels by default. The architect had accepted that an older Codev refuses
  such an archive.
- What is not captured is written out in the spec: an item seen by one read alone, and a ruling the database
  refused if `main` then moves the item before another read.
- Text under the word line with no word in it is called a comment wherever it is printed. It may be a question.
- The tables moved from the spec to the plan.

Where this meets the others: #2296's comparison reads through the same parse cache, so it feeds the log by that
alone, and neither has a table the other needs. Only the migration's number can clash: whichever merges second
takes the next one.

## Implement, phase by phase through porch (14 December)

**log_store** is through: build and the whole unit suite pass on a head that already holds the code of phases 1 to
5. The code of all five was read again against the plan, with no gap found. Suite runs take turns between builders
now, so each phase's check waits for its turn.

**capture** is through on its third check. The first two checks lost 8 tests and then 1 to the 5 and 10 second
limits, with several builders' suites running at once: a different set each time, none in a file this branch
changes, and all passing when run alone. The third ran with `CODEV_TEST_LOADED_MACHINE=1`, which gives a run on a
busy machine the limits Windows already has. That commit belongs to PR 2297 (bugfix 2277) and is cherry-picked
here on the architect's word; it leaves this diff when that PR merges. GitHub's runs keep the short limits.

While waiting, the tests of phases 3 to 5 were read against the plan's lists and the spec's scenarios: nothing is
missing.

**history_command** is not through yet; its code is done. Two checks of it failed, each on 3 tests of 17,563, a
different three each time, none in a file this branch changes, and all passing when run alone. The first three
waited on 20 second limits the tests set themselves; PR 2297 changes the fixtures behind them. The other three were
tunnel tests on 5 and 10 second limits, at a time when the machine reported file changes late; they have an issue
of their own now.

**docs_proof** was written meanwhile, on the architect's word, ahead of its turn in porch.

- The documents, in both trees: the decision protocol has a new section 3g, "What is kept". It says that a word
  given in chat is kept only by the closing line, so that line has to carry the word and the comment.
- The acceptance path runs on a scratch Tower, through the built `afx`: `spec-2303-log.e2e.test.ts`. It covers an
  upgrade from v32, an item read and then ruled, one ruled before anything had read it, an ended request, the export
  against the database, a restart, a removal, a new workspace at the same path, and Tower's log searched for
  planted words. `spec-2041-workspace-remove.e2e.test.ts`, which this branch changes, passes too.
- With 5,000 entries, over 30 runs on a busy machine: Tower answers `history` in 15 ms (median; 48 at most). The
  whole command took 637 ms (median), of which starting `afx` is 520, and one run of the 30 took over a second.
  `--json` took 1 to 2.5 seconds for 19.8 MB, and arrives whole through a pipe. No index was added: the query is
  not where the time goes.

**history_command** is through on its fourth check, run on a head with `main` merged in and the documents and the
e2e test of docs_proof on it. The third check lost one test, `bugfix-1871-cloud-identity`, which waits on a file
watcher that was slow on this machine. Its fix is builder-aspir-2294's commit `c7b6a8d12`, that test file alone,
cherry-picked here on the architect's word, as `8b01874f6` (PR 2297) was before it. Both leave this diff when
their own PRs merge.

**removal_keeps** is through on its first check, build and the whole unit suite. Its code was written earlier and
nothing was added: `afx workspace remove` moves the workspace's items, threads and ended requests to a key of their
own, inside the purge's one transaction, and says so in the preview and in the result.

**move_carries** is through on its first check, build and the whole unit suite, on a head with `main` merged in. Its
code was written earlier and nothing was added: an archive carries the workspace's items, threads and ended requests
unless `--no-attention-history` is given, and the import writes them in its one transaction. On that build the two
end-to-end files this branch adds or changes pass again (11 tests). The dashboard's browser suite and the Windows
workflow are running on GitHub on this code.

**docs_proof** is through on its first check, build and the whole unit suite. The Windows workflow passed on this
code, its whole unit suite included.

Reading the spec's criteria one by one for the review showed one that was met by less than it asks: the move of a
log was tested between two databases, and the spec says a second Tower. The end-to-end test now exports the workspace
from one scratch Tower and imports it on another, and compares the two logs entry for entry. It passes, 9 tests.

## Review (14 December)

`main` had moved by two merges, #2306 (Responding, #2295) and #2312. The spec had #2295 meeting this "Nowhere", and it
did meet: both change how Tower reads open requests, in `db/attention-thread.ts` and `machine-decisions.ts`. Both
changes were kept. The log needed none, since a request being answered is an open entry. One thing follows from the
two together: on a moved workspace's copy, a request whose message never arrived reads "main is responding", since
messages do not travel. The command reference now says to ask it again there.

On the merged code: the build, 17,572 unit tests and the six end-to-end files this touches (28 tests) pass. One unit
test failed, the tunnel's clean stop test, whose clock started too late on a busy machine. Its correction, from the
work on #2294, is cherry-picked here on the architect's word (`05abc1c0b`), the third commit on this branch that is not
this feature's. The dashboard's browser suite and the Windows workflow pass on GitHub on the merged code. Migration v33
is still the next free number.

PR #2327 is open. Its first reviews: Claude approved, with notes; Codex asked for changes. Codex's first point is the
timing run missed once in 30; that is left for the owner, as the spec is approved. Its second, a clean whole-suite
run on the final code, was done on `60321b01e`: 17,573 tests and the six end-to-end files, no failure. Claude's first
note was a real fault: with a workspace registered under a symlink's path, `afx attention show <closed-id>` stopped
with "Tower has no record of a workspace" where it used to print the questions. Fixed, with a test, and the suite
runs again on the new head. The answers are in the rebuttal next to the reviews.

The owner's demo of the Attention tab at 23:00 UTC asked for builds at their gate by 22:20; this was not, with its
GitHub checks still queued. It adds nothing to the tab, so the demo misses nothing of it.

`main` moved again: PR #2297 (bugfix 2277) merged, with a guard test that fails a unit test writing a new executable.
Merged in with no conflict. The guard passes on the merged tree: the one stub this branch writes is in its end-to-end
test, which the guard leaves out. `8b01874f6`, taken from #2297, is now `main`'s and has left this diff. #2297 touched
no skill, so the skill hashes stand. The suite run on the previous head was stopped, since the merge changed the code,
and runs again on the merged head.

`main` moved again while the PR's checks ran (they passed on `c43e90f97`): #2317 (bugfix 2310) and #2318 (bugfix
2314). Merged in with no conflict. Neither touches a skill, so the skill hashes stand. The one file of this feature's
they change is a fixture in `attention.e2e.test.ts`, a typed draft now ending with the cursor where its text ends.
Main also now carries the cloud identity test change, so `35725d267` has left this diff; `05abc1c0b` is the one
commit here that is not this feature's. On the merged tree the type check, the #2297 guard and this feature's unit
files pass; the whole suite runs again on the new head.

## Track merged (15 December)

Track (#2299, PR #2324) merged first and took migration v33; the log's is now v34. 28 files conflicted, all
resolved keeping both sides; the review has a table of what each code file had on each side and what was kept.
The one real meeting point was `afx attention show --workspace`, which both added: a running workspace takes
Track's path (live thread, plus the log for a closed item), a stopped or removed one the log. The architect
answered the two questions this raised: the log does not record a Track press, and export does not carry Track
marks (follow-up #2334; the command reference says so). Two migration tests had counts the merge did not show
(33 markers, the last 7 log lines); fixed. The skill hashes were regenerated after the merge commit, since the
generator reads `git log` from HEAD and before it missed main's skill versions. `05abc1c0b` has left the diff,
since Track brought the same clean stop correction: no commit here is another's now.

The owner now wants a History group on the Attention page after all (issue 2338, after this merges). It was never
built here: it was dropped before the first spec draft, so no commit holds it. That issue can start from
`GET /api/machine/attention-history`, which the tunnel refuses today: a page opened through Codev Cloud cannot read it.

On the merged head the whole unit suite passed (17,976 tests); the end-to-end log test failed in all 8 of its
steps: it undid migration 33 to stand for an upgrade, which is now Track's, so the log's tables were never made.
Its step is 34 now, and the six end-to-end files pass (28 tests).


`main` merged once more (PR #2333, the build's memory; PR #2328, commit display; with them Explain's removal and
the account dialog). One conflict, the skill hash file: main's taken in the merge commit, then regenerated in its own
commit. The machine is loaded, so on the architect's word no whole suite ran here: the type check and the test files
this merge touches (15, 730 tests) pass; GitHub runs the suites, Windows and the dashboard on this head.

## Gate approved; paused for a restart (15 December)

The owner approved the `pr` gate (relayed by the architect, approved head `88362e17c`). `porch approve` recorded it
and porch moved to verify, with two commits of its own on the branch: `299257557` (gate approved) and `962aaf157`
(verify phase), both pushed. Those two pushes change only porch's status file, so the PR's suites skip on them; no
CI run of this branch is in flight, and nothing of this builder runs on the machine.

Where this stands, to pick up cold:

- porch is in **verify**, task "show the PR head running, before the merge". Verify is not asked for; `porch done`
  records it as not requested.
- **Do not merge yet.** Three approved PRs go onto `main` first, and all touch this branch's files: Stuck (PR 2330:
  `decisions/routes.ts`, `tower-routes.ts`), the interrupt fix (PR 2319: `shipped-skill-hashes.ts`, the SDK's
  `tower-client.ts`), the cleanup fix (PR 2348: the `afx` skill, `shipped-skill-hashes.ts`). The architect says when
  all three are in.
- **Next step**, on that word: merge `origin/main`, resolve keeping both sides, and commit the merge first. Then run
  the skill hash generator (it reads `git log` from HEAD) and commit its output on its own. Rebuild the types and the
  SDK, then run the type check, the guard from #2297 and the test files the merge touches (on the architect's rule, no
  whole suite here). Push, and send the architect the head and the list of files that conflicted.
- When that head's PR checks are green on their first run and `codev check pr 2327` is CLEAR, and the architect
  confirms: verify on that head (`afx dev` on this worktree or an install of it, never the live Tower), write what ran
  and what was seen here, commit, push, `porch done 2303`, then `porch next 2303` for the merge task. Merge the head
  that task names with `gh pr merge 2327 --merge --admin --match-head-commit <full sha>`, after this thread's last
  entry is in. Then tell the architect the project is complete.
- If another migration lands on `main` first, this feature's migration moves past it, along with `LOG_STEP` in the
  end-to-end log test and the counts in the two migration tests.

The PR body lives on GitHub (`gh pr view 2327`); nothing this work needs is held only on the machine.

## Last merge of main, and verify (15 December)

The architect's word: Stuck (PR 2330), the cleanup fix (PR 2348), background tasks and the interrupt fix (PR 2319)
are on `main`. Merged at `6da5db73b`, and the merge committed first. Four files conflicted, each kept both sides:

- `decisions/routes.ts`: Stuck's stuck reader on the GET handler and its `documentForPage` in the rule handler's
  reply, with the log's threads passed to `readDocument` and the ruling recorded before the reply.
- `tower-routes.ts`: the history route's import beside Stuck's two.
- the SDK's `tower-client.ts`: the union of the type imports (the history types, and `NO_INPUT_BOX_ERROR`).
- `shipped-skill-hashes.ts`: main's taken in the merge, then the generator in its own commit (12 lines added, none
  removed).

One change git did not ask for: `spec-2303-capture.test.ts` called the GET, rule and answer handlers without Stuck's
new reader, and 8 of its tests failed on it; they pass an empty reader now. No new migration on `main`, so v34
stands. The type check passes, and so do the #2297 guard and the 27 test files this merge touches (1,242 tests).

**Verify, on the merged head.** Built the head (`pnpm build`, which finished cleanly), then ran its end-to-end log
test: `vitest run --config vitest.e2e.config.ts --reporter=verbose src/agent-farm/__tests__/spec-2303-log.e2e.test.ts`.
It starts the head's own Tower on a scratch port, agent-farm folder, socket folder and HOME, never the live one, and
drives the built `afx`. What it showed, 9 of 9 steps passing in 23 seconds:

- the upgrade to v34 adds the four tables and changes no other, and a request ended before it is listed;
- an item filed, read by the page, ruled through the Attention tab's route and reduced to one line is in
  `afx attention history` with its word, and `afx attention show` prints its text whole;
- the same for an item ruled before anything read it, and for a request the owner ended;
- `--json` equals the database, row by row;
- the log is the same after a Tower restart with the workspace stopped, and entry for entry on a second Tower the
  workspace was exported to and imported on;
- removing the workspace keeps its log and says so, and a new workspace at the same path has none of it;
- no word of an item, a ruling, a question or a request is in Tower's own log.

The built `afx attention history --help` and `afx attention show --help` print the two commands as the command
reference has them. No scratch Tower or other process of this run was left running. Verify is not asked for, so
porch records it as not requested.
