# task-LLc6 — Spec 2017 (SPIR, no porch)

Issue #2017: collapse the four per-workspace overview forge calls into one GraphQL query.
Artifact name: `2017-overview-bundle`.

## Log (UTC)

- 2026-11-29T14:50Z — ENTER specify.
- 2026-11-29T14:57Z — Research done. The issue names `servers/overview-budget.ts` /
  `projectHourlyForgeCalls` and a doctor spend report; neither exists on main (the #1645
  rebuild dropped the doctor budget check). Measured on cluesmith/codev with
  `rateLimit(dryRun:true)`: today's four calls cost 1 + 2×2 + 1 + 1 = 7 GraphQL points per
  full refresh. A bundle with newest 100 + oldest 100 open issues costs 5; newest 100 only
  costs 3. codev has 434 open issues, and one GraphQL connection returns at most 100, so
  the 200-issue cap of `issue-list` cannot be kept in one request. `gh api graphql` fills
  `{owner}`/`{repo}` inside `-F` values and exits 1 on any GraphQL `errors`, partial data
  included. Sent the architect two questions (whether to build the projection module and the
  doctor line; the issue-list cap) and am waiting for the answers before drafting.
- 2026-11-29T14:58Z — Architect answers. (1) This project creates the overview-budget module
  (it owns the TTLs and `projectHourlyForgeCalls`) and doctor prints an informational line with
  no warning threshold. (2) The issue list uses the newest 100 + oldest 100 open issues via
  `first:`/`last:`. Both go into the spec as decisions with their alternatives, so the owner can
  overrule them at the gate. The spec must say plainly what changes above 200 open issues.
  #1647 (same title, still open) is the original issue. The ≤60 gh/h across 13 workspaces
  figure from #1645 was assigned to it; the spec records that figure as an open question.
- 2026-11-29T15:02Z — Spec draft committed (a54769c62). New fact from measuring: GraphQL charges
  the oldest-100 slice even when the repo has ≤100 open issues. An always-on tail would therefore
  raise a small repo's points/h from 72 to 100. Charged cost is 5 with the tail and 3 with it
  skipped through `@include(if:false)`. The spec adds an adaptive tail: the oldest slice is
  requested only when the previous bundle saw more than 100 open issues. codev boundaries on
  2026-11-29: today it shows #1542–#2017; under option (a) it shows #1752–#2017 plus
  #457–#1080. Spec consultation round 1 started (codex, claude).
- 2026-11-29T15:09Z — Spec round 1: codex REQUEST_CHANGES, claude REQUEST_CHANGES. Every point
  was addressed:
  - Added an explicit contract block. It names both inputs (`CODEV_SINCE_DATE`, and
    `CODEV_INCLUDE_OLDEST_ISSUES`, the toggle the first draft omitted) and all five output keys.
    `openIssueCount` is mandatory: missing or invalid means a failed bundle.
  - Non-GitHub presets take the four calls unless the project supplies its own bundle.
  - Rates per hour are separated from test counts: initial fetch + at most one per 60 s.
  - The cost arithmetic is shown: the oldest slice is 1 + 100 + 100 requests ≈ 2 points, which
    reconciles the 3-vs-5 points claude doubted.
  - The test migration is stated: the #1645 suite is pinned to four calls with
    `"overview-bundle": null`, and a separate bundle suite is added.
  - New risk row for the 24 h windows truncating from 1,000 to 100, including the lost `prUrl`.
  - Decision 1 now says plainly that above 200 the oldest slice is a different truncation, not a
    better one.
- 2026-11-29T15:16Z — Spec round 2: codex APPROVE; claude REQUEST_CHANGES with new points,
  all addressed:
  - a live check against real GitHub (script output against the contract, and `getOverview`
    bundle vs four-call compared in the same minute) is now a success criterion; the Work view
    browser check happens in Verify;
  - the net saving is stated in both currencies (calls −62 %, points −11 to −17 %);
  - the refresh window is now a costed Decision 4 (180 / 300 / 780 s), with #1647's
    ≤60/13-workspaces target shown as the 780 s row;
  - the projection covers `user-identity` per budget;
  - `openIssueCount` is updated only by a successful bundle, and a forge that cannot know the
    total reports `issues.length`;
  - `SearchType.ISSUE` was introspected: not deprecated.
- 2026-11-29T15:22Z — Spec round 3: codex APPROVE; claude COMMENT. The Specify phase is verified (no
  REQUEST_CHANGES). Folded in claude's four refinements:
  - a forge that cannot know its total must ignore the oldest-slice toggle (latch);
  - new risk row for the wider blast radius of one bundle failure, with the bundle's wall-clock
    time recorded in the live check;
  - Decision 4 table now states its basis: #1647's ≤60 counts all gh spawns, so with
    user-identity it needs ≈1,000 s, not 780 s;
  - the live check allows the 24 h 100-cap as a second documented difference.
  Checked the spec against the issue's acceptance myself, since claude had no `gh`. All three
  acceptance items and all six "what is left to do" items are covered. Added the explicit
  contract-type wording.
- 2026-11-29T15:22Z — GATE spec-approval requested.
- 2026-11-29T15:44Z — GATE spec-approval approved by the human (the owner ruled at 15:44 UTC),
  relayed by the architect (porchless, via the main architect). The spec is approved as written at
  857bb4260, decisions as they stand. The plan gate is a separate decision.
- Standing rule from the architect: stay on base 10436d07a until the project ends. No fetch, pull,
  merge, rebase or viewing of origin/main or later commits. No --all/--remotes refs. No gh
  listing or viewing of PRs or other branches. Ask first if anything seems to need main.
  Acknowledged. Disclosed: an early `git log --all --grep=1645` printed two other-attempt commit
  titles; neither was opened.
- 2026-11-29T15:45Z — ENTER plan. Plan has 3 phases:
  - `bundle_concept`: concept, contract, presets, GitHub script, validated fetch, path
    decision, docs, live check part 1;
  - `bundle_cache_path`: OverviewCache bundle path, adaptive slice, TTLs in overview-budget;
    existing suites pinned to four calls; new bundle suite; revert-checks; live check part 2;
  - `budget_projection_doctor`: projectHourlyForgeCalls + doctor line.
- 2026-11-29T15:55Z — Plan round 1: codex REQUEST_CHANGES (item-level validation; the doctor
  text claimed 4 calls); claude COMMENT (8 points). All addressed in a rewrite:
  - split into 4 phases (plumbing / GitHub script / cache path / projection + doctor);
  - validation is item-level and fail-fast, with structural messages that never echo a payload
    and so cannot false-trigger `isRateLimitError`;
  - the doctor line says "four-call path, N calls"; contract failures get their own degraded
    text (cached too);
  - the new test in bugfix-1645 uses delta counts; doctor.test mocks overview-budget instead of
    forge internals;
  - forge-windows-launcher's concept list is updated; GraphQL shapes are spelled out (union
    fragments, reviewer union, headRefName); the stale "18 concepts" comments are fixed;
  - the Linear 27/67 vs spec scenario 12's 26/66 deviation is flagged for the architect.
- 2026-11-29T16:03Z — Plan round 2: codex REQUEST_CHANGES (the query shorthand did not parse:
  `orderBy` and the variable types); claude COMMENT (5 points). All addressed:
  - the plan now carries the exact query, validated with a dryRun against GitHub (5 / 3 points);
  - the `tail=false` mapping reads `(.oldest.nodes // [])` and is tested contract-valid;
  - the four-call pin covers every polled workspace, and the fake bundle entry throws if hit;
  - a structured `ForgeCommandError.kind = 'contract'` replaces message matching;
  - the full arch.md concept list (also missing commit-checks/workflow-runs);
  - the reasoning for Linear's identity budget is recorded in its test.
- 2026-11-29T16:10Z — Plan round 3: codex APPROVE; claude COMMENT. The Plan phase is verified. Folded in
  claude's 6 refinements:
  - the fake bundle entry records its calls and an afterEach asserts zero (a throw would be
    cached, not loud);
  - the Linear mkdir becomes recursive;
  - the script test is gated on jq (`hasJq`);
  - the doctor line drops "calls per refresh" and renders floor–ceiling uniformly;
  - both searches gain `sort:updated-desc` (verified that GitHub accepts it);
  - the dangling Phase 1 script also counts one doctor warning.
  Added the rule that live checks print counts and verdicts only, never titles or bodies. While
  verifying the sort qualifier, the search output showed three merged PR numbers (no content).
- 2026-11-29T16:10Z — GATE plan-approval requested.
- 2026-11-29T16:59Z — GATE plan-approval approved by the human (the owner ruled at 16:59 UTC),
  relayed by the architect (porchless, via the main architect) at 17:00Z. The plan is approved as
  written at 3c84cbc34, including the Linear 27/67 figure. The stay-on-base rule continues; it
  also covers gh search queries that return PRs (live checks print counts and verdicts only).
  The PR is to be opened as a DRAFT; the pr gate is separate. Machine load ~30: run the suite
  once per phase, serially, and rerun a timeout-only failure before believing it.
- 2026-11-29T17:01Z — ENTER implement, phase 1 `bundle_concept`.
- 2026-11-29T17:03Z — CORRECTION. Six earlier timestamps in this log were my guesses, not
  clock readings. They are now corrected to the times of the matching commits: spec draft
  15:02Z, spec rounds 1/2 at 15:09Z/15:16Z, ENTER plan 15:45Z, plan rounds 1/2 at
  15:55Z/16:03Z. Because of the wrong times I told the architect that their 16:30Z read of the
  plan predated my last two revisions. It did not: 3c84cbc34 was committed at 16:10Z. Corrected
  with the architect. From now on, timestamps come from `date -u`.
- 2026-11-29T17:17Z — Phase 1 `bundle_concept` built:
  - `overview-bundle` is registered (21 concepts) and disabled on the gitlab/gitea/linear/jira
    presets;
  - added `OVERVIEW_BUNDLE_CONSTITUENTS` and `resolveOverviewPath` (bundle | four-calls with a
    reason and a call count);
  - `OverviewBundleResult`;
  - `ForgeCommandError.kind = 'contract'`;
  - `parseOverviewBundle` validates item by item, with structural-only messages;
  - `fetchForOverview('overview-bundle', cwd, {includeOldestIssues})` passes both inputs;
  - `overviewPath(cwd)`;
  - docs: forge.md subsection, both skill twins, arch.md list (21, now including
    commit-checks/workflow-runs).

  Deviations from the plan:
  1. forge-windows-launcher.test.ts's concept list gains overview-bundle in Phase 2, not
     Phase 1. That test executes each concept's github script, and a path that does not exist
     yet is run as `sh -c`. The plan's claim that "nothing reads it" before Phase 2 was wrong.
  2. The linear and jira hybrid-model guards in forge.test.ts now list overview-bundle among the
     disabled concepts, with the reason.

  Checks: build OK. Full suite: 11,076 passed and 1 failed. The failure was check-pr-forge.test.ts
  "Scenario 12b": a 5 s pr-view stub timeout at load average ~65. Rerun alone, 34/34 passed.
  It is load-induced flakiness unrelated to this change, and goes under Flaky Tests in the review.
- 2026-11-29T17:26Z — Phase 1 review round 1: codex COMMENT, claude COMMENT. Changes:
  - forge.md's three "disabled concepts" passages (hybrid, GitLab, Gitea) now include
    overview-bundle (codex);
  - the fetch test reads the inputs from the bundle the stub prints, with no side file, which
    is less fragile on Windows (claude);
  - overviewPath gets tests: no config, a gitlab config, and malformed JSON → treated as absent.
    The catch is reachable (claude).

  Declined: accepting `null` on optional item fields. The owner's rule is fail fast, the
  shipped script never emits null, and the error names the exact path. The contract doc and
  forge.md now say optional fields are omitted, never null. `"overview-bundle": ""` needs
  nothing new: validateForgeConfig already reports `empty_command`.

  Carried to Phase 2: derive the launcher test's concept list from getKnownConcepts(); use
  Date.now()-relative fixtures where the 24 h filter matters; read the live wall-clock against
  the 30 s command timeout.
- 2026-11-29T17:27Z — Phase 2 `github_bundle_script`:
  - scripts/forge/github/overview-bundle.sh (0755) carries the exact plan query, plus
    `sort:updated-desc` on both searches, and maps with jq;
  - spec-2017-overview-bundle-script.test.ts: 6 tests, fake gh, gated on jq; fixtures are
    anchored to now, so the 24 h filter is exercised;
  - forge-windows-launcher.test.ts now derives its concept list from getKnownConcepts();
  - forge.md gains GitHub implementation notes. While writing them I corrected the four-call
    figure to 3 points per list refresh (5 with a second issue-list page), plus 2 when the
    searches refetch.

  LIVE CHECK PART 1 (real GitHub, this checkout; counts only):
  - bundle tail=true: 2,045 ms, contract valid, prs=4, issues=200 (200 unique, newest first),
    openIssueCount=432, recentlyClosed=5, recentlyMerged=4;
  - bundle tail=false: 1,257 ms, contract valid, issues=100, the rest identical;
  - the four existing scripts, run serially: pr-list 790 ms (4), issue-list 1,984 ms (200),
    recently-closed 731 ms (5), recently-merged 701 ms (4).

  Both bundle runs are far inside the 30 s command timeout. GraphQL remaining went
  4,966 → 4,957 across all six runs.
  Phase 2 checks (2026-11-29T17:35Z): build OK; full suite 11,086 passed, 0 failed.
- 2026-11-29T17:38Z — Phase 2 review round 1: codex APPROVE (claude pending). Phase 3 `bundle_cache_path`
  is in progress.

  LIVE CHECK PART 2 (real GitHub, one-off tsx, never a Tower; counts and verdicts only). Two
  throwaway git dirs share this repo's origin: one has no forge config (bundle path), the other
  `overview-bundle: null` (four-call path). Run twice, 4–5 s apart, in both orders:
  - pendingPRs equal (4) and recentlyClosed equal (5) on both runs;
  - backlog: the 100 shared items are identical and in the same order. The bundle's other 100
    are all older than the oldest the four-call path shows: the documented >200 difference
    (432 open);
  - backlog 200 vs 199: one open PR links an issue that is among the 101st–200th newest,
    hidden on the four-call path and absent from the bundle's slices;
  - forgeStatus ok and no errors on both paths;
  - wall-clock of getOverview: bundle first, 2,892 ms bundle / 1,611 ms four-call; four-call
    first, 2,493 ms bundle / 1,781 ms four-call. The bundle is ~0.7–1.3 s slower per refresh:
    one heavier request instead of four in parallel. Only the dispatching poll waits for it,
    and it is far inside the 30 s command timeout. To be stated in the review.
- 2026-11-29T17:42Z — Phase 2 review round 1 complete: codex APPROVE, claude APPROVE. Phase 2 is verified.
  Latency, read as the spec's risk row asks (the bundle vs the four calls' parallel slowest):
  - script level: bundle 2,045 ms vs issue-list 1,984 ms, about level;
  - getOverview level: +0.7–1.3 s (part 2, above).

  Claude's hardening items go in a follow-up commit after the Phase 3 suite run finishes:
  - assert the script's executable is gh;
  - set CODEV_SINCE_DATE='' explicitly in the missing-date test;
  - an empty-repo fixture;
  - check the 0755 mode.

  Skipped: renaming the `tail` variable. In sh, variables do not shadow commands.
- 2026-11-29T17:44Z — Phase 3 `bundle_cache_path` built:
  - overview-budget.ts now holds the TTL constants (moved, values unchanged) and the new
    OLDEST_SLICE_THRESHOLD;
  - OverviewCache takes the bundle path through cachedFetch on a bundleCache (list cache,
    single-flight per `<cwd>:overview-bundle`), and splitBundle fans one outcome into the four
    section outcomes;
  - the adaptive slice is driven by openIssueCounts, set only from a non-null bundle;
  - fetchOptions are threaded through cachedFetch and dispatch;
  - CacheEntry and FetchOutcome carry contractError (from ForgeCommandError.kind), and
    describeMissing reports "overview-bundle output did not match its contract".

  Tests:
  - overview.test.ts is pinned via its mock;
  - overview-rate-limit.test.ts: pinFourCalls on every polled workspace, a recording bundle
    entry, an afterEach asserting zero bundle calls, and a recursive mkdir for Linear;
  - bugfix-1645: the four-call test is pinned and asserts no `api graphql`; the new
    bundle-path test uses deltas;
  - new spec-2017-overview-bundle-path.test.ts, 25 tests. It includes a bundle-vs-four-call
    equivalence test of the processed sections. Its clock is real time, because the
    validator's 24 h filter uses the real clock.

  Checks: build OK; full suite 11,112 passed, 0 failed.
- 2026-11-29T17:46Z — Phase 3 revert-checks, run on a clean pushed tree (002742845). Each guard was
  removed, its tests were run, and the file was restored with `git show HEAD:<path>`. The tree
  was verified clean after every check. All 11 guards are pinned (each removal fails tests):
  - bundle single-flight;
  - invalidation debounce;
  - REST budget split;
  - suspension check;
  - invalidation never clears a failure;
  - validation gate;
  - adaptive-slice condition;
  - path decision;
  - contract-failure text;
  - the four-call pin in the #1645 suite (test-of-test: unpinned, its afterEach fires);
  - the script's `# forge-executable: gh` line.

  The script is tmp/2017-research/revert-checks.py.
- 2026-11-29T17:52Z — Phase 3 review round 1: codex APPROVE, claude APPROVE. Phase 3 is verified. Folded in
  three of claude's notes as in-place fixes (3a5b1e9d9):
  - describeMissing now shows the validator's structural reason, e.g. "overview-bundle output
    does not match its contract: issues[0] is not an object — PRs unavailable", so an
    adopter can debug their own bundle script. It is safe because the reason is paths and
    fixed phrases, never payload text. This deviates slightly from the plan's wording, which
    had a generic line;
  - the failed-bundle slice test now remembers 150, so a weakened `?? 0` guard fails it. A
    second test keeps the 80 case;
  - the #1645 four-call test counts by delta too.

  Re-ran the two affected revert-checks on the clean tree: both are pinned.

  Carried to Verify: the bundle's dispatching poll (~2.5–2.9 s) exceeds the 2.5 s dashboard
  poll interval. Single-flight makes this safe, but watch it in the browser check.
- 2026-11-29T17:52Z — ENTER phase 4 `budget_projection_doctor`.
- 2026-11-29T17:54Z — Phase 4 built:
  - overview-budget.ts gains projectHourlyForgeCalls (rows merged per budget and sorted,
    disabled fetches omitted, derived from the TTL constants) and overviewSpendFor (the path,
    plus per-concept budgets from resolveForgeBackend and budgetKeyFor);
  - doctor prints one ○ line after the concept table and never adds a warning;
  - the two stale "all 18 concepts" comments are fixed;
  - forge.md gains a spend paragraph.

  Tests:
  - spec-2017-overview-budget.test.ts covers bundle 20/60 + REST 1; four-call 52/132 + 1;
    recently-merged null 46/126; Linear gh 26/66 and linear 27/67, with the curl →
    generic-transport → provider rationale in a comment; derivation from the constants; and
    overviewSpendFor on github, linear, gitlab (glab 53/133) and a disabled constituent;
  - doctor.test.ts mocks overview-budget.js and checks the bundle line, the four-call line
    (N and reason), and an unchanged summary.

  ACCEPTANCE, the built `codev doctor`:
  - this repo: "○ overview  bundle path (overview-bundle) · per watched workspace: gh 20–60/h,
    gh REST 1–1/h". None of the 5 warnings comes from the forge section (backups, a framework
    ref, session logs);
  - a temp gitlab repo: "○ overview  four-call path, 4 concepts (overview-bundle not
    implemented by provider gitlab) · per watched workspace: glab 53–133/h". All 7 warnings
    come from the bare temp repo (no remote, glab missing, …), none from the overview line.
  Phase 4 checks (2026-11-29T18:00Z): build OK; full suite 11,129 passed, 0 failed.
- 2026-11-29T18:05Z — Phase 4 review round 1: codex APPROVE, claude APPROVE. Phase 4 is verified. Folded in
  claude's notes:
  - doctor prints a fractional rate to one decimal;
  - budgets sort by plain comparison, not `localeCompare`;
  - the no-warning test also requires the summary count to equal the ⚠ detail lines, with none
    about the overview. A revert-check with a bare `warnings++` beside the line now fails it;
  - the summary matcher knows `ALL OK`.

  The live doctor runs also show the concept-table row: `✓ overview-bundle  default  gh` on
  this repo, and `○ overview-bundle  disabled` on gitlab.
- 2026-11-29T18:05Z — ENTER review phase.
- 2026-11-29T18:11Z — Final checks on the finished branch: build OK; full suite 11,130 passed, 0 failed.
  The review is written (codev/reviews/2017-overview-bundle.md). Routed:
  - arch.md (cold): a paragraph on the overview's two paths, the fail-fast contract, and
    overview-budget.ts as the home of its timings;
  - lessons-learned.md (cold): Testing (a fixed-epoch clock vs real-clock filters; a guard test
    only its guard can block) and Process (`date -u` for thread timestamps);
  - hot files: unchanged, both at their cap.
- 2026-11-29T18:12Z — Opened DRAFT PR #2020 (Closes #2017, mentions #1647). Dispatched the Windows workflow
  with suites on this branch: run 46293812468. PR consultation round 1 is running (codex +
  claude).
- 2026-11-29T18:23Z — PR review round 1:
  - codex REQUEST_CHANGES: record the Windows run; commit the thread; the Phase 1 id;
  - claude COMMENT: the revert-check count, the Phase 1 id, record the Windows run, commit the
    thread.

  Fixes:
  - Phase 1 is `bundle_concept` in the review;
  - the revert-checks are reworded as "13 guards in 14 runs". The slice-count guard is new, not a
    re-run, so claude's 12 was one short;
  - the Windows run 46293812468 is green (unit 11m25s, CLI, install, both probes) and is now
    recorded in the review and the PR body. Every new suite ran there, including the #1645
    bundle path through the shipped script; the script-mapping suite skips on win32 by design.
- 2026-11-29T18:31Z — PR review round 2: codex APPROVE, claude APPROVE. Fixed two non-blocking notes in place
  (typecheck and 4 affected suites, 295 tests, green):
  - `invalidate()`'s stale comment;
  - FourCallConcept and the overviewSpendFor list now derive from OVERVIEW_BUNDLE_CONSTITUENTS.

  Declined: rejecting `mergedAt` on open PRs, since it mirrors PrListItem.
- 2026-11-29T18:31Z — PR GATE requested for DRAFT PR #2020. STOPPED: waiting for a human decision relayed by the
  architect. No merge until then.
