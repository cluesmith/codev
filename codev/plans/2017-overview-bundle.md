# Plan: One forge call per workspace for the Tower overview

**Specification**: [codev/specs/2017-overview-bundle.md](../specs/2017-overview-bundle.md)
(approved 2026-11-29 at 857bb4260)

## Executive Summary

The plan implements the spec's Approach 1: a new `overview-bundle` forge concept with a composite
contract, which Tower's `OverviewCache` uses in place of four calls whenever Decision 2 says it
applies. Four layers, each testable and committable on its own:

1. **Concept plumbing.** Registration, presets, the contract type, the path decision, and the
   validated bundle fetch. It is provable with a project-supplied bundle command, with no GitHub
   involved.
2. **The GitHub script.** One `gh api graphql` request, mapped into the contract, checked against
   a fake `gh` and once against real GitHub. This is the highest-risk artifact, so it gets its own
   phase.
3. **The cache path.** `OverviewCache` takes the bundle path, with the #1645 machinery and the
   adaptive oldest-issue slice. The TTL constants move to a new overview-budget module. This
   delivers the acceptance: one call per workspace per refresh window.
4. **Projection and doctor.** `projectHourlyForgeCalls` and the informational doctor line.

All code is in `packages/codev` (codev-core), plus documentation. `OverviewData` and every
consumer (dashboard, cloud UI, VS Code) are untouched.

### A deviation for the architect to rule on

Spec Test Scenario 12 gives Linear's projection as `gh` 26/66 and `linear` 26/66, counting only
the four list concepts. The spec's own success criterion (added in its round 2) says the
projection covers **every** overview call, `user-identity` included, **per budget**. Linear's
`user-identity` script runs `curl`, which keys to the provider budget (`linear`), so it lands in
the same row. The plan therefore expects `linear` **27/67** (and `gh` 26/66). The plan follows the
success criterion over the scenario's arithmetic, and says so here.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "bundle_concept", "title": "overview-bundle concept plumbing: registry, presets, contract type, path decision, validated fetch"},
    {"id": "github_bundle_script", "title": "GitHub overview-bundle script: one GraphQL request mapped to the contract, live-checked"},
    {"id": "bundle_cache_path", "title": "OverviewCache bundle path with adaptive oldest-issue slice; TTLs in overview-budget"},
    {"id": "budget_projection_doctor", "title": "projectHourlyForgeCalls and the codev doctor overview line"}
  ]
}
```

## Phase Breakdown

### Phase 1: Concept plumbing (`bundle_concept`)

**Dependencies**: None

#### Objective

`overview-bundle` becomes a known concept, resolving correctly on every provider. The path
decision exists. `fetchForOverview` can run any bundle command and accepts its output only when it
matches the contract exactly. Tower does not use it yet, and the GitHub default script does not
exist yet: on GitHub the concept resolves to a path that Phase 2 fills. Between the two commits, `codev doctor` would list that script as missing and count one
executable warning (`extractExecutable` returns the absolute path); nothing else reads it.

#### Files to Create / Modify

- `packages/codev/src/lib/forge.ts`
  - Add `'overview-bundle'` to `KNOWN_CONCEPTS`.
  - Disable it explicitly in the gitlab, gitea, linear and jira presets (their
    `buildPresetFromScripts` disabled lists). A preset with no script falls through to the GitHub
    default.
  - New export `OVERVIEW_BUNDLE_CONSTITUENTS` (`pr-list`, `issue-list`, `recently-closed`,
    `recently-merged`).
  - New pure export `resolveOverviewPath(forgeConfig)`. It returns `{ mode: 'bundle' }` or
    `{ mode: 'four-calls', reason, calls }`, where `calls` is the number of constituents not
    disabled. Decision 2, in order:
    1. `forgeConfig['overview-bundle']` is a string → bundle;
    2. the bundle resolves to `null` → four calls, with the reason
       `overview-bundle disabled in project config` or
       `overview-bundle not implemented by provider <p>`;
    3. any constituent key is present in `forgeConfig` → four calls, with the reason
       `<concept> customised in project config`;
    4. otherwise → bundle.
- `packages/codev/src/lib/forge-contracts.ts`: the `OverviewBundleResult` interface. Its doc
  comment carries the inputs table and the totals-blind rule from the spec.
- `packages/codev/src/lib/github.ts`
  - `OverviewConcept` gains `'overview-bundle'`.
  - `fetchForOverview(concept, cwd, options?)`. For the bundle it takes
    `{ includeOldestIssues?: boolean }` and passes `CODEV_SINCE_DATE` (`sinceTimestamp24h()`) and
    `CODEV_INCLUDE_OLDEST_ISSUES` (`true`/`false`). Its output goes through `parseOverviewBundle`.
  - New export `parseOverviewBundle(data)`. Item-level, fail-fast validation of the whole
    contract:
    - the top level is a plain object with all five keys;
    - `openIssueCount` is a non-negative integer;
    - every `prs` item has the `PrListItem` required fields with their types (`number` a number;
      `title`, `url`, `reviewDecision`, `body`, `createdAt` strings; `reviewRequests` an array of
      strings; `isDraft` a boolean);
    - every `issues` and `recentlyClosed` item has `IssueListItem`'s required fields (`number` a
      number or string; `title` and `url` strings; `labels` an array of `{name: string}`), and
      `recentlyClosed` items also have a string `closedAt`;
    - every `recentlyMerged` item has `MergedPrItem`'s required fields (`number`; `title`,
      `body`, `createdAt`, `mergedAt`, `headRefName` strings);
    - optional fields (`author`, `assignees`, `createdAt` on issues, `url` on merged PRs) are
      type-checked when present.

    Any violation returns `{ data: null, error }`. `error.kind = 'contract'` is a new optional
    structured field on `ForgeCommandError`, and `error.message` =
    `overview-bundle output does not match its contract: <path> <problem>`, for example
    `issues[3].number is not a number`. The message is **structural only**: it never echoes a
    payload value, so an issue titled "rate limit exceeded" cannot reach `isRateLimitError`.
    `error.stderr` is empty. A valid bundle has `withinLast24h` applied to its two windows.
  - New export `overviewPath(cwd)`: `resolveOverviewPath(loadForgeConfig(cwd))`. A config that
    fails to load is treated as `null`, as `resolveForgeBackend` treats it.
- `packages/codev/src/__tests__/forge-windows-launcher.test.ts`: add `'overview-bundle'` to its
  hardcoded `CONCEPTS` list, so it keeps covering every concept.
- Docs:
  - `codev/resources/commands/forge.md`: the concept row and an "Overview bundle" subsection
    (contract tables, provider matrix, how to disable or replace it).
  - `.claude/skills/forge/SKILL.md` and `.codex/skills/forge/SKILL.md`: the concept row (twins
    byte-identical).
  - `codev/resources/arch.md` (line ~2289): the concept list. It is stale in two ways: it says
    "18", and it is missing `commit-checks` and `workflow-runs` (Spec 1951). It is rewritten as
    the full 21, `overview-bundle` included.
- Tests:
  - `src/__tests__/forge.test.ts`:
    - the concept counts 20 → 21;
    - the preset matrix (null on gitlab, gitea, linear and jira; the github script path on
      github and default);
    - the full `resolveOverviewPath` table, with reasons and `calls`, including gitlab plus an
      explicit bundle → bundle, and `recently-merged: null` → four calls with `calls: 3`.
  - `src/__tests__/doctor.test.ts`: add `overview-bundle` to the mocked concept list, and change
    its "All 20 concepts" comment to 21.
  - New `src/__tests__/spec-2017-overview-bundle-parse.test.ts`:
    - a valid bundle passes, with the 24 h filter applied;
    - each violation is rejected with a structural message: not an object, a missing key, a
      non-array section, `issues: [null]`, a PR missing `reviewRequests`, a PR whose `isDraft`
      is a string, a closed item without `closedAt`, a merged item without `headRefName`,
      `openIssueCount` missing, negative, or fractional;
    - a payload containing "API rate limit exceeded" in a title yields a message without that
      text.
  - New `src/__tests__/spec-2017-overview-bundle-fetch.test.ts`. `fetchForOverview` runs against
    a workspace whose `.codev/config.json` sets `overview-bundle` to a stub script, which echoes
    its env into the fixture it prints. It asserts:
    - `CODEV_SINCE_DATE` is ~24 h ago;
    - `CODEV_INCLUDE_OLDEST_ISSUES` is `false` or `true` per the option;
    - a stub that exits 1 returns its stderr in `error.stderr`.

#### Deliverables

- [ ] The concept is registered and disabled on the four non-GitHub presets.
- [ ] `OverviewBundleResult`.
- [ ] `resolveOverviewPath` / `overviewPath`.
- [ ] `fetchForOverview('overview-bundle', …)` with item-level validation and the 24 h filter.
- [ ] Concept documentation.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The tests above pass, along with the existing forge suites (builtin-resolution, exec bit,
      jira, gitea, Windows launcher).
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass in `packages/codev`.

#### Test Plan

- Unit: the resolution table and the validator.
- Integration: the real forge executor running a project-supplied bundle stub.

### Phase 2: GitHub bundle script (`github_bundle_script`)

**Dependencies**: Phase 1 (contract, validator, fetch wiring)

#### Objective

The GitHub default answers the contract from one `gh api graphql` request. It is proven against a
fake `gh`, and once against real GitHub, before Tower depends on it.

#### Files to Create / Modify

- `packages/codev/scripts/forge/github/overview-bundle.sh` (new, mode 0755,
  `# forge-executable: gh`).
  - It fails with exit 2 and a message naming `CODEV_SINCE_DATE` when that is empty.
  - **Request**: `gh api graphql` with these fields:
    - `-F owner='{owner}' -F name='{repo}'`;
    - `-F tail=<true|false>` from `CODEV_INCLUDE_OLDEST_ISSUES` (default `true`; any value but
      `false` means `true`);
    - `-F closedQuery="repo:{owner}/{repo} is:issue is:closed closed:>$CODEV_SINCE_DATE sort:updated-desc"`;
    - `-F mergedQuery="repo:{owner}/{repo} is:pr is:merged merged:>$CODEV_SINCE_DATE sort:updated-desc"`.

    Search returns relevance order by default. With the 100-item cap, `sort:updated-desc` keeps
    the most recently closed or merged items when a window overflows: closing or merging updates
    an item, and issue search has no `closed` sort key. Tower re-sorts by `closedAt` anyway. The
    live check confirms GitHub accepts the qualifier;
    - `-f query=…`.

    `-F` is needed so gh fills the placeholders, which it does only in typed fields.
  - **Query**: exactly this. It was validated against GitHub's schema on 2026-11-29 with a
    `rateLimit(dryRun: true)` probe, which costs 5 points with `tail=true` and 3 with `false`.
    The search connections are unions, so every field sits inside an inline fragment. Team
    reviewers carry no `login`, so they drop out, as `pr-list.sh` drops them.

    ```graphql
    query OverviewBundle($owner: String!, $name: String!, $tail: Boolean!, $closedQuery: String!, $mergedQuery: String!) {
      repository(owner: $owner, name: $name) {
        pullRequests(states: OPEN, first: 30, orderBy: {field: CREATED_AT, direction: DESC}) {
          nodes {
            number title url reviewDecision body createdAt isDraft
            author { login }
            reviewRequests(first: 100) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } } } }
          }
        }
        newest: issues(states: OPEN, first: 100, orderBy: {field: CREATED_AT, direction: DESC}) {
          totalCount
          nodes { ...OverviewIssue }
        }
        oldest: issues(states: OPEN, last: 100, orderBy: {field: CREATED_AT, direction: DESC}) @include(if: $tail) {
          nodes { ...OverviewIssue }
        }
      }
      closed: search(type: ISSUE, query: $closedQuery, first: 100) {
        nodes { ... on Issue { number title url createdAt closedAt labels(first: 100) { nodes { name } } } }
      }
      merged: search(type: ISSUE, query: $mergedQuery, first: 100) {
        nodes { ... on PullRequest { number title url body createdAt mergedAt headRefName } }
      }
    }
    fragment OverviewIssue on Issue {
      number title url createdAt
      author { login }
      labels(first: 100) { nodes { name } }
      assignees(first: 100) { nodes { login } }
    }
    ```

  - **Mapping**: `out="$(gh …)" || exit 1` (gh's stderr passes through; no `gh | jq` pipe, #1645
    A4), then `printf '%s' "$out" | jq '<map>'`:
    - `prs`:
      - `reviewRequests` = `[.reviewRequests.nodes[].requestedReviewer.login // empty]`;
      - `reviewDecision // ""` (gh's own rendering of null);
      - `author` = `{login}` when non-null, otherwise omitted.
    - `issues`:
      - newest, then the oldest nodes whose `number` is not among the newest. `last:` on a
        DESC ordering returns DESC, so the result stays newest-first;
      - with `tail=false` the `oldest` key is **absent** from the response, not empty. The
        mapping reads `(.repository.oldest.nodes // [])`;
      - `labels` → `[{name}]`, `assignees` → `[{login}]`, author as above.
    - `openIssueCount` = `.newest.totalCount`.
    - `recentlyClosed` and `recentlyMerged` are the search nodes, reshaped the same way. Empty
      nodes (a non-matching union member) are dropped.
- Tests: new `src/__tests__/spec-2017-overview-bundle-script.test.ts`, gated like
  `bugfix-1137-gitea-tea-api.test.ts` with `describe.skipIf(!jqAvailable)` (the same `hasJq()`
  probe), since it is a script test that needs the real `jq` on the run path. It runs the real
  script
  through `executeForgeCommandDetailed('overview-bundle', …)` with a fake `gh` on PATH, which
  records its argv and prints a canned GraphQL response per case. It asserts:
  - the argv: `api graphql`; `tail=false` when told and `tail=true` by default; the placeholder
    fields and the since date inside both search strings;
  - the mapping (spec scenario 7): reviewer logins flattened and a team dropped; a null
    `reviewDecision` → `""`; a null author → no `author` key; 150 open issues with overlapping
    slices → 150 unique, newest-first; `openIssueCount`;
  - the mapped output passes `parseOverviewBundle`, both for a `tail=true` response and for a
    `tail=false` response with no `oldest` key, which keeps the script and validator
    consistent;
  - a missing `CODEV_SINCE_DATE` → non-zero exit, and the fake `gh` is never called;
  - a fake `gh` that prints partial data plus `errors` and exits 1 → non-zero exit, with its
    stderr in `error.stderr`.
- Docs: the forge.md overview-bundle subsection gains the GitHub implementation notes (one
  request, 3 or 5 points, `ISSUE` search type).

#### Deliverables

- [ ] The GitHub script.
- [ ] The script tests.
- [ ] Live check part 1.

#### Acceptance Criteria

- [ ] The script tests pass, and so do the builtin-resolution and exec-bit suites (which cover the
      new script automatically).
- [ ] **Live check, part 1 (spec)**: on this checkout, run the script with and without the oldest
      slice. Each output passes `parseOverviewBundle`. The item counts, `openIssueCount` and the
      wall-clock time are recorded in the thread, next to the four existing scripts' wall-clock
      times. `rate_limit` is checked first, and the check is postponed if under 500 remain.
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass in `packages/codev`.

#### Test Plan

- Script-level against a fake `gh`, with the system `jq`, as production uses.
- Manual live run (about 8 points).

### Phase 3: OverviewCache bundle path (`bundle_cache_path`)

**Dependencies**: Phases 1 and 2

#### Objective

Tower makes one forge call per workspace per refresh window on GitHub. The #1645 spend invariants
hold on both paths, and the TTLs live in one place.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/overview-budget.ts` (new):
  - `LIST_TTL_MS` (180 s), `SEARCH_TTL_MS` (600 s), `USER_TTL_MS` (3,600 s) and
    `INVALIDATE_DEBOUNCE_MS` (60 s), moved out of `overview.ts` with unchanged values;
  - a **new** `OLDEST_SLICE_THRESHOLD` (100).

  Phase 4 adds the projection here.
- `packages/codev/src/agent-farm/servers/overview.ts`
  - Imports the constants.
  - `getOverview` calls `overviewPath(workspaceRoot)` once per poll.
  - **Bundle path**:
    - `cachedFetch` on a new `bundleCache` (`'overview-bundle'`, `LIST_TTL_MS`,
      `listCache = true`). Invalidation, failure windows, suspension and single-flight
      (`<cwd>:overview-bundle`) apply unchanged;
    - the outcome fans out into four `FetchOutcome`s sharing `rateLimitedUntil`, `backend` and
      the failure description, so `forgeStatus`, `forgeResetAt`, `errors` and the section
      processing below are unchanged;
    - `user-identity` is fetched as today.
  - **Four-call path**: the existing five `cachedFetch` calls, untouched.
  - **Adaptive slice**:
    - a per-workspace `openIssueCounts` map, set only from a non-null bundle result;
    - the dispatch passes `includeOldestIssues = !(known && count ≤ OLDEST_SLICE_THRESHOLD)`;
    - `cachedFetch`/`dispatch` gain an optional `fetchOptions` argument passed through to
      `fetchForOverview`.
  - **Failure description**:
    - `CacheEntry` gains an optional `contractError` flag, set from the structured
      `error.kind === 'contract'`, never by matching message text, so rewording the message
      cannot silently restore "gh CLI unavailable";
    - `FetchOutcome` carries it;
    - `describeMissing` reports `overview-bundle output did not match its contract — <what>
      unavailable`, never "gh CLI unavailable", for that case, on the dispatching poll and on
      every cached read after it.
  - The rate-limit detection input is unchanged (`stderr` + `message`). The validator's message
    is structural, so it cannot match.
- Tests:
  - `src/agent-farm/__tests__/overview.test.ts`: its `github.js` mock adds
    `overviewPath: () => ({ mode: 'four-calls', reason: 'test', calls: 4 })`, keeping its 62
    tests on the per-concept mocks they were written for.
  - `src/agent-farm/__tests__/overview-rate-limit.test.ts`:
    - a `pinFourCalls(dir)` helper writes `{"forge":{"overview-bundle":null}}` into **every
      workspace the suite polls**: `tmpDir` in `beforeEach`, and the sustained-invalidation
      test's `tmpDir/a` and `tmpDir/b`. Forge config does not inherit from parent directories,
      so each needs its own;
    - the Linear test's config disables the bundle through the preset;
    - the fake behaviour map gains a default `overview-bundle` entry that **records** the call
      (and returns an ok bundle). A suite-wide `afterEach` asserts zero `overview-bundle` calls.
      A throw would not fail loudly: `dispatch` catches it and caches it as a failure;
    - the Linear test's `fs.mkdirSync(tmpDir/.codev)` becomes `{ recursive: true }`, since the
      pin has already created it;
    - assertions are unchanged.
  - `src/agent-farm/__tests__/bugfix-1645-gh-quota.test.ts`:
    - the existing test's workspace gets the `overview-bundle: null` config, and its absolute
      counts (5, then 9) are untouched. It also asserts that no `api graphql` line appears in
      its spawns, so a missed pin cannot pass;
    - the new bundle-path test is in its own `describe`, after it, with its own config-less
      workspace, and counts by **delta** from the log length at its start: 2 (one
      `api graphql`, one `api user`), then +1 after the 15 min fallback. It cannot disturb the
      existing absolute counts whatever order the tests run in.
  - New `src/agent-farm/__tests__/spec-2017-overview-bundle-path.test.ts`. It mocks
    `fetchForOverview`/`overviewBackend` as the rate-limit suite does, with the real
    `overviewPath`. It covers:
    - one bundle per refresh, and no constituent calls;
    - the sections built from a bundle fixture: PR mapping, backlog derivation, recently-closed
      `prUrl` enrichment and newest-first sort. These re-cover the forge-data scenarios that
      `overview.test.ts` now runs only on four calls;
    - 40 rate-limited polls → one bundle, then zero until reset; `forgeStatus`, `forgeResetAt`
      and the error naming `gh`;
    - one simulated hour → 20 bundles;
    - invalidation every second for 300 s on two workspaces → ≤ 1 + 5 each, with A not
      suppressing B;
    - two pollers plus a mid-flight invalidation → one bundle;
    - an identity success inside a bundle suspension → still suspended; an identity rate limit
      → the bundle is not suspended;
    - `invalidate()` clears neither the suspension nor a cached failure;
    - a contract violation → `unavailable`, the contract message on this poll and the next
      cached poll, no constituent calls, and the escalating window;
    - adaptive slice: the first fetch includes it; 80 → the next omits it; 150 → the next
      includes it; a failure leaves the count unchanged;
    - path selection through `getOverview` with real config files: gitlab, gitea, linear and
      jira → four calls; `overview-bundle: null` → four calls; an `issue-list` override → four
      calls; an explicit bundle plus a constituent override → bundle; gitlab plus an explicit
      bundle → bundle.

#### Deliverables

- [ ] The overview-budget module (constants).
- [ ] The `OverviewCache` bundle path with the adaptive slice and the contract-failure text.
- [ ] The existing suites pinned to four calls.
- [ ] The new bundle-path suite and the real-`gh` bundle test.

#### Acceptance Criteria

- [ ] Every new invariant test is **verified to fail with its guard removed**:
  - the bundle single-flight;
  - the debounce;
  - the REST budget split;
  - the suspension check;
  - invalidation not clearing failures;
  - the validation gate;
  - the adaptive-slice condition;
  - the path decision;
  - the contract-failure text.

  Each check runs on a clean, pushed tree (#1645 G43–45), with the file restored from the
  committed SHA. The results are recorded in the thread.
- [ ] **Live check, part 2 (spec)**: `getOverview` against this repo on the bundle path and on
      the four-call path (the latter via `overview-bundle: null` in a temp config copy), within
      one minute, from a one-off `tsx` invocation, never a Tower. `pendingPRs`, `recentlyClosed`
      and `backlog` must match, apart from the two documented differences. The result and both
      wall-clock times are recorded in the thread.
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass in `packages/codev`.

#### Test Plan

- Unit and integration with a mocked forge layer.
- Integration with the real cache, forge layer, shipped script and a fake `gh`.
- The manual live comparison.

### Phase 4: Spend projection and doctor line (`budget_projection_doctor`)

**Dependencies**: Phase 3 (the constants live in overview-budget), Phase 1 (the path decision)

#### Objective

`projectHourlyForgeCalls` reports, from the cache's own constants, the overview's calls per hour
per watched workspace (floor and ceiling, per budget). `codev doctor` shows it with the path in
effect, never as a warning.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/overview-budget.ts`
  - Pure `projectHourlyForgeCalls(plan)`. `plan` is one of:
    - `{ mode: 'bundle', bundleBudget, identityBudget }`;
    - `{ mode: 'four-calls', budgets: Record<constituent | 'user-identity', string | null> }`.

    Each budget is from `budgetKeyFor`; `null` means disabled. It returns
    `Array<{ budget, floor, ceiling }>` in calls per hour, rows merged by budget and sorted:
    - each list fetch (bundle, `pr-list`, `issue-list`): floor `3600 / LIST_TTL`, ceiling
      `3600 / INVALIDATE_DEBOUNCE`;
    - searches: `3600 / SEARCH_TTL` for both;
    - identity: `3600 / USER_TTL` for both.
  - `overviewSpendFor(workspaceRoot)` resolves `overviewPath`, plus each concept's backend
    (`resolveForgeBackend` + `budgetKeyFor`), and returns `{ path, rows }`.
- `packages/codev/src/commands/doctor.ts`
  - In the Forge Concepts section, after the concept table, one informational (`○`) line:
    - `overview  bundle path (overview-bundle) · per watched workspace: gh 20–60/h, gh REST 1–1/h`;
    - or `overview  four-call path, <N> concepts (<reason>) · per watched workspace: …`, where
      `N` = `path.calls`, so a disabled constituent is never counted.

    It never says "calls per refresh": on the four-call path the two searches do not refetch on
    every list refresh, so that phrasing would overstate spend (#1645 pitfalls 33–36). The
    projection's floor–ceiling rates are the only spend figure shown, and every budget renders
    uniformly as `floor–ceiling/h`, even when equal. Budget labels: `gh:rest` → `gh REST`, others
    as-is. No change to `warnings` or
    `warningDetails`.
  - Fix the two stale "all 18 concepts" comments (lines ~1695 and ~1713).
- Tests:
  - New `src/agent-farm/__tests__/spec-2017-overview-budget.test.ts`:
    - bundle: `gh` 20/60 and `gh:rest` 1/1;
    - four calls: `gh` 52/132 and `gh:rest` 1/1;
    - `recently-merged: null`: `gh` 46/126;
    - Linear: `gh` 26/66 and `linear` 27/67 (see the deviation note above). The test carries a
      comment explaining why identity lands on `linear`: `linear/user-identity.sh` declares
      `# forge-executable: curl`, `curl` is in `GENERIC_TRANSPORTS`, and a generic transport keys
      to the provider. This keeps the figure from being "corrected" back to scenario 12's
      26/66;
    - `overviewSpendFor` against real config files for github, linear and gitlab;
    - a check that the projection reads the exported constants.
  - `src/__tests__/doctor.test.ts`: `vi.mock('../agent-farm/servers/overview-budget.js')` with a
    stubbed `overviewSpendFor` returning fixed rows, so doctor's rendering tests do not depend on
    forge internals (its existing non-spreading `lib/forge.js` mock stays as it is). It asserts:
    - the bundle-path line;
    - the four-call line with `N` and the reason;
    - an identical warning count with and without the line.
- Docs: forge.md's overview-bundle subsection gains a short "spend" paragraph pointing to the
  doctor line.

#### Deliverables

- [ ] `projectHourlyForgeCalls`, `overviewSpendFor`.
- [ ] The doctor line.
- [ ] The stale comments fixed.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The projection values are as listed above (the spec's criterion, plus the Linear deviation
      stated at the top).
- [ ] `codev doctor`, run from this worktree's build, prints the line on this repo (bundle path)
      and in a temp repo configured for gitlab (four-call path), with an unchanged warning count.
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass in `packages/codev`.

#### Test Plan

- Unit: the projection matrix.
- Doctor rendering through the existing harness, with the budget module mocked.
- Manual doctor runs.

## Live checks and the base-only rule

The architect's standing rule forbids viewing other pull requests or branches. Live checks parts 1
and 2 necessarily fetch this repo's open and recently merged PRs, and one of those may be another
attempt at this issue. So both checks compare results **in code** and print only counts,
`openIssueCount`, equality verdicts and wall-clock times. They never print titles, bodies or
branch names. A mismatch is reported by item number and field name.

## Review phase notes (not a plan phase)

- The PR body carries `Closes #2017`. It also says #1647 asks for the same change, and leaves its
  closure to the architect.
- Windows: the PR adds a forge shell script. Per CLAUDE.md, dispatch
  `gh workflow run windows.yml --ref builder/task-LLc6 -f purpose='overview-bundle forge script' -f suites=true`
  and link the run in the PR. This touches only this branch; I ask the architect first if the
  base-only rule makes it doubtful.
- The review records both live checks, the revert-check results, the Linear deviation, and any
  other deviations.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Pinning the 62 `overview.test.ts` tests to four calls hides a bundle-path regression in their scenarios | Medium | Medium | The bundle suite re-covers the forge-data-dependent section processing from a bundle fixture |
| The fake-`gh` script test passes while real gh differs (placeholders, `@include`, union fragments, error exit) | Medium | High | Live check part 1 closes Phase 2, before Tower uses the bundle |
| The validator and the script disagree on the contract | Low | Medium | The script test feeds its mapped output through `parseOverviewBundle` |
| A revert-based vacuity check destroys uncommitted work (#1645 G43–45) | Low | High | Only on a clean, pushed tree; restore from the committed SHA; `git status` after |
| The CMAP lane writes to the worktree (#1649) | Low | Medium | Commit before each consult; `git status` after each lane |
| The live checks spend quota near the limit | Low | Low | About 8 + 15 points; check `rate_limit` first, postpone under 500 |
| The doctor projection is read as a budget warning | Low | Low | Calls only, floor–ceiling together, `○` marker, no threshold; tested |

## Documentation Updates

- `codev/resources/commands/forge.md`: the concept row and an overview-bundle subsection (contract,
  providers, disabling or replacing, the GitHub implementation, spend).
- `.claude/skills/forge/SKILL.md` and `.codex/skills/forge/SKILL.md`: the concept row (twins kept
  identical).
- `codev/resources/arch.md`: the full concept list (21, adding the missing `commit-checks` and
  `workflow-runs`), plus a short note on the overview's two paths and where the TTLs live.
  Routed at Review per the hot/cold rules.
