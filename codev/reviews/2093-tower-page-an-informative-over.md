# Review: Tower page, an informative Overview

## Summary

The Tower page's Overview now shows, top to bottom: **Machine** (24-hour SVG charts of load and
memory in use, then disk and version), **Decisions**, **Harnesses** (Claude, Codex, Gemini and
OpenCode: sign-in, plan, account and each quota window) and **Workspaces** (the asking agents, then
a table with Agents, Tokens · 24 h and Your time per workspace). The page says "Workspaces" again.
Behind it, Tower gains a load sampler kept in memory, one new read (`GET /api/site/usage`), three
pull-only quota readers, a record of the owner's input (`global.db` migration v23, 25 h), and an
incremental reader of Claude and Codex session records. The work shipped in five plan phases, one
commit each, plus three fixes found at review, five from the PR's consultation and two from the
architect's integration review. No dependency
was added. The pane bundle went from
1,084,491 to 1,103,932 bytes (JS, measured before Phase 2 and now) and its CSS from 55,628 to
59,324 bytes.

## Spec Compliance

- [x] The Overview shows Machine (two charts, then disk and version), Decisions (unchanged),
      Harnesses (sign-in, plan, account and quota) and Workspaces (asking lines, then the table),
      in that order (Phases 1–3; `spec-2093-overview.test.ts`).
- [x] No text on the Tower page says "team" or "teams", and the dashboard's Team tab is untouched.
      `siteNoun.test.ts` fails if either noun constant says "team", and
      `spec-2045-tower-page.test.ts` fails if the two disagree (Phase 1).
- [x] The Overview never says how many workspaces are stopped (Phase 1).
- [x] The table has R3's four columns and row order, with "Not in a workspace" and "All" rows.
      "All" is the sum of the rows for both figures in every state (Phases 1, 4 and 5;
      `overview.test.ts`).
- [x] The Agents cell counts live architects, unfinished builders and how many are working, and
      it equals the tree's `activity.working` (Phase 1).
- [x] The token figures match hand-computed totals for fixture transcripts and rollouts. The tests
      cover a repeated `message.id`, a repeated Codex event, lines outside the window, cut-off and
      unparseable lines, worktree attribution, "Not in a workspace", a Codex session begun before
      the window, and `/x/codev-cloud` beside `/x/codev` (Phase 5;
      `spec-2093-session-tokens.test.ts`).
- [x] Token cells follow R3's states: "not known" with a reason, the "· Codex only" heading,
      "reading…" before the first pass, and a missing directory counted as no records (Phase 5).
- [x] The minutes follow R4: the most inputs win a block, a tie goes to the previous block, gaps
      of one or two blocks are filled and three are not, and the total is blocks × 6 (Phase 4;
      `spec-2093-owner-minutes.test.ts`).
- [x] Input from a live client counts. Mailbox deliveries, the raw write route and terminal
      replies alone do not, and a `USER via` message counts once. The delivery gate's
      input-signal suites pass unchanged (Phase 4; `spec-2093-owner-input.test.ts`,
      `tower-routes.test.ts`, and the six #1473/#1573/#1664/#1658 gate suites, 242 tests).
- [x] Input counts and the record's start survive a restart, including one with no input, and
      rows older than 25 h are pruned (Phase 4).
- [x] A refresh reads only appended bytes and a first read starts at the window (Codex: at its
      baseline). The reader yields between slices of at most 1 MB, stops at its 5 s budget and
      resumes on the next refresh, and a file older than the window leaves the cache (Phase 5).
      A timing on a large synthetic fixture is under Measurements below.
- [x] The charts draw 24 h axes from the served buckets, keep peaks, show the CPU line, say
      "since" after a restart and say why on Windows (Phase 2; `machineCharts.test.ts`,
      `spec-2093-machine-charts.test.ts`). The time labels no longer overlap "now" on a 12-hour
      clock (fixed at review, see Deviations).
- [x] The Harnesses block lists Claude, Codex and Gemini with windows, resets, plan, account and
      "as of", and says "reading…" before the first reading (Phase 3).
- [x] Claude, tested against a stub endpoint: recorded-shape windows; `changed` (held an hour);
      401/403 held until the credential changes; 429 held an hour (or `Retry-After` + 15 min);
      `stale` with no call; no write or refresh path; at most one call per 10 minutes and none
      unasked; the earlier account kept after a switch (Phase 3;
      `spec-2093-claude-usage.test.ts`).
- [x] With `tower.quotaCalls: false`, no credential is read, no call is made and no agy is run.
      The rows name the setting, a malformed value reads `unreadable`, and Codex quota still shows
      (Phase 3; `spec-2093-quota-setting.test.ts`).
- [x] Codex quota is read per `creator_account_id`, with the current sign-in labelled (Phase 3).
- [x] Gemini, tested against a stub agy: groups and windows; exit 2; not run on a signed-out or
      unknown verdict; the refresher runs no agy command; at most one run per 10 minutes
      (Phase 3). The row's sign-in now follows R8 after its first `agy usage` too (fixed at
      review, see Deviations).
- [x] The usage read answers the same through Codev Cloud's prefix and tunnel marker as locally,
      and `GET /api/site` and `afx site` carry no tokens, time, quota or account (Phases 2–3;
      `spec-2093-usage-route.test.ts`, scenario 17 in Playwright).
- [x] Under a test, Tower reads no real home or Keychain, calls no real endpoint and runs no real
      agy. Every Playwright Tower sets `CODEV_TOWER_USAGE_HOME`, and
      `spec-2093-playwright-isolation.test.ts` enforces it (Phase 3).
- [x] Verified in a browser with Playwright against scratch Towers and scratch workspaces with
      fixture session records. The PR's screenshots show made-up figures only (every phase;
      screenshots retaken at review).
- [x] `docs/releases/v4.0.0-mughal.md` (database 19 → 23, the blocks, Gemini, the undocumented
      sources and `tower.quotaCalls`), `arch.md`, `agent-farm.md` in both trees,
      `codev-skeleton/roles/site-manager.md` and the testing guide are updated (Phases 1–5).
- [x] The Windows workflow passes on the branch.
      [Run 47633612204](https://github.com/cluesmith/codev/actions/runs/47633612204), at the review
      head `37598d1af` (every fix below, with `main` merged), passed every job: both probes (the x64
      probe also starts Tower from the branch), the unit tests, the CLI tests and the install
      verification. The first run, at the Phase 5 head
      ([47631193260](https://github.com/cluesmith/codev/actions/runs/47631193260)), failed three
      unit tests: two found the attribution bug fixed at review, and the third was `bugfix-2084`'s,
      already fixed on `main`. A targeted run of the 2093 tests at `dc984c9cb`
      ([47632806299](https://github.com/cluesmith/codev/actions/runs/47632806299)) passed between.
- [x] Build and unit tests pass, and no runtime dependency was added (every phase). At the review
      head: codev 12,874 passed (554 files), `apps/web` 1,021 passed (Node 22), site-manager
      Playwright 74 passed and 2 skipped (the opt-in 2045 screenshot tests).

### Measurements (the plan's table)

| Cost | Bound | Shown by |
|---|---|---|
| Claude endpoint | ≤ 6 calls/hour, only while the Overview is viewed; none for ≥ 1 h after a 429 | Fake-clock policy tests |
| `agy usage` | ≤ 6 runs/hour, only while viewed, never without a signed-in verdict | Stub agy's invocation log |
| Codex quota read-back | ≤ 1 MB per file, 64 KB steps, once a minute while viewed, 5 s budget | Unit tests on bytes read |
| Load sampler | one load and one memory read a minute; a ring of 1,440 | Unit test of the ring |
| Session reader | 2-minute refresh, 1 MB slices, 5 s per pass, appended bytes only | Unit tests on bytes and budget; the timing below |
| Usage read from the page | every 60 s while the Overview is shown and the page visible | `siteReads.test.ts` |

**Session reader timing.** Taken at review on made-up records, with the built `dist`, the real
file system and a development Mac. The fixture was 844 MB: one 707 MB Claude transcript spanning
three days, 300 small transcripts (41 MB), and a 97 MB Codex rollout begun four days earlier.

| Pass | Time | Read |
|---|---|---|
| First pass | 358 ms | the 310 MB inside the window |
| Nothing appended | 8 ms | nothing |
| After a 0.3 MB append | 9 ms | 0.3 MB |

The event loop's delay while passes ran was at most 13 ms (p99 9 ms). The whole process, fixture
generation included, peaked at 149 MB resident. The sums matched a hand count of the same files
exactly: each Claude message id counted once, and Codex's growth measured from its last figure
before the window. One caveat: the made-up assistant lines are small, while real ones carry tool
calls and cost more to parse. Lines without `"assistant"` are skipped before parsing. The 5 s budget
bounds a pass's reading either way, and the next refresh resumes where it stopped. It does not bound
the listing before it: an asynchronous stat walk, which does not hold the event loop but lengthens
the pass on a slow disk (a follow-up, below).

## Deviations from Plan

**Phase 1** (Workspaces noun, block order, Agents table)
- The owner's addition at plan approval (`tower.quotaCalls`, R7f) was written into the spec and
  plan in this commit and built in Phase 3.
- `overviewWorkspaceTable` takes no decision chips: they are already on the tree's nodes, so the
  plan's chips argument was unused. (Phase 4 added the time and tokens columns as its second and
  third arguments.)

**Phase 2** (load history, the usage read, the Machine charts)
- Each bucket is drawn as a step at its peak, so a single bucket, as on a just-started Tower, is
  visible, and nothing is interpolated between peaks.
- The axis ends at the answer's `generatedAt`, not the browser's clock, because through Codev
  Cloud the browser may be on another machine.
- After a 404 the last charts are not drawn, because they came from the newer Tower that was
  replaced.

**Phase 3** (Harnesses: Gemini and quota per account)
- `lib/harness-checks.ts` changed, though the plan said it would not: `HarnessCheck` gains `plan`,
  so Claude's plan shows from the sign-in check even with quota reads off.
- `SiteQuotaWindow.usedPercent` is nullable, because Claude's null `five_hour` means no window is
  open.
- Gemini counts as signed out only on the consult cache's `unauth`. agy's own signed-out output is
  unknown and was not probed.
- `resolveAgyBin` and its helpers moved to `commands/consult/agy-bin.ts`. Importing
  `consult/index.ts` pulled the consult command's whole module graph into Tower, and the Windows
  console guard (#1919) flagged 24 spawns.
- With a fixture home and no pinned agy, the quota says "not checked", as the row does. The first
  browser run showed the two disagreeing.

**Phase 4** (the owner's time)
- One transaction per flush, covering every unsaved block and the current one, instead of one per
  block.
- The minutes are worked out on each read from saved rows plus the blocks in memory, instead of
  being kept as a running total.
- The tie rule's "previous block" is the last block assigned in the window, and a filled gap
  counts.
- The window and block math moved to `lib/usage-window.ts`, shared by the recorder and the read.
- A record that is not running reads `unreadable` with its own reason.
- "since" adds "yesterday" when the record began the day before.
- `spec-2045-site-view.test.ts`'s fixed-report tests answer the usage read from a fixture, because
  Tower's own input record depends on what other tests typed.

**Phase 5** (tokens per workspace)
- Subagent transcripts (`<session>/subagents/*.jsonl`) are counted, under the same message-id
  rule.
- Attribution happens at report time against `getListedWorkspacePaths()`, so a workspace launched
  after its records were read gets them at once.
- The seek uses counted lines only, because on real transcripts other line types run hours out of
  time order. A file found out of order, or with no counted line in reach, is read whole.
- "Unrecognised record format" is decided on usage-shaped lines only. A fresh Codex rollout whose
  only `token_count` has `info: null` is read, not unrecognised.
- When a Codex cumulative figure falls, it adds nothing and becomes the new baseline. Lines over
  16 MB are skipped and counted as bad.
- The site-manager teardown now also stops the usage Tower and removes its scratch workspace.

**Review** (found while checking the PR's screenshots against the spec)
- **Gemini's sign-in, R8.** The spec says the row's sign-in is Tower's latest `agy usage` once one
  has run. The row took it from the harness check, which the refresher takes at Tower's start and
  every 10 minutes. For up to 10 minutes after start, the row said "signed in (as the Gemini
  consult lane last recorded it, 2 h ago)" next to a quota reading taken that minute. The view now
  takes the sign-in from Tower's own latest `agy usage` when one answered, and falls back to the
  check otherwise (`apps/web/src/site/harnesses.ts`). At first it read that from a `read` quota
  entry; the PR's consultation widened it to every answer (below).
  The view test that had pinned the old pairing now asserts the rule both ways. The Playwright
  Harnesses test asserts the row does not show the cached verdict next to a fresh reading; it
  would have failed before the fix. The Machine tab's harness list keeps the refresher's
  10-minute cadence, like every other harness there.
- **The charts' time labels overlapped.** The retaken screenshot, at 01:12 on a 12-hour clock,
  drew "12:00 AM" over "now" on both axes. Phase 2 left out only a tick within an hour of the end,
  a clearance sized for "18:00", and its test used 24-hour labels only. On a 276-unit axis a
  centred "12:00 AM" needs about 4¼ hours before an end-anchored "now", and "18:00" about 3½. The
  model now leaves out a tick whose label, by its width, would reach "now"'s. The drawing's axis
  width is one constant shared by `machineCharts.ts` and `LoadChart.tsx`. The unit test covers
  both clocks at each edge. A new browser test pins the read to 01:12 UTC on an en-US clock and
  checks that the drawn labels' boxes do not overlap. Run once against the old rule, it failed.
- **A removed worktree's sessions did not attribute on Windows.** The Windows workflow failed two
  attribution tests. `resolvedPathKey` resolved a missing path through its nearest existing
  ancestor and then keyed the joined path with `workspaceKey()`. On Windows that function gives an
  existing path its on-disk spelling (8.3 names such as `RUNNER~1` expanded) but leaves a missing
  one as given. A session in a removed worktree under a short-named directory therefore never
  matched its workspace's root, which exists and was expanded. The key is now taken of the
  existing ancestor, and the missing segments are joined after it. POSIX is unchanged, since
  `workspaceKey()` is the identity there. The run's third failure, `bugfix-2084`'s path separator,
  was already fixed on `main` (`6f16bcec8`), which this branch predates.
- **Test files that did not type-check.** Vitest does not type-check, and `apps/web`'s tsconfig
  covers only `src`. A check of the Site view's tests found one error from this branch
  (`harnesses.test.ts`'s usage fixture lacked the load history's `latest`) and two from `main`,
  where #2061's `readAgentsAgain` and Add/Stop props had not reached two older fakes. All three
  are fixed.

**Review: the PR's consultation** (each verified in the code before it was changed)
- **The quota readers wrote to no log.** Tower's harness refresher makes the readers at Tower's
  start, through `towerGeminiCheck()`, with no log, and `towerQuotaReaders` kept that first
  instance. The usage read's log never reached them, so every quota WARN line R9 relies on was
  dropped. The kept readers now write through a log adopted from the first caller that gives one.
  A route test makes the readers without a log, as the refresher does, then reads through the
  route and expects the Claude reader's line in Tower's log; against the old memo it failed.
- **Gemini's sign-in on an API-key answer (R8).** `agy usage` exiting 2 (an API-key sign-in), or
  answering in a shape Codev does not read, also means agy is signed in, but the view promoted only
  a `read` entry. The Gemini quota entry now carries `signedInAt`, when Tower's own run last
  answered (null before one, and after a failure), and the view takes the sign-in from it. The
  reader test covers each kind of answer and a failure after them; the view test covers the API-key
  row.
- **Dead code.** `existingTowerQuota()` had no caller, and its comment described a design the code
  does not use. Deleted.
- **The listing read the largest folder twice per pass.** `listUnder` listed the root as a probe and
  the walk listed it again. The probe's listing is now handed to the walk.
- **Synchronous `realpath` on each usage read.** `report()` keyed every listed workspace on each
  read: about 1.4 ms for 50 workspaces (10 of them missing) on this Mac, every 60 s while the
  Overview is open. The keys are now kept for the listed set until the next pass, which drops them
  so a changed link counts within one pass. A test counts the resolutions; without the cache it
  failed.

**Review: the architect's integration review** (a Codex review on the final head, checked by the
architect and again here in the code)
- **An empty `CODEV_TOWER_USAGE_HOME` read the real home.** `resolveUsageHome` tested the value's
  truth, so `CODEV_TOWER_USAGE_HOME=""` counted as absent. A Tower not under test (as a browser
  suite's is) then took the real home, Keychain, endpoint and agy, against R11, which keys on
  presence. Set but empty now fails closed: `off`, with "not read: CODEV_TOWER_USAGE_HOME is set but
  empty", so nothing is read, called or run, and the Gemini check sees no verdict. A route test
  clears the runner's markers to stand as such a Tower and expects `off`; against the old check it
  got `real`. Under a test it also reads through the route and expects no call and no agy run. The
  browser suites' `emptyUsageHome()` refuses an empty or relative path, with a test.
- **The Workspaces block kept failed-read figures without saying so (R10).** After a later usage
  read failed, the Tokens and Your time cells kept the last figures, rightly, but the block said
  nothing: its only line was the agents read's. It now says "Tokens and time as read at 14:02; the
  latest usage read failed: <why>", as Machine and Harnesses say theirs. There is no such line when
  nothing is kept: a first failure's cells are "not known" and their notes say why. The model test
  covers both cases, and a render test checks the figures and the line and that a later good read
  clears it. Against the model without the line, three tests failed.

## Consultation Feedback

This project was in the review trial (owner ruling, main-106): one spec round, one plan round, and
no per-phase code consultations. This repository's `.codev/config.json` names two lanes,
`codex` and `claude`, so Gemini reviewed no round.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Partial token failures were undefined and could not be represented → **Addressed**:
  token states are per source (read, reading, partial, unreadable), with "All" in the same state.
- **Concern**: R4's input seam contradicted the input paths, and `USER via` travels by the mailbox
  → **Addressed**: the count moved to `handleUserInput` (live clients only, replies stripped), and
  `USER via` is counted separately. The gate's signal is unchanged.
- **Concern**: The Agents source was wrong, because `builderCount` includes finished builders →
  **Addressed**: the cell is derived from the architect nodes and pinned to `activity.working`.
- **Concern**: "since <time>" could not be derived with no input → **Addressed**: coverage rows.
- **Concern**: Window edges (absent vs unlistable directories, unreadable files, granularity, path
  normalization) → **Addressed**: each is specified and tested.
- **Concern**: Scope was larger than the framing → **Addressed**: background work named, and Open
  Question 4 offered the owner a cut. The agents' memory series was cut.

#### Claude (REQUEST_CHANGES)
- **Concern**: The Codex baseline contradicted the first-read rule → **Addressed**: the baseline is
  the last `token_count` before the window.
- **Concern**: The input seam did not exist in the stated shape → **Addressed** (as Codex's point).
- **Concern**: The input table is a migration (v23) with two tests pinning v22 → **Addressed**.
- **Concern**: Quota had no data path and no "reading…" state → **Addressed**.
- **Concern**: Dedup scope, window alignment, "All" with a null row, cache eviction →
  **Addressed**.
- **Concern**: Scope, with three cut candidates → **Partly addressed, partly rebutted**: the
  memory series was cut. The per-kind tooltip was kept because cached input dominates the totals.
  Claude's last limit was kept because the issue names it; the endpoint later superseded it.
- **Concern**: "The Site Manager never reads them" overstated enforcement → **Addressed**: R9 now
  says what is enforced.
- **Concern**: The read's name collided with `/api/overview` → **Addressed**: `/api/site/usage`.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: No 1 h hold after an unrecognised Claude answer → **Addressed**.
- **Concern**: Browser scenarios 16–17 were not covered → **Addressed** in Phase 2.
- **Concern**: Root `pnpm test` runs only `@cluesmith/codev` → **Addressed**: every phase's
  acceptance runs `codev-web` too.

#### Claude (REQUEST_CHANGES)
- **Concern**: The Playwright Tower is not "under test", so a local browser run could read the
  real Keychain and call the real endpoint → **Addressed**: the readers key on
  `CODEV_TOWER_USAGE_HOME`, every Playwright Tower sets it, a test reads the configs, and the 2093
  suite runs its own isolated Tower with stub CLIs. This was the most serious finding.
- **Concern**: Gemini's check seam (`checkHarness` throws on an unknown name) → **Addressed**:
  dispatched in `site-status.ts`.
- **Concern**: The agy verdict was unreachable from the usage home → **Addressed**:
  `readAgyAuthVerdict(cacheDir, agyBinPath)`.
- **Concern**: `USER via` had no single seam (six call sites) → **Addressed**: an observer on the
  mailbox's `enqueue()`.
- **Minor concerns** (the in-progress block untested, timers not `unref()`ed, token leakage
  through `execFile`'s `err.stdout`, a self-agreeing hash test, the stub server at module scope,
  unnamed breaking tests, Phase 4's dependency, scenario 16–17 status) → **Addressed**, each with
  a test or a plan change.

### Implement Phases 1–5

No consultation, by the review trial's rule.

### PR (Round 1)

Both lanes ran while this document and the branch were still moving (the Windows attribution fix
was committed during the run), and each output says so. Their findings were checked against the
files at the new head before anything was changed.

**Codex (REQUEST_CHANGES)**
- **Concern:** the Windows run 47631193260 failed, including its unit-test job; no passing run
  validates the attribution fix; the PR and this document still described the job as running, and
  this section said no flaky tests.
  - **Addressed:** a targeted run at `dc984c9cb` (`filter=spec-2093`) passed. The branch then took
    `main` (which carries `bugfix-2084`'s Windows fix) and the consultation's fixes, and the full
    workflow ran again at that head (Spec Compliance, above). The two attribution failures were a
    real bug and the third was fixed on `main`; none was flaky, and Flaky Tests says so.

**Claude (COMMENT)**
- **Concern:** the quota readers get no logger on a real Tower: the harness refresher makes them
  first, without one, and the memo keeps that instance.
  - **Addressed:** the kept readers write through a log adopted from the first caller that gives one;
    a route test pins it (Deviations, Review: the PR's consultation).
- **Concern:** `existingTowerQuota()` is dead, and its comment misleads.
  - **Addressed:** deleted.
- **Concern:** R8 edge: an exit-2 (API-key) answer also means signed in, but only a `read` entry
  promoted the sign-in.
  - **Addressed:** the Gemini entry carries `signedInAt` from any answer; the view reads that.
- **Concern:** `listUnder` lists the root twice per pass.
  - **Addressed:** the probe's listing is handed to the walk.
- **Concern:** `report()` does a synchronous `realpath` per listed workspace on each usage read.
  - **Addressed:** measured (about 1.4 ms for 50 workspaces), then cached per listed set until the
    next pass, with a test.
- **Concern:** the Windows box is unchecked and this section said "Pending".
  - **Addressed:** both updated.
- **Concern:** the Phase 1 deviation names `overviewWorkspaceTable(tree)`, but the function now
  takes `(tree, time, tokens)`.
  - **Addressed:** reworded.

### Integration review (the architect's)

The architect ran one Codex review on the final head, checked its two points in the code, and
relayed them; both held here too.
- **Concern:** `CODEV_TOWER_USAGE_HOME=""` counts as absent, so a Tower not under test reads the
  real home (R11 keys on presence).
  - **Addressed:** set but empty fails closed (`off`, with its reason); `emptyUsageHome()` refuses
    an empty or relative path; tests for both (Deviations, Review: the architect's integration
    review).
- **Concern:** the Workspaces block keeps the tokens and time after a failed later read without
  saying so (R10).
  - **Addressed:** the block says when they were read and why the latest read failed; model and
    render tests.
- **Optional:** the session listing runs before the 5 s deadline applies.
  - **N/A here:** left as a follow-up, with the reason; the budget's wording above is corrected.

## Lessons Learned

### What Went Well

- **Exploring before designing quota.** The issue said quota availability was unknown. The first
  read of the docs said Claude's was out of reach. The owner pushed ("Really explore"), and one
  confirming call each showed that both Claude's and Gemini's quota can be read. Neither token nor
  figure was kept. Both rows show real windows instead of "not available".
- **The plan review caught the worst hazard before any code existed.** A local Playwright run would
  have read the owner's Keychain and called the live endpoint. Keying isolation on an explicit
  variable, and enforcing it with a test that reads the configs, means no run ever did.
- **Pure models with injected ports.** `overview.ts`, `harnesses.ts`, `machineCharts.ts`,
  `owner-minutes.ts` and the readers (with injected clock, fetch, `execFile` and file opener) made
  nearly every rule testable with a fake clock and made-up data. Real credentials and endpoints
  were never needed after the two exploratory reads.
- **Phases ordered for a cut.** Phases 1–3 were a complete page on their own, so the owner could
  have moved time and tokens to a 4.0.x without unpicking anything.

### Challenges Encountered

- **Real transcripts are not in time order.** Only counted lines are in order, and other line
  types run up to hours apart. The binary search keys on counted lines, probes order, and reads a
  file whole when it finds disorder.
- **Codex totals are cumulative per session.** A long session would have counted its whole life.
  The baseline is the last figure before the window, and a falling figure becomes the new baseline.
- **Finding the input seam.** The gate's `write()` sees every external writer, including the raw
  write route, and `USER via` has six call sites. The count went to `handleUserInput` and to the
  mailbox's `enqueue()` instead, leaving the gate's signal unchanged.
- **Module graphs on Windows.** Importing the agy resolver through `consult/index.ts` pulled the
  consult command into Tower, and the #1919 console guard flagged it. The resolver now lives in
  its own module.
- **This Mac's default Node is 26**, where Node's global `localStorage` hides jsdom's (a known
  #1819 lesson). The web suite runs under fnm's Node 22, CI's version.

### What Would Be Done Differently

- Read every screenshot against the spec's words in the phase that takes it. The R8 lag showed in
  the Phase 5 screenshot and was found only at review. The label overlap depends on the time of day
  the screenshot is taken, so one look was not enough: test such a drawing at pinned times.
- When a row merges two reads, write the test where they disagree first, from the spec's rule for
  which wins, before the view exists.
- Take the plan's stated measurements in the phase that builds the thing, not at review. Phase 5
  left out the reader timing; it was taken at review.

### Methodology Improvements

- **The review trial, one data point.** With no per-phase consultation, the PR consultation is the
  first outside reading of about 14,000 changed lines. The one spec deviation found after
  implementation, and the one drawing bug, were both found by the builder reading screenshots at
  review, not by a test or a reviewer. A cheap check per phase, such as the builder diffing each success criterion against
  the commit with the screenshot open, may do much of a per-phase consultation's work for less.
- **The plan's measurements are a contract nobody checks.** The review prompt could list the plan's
  "stated in the PR" items, as it lists the success criteria.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, during the phases: `GET /api/site/usage` in the routes
  table, the Overview's four blocks and "Workspaces" in the landing-page paragraph, and three new
  paragraphs: **Quota readers** (`servers/quota/`, pacing, holds, credential rules, the
  `tower.quotaCalls` setting, the isolation rule), **The owner's time** (`servers/owner-time.ts`,
  the counting seams, migration v23, the method), and **Session tokens**
  (`servers/session-tokens/`, the incremental reader, the seek, attribution, the budget).
- Routed: cold — `codev/resources/testing-guide.md`: Playwright Towers set
  `CODEV_TOWER_USAGE_HOME`, and the test that enforces it (at review).
- Hot tier: no change. `arch-critical.md` is at its cap of ten facts, and none of 2093's facts is
  cross-cutting. They are detail of Tower's site reads, found through the "Agent Farm Internals"
  map entry. The one rule a future builder could break without knowing it, the Playwright
  isolation variable, is enforced by a test.

## Lessons Learned Updates

- Routed: cold — Testing — a Playwright Tower is not "under test", so key real side effects on an
  explicit variable every config sets, and enforce it with a test that reads the configs.
- Routed: cold — Testing — run the `apps/web` suite only after `pnpm build` finishes: the build
  clears `codev-artifact-canvas`'s `dist`, and seven suites then fail to resolve it.
- Routed: cold — UI/UX — a unit test written beside the code can pin a spec violation as the
  expected answer. When two reads feed one row, test the disagreement with the spec's rule, and
  read each screenshot against the spec.
- Routed: cold — UI/UX — a clearance between text labels depends on their width, and the locale
  sets the width. Derive it from the label, test the widest format, and check the drawn boxes in a
  browser with the time pinned.
- Hot tier: no change. `lessons-critical.md` already carries the general form ("derive the check
  from the user's action"), and these are narrower instances.

## Flaky Tests

No flaky tests encountered. Two failure modes seen locally were environmental, not flaky:
`apps/web` suites under Node 26 (`localStorage`, #1819's lesson), and seven `apps/web` suites run
while `pnpm build` was rebuilding `codev-artifact-canvas` (recorded above). The Windows run's three
failures were not flaky either: two were the attribution bug fixed at review, and the third
(`bugfix-2084`'s path separator) was already fixed on `main`, which the branch has since taken.

## Follow-up Items

- The session reader's 5 s budget bounds its reading, not the listing before it. A cut-off listing
  would need care: a pass drops every cached file the listing does not name, so a listing stopped
  at the deadline would drop counts. Raised as optional at the integration review; the listing is
  fast on the machines measured.

- Claude quota through a status-line relay (Approach 3), as a fallback if the undocumented
  endpoint is withdrawn. It was deferred at spec approval.
- OpenCode tokens are not read in this release, and Gemini's are unreadable (undocumented
  protobuf). Revisit if agy documents its conversation format.
- Open Question 5: whether the Workspaces tab's "Stopped workspaces · N" label should drop its
  count. The default kept it.
- Open Question 6: a per-terminal breakdown of each workspace's minutes on hover. The default was
  no.
- The Machine tab's Gemini row keeps the refresher's 10-minute cadence. Re-running the Gemini check
  when `agy usage` answers would bring it in step with the Overview.
