# Plan: One forge call per workspace for the Tower overview

**Specification**: [codev/specs/2017-overview-bundle.md](../specs/2017-overview-bundle.md)
(approved 2026-11-29 at 857bb4260)

## Executive Summary

The plan implements the spec's Approach 1: a new `overview-bundle` forge concept with a composite
contract, which Tower's `OverviewCache` uses in place of four calls whenever Decision 2 says it
applies. The work falls into three layers, each testable and committable on its own:

1. **The concept**: registration, presets, contract type, the GitHub script with its response
   mapping, the bundle fetch with fail-fast validation, and the path decision. After this phase the
   bundle exists and is correct in isolation, and is checked once against real GitHub. Tower does
   not use it yet.
2. **The cache path**: `OverviewCache` takes the bundle path when the decision says so, with the
   #1645 machinery and the adaptive oldest-issue slice. The TTL constants move to a new
   overview-budget module. The existing four-call suites are pinned to the four-call path, and a
   new bundle-path suite re-pins each invariant. This is the phase that delivers the acceptance
   ("one call per workspace per refresh window").
3. **The projection and doctor**: `projectHourlyForgeCalls` in the overview-budget module, and the
   informational doctor line.

All work is in `packages/codev` (codev-core) plus documentation. `OverviewData` and every consumer
(dashboard, cloud UI, VS Code) are untouched.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "bundle_concept", "title": "overview-bundle concept: contract, presets, GitHub script, validated fetch, path decision"},
    {"id": "bundle_cache_path", "title": "OverviewCache bundle path with adaptive oldest-issue slice; TTLs in overview-budget"},
    {"id": "budget_projection_doctor", "title": "projectHourlyForgeCalls and the codev doctor overview line"}
  ]
}
```

## Phase Breakdown

### Phase 1: overview-bundle concept (`bundle_concept`)

**Dependencies**: None

#### Objective

Make `overview-bundle` a real forge concept: resolvable on every provider with the right default,
a GitHub implementation that returns the spec's contract from one `gh api graphql` request, and a
validated fetch that Tower can call. Also make the decision of which overview path a workspace
takes. Nothing in Tower changes yet.

#### Files to Create / Modify

- `packages/codev/src/lib/forge.ts`
  - Add `'overview-bundle'` to `KNOWN_CONCEPTS`.
  - Disable it in the gitlab, gitea, linear and jira presets: add it to each
    `buildPresetFromScripts(..., disabled)` list. Without this, a missing preset script falls
    through to the GitHub default and would run `gh` on those workspaces.
  - New export `OVERVIEW_BUNDLE_CONSTITUENTS`: `pr-list`, `issue-list`, `recently-closed`,
    `recently-merged`.
  - New pure export `resolveOverviewPath(forgeConfig)`. It returns `{ mode: 'bundle' }` or
    `{ mode: 'four-calls', reason }`, following Decision 2:
    - the bundle is project-configured (a string under `forgeConfig['overview-bundle']`) → bundle;
    - otherwise the bundle resolves to `null` (disabled by the project or by the preset) →
      four calls, with the reason `overview-bundle disabled by project config` or
      `overview-bundle not implemented by provider <p>`;
    - otherwise any constituent key is present in `forgeConfig` (override or `null`) → four calls,
      with the reason `<concept> is customised in project config`;
    - otherwise → bundle.
- `packages/codev/src/lib/forge-contracts.ts`: the `OverviewBundleResult` interface (`prs`,
  `issues`, `openIssueCount`, `recentlyClosed`, `recentlyMerged`). Its doc comment carries the
  inputs (`CODEV_SINCE_DATE` required; `CODEV_INCLUDE_OLDEST_ISSUES` optional, default `true`)
  and the totals-blind rule.
- `packages/codev/scripts/forge/github/overview-bundle.sh` (new, mode 0755, `# forge-executable: gh`):
  - Fails with exit 2 and a message when `CODEV_SINCE_DATE` is empty.
  - Builds the two search strings with gh placeholders, passed as `-F` fields:
    `repo:{owner}/{repo} is:issue is:closed closed:>$CODEV_SINCE_DATE` and
    `repo:{owner}/{repo} is:pr is:merged merged:>$CODEV_SINCE_DATE`.
  - Runs one `gh api graphql` request: `-F owner='{owner}' -F name='{repo}'`, plus
    `-F tail=<true|false>` from `CODEV_INCLUDE_OLDEST_ISSUES` (default `true`).
  - The query selects:
    - `pullRequests(states: OPEN, first: 30, orderBy: CREATED_AT DESC)`;
    - `newest: issues(states: OPEN, first: 100, …)` with `totalCount`;
    - `oldest: issues(states: OPEN, last: 100, …) @include(if: $tail)`;
    - two `search(type: ISSUE, first: 100)` connections.
  - Each node carries exactly the fields of its existing concept contract.
  - Captures stdout first (`out="$(gh …)" || exit 1`; no `gh | jq` pipe, #1645 A4), then maps it
    with `jq` into the contract:
    - `reviewRequests` → user logins (`.login // empty`, which drops teams);
    - `reviewDecision // ""`;
    - `author` → `{login}`, omitted when null;
    - `labels` → `[{name}]`, `assignees` → `[{login}]`;
    - `issues` = newest, then those oldest whose number is not already present (newest-first
      order is preserved, since `last:` on a DESC ordering returns DESC);
    - `openIssueCount` = `newest.totalCount`.
- `packages/codev/src/lib/github.ts`
  - `OverviewConcept` gains `'overview-bundle'`.
  - `fetchForOverview(concept, cwd, options?)` takes `{ includeOldestIssues?: boolean }` for the
    bundle. It passes `CODEV_SINCE_DATE` (`sinceTimestamp24h()`) and
    `CODEV_INCLUDE_OLDEST_ISSUES`, then runs the output through `parseOverviewBundle`.
  - New exported `parseOverviewBundle(data)`. It validates the contract (an object, four arrays,
    `openIssueCount` a non-negative integer), applies `withinLast24h` to the two windows, and
    returns `{ data, error: null }` or `{ data: null, error }` with the message
    `overview-bundle output does not match its contract: <what>`.
  - New `overviewPath(cwd)`: `resolveOverviewPath` over `loadForgeConfig(cwd)`. A config that
    fails to load is treated as `null`, the way `resolveForgeBackend` treats it. The bundle
    command then fails at execution with the real error, cached as a failure.
- Docs:
  - `codev/resources/commands/forge.md`: a new row and an "Overview bundle" subsection with the
    contract tables, the provider matrix and how to disable it.
  - `.claude/skills/forge/SKILL.md` and `.codex/skills/forge/SKILL.md`: the concept row; the two
    files stay byte-identical.
  - `codev/resources/arch.md`: the concept list, correcting the stale "18" to 21.
- Tests (all `packages/codev/src/__tests__/`):
  - `forge.test.ts`: the concept counts 20 → 21; the preset matrix (null on gitlab, gitea, linear
    and jira; the script on github and default); the `resolveOverviewPath` decision table,
    reasons included.
  - `doctor.test.ts`: add `overview-bundle` to the mocked concept list (its count comment
    becomes 21).
  - New `spec-2017-overview-bundle-script.test.ts`. It runs the real script against a fake `gh`
    on PATH that records its argv and prints a canned GraphQL response. It asserts:
    - the args carry `-F tail=false` when told, and `true` by default;
    - the `{owner}/{repo}` placeholders and the since date;
    - the mapping cases from spec scenario 7 (reviewers, null `reviewDecision`, null author, a
      150-issue overlap deduplicated in order, `openIssueCount`);
    - a missing `CODEV_SINCE_DATE` fails before `gh` runs;
    - a `gh` that prints partial data and exits 1 makes the script exit non-zero;
    - `gh`'s stderr reaches the caller.
  - New `spec-2017-overview-bundle-parse.test.ts`: every malformed shape from spec scenario 9 is
    rejected; the 24 h filter is applied; a valid bundle passes through.

#### Deliverables

- [ ] The concept is registered, disabled on the four non-GitHub presets, and resolvable by
      doctor's concept table.
- [ ] `OverviewBundleResult` contract type.
- [ ] The GitHub script, executable, declared `gh`.
- [ ] `fetchForOverview('overview-bundle', …)` with validation and the 24 h filter.
- [ ] `resolveOverviewPath` and `overviewPath`.
- [ ] Concept documentation.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The tests above pass, and so do the existing forge suites (builtin-resolution, exec bit,
      jira, gitea).
- [ ] **Live check, part 1 (spec)**: the script, run on this checkout with and without the oldest
      slice, returns contract-valid output. `parseOverviewBundle` accepts it. Item counts and the
      wall-clock time are recorded in the thread.
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass in `packages/codev`.

#### Test Plan

- Unit: the resolution table and parse validation.
- Script-level: the real `sh` script against a fake `gh`, with the system `jq`.
- Manual: one live run against `cluesmith/codev`. It costs about 8 points (3 and 5), within the
  budget the spec measured.

### Phase 2: OverviewCache bundle path (`bundle_cache_path`)

**Dependencies**: Phase 1

#### Objective

Tower makes one forge call per workspace per refresh window on GitHub. That is the spec's
headline criterion. The #1645 spend invariants hold on both paths, and the TTLs live in one place.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/overview-budget.ts` (new): the exported constants
  `LIST_TTL_MS` (180 s), `SEARCH_TTL_MS` (600 s), `USER_TTL_MS` (3,600 s),
  `INVALIDATE_DEBOUNCE_MS` (60 s) and `OLDEST_SLICE_THRESHOLD` (100), moved out of
  `overview.ts` unchanged in value. Phase 3 adds the projection here.
- `packages/codev/src/agent-farm/servers/overview.ts`
  - Imports the constants from `overview-budget.ts`.
  - `getOverview` calls `overviewPath(workspaceRoot)` once per poll.
  - **Bundle path**:
    - `cachedFetch` on a new `bundleCache` (`'overview-bundle'`, `LIST_TTL_MS`,
      `listCache = true`), so invalidation, failure windows, suspension and single-flight all
      apply to it unchanged;
    - its outcome is fanned out to four `FetchOutcome`s, each sharing `rateLimitedUntil` and
      `backend`, so `forgeStatus`, `forgeResetAt`, `errors.prs`/`errors.issues` and the section
      processing below stay as they are;
    - `user-identity` is fetched exactly as today.
  - **Four-call path**: the existing five `cachedFetch` calls, untouched.
  - **Adaptive slice**:
    - a per-workspace `openIssueCounts` map, set only from a non-null bundle result;
    - the bundle dispatch passes `includeOldestIssues = !(count known && count ≤ 100)`.
    `cachedFetch` and `dispatch` gain an optional `fetchOptions` parameter that is threaded to
    `fetchForOverview`; the single-flight key stays `<cwd>:<concept>`.
- Tests:
  - `src/agent-farm/__tests__/overview.test.ts`: its `github.js` mock adds
    `overviewPath: () => ({ mode: 'four-calls', reason: 'test' })`, so the 62 existing overview
    tests keep exercising the per-concept mocks they were written for.
  - `src/agent-farm/__tests__/overview-rate-limit.test.ts`: `beforeEach` writes
    `{"forge":{"overview-bundle":null}}` to the workspace. The real `overviewPath` then pins the
    four-call path, as the spec states. The Linear test's own config disables the bundle via the
    preset. Assertions are unchanged.
  - `src/agent-farm/__tests__/bugfix-1645-gh-quota.test.ts`:
    - the existing real-`gh` test's workspace gets the same `overview-bundle: null` config;
    - a new test runs the same harness on a config-less workspace (bundle path): 40 polls → 2
      spawns (one `api graphql`, one `api user`), then exactly one more bundle after the 15 min
      fallback.
  - New `src/agent-farm/__tests__/spec-2017-overview-bundle-path.test.ts`. It mocks
    `fetchForOverview`/`overviewBackend` as the rate-limit suite does, with the real
    `overviewPath`, and covers:
    - one bundle per refresh: no per-concept list calls, and sections correct from the fixture;
    - 40 rate-limited polls → one bundle, then zero until reset; `forgeStatus`, `forgeResetAt`
      and the error text naming `gh`;
    - a simulated hour → 20 bundles;
    - invalidation every second for 300 s on two workspaces → ≤ 1 + 5 each, with A not
      suppressing B;
    - two pollers plus a mid-flight invalidation → one bundle;
    - an identity success inside a bundle suspension → still suspended; an identity rate limit →
      the bundle is not suspended;
    - `invalidate()` clears neither the suspension nor a cached failure;
    - a malformed bundle → `unavailable`, no per-concept calls, and the escalating window;
    - adaptive slice: the first fetch includes it; 80 → the next omits it; 150 → the next
      includes it; a failure leaves the remembered count unchanged;
    - path selection through `getOverview` with real config files: gitlab, linear, jira and
      gitea → four calls; `overview-bundle: null` → four calls; an `issue-list` override → four
      calls; an explicit bundle override with a constituent override → bundle; gitlab plus an
      explicit bundle → bundle.

#### Deliverables

- [ ] The overview-budget module, holding the constants.
- [ ] The `OverviewCache` bundle path with the adaptive slice; the four-call path unchanged.
- [ ] The existing suites pinned to four calls; the new bundle-path suite and the real-`gh`
      bundle test.

#### Acceptance Criteria

- [ ] Every new invariant test is **verified to fail with its guard removed**:
  - the bundle single-flight;
  - the debounce;
  - the REST budget split;
  - the suspension check;
  - invalidation not clearing failures;
  - validation;
  - the adaptive-slice condition;
  - the path decision.

  Each check runs on a clean, pushed tree (#1645 G43–45), and the results are recorded in the
  thread.
- [ ] **Live check, part 2 (spec)**: `getOverview` against this repo on the bundle path and on
      the four-call path, run within one minute, from a one-off `tsx` invocation (never a Tower).
      `pendingPRs`, `recentlyClosed` and `backlog` must match, apart from the two documented
      differences. The result and both wall-clock times are recorded in the thread.
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass in `packages/codev`.

#### Test Plan

- Unit and integration with a mocked forge layer: spend, invariants, path selection.
- Integration with the real cache, the real forge layer, the shipped script and a fake `gh`:
  rate-limit spawns on both paths.
- Manual: the live comparison above.

### Phase 3: Spend projection and doctor line (`budget_projection_doctor`)

**Dependencies**: Phase 2 (the constants live in overview-budget; the path decision exists)

#### Objective

`projectHourlyForgeCalls` reports, from the same constants the cache uses, the overview's calls per
hour per watched workspace (floor and ceiling, per budget). `codev doctor` shows it with the path
in effect, never as a warning.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/overview-budget.ts`
  - Pure `projectHourlyForgeCalls(plan)`. `plan` is one of:
    - `{ mode: 'bundle', bundleBudget, identityBudget }`;
    - `{ mode: 'four-calls', budgets: Record<constituent | 'user-identity', string | null> }`.

    Each budget is from `budgetKeyFor`; `null` means disabled. It returns
    `Array<{ budget, floor, ceiling }>`, calls per hour, sorted by budget:
    - each list fetch (bundle, `pr-list`, `issue-list`): floor `3600 / LIST_TTL`, ceiling
      `3600 / INVALIDATE_DEBOUNCE`;
    - searches: `3600 / SEARCH_TTL` for both;
    - identity: `3600 / USER_TTL` for both.
  - `overviewSpendFor(workspaceRoot)` resolves the path (`overviewPath`) and each concept's
    backend (`resolveForgeBackend` + `budgetKeyFor`), then calls the projection. It returns the
    path decision together with the rows, for doctor.
- `packages/codev/src/commands/doctor.ts`: in the Forge Concepts section, after the concept
  table, one line:
  - `overview  1 call per refresh (overview-bundle) · per watched workspace: gh 20–60/h, gh REST 1/h`;
  - or `overview  4 calls per refresh (<reason>) · per watched workspace: …`.

  Printed with the informational `○` marker. No change to `warnings` or `warningDetails`.
  Budget labels: `gh:rest` is shown as `gh REST`; others as-is.
- Tests:
  - New `src/agent-farm/__tests__/spec-2017-overview-budget.test.ts` covers:
    - the bundle path: `gh` 20/60 and `gh:rest` 1/1;
    - four calls: `gh` 52/132 and `gh:rest` 1/1;
    - Linear: `gh` 26/66 (`pr-list`, `recently-merged`) and `linear` 27/67 (`issue-list`,
      `recently-closed`, plus its identity, which spends the same Linear budget);
    - `recently-merged: null` → `gh` 46/126;
    - a direct check that the projection reads the exported constants, so a changed TTL moves
      both.
  - `src/__tests__/doctor.test.ts`:
    - the line appears with the path and the projection;
    - the four-call wording carries its reason;
    - the warning count is identical with the line present (no new warning).

    The forge mock gains whatever doctor now imports.
- Docs: `codev/resources/commands/forge.md`'s overview-bundle subsection gains a short "spend"
  paragraph pointing to the doctor line.

#### Deliverables

- [ ] `projectHourlyForgeCalls` and `overviewSpendFor`.
- [ ] The doctor line.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The projection values match the spec's criterion exactly.
- [ ] Doctor prints the line on GitHub and on a non-GitHub preset (checked by running
      `codev doctor` in this worktree), and its warning count is unchanged.
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass in `packages/codev`.

#### Test Plan

- Unit: the projection matrix.
- Doctor rendering via the existing doctor harness.
- Manual: `node dist/cli.js doctor` (or the package's bin) in this worktree, and in a temp repo
  configured for gitlab.

## Review phase notes (not a plan phase)

- The PR body carries `Closes #2017`. It also says #1647 asks for the same change, and leaves its
  closure to the architect.
- Windows: the PR adds a forge shell script. Per CLAUDE.md, dispatch
  `gh workflow run windows.yml --ref builder/task-LLc6 -f purpose='overview-bundle forge script' -f suites=true`
  on this branch, and link the run in the PR. (This touches only this branch, so it is within
  the architect's base-only rule. If in doubt, I ask first.)
- The review records both live checks, the revert-check results, and the deviations.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Pinning the 62 `overview.test.ts` tests to four calls by mock hides a bundle-path regression in their scenarios | Medium | Medium | The bundle suite re-covers the section-processing scenarios that depend on forge data (PR mapping, backlog derivation, recently-closed `prUrl` enrichment and sort) from a bundle fixture |
| The fake-`gh` script test passes while real gh behaves differently (placeholders, `@include`, error exit) | Medium | High | Live check part 1 in Phase 1, before Tower uses the bundle |
| A revert-based vacuity check destroys uncommitted work (#1645 G43–45) | Low | High | Run only on a clean, pushed tree; restore with `git checkout <sha> -- <file>` from the committed SHA, then confirm `git status` is clean |
| The CMAP lane writes to the worktree (#1649) | Low | Medium | Commit before each consult; `git status` after each lane |
| The live check spends quota while the account is near its limit | Low | Low | About 8 points for part 1, about 15 for part 2; check `rate_limit` first and postpone if it is under 500 |
| The doctor projection is read as a budget warning | Low | Low | Calls only, floor–ceiling together, `○` marker, no threshold; tested |

## Documentation Updates

- `codev/resources/commands/forge.md`: the concept row and an overview-bundle subsection (contract,
  providers, disabling, spend).
- `.claude/skills/forge/SKILL.md` and `.codex/skills/forge/SKILL.md`: the concept row (twins kept
  identical).
- `codev/resources/arch.md`: the concept list (21), plus a short note on the overview's two paths
  and where the TTLs live. Routed at Review per the hot/cold rules.
