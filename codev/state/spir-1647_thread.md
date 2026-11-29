# spir-1647: builder thread

Issue #1647: collapse the four per-workspace overview forge calls (pr-list, issue-list,
recently-closed, recently-merged) into one GraphQL-backed `overview-bundle` concept.
SPIR, soft mode. Spawned by architect `porchless`.

## 2026-11-25: specify

### Surprises
- **The issue names code that is not on main.** `servers/overview-budget.ts` and
  `projectHourlyForgeCalls` exist only on `archive/bugfix-1645-attempt1`, the abandoned first
  attempt at #1645. The merged fix (PR #1652, the "rebuild lane") put the doctor check out of
  scope. Asked the architect; the answer was to build them here (D1).
- **`gh api graphql -f` does not expand `{owner}/{repo}` inside a value; `-F` does.** With `-f`
  the search silently returns 0 results and exits 0. Captured as a spec constraint.
- `gh api graphql` exits 1 on *any* GraphQL error and prints partial data to stdout, so a naive
  bundle would let a GitHub search outage take down PRs and backlog too. The spec requires
  search-section isolation (per-section `null`).
- This repo has 424 open issues; `issue-list --limit 200` already truncates, and the bundle
  needs a second issue page to keep parity.

### Measurements (2026-11-25, this repo, `GH_DEBUG=api` + `rateLimit(dryRun:true)`)
- Today, per full refresh of the four: pr-list 1 pt/1 req, issue-list 2 pages × 2 pt,
  each search 1 pt/1 req (plus a free cached feature-detection request). That is 7 points,
  5 requests and 4 spawns.
- Candidate bundle: 3 pts for the full first page (PRs 30, issues 100, both searches 100);
  2 pts per extra issue page. Lists-only 2, searches-only 1.
- Per watched workspace-hour at TTLs 180/600 s: spawns 52 → 20, requests 72 → 40,
  points 112 → 100 (large repo); 72 → 60 points (≤100 open issues).

### Decisions (architect, 2026-11-26; the owner can overrule at spec-approval)
- D1 build the TTL/projection module plus the doctor mode line here.
- D2 one bundle at the 180 s list TTL, searches folded in (not a sections input).
- D3 static eligibility (bundle overridden, or no constituent overridden or disabled;
  non-GitHub presets disable it); never fall back to four calls at runtime.
- #1995 is a deliberate copy of #1647. I work #1647 only and leave both issues to the architect.

### Spec review (2-way: codex, claude): three rounds, then force-advanced to the gate
- iter 1: both REQUEST_CHANGES. Exact contract, search-local error classification (resolving
  a contradiction with "preserve gh's exit status"), per-constituent projection, 60 s / 40 MB
  limits, security constraints, named doc surfaces. All accepted.
- iter 2: codex APPROVE; claude REQUEST_CHANGES because "spawns" conflated concept invocations
  with `gh` processes. On this repo (424 open issues) the bundle is 2 `gh` processes per
  invocation, so processes go 52 → 40 (−23%), not 52 → 20. Tables now split invocations,
  processes, requests and points. Also: search qualifiers, nested caps, `forgeStatus` flip on
  issues-disabled repos.
- iter 3: both REQUEST_CHANGES on the same contradiction: "stale-within-TTL served" vs.
  `dispatch()` nulling the failed entry. Made explicit: blank on failure (the per-entry
  mechanism is unchanged; one entry now holds four sections). Named the regression (today the
  searches survive a list failure on their 600 s entries) and the alternatives (stale-if-error,
  Approach 3). Also: the 60 s limit recast as a sizing rationale, and the `gh` 200+errors
  behaviour recorded as verified.
- Porch force-advanced at the 3-iteration ceiling. The iter-3 fixes (18b1d18fa) are **not
  re-reviewed**.

## 2026-11-26: spec approved
- The owner approved spec-approval as written (82d206702), ruled at 22:12 UTC and relayed by
  the architect. I ran `porch approve` (ffd94d2ce). On to Plan; porch requested a context
  refresh at `enter:plan`.

## 2026-11-26: plan drafted (5d6aa4891)
- Four phases, bottom up along the forge layer's seams:
  1. the concept and the GitHub script;
  2. mode resolution, the projection and doctor;
  3. the cache's bundle path;
  4. docs.
- Two choices the spec left to the plan:
  - The cache asks a new `overviewPlan(cwd)` helper in `github.ts`. Existing overview tests
    already mock that module, so they pin four-call mode in one line and remain the kept
    "four-call variant". The bundled default gets its own tests.
  - A bundle splits back into the four per-section outcomes that `getOverview` already
    consumes, so `forgeStatus`, `errors` and all derivation stay untouched. The payload is
    unchanged by construction.
- The 60 s limit is tested in two parts: the value is asserted on the dispatcher call, and the
  existing Spec 1951 dispatcher test already proves that `timeoutMs` kills a hanging tool.
  There is no 60 s wait in the suite.
- Running the plan review: 2-way, codex and claude.

### Plan review (2-way: codex, claude): both COMMENT, every finding folded in (8934609f3)
- The one design change: the 60 s timeout. Node's `exec` sends SIGTERM to the shell only, and
  POSIX `sh` defers a trapped signal until the foreground `gh` returns. So every `gh` now runs
  in the background with `wait`, which returns at once on a trapped signal. The trap then kills
  `gh` and cleans up. A test asserts a prompt settle, a dead `gh` and an empty `TMPDIR`.
- The malformed-output reason now travels through `FetchOutcome` on every cache path.
- The plan states plainly that a fake `gh` cannot test search qualifiers. Coverage is the
  exact-string argument test, a recording made by real GitHub, and the live check.
- The issues-disabled divergence is tested and documented.
- The budget module moved to `src/lib/overview-budget.ts` so that it owns `OverviewPlan` once
  (a `lib` → `servers` import would run backwards).
- Dispositions: `codev/projects/1647-…/1647-plan-iter1-rebuttals.md`.

## 2026-11-26: plan-approval gate reached
- The owner approved plan-approval as written (ruled 2026-11-27 04:41 UTC; relayed by the
  architect from main). I ran `porch approve` (35a845a28). On to Implement Phase 1; porch
  requested a context refresh at `enter:implement`.

## 2026-11-27: Implement Phase 1 (overview-bundle concept + GitHub script)
- Before writing the mapping I captured what gh 2.102 actually sends (`GH_DEBUG=api`) and read
  its JSON export code. Three facts shaped the script:
  - gh queries `reviewRequests` with a `Bot` fragment but exports only `User` and `Team`
    reviewers, so bot reviewers are dropped as well as teams.
  - An author without a user id is exported as `app/<login>` (and a null author as `app/`).
    The recording confirms the spelling: `app/renovate-sh-app`.
  - gh's searches use `type: ISSUE_ADVANCED` (and `last:` for the issue search), not the plain
    `ISSUE` the plan pinned. I compared both types on this repo over 7-day windows: identical
    sets in identical order. So the plan's `ISSUE` stands; it also works on GHES without
    advanced search.
- Windows: the forge layer turns MSYS path conversion off, and jq there is usually a native
  exe, so jq never receives a `/tmp/…` path argument. Every jq reads through shell
  redirection, and the assembly reads one concatenated stream whose page counts the shell
  tracks. This replaces the `--slurpfile` design I first wrote.
- Verified the signal design on bash-as-sh and dash: TERM during `wait` kills the in-flight
  gh, exits 143 and leaves no temp; `sh -c <path>` execs the script on both, so the
  dispatcher's SIGTERM reaches the trap.
- Fixture: this repo has no bot PR, no null review decision, no multi-assignee issue and no
  closed-unmerged PR in its window, so the recording is grafana/grafana (36 h window, which
  also gives a real second page of the merged search). Bundle and siblings were recorded
  back to back through a tee'ing gh shim and checked equal before trimming. Live check on
  this repo: all four sections byte-identical to the sibling scripts.
- Tests: 41 in the new file. Three mutations of the script (trap without kill, rate-limit
  check removed, bot prefix removed) each turn exactly the expected tests red.
- Small adjacent change: `forge-windows-launcher.test.ts` lists every concept, so it gains
  `overview-bundle`.

## 2026-11-27: Implement Phase 2 (mode resolution, spend projection, doctor line)
- `src/lib/overview-budget.ts` owns the four TTL/debounce constants, `OVERVIEW_CONSTITUENTS`,
  `OverviewPlan` and `projectHourlyForgeCalls`. `OverviewCache` imports the constants; the
  failure-window constants stay in overview.ts. No behaviour change: a test pins `pr-list`
  refetching at exactly `LIST_TTL_MS` (not 1 ms before) and `recently-closed` at exactly
  `SEARCH_TTL_MS`.
- `resolveOverviewPlan` (forge.ts) is built on `resolveAllConcepts` sources, with no I/O. Two calls
  the plan left open:
  - When `overview-bundle` is disabled, a project `null` wins as the reason
    (`bundle-disabled`) even on a preset that also disables it.
  - `bypassed` lists overridden constituents first, then disabled ones.
- Doctor line separator: ` — ` between reason and projection, not the plan example's `:`. A
  colon gave "four calls: issue-list overridden: 52 forge calls/h …". Real output on this repo:
  `- overview  bundled — 20 forge calls/h idle, 60 under constant invalidation`.
- doctor.test.ts's forge mock now hands doctor the real `resolveOverviewPlan`, so each doctor
  case is driven by a forge config, not a canned plan. The concept list gains `overview-bundle`
  and its comment is count-free. The two "18 concepts" comments in doctor.ts are count-free too.

## 2026-11-27: Implement Phase 3 (the cache's bundle path)
- `github.ts`: `overviewPlan(cwd)` (a config that fails to load counts as none, so the bundle's
  own dispatch reports the load error); `fetchForOverview('overview-bundle')` passes the 60 s /
  40 MiB limits and `CODEV_SINCE_DATE`, holds the output to the contract (`malformed` names
  what is wrong), drops extra top-level keys, and 24 h-filters both searches.
- `overview.ts`: one `bundleCache` entry through the unchanged `cachedFetch` (`LIST_TTL_MS`,
  list-invalidated), so every #1645 mechanism is reused as is. `getOverview` resolves the plan
  per poll and `splitBundle` turns the bundle outcome into the four section outcomes the rest
  of `getOverview` already reads. `forgeStatus`, `errors` and the derivations are untouched.
- One choice the plan left open: `CacheEntry`/`FetchOutcome.reason` hold the whole phrase
  (`overview-bundle output malformed (<what>)`), built in `dispatch` from the concept name, so
  `describeMissing` stays concept-agnostic. A flagged `null` section is a separate boolean
  (`nullSection`), because its text has no "could not fetch" tail.
- Existing tests: overview.test.ts and overview-rate-limit.test.ts mock `overviewPlan` to
  four-call (one block each, no other change). The #1645 harness is re-pinned: bundled 2, then 3;
  the four-call twin keeps 5, then 9. Its fake `gh` now logs only `$1 $2`, because the bundle's
  query text spans many lines. Phase 2's TTL-coupling tests now pin four-call through a real
  `.codev/config.json`, and gained a bundled counterpart (bundle refetch at exactly
  `LIST_TTL_MS`, and invalidated at exactly `INVALIDATE_DEBOUNCE_MS`).
- Phase 1's fake `gh` moved to `src/__tests__/helpers/spec-1647-fake-gh.ts`, so the end-to-end
  test reuses it. It gained a `user-identity` route and a mkdir lock around its call counter,
  since the cache runs `gh` processes in parallel (the counter's read-increment-write raced).
- Deviation: the end-to-end parity test freezes `Date` at the recording instant
  (`vi.useFakeTimers({ toFake: ['Date'] })`) instead of shifting fixture timestamps. The
  effect is the same, the fixtures are not rewritten, and both modes see one clock, so an
  item at the 24 h edge cannot flip between the two runs.
- Mutation checks, each turning only the expected tests red: drop `reason` on the within-TTL
  path; drop the null-section text; drop the shared suspension in the split; drop the bundle's
  24 h filter; force four-call mode.
- Live check (2026-11-27 ~06:00 UTC): the built `OverviewCache` against real gh on this repo,
  through a logging gh shim, with `GH_REPO` (verified first: it drives `{owner}/{repo}`
  expansion in `gh api graphql` outside a git checkout, so no git remote was needed).
  - Bundle mode: 1 invocation = 2 gh processes, 2 requests (`OverviewBundle`,
    `OverviewIssuesPage`), plus `api user`; 3.2 s. Four-call mode: 5 processes, 8 requests; 1.7 s
    (parallel).
  - Both modes: 7 PRs, 198 backlog, 2 recently closed (both with a merged-PR link),
    `forgeStatus: ok`. `pendingPRs`, `backlog` and `recentlyClosed` are equal between modes, and
    so are the key sets.
  - Qualifiers, on unfiltered output: the window held 2 merged and 0 closed-unmerged PRs. No
    window PR is in `recentlyClosed`, every merged item has `mergedAt`, and both search
    sections equal their sibling concepts' number sets.
  - Points: the rate_limit delta and `X-Ratelimit-Used` headers are unusable here; the header
    alternates between two counters (~281 and ~423) from one request to the next. Measured
    instead with `rateLimit(dryRun: true)` inserted into the script's own query texts:
    `OverviewBundle` 3, `OverviewIssuesPage` 2, `OverviewSearchPage` 1, the spec's measured
    figures. So 5 points per refresh here, against 7 for the four calls.

## Phase 4: adopter docs (2026-11-27)

- `codev/resources/commands/forge.md`: a new "Tower Overview (`overview-bundle`)" section (input,
  the four-key contract and what `null` means, failure semantics, 60 s / 40 MiB limits, cadence,
  the eligibility rule with the override bypass, the presets that disable it, the issues-disabled
  divergence, doctor's reason texts), and an override sketch for GitLab. The hybrid-preset
  sentence and the GitLab/Gitea worked examples now list `overview-bundle` among the disabled
  concepts.
- Adjacent fix: forge.md's `codev doctor` sample was stale (an old "Concept 'x' overridden" format
  doctor no longer prints). It is replaced with real output, captured from the built doctor in a
  scratch gitlab repo with a `pr-merge` override, including the `overview` line.
- The GitLab override sketch was run against a fake `glab`: all sections present → exit 0; the
  closed search failing → `recentlyClosed: null`, exit 0, reason on stderr; `glab` missing →
  exit 127. The doc says plainly that the sketch is still four `glab` processes and refreshes the
  searches more often, so it shows the contract, not a saving.
- `codev/resources/arch.md`: "18 concepts" → the 21 in `KNOWN_CONCEPTS`, plus one paragraph on
  how the overview fetches and on `overview-budget.ts` owning the TTLs and the projection.
- Both forge `SKILL.md` files: a concept row, an eligibility subsection, a preset note and a code
  pointer. Still byte-identical (`cmp`). `codev-skeleton/` carries no forge docs, so there is
  nothing to mirror.

## 2026-11-27: Review
- `main` had moved 35 commits; its #1844 change added an import on the line next to mine in
  `overview.ts`. Merged `origin/main` (eeb4b6393), keeping both imports, then rebuilt and re-ran
  the full suite on the merge commit.
- Review doc: `codev/reviews/1647-tower-collapse-the-four-per-wo.md`. Three cold lessons added to
  `lessons-learned.md` (forge scripts under a time limit; `gh api graphql` `-F`/`-f`; measuring
  points with `rateLimit(dryRun: true)`). No hot-tier change; both hot files are at their caps.
- Still open for verify: the Windows workflow run on this branch, and the Work view browser check
  on the architect's install.
- PR #2004 opened. Windows run 45952952774 green on 42231b9aa.
- PR consultation: codex REQUEST_CHANGES only because the Windows run was still in flight;
  claude APPROVE with six nits. Fixed four in place:
  - a body-only `RATE_LIMITED` is now named on stderr, so the limiter suspends;
  - the `invalidate()` docstring;
  - the fake `gh` lock trap, held-only (the suggested whole-script EXIT trap would race);
  - no cursor check on the last issue page or search page 10.
  The "future-dated" fixture note is rebutted: the dates are UTC. Both script fixes were
  mutation-checked.
- PR round 2: codex again waited only on the Windows run. Claude found the real gap: both
  script test files were gated `process.platform !== 'win32'`, so the two green Windows runs had
  never executed the script, and my `[x] Windows` claim was wrong.
  - Re-gated both files on `jq` alone, with four POSIX-only pieces skipped by name.
  - Ran them with `windows.yml -f filter=spec-1647`. The first run (45955987403) found a real
    bug: `jq.exe` writes CRLF, so with both searches failed `closed\r` matched no section, and
    a search-local failure became a whole-bundle failure.
  - Fixed it (ea435efc3): `jq -e` exit status for the classification, `-j` for cursors. A CRLF
    `jq` shim test pins it on POSIX.
  - Also from claude: source-only plan resolution (no per-poll script reads), a test holding
    the script's rate-limit ERE equal to the limiter's, and a bounded lock spin.
- PR round 3: claude APPROVE after re-verifying the round-2 fixes. Codex asked only for `main`,
  10 commits ahead (AIR #1977). The merge was clean (963ba5d97) and touched no forge or
  overview file. Root build and the full suite were green on it: 10,149 passed.

## PR CI correction (after review round 3, 2026-11-27)

- PR #2004's own Unit Tests check (ubuntu) had failed on every push since the PR opened.
  I had reported "suite green" from local macOS runs and not watched the PR's checks.
  The architect asked what was blocking the merge; I told them it was blocked, and why.
- Real bug (timeout test, deterministic on Linux): Debian/Ubuntu's dash carries patch 0004,
  which disables the "exec the last command of `sh -c`" optimization. Node's exec timeout
  therefore SIGTERMs only the outer dash; overview-bundle.sh's traps never run, gh outlives
  the limit and the temp directory stays. Reproduced on macOS by building dash 0.5.12 with
  that one patch; same signature as CI. Fix: posix `execShellString`/`Sync` run a bare absolute
  path to an existing `.sh` as `exec '<path>'` (Windows already special-cases bare script
  paths). Pins: a mocked string-form test, a real-process test file (a path with a space and a
  quote; a TERM trap plus a dead child on timeout), exit 143 asserted in the timeout test, and
  the forge-launcher POSIX pin updated. All three new tests fail with the fix disabled.
- Harness flake (parity/override e2e tests, intermittent on Linux): the fake gh's locked count
  file lost a call. The missing op varied between runs. It did not reproduce locally under
  either dash, even with 16 concurrent calls, so the root cause is unconfirmed. Calls are now
  numbered by atomic `mkdir call.N` claims, which rest on mkdir alone. If Linux still loses a
  call, the cause is a call never made, not the counter.
- Also corrected: Windows run 45954554101 was never green; its unit-test job ended unfinished.

- Root cause of the harness flake found (2026-11-27): the runner is now ubuntu-26.04, whose
  uutils `mkdir` (rust-coreutils 0.8/0.10; fixed in upstream 0.11) reports success when it
  loses a race to create the same directory. Both my lock and my mkdir-claim schemes relied
  on mkdir's exclusivity. Proof came from an invocation log in the failure message: two pids
  both logged a successful claim of n=1. The diagnosis was helped by a codex consult
  (`consult -m codex --prompt-file`), which pushed for per-process evidence. Fix: claim
  numbers by creating files under noclobber (O_EXCL), with no external binary involved. A
  regression test puts an always-succeeding `mkdir` first on PATH; it fails against the
  mkdir claim and passes now. The guard gh and CODEV_DEBUG diagnostics stay.

## Fix round (2026-11-29, owner's ruling "soft with a fix round", relayed by the architect)

The pr gate is still not approved; this is a fix round on PR #2004, not approval. Four items:

- Item 1, config layering (2d62e9acf): ported PR #2005's `mergeConfigLayer`. Only that, as
  instructed. A project's `"overview-bundle": null` used to be deleted by `deepMerge` whenever
  the framework cache or `~/.codev/config.json` also had a `forge` section. 10 tests across the
  global, project and local layers; 7 fail against plain `deepMerge`.
- Item 2, doctor docs (63b3d5b38): the Forge Concepts section and `overview` line in both
  `codev.md` trees.
- Item 4, merge (02a887559): `origin/main` merged; the `lessons-learned.md` conflict kept both.
- Item 3, D2 reversed (cd1d4f3c2). Measured first, live, with `rateLimit { cost }`: open lists 2,
  searches 1, combined 3. I proposed one concept with a required `CODEV_OVERVIEW_SECTIONS=open|recent`.
  The architect approved it and added two conditions: the contract check needs exactly the
  half's two sections, and the half goes into the single-flight key. `overview.ts` came to
  +32/−26, under the 60-line stop. Bundled projection: 26/66 calls/h (46/126 points), from 20/60.
  Found while rewriting the tests: the fake gh's `route()` left a stale exit code behind when a
  test re-routed a key. Fixed in place.
- Spec (D2′, D2 kept and marked superseded), plan (amendment note), review, forge.md, arch.md
  and both forge skills updated. The final head's CI and Windows runs go in the PR body, because
  recording them in a commit would move the head.
- Flaky, pre-existing (from main, #1919/#1944): `windows-console-spawn-guard.test.ts` > "the
  import walk reaches Tower, the CLIs and the extension host" timed out at 5,141 ms (default 5 s)
  on 8192cde74's Unit Tests. Its sibling was sized to 20 s by #1944; this one was not. Named in
  the review, left running, architect told; not fixed (the fix-round list is closed).

## pr gate approved (2026-11-29)

The owner ruled at 14:26 UTC ("soft with a fix round it is. Decision made."). Main read the fix
round on 1d6799d68 and confirmed the ruling covers merging that head, and the architect relayed
the approval at 15:11 UTC. I ran `porch approve 1647 pr` (acece2622). The PR body now says
`Closes #1647`; the architect closes the copy #1995. All 8 checks were green on acece2622.

A plain `gh pr merge 2004 --merge` was refused: `main` requires one approving review, and the
PR's author is the same account `gh` uses here. On the architect's word, I merged with
`--merge --admin --match-head-commit acece2622`, at 15:17:18 UTC. Merge commit 75a2ed413, with
parents 10436d07a (`main`) and acece2622 (the PR head). #1647 closed on merge. The branch and
worktree are kept. Recorded with `porch done 1647 --merged 2004`; the project is now in verify.
The verify gate is separate and not approved.

## Verify: real-gh smoke (2026-11-29, ~15:25 UTC)

This ran on the architect's terms: no install and no Tower restart. It used the worktree's built
dist; the merge commit's tree is identical to acece2622. All calls were read-only `gh`. The plan
resolved to bundled with nothing bypassed, projected at 26/66. Results:

- `open`: exactly `{prs, issues}`, 5 PRs and 200 issues, in 2.2 s.
- `recent`: exactly `{recentlyClosed, recentlyMerged}`, 4 closed and 2 merged (#2004 among
  them), in 0.9 s.
- With no section, the call is refused.
- By item number, all four sections match `pr-list`, `issue-list`, `recently-closed` and
  `recently-merged`.

The browser check of the Work view waits for the owner's word, because it needs a Tower restart.

## Verified, protocol complete (2026-11-29, 15:45 UTC)

The owner approved verify-approval at 15:44 UTC, relayed by the architect. Verify rested on my
real-`gh` smoke and on the architect's browser check of the Work view, run 15:34–15:36 on the
build installed at 15:32 on the owner's word. That check found no console error and forge ok.
The 4 open PRs, the 5 recently closed items with their PR links, and the backlog all matched
GitHub. I ran `porch done 1647`, then `porch approve 1647 verify-approval`, and porch reports
the protocol complete (ec69752df). The branch and worktree are kept, and nothing is removed.
These post-merge notes live on `builder/spir-1647`, not on `main`.
