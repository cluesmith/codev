# Review: Attention: a kept log of every decision and request, and a command to read it

## Summary

Tower now keeps every Attention item it reads, for good: each text the item had, each ruling with its time and
route, when it left the open list and the line it was closed with. `afx attention history` lists what is over in
every workspace, `afx attention show` prints a closed item as the owner saw it, and `history --json` writes the
whole log out. `afx workspace remove` keeps a workspace's log, and `afx workspace export` and `import` carry it.
Six plan phases, one migration (v34, after Track's v33), no change to any page.

The History group the issue designed was dropped on the owner's word ("It does not have to be visible in the
ui."), with every other page change.

## What is not captured

Tower sees only what something asked it to read, so these are missed. The spec and the decision protocol say so too.

- An item filed and removed while nothing was reading, and an edit nothing read before the next one.
- What only one read saw: a list is stored once the file has read the same for a second, which an open page's second
  read gives.
- A word typed into the file, if `main` moved the item before anything read it. Its closing line is kept.
- A word given in chat. Tower never sees it: the item is listed as "closed", with `main`'s closing line.
- A ruling the database refused to store, if `main` moved the item before the next read.
- Decisions closed before this version. Their text no longer exists.

A ruling made on the Attention page is always stored, at once, also when no page had read the item before. #2296's
comparison reads through the same cache every 5 seconds, so once it merges it narrows the first three to seconds,
while the Machine Manager is on.

## Spec Compliance

`e2e` is `spec-2303-log.e2e.test.ts`: a scratch Tower on its own port, folders and HOME, driven through the built
`afx`. Porch's checks leave such files out; it was run by hand here, and the PR's "Tower Integration Tests" run it.

- [x] Filed, read by the page, ruled on the tab, reduced to one line: `history` lists it with the word and the time,
      `show` prints its full original text (Phases 1 to 3: `e2e`).
- [x] The same for a decision ruled before any page had read it (Phase 2: `e2e`, `spec-2303-capture`).
- [x] A ruling typed into the file has route `file`; an item closed with only a closing line shows "closed" and the
      line (Phases 1 to 3: `spec-2303-capture`, `spec-2303-attention-log`, `spec-2303-history`,
      `spec-2303-history-command`).
- [x] An ended request is listed and `--json` has its whole thread, one ended before the upgrade included (Phase 3:
      `e2e`, `spec-2303-history`).
- [x] The same log after a Tower restart, and after an upgrade from v32 that leaves the other tables unchanged
      (Phases 1 and 6: `e2e`, `spec-2303-migration`).
- [x] `--json` equals the database, row by row, with Windows line endings, non-English text and emoji (Phase 3:
      `spec-2303-history`, `e2e`).
- [x] An item edited twice has three texts and `show` prints the last; an id used again leaves the first entry as it
      was (Phases 1 and 3: `spec-2303-attention-log`, `spec-2303-history-command`).
- [x] A half-written file records nothing; a file deleted and restored leaves its items open with no second entry
      (Phase 2: `spec-2303-recorder`, `spec-2303-capture`).
- [x] An unchanged list costs no query; no timer, and no read of a file that was not read before (Phase 2:
      `spec-2303-capture` counts the statements and the reads).
- [x] Two reads through the shared cache a second apart record a version, with no page open; one read records nothing
      (Phase 2: `spec-2303-capture`, `spec-2303-recorder`).
- [x] With the log's tables unwritable the page has its list, a ruling is still written, and Tower's log has one line
      with nothing of the item (Phase 2: `spec-2303-capture`, `spec-2303-recorder`).
- [x] No word of an item, ruling, question or request is in Tower's log file (Phase 6: `e2e`, which plants a word in
      each and searches for it).
- [x] `history` over running, stopped and removed workspaces, newest first; `--workspace` and `--since` narrow; an
      unknown and a shared name are refused (Phase 3: `spec-2303-history`, `spec-2303-history-command`, `e2e`).
- [x] Escape sequences are printed as plain text (Phase 3: `spec-2303-history-command`).
- [x] The route is refused through the tunnel, before anything is read (Phase 3: `spec-2303-history`).
- [x] `afx workspace remove` keeps the log and says what it kept; a new workspace at the same path shows none of it;
      `history` and `show` with `--workspace` still print it (Phase 4: `e2e`, `spec-2303-removal`).
- [x] Exported and imported on a second trial Tower, the log is the same, entry for entry; a malformed part is
      refused, naming the row, and nothing is written (Phases 5 and 6: `e2e` moves a workspace between two scratch
      Towers; `spec-2303-move` has 19 kinds of malformed row). `--no-attention-history` gives the same `rows.json` as
      a workspace with nothing logged, which is the one an older Codev takes (Phase 5: `spec-2104-export`). No older
      `afx` was run on one.
- [x] No file of the dashboard, the landing page, the shared views package or the VS Code extension changes (the
      diff touches `packages/codev/src`, `packages/sdk` and `packages/types`, and documents). The routes' answers are
      the same bytes with and without the log (Phase 2: `spec-2303-capture`).
- [ ] With 5,000 entries, `history` in under a second and `--json` in under five: **met but for one run of
      `history` in 30.** See the measurement below.
- [x] The dashboard's existing browser suite passes on the branch: [run 49391162691](https://github.com/cluesmith/codev/actions/runs/49391162691),
      on `0c66fb2b9`, which has #2295's page changes merged in.

### The measurement

5,000 entries, 19.8 MB as JSON, on a developer's machine busy with other suites:

| | Median | Slowest | Limit |
|---|---|---|---|
| Tower's answer to `history` | 15 ms | 48 ms | |
| The whole `afx attention history` | 637 ms | **1,153 ms** (1 run of 30) | 1 s |
| Starting `afx` alone (`afx --version`) | 520 ms | 927 ms | |
| `afx attention history --json`, 10 runs | 2.0 s | 2.5 s | 5 s |

One run of the 30 took over a second, so the criterion was missed once. Tower's own answer never took 50 ms, and
starting `afx` alone took up to 927, so the time is the process's start, not the log's. The plan's remedy was an
index, which would not have helped, so none was added. `--json` arrives whole through a pipe: its byte count and its entries equal the file's.

### Windows

The on-demand workflow on this branch passed, with the whole unit suite: [run 49391167864](https://github.com/cluesmith/codev/actions/runs/49391167864), on `0c66fb2b9`.
The log's end-to-end test is POSIX only, because its stand-in for an architect is a shell script; so is
`spec-2303-move`, as workspace export and import are. The stored paths, which are what Windows spells differently, are
covered there by the unit tests of the removal and of the path step.

## Deviations from Plan

- **The code**: none. The plan was revised once after its review, before any of it was committed.
- **The order**: the documents and the end-to-end test of Phase 6 were written while Phases 2 to 5 waited for
  porch's checks, on the architect's word. Each phase still went through porch in its own turn.
- **Phase 6**: the end-to-end test also moves the workspace to a second scratch Tower. The plan had the move
  checked between two databases only; the spec asks for two Towers.

#2295 (Responding) merged while this was being reviewed, though the spec had the two meeting nowhere. Both change how
Tower reads open requests, in `db/attention-thread.ts` and `machine-decisions.ts`. Both changes stand, and the log
needed none: a request being answered is an open entry. One thing does follow from the two together. On a moved
workspace's copy, a request whose message never arrived, or was dismissed, now reads "main is responding", since
messages do not travel. The spec accepts that such a question is asked again; the command reference now says so.

#2299 (Track, PR #2324) merged first, and took migration v33 for its table; the log's became v34, after it. The spec
had them meeting at the migration number and at `workspace remove`'s report; they also met at `afx attention show
--workspace`, which both added. Both sides are kept everywhere:

| File | Track had | This had | Kept |
|---|---|---|---|
| `migrations.ts`, `schema.ts` | v33, `attention_request_tracked` | v33, the log's four tables | Track's v33, then the log's v34; the version is 34 |
| `canonicalize-workspace-paths.ts` | its table in the list | `attention_item` in the list | Both |
| `workspace-removal.ts` | deletes thread, Done and Track rows | keeps thread and Done rows under `removed:<uuid>` | The log's keeping; Track's rows deleted (`trackRecords`), as its spec says |
| `cli.ts` | `track`, `tracked`; `show --workspace <workspace>` | `history`; `show --workspace <name>` | All three commands; one `--workspace` option |
| `commands/attention.ts` | `runningTower`, `thisWorkspace`, `entryLines`; `--workspace` finds a running workspace, refuses a stopped one | `requireTower`, `answered`, `accepted`, `renderQa`; `--workspace` reads the log | One set of helpers, `renderQa` the one renderer. `--workspace`: a running workspace takes Track's path (its live thread, and the log for a closed item, as without the option); one stopped, removed or unlisted, the log |
| sdk `tower-client.ts` | its types | the history types | Both |

On the architect's word: the log does not record a Track press, as the spec says, and an export does not carry Track
marks, so on a copy a tracked request is back in the open list, never hidden (#2334). The command reference says so.
Track's test that `show --workspace` refuses a stopped workspace became the test that it reads the log; one test each
covers the three cases, and Track's own test still runs the command a `TRACK` line ends with, as printed.
The merge's conflicts did not show every place that named the step: two migration tests counted 33 markers or the
last 7 log lines, and the end-to-end test that undoes the step to stand for an upgrade still undid v33, Track's, so
its Tower never made the log's tables. The unit suite found the first two; only the end-to-end run, which the unit
suite does not include, found the third. All fixed.

#2294 (Stuck, PR #2330) merged next. It and the log met in `decisions/routes.ts`, where both changed how the page's
document is read and sent: Stuck added a reader of the stuck terminals to the GET, rule, ask and answer handlers; the
log passes the threads to the file's reader and records a ruling before the reply. Both are kept: the reply is
Stuck's `documentForPage`, of the document the log has recorded. The log's capture test called those handlers without
the new reader, which the conflicts did not show; it passes an empty one now.

Three commits on this branch belong to others. All were cherry-picked on the architect's word and change tests or test
settings alone, and all three have left this diff, since `main` now carries the same change:

- `8b01874f6`, from PR #2297 (bugfix 2277): `CODEV_TEST_LOADED_MACHINE=1` gives one run on a busy machine the longer
  limits Windows has.
- `35725d267`, from the work on #2294: the cloud identity tests no longer wait for the file watcher (#2313).
- `05abc1c0b`, also from the work on #2294 (`e74a06f90` there): the clean stop test of the tunnel times the old
  connection's wait from when it was let go. No limit is longer. Track's PR brought the same correction.

## Consultation Feedback

This repository's `porch.consultation` names two lanes, codex and claude, so no Gemini review ran. ASPIR reviews no
plan phase on its own by default, so the six phases had none.

### Specify Phase (Round 1)

The answers in full are in `codev/projects/2303-attention-a-kept-log-of-every-/2303-specify-iter1-rebuttals.md`.

#### Codex (REQUEST_CHANGES)
- **Concern**: a ruling the database refused can be lost → **Addressed**: it is in "What is not captured". No retry in
  memory, which would be a second store to keep right.
- **Concern**: which row wins when a ruled item's workspace is removed → **Addressed**: the first that applies, so it
  is listed by its word.
- **Concern**: the log has no size limit, an archive's rows have 64 MiB → **Addressed**: such an export is refused
  before anything is written, and `--no-attention-history` was added.
- **Concern**: too much of the how → **Addressed**: the tables moved to the plan. The contracts stay.

#### Claude (COMMENT)
- **Concern**: one read records nothing, and the spec did not say so → **Addressed**.
- **Concern**: a question under the heading "rulings" → **Addressed**: text with no word is printed as a comment.
- **Concern**: two error shapes → **Addressed**: the spec says which is which.
- **Concern**: what `removed:<id>` is → **Addressed**: a new UUID, and why no path can be it.
- **Concern**: leave the log out of an export by default → **Rebutted**: the issue asks for it, and the architect had
  accepted that an older Codev refuses such an archive. A log left behind without a word is the worse surprise.
- **Concern**: `show` cannot reach a stopped workspace → **Addressed**: `show <id> --workspace <name>`, which also
  reaches a removed one.
- **Concern**: `--since` and the 1,000, and the answer's size → **Addressed**: both are said.

### Plan Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: how several closing lines of one id are shared out → **Addressed**: each line goes to one entry, the
  newest first, and a test covers it.
- **Concern**: the risk of pairing two items of one id wrongly was understated → **Addressed** in the risk table.
- **Concern**: say that `--json` asks with `open=1` and no limit → **Addressed**, and tested.
- **Concern**: the migration's fixture should start from the version before it → **Addressed**.

#### Claude (COMMENT)
- **Concern**: "version" was not defined for its three callers → **Addressed** (D9), though not as suggested: it is
  the content hash the parser already gives, not the cache's key of time, size and inode.
- **Concern**: the thresholds for 5,000 entries were missing from Phase 6 → **Addressed**.
- **Concern**: a long item text could be caught by the other rows' 64 KiB limit on import → **Addressed**: a 200 KiB
  text makes the round trip in `spec-2303-move`.
- **Concern**: a removed workspace's path is not respelled on Windows → **Addressed**: a path given to `--workspace` is
  compared as written and as Tower spells it.
- **Concern**: the route's parameters and the message for an older Tower were not deliverables → **Addressed**.
- **Concern**: Phase 4 does not need Phase 3 → **Addressed**: the dependency says what it is for.

### PR Phase (Round 1)

The answers in full are in `codev/projects/2303-attention-a-kept-log-of-every-/2303-review-iter1-rebuttals.md`.

#### Codex (REQUEST_CHANGES)
- **Concern**: the 5,000-entry criterion was missed once → **Rebutted**: not changed. The spec is approved, and whether
  the criterion stands is the owner's word. What was measured is above, unchecked, and the time is `afx`'s start.
- **Concern**: no clean full-suite run on the final commit → **Addressed**: on `60321b01e` the build, 17,573 unit tests
  and the six end-to-end files passed with no failure; after the fix below, again on the new head.

#### Claude (APPROVE)
- **Concern**: `show <closed-id>` fails when the log knows no workspace by the root's spelling (a symlink's) →
  **Addressed**: read as "nothing logged", so `show` prints what it did before; tested.
- **Concern**: a `removed:` key with no row fails the whole read → **Rebutted**: both rows are written in one
  transaction, so it means a damaged database, and failing loudly beats printing a key as a workspace.
- **Concern**: import refuses a path with log rows also without a log part → **Rebutted**: on purpose; a copy must
  not take another workspace's history.
- **Concern**: `limit` bounds the answer, not the work → **N/A**: accepted by the spec at this volume.

## Lessons Learned

### What Went Well

- Asking the owner about the page before building it. The answer took the History group, its browser tests and its
  screenshots out of the work.
- Recording where Tower already reads. The log needed no timer, and #2296's comparison will feed it with no call of
  its own.
- Keeping a removed workspace's rows under a key no folder can have. No existing query on requests had to learn
  about removed workspaces.
- Claude's review of the spec asked how an item of a stopped workspace could be read. `show --workspace` came from
  that, and it is also the only way to open an item of a removed one.

### Challenges Encountered

- **Full suites on a shared machine.** Five runs of porch's checks were lost to time limits, with several builders'
  suites running at once: a different few tests each time, none in a file this feature changes. Taking turns and one
  setting for longer limits ended it.
- **A criterion that was nearly met by something smaller.** The move was tested between two databases, through the
  real reading and the real import function. The spec said a second Tower. Reading the spec's criteria one by one for
  this review showed it, and the end-to-end test now does it.

### What Would Be Done Differently

- Give the timing criterion to what this work controls, Tower's answer, and state the start of `afx` separately. As
  written it measures mostly Node's start-up.

### Methodology Improvements

- The reviews of the spec and the plan ran while code was being written ahead in the same worktree, so both lanes
  reported that the tree had changed under them. Writing ahead and consulting do not mix: one or the other at a time.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, State Management: the log's four tables, what may change in a row, and
  that a `workspace_path` in these tables may be `removed:<uuid>`, which is no path.
- Routed: cold — `arch.md`, the Attention view: the log is fed by the reads Tower already makes, through one recorder;
  and the export section names the new optional part.
- Nothing hot. The rule a wider change could break, that a `workspace_path` here may be no path, matters only to a
  reader of these tables, and the hot file is at its cap.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2303] To keep the records of something removed whose key can be used again, move
  them to a key nothing can have, rather than mark them.
  - Applies when: rows are kept past the life of the thing their key names, and the key can be given out again; does
    not apply when: keys are never reused.
  - Came from: something that went right.
- Routed: cold — Testing — [From 2303] `vitest run` with an empty file list runs the whole suite.
  - Applies when: the list of files is computed by a command; does not apply when: the files are typed.
  - Came from: something that went wrong.

## Flaky Tests

Pre-existing tests that failed in whole-suite runs here, with several builders' suites running at once. None is in a
file this feature changes, all pass alone, and none was skipped.

| Test file | What was seen |
|---|---|
| `bootstrap-docs`, `forge`, `spec-1229-pr-state`, `ide-command`, `tripwire-wiring`, `spec-1229-base-guard`, `spec-1229-post-merge-notice` | 8 tests of 17,563 in one run, past the 5 and 10 second limits |
| `spec-2093-usage-route` ("with a fixture home: the quota is read from it") | Once, the same |
| `spec-1448-cleanup-verdict`, `spec-1448-cleanup`, `check-pr-forge` | One test each in one run, at 20 second limits the tests set themselves. PR #2297 changes their fixtures |
| `bugfix-1871-cloud-identity`, `bugfix-2193-try-now-route` | Three tests in one run and one in another, "until: timed out": they wait for a file watcher that reports late (#2313). The first is fixed by `35725d267`, named above |

The last checks, of Phases 4 to 6, passed first time. One more run of the whole suite, after #2295 was merged in, passed
17,572 tests and lost one: `bugfix-2193-clean-stop` ("waits, when it stops, for the close of a connection a reconnect let go a
moment before") measured 1,219 ms where it expects at least 1,450. Its clock started after the second connection had
signed in, so on a busy machine part of the wait it measures was already over. The third commit named above, `05abc1c0b`, corrects
the clock; the file passes with it.

## Follow-up Items

None from this work. Two known limits, both by design:

- With the Machine Manager off, nothing compares the lists while no page is open, so the gaps above stay.
- No command deletes from the log.
