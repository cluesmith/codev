# Specification: One forge call per workspace for the Tower overview

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue: #2017 (follow-up to #1645; same goal as #1647, which is still open). Refs #1641, #1629.

## Problem Statement

Tower's overview (the Work view of the dashboard, the cloud UI and the VS Code sidebar) shows,
for each workspace, its open PRs, its open-issue backlog, and the issues closed and PRs merged in
the last 24 hours. On GitHub every one of those four sections is a separate forge command, and
each command is a separate `gh` process making its own GraphQL requests against the account's
shared 5,000-point/hour budget. That budget is shared with every builder's `gh` use (CMAP PR
reviews, `afx spawn`'s issue fetch, `gh pr merge`), so overview spend competes directly with real
work. #1645 showed the cost of losing that race: when the budget is gone, builders cannot review or
merge and the dashboard times out.

#1645 removed the runaway (cached failures, rate-limit suspension, single-flight, longer TTLs). It
deliberately left out the structural fix: all four sections ask the same repository for
overlapping data, and one GraphQL request can return all four. This spec makes that change. It is
not a one-file fix, because it adds a forge concept that ships to adopters, and every non-GitHub
forge and every customised project must keep working.

Who is affected: everyone running Tower against a GitHub workspace, and above all a machine with
many watched workspaces on one account (the measured incident machine had 13).

## Current State

`OverviewCache` (Tower) builds each workspace's overview from five forge concepts. Four of them
draw on the GitHub GraphQL budget:

| concept | GitHub command | cache TTL | GraphQL requests per call | points per call (measured) |
|---|---|---|---|---|
| `pr-list` | `gh pr list --json …` (gh default: newest 30 open) | 180 s | 1 | 1 |
| `issue-list` | `gh issue list --limit 200 --json …` | 180 s | 1 page per 100 open issues, max 2 | 2 per page |
| `recently-closed` | `gh issue list --state closed --search 'closed:>T' --limit 1000` | 600 s | 1 page per 100 results | 1 |
| `recently-merged` | `gh pr list --state merged --search 'merged:>T' --limit 1000` | 600 s | 1 page per 100 results | 1 |
| `user-identity` | `gh api user` (REST, a separate budget) | 3600 s | — | — |

The points were measured on 2026-11-29 against `cluesmith/codev` (434 open issues, 7 open PRs),
both with `rateLimit(dryRun: true)` on gh's own queries (captured with `GH_DEBUG=api`) and from the
charged `rateLimit.cost` of real requests. They follow GitHub's published cost model:
- every connection counts one request per parent node it can return;
- a request's total is divided by 100 and rounded;
- the minimum is 1 point per request.

| query | requests counted | points |
|---|---|---|
| `pr-list`: 30 PRs, each with `reviewRequests` | 1 + 30 = 31 | 1 (minimum) |
| `issue-list` page: 100 issues, each with `labels` and `assignees` | 1 + 100 + 100 = 201 | 2 |
| `recently-closed` page: 100 issues, each with `labels` | 1 + 100 = 101 | 1 |
| `recently-merged` page: 100 PRs, no nested connection | 1 | 1 (minimum) |

Spend for one watched GitHub workspace today, from those TTLs. The two open lists refetch at most
once per 60 s under invalidation; the searches never do.

| | calls/h | points/h, ≤ 100 open issues | points/h, > 100 open issues |
|---|---|---|---|
| steady state (TTLs only) | 52 | 72 | 112 |
| ceiling (invalidated every minute) | 132 | 192 | 312 |

At 13 watched workspaces that is 676 calls/h in steady state, and 936–1,456 points/h
(19–29 % of the budget).

Other facts that bound the change:

- `issue-list` returns the **newest 200** open issues. One GraphQL connection returns at most 100
  nodes, so the 200 cannot come from one request. `cluesmith/codev` has 434 open issues, and today
  its backlog shows #1542–#2017 (everything created since 2026-08-22).
- Non-GitHub presets map these concepts to their own CLIs (`glab`, `tea`, `linear`, `acli`). A
  concept with no preset script **falls through to the GitHub default**, so a new concept must be
  explicitly disabled on every preset that does not implement it.
- Projects override or disable individual concepts in `.codev/config.json` (`"issue-list": "…"`,
  `"recently-merged": null`). The overview must honour those choices.
- The #1645 invariants are pinned by tests and must not regress: a failure is cached with a
  window that escalates per elapsed window (60 s → 15 min); a rate-limit error suspends the
  *resolved backend's budget* (`gh`, never the provider name) until reset; a REST success or
  failure never touches the GraphQL suspension; single-flight per workspace and fetch;
  `invalidate()` marks only the open lists stale, at most once per 60 s, and never clears a
  suspension or a cached failure; `forgeStatus` accounts for every forge-backed section; degraded
  text names the real backend.
- The issue's acceptance names `servers/overview-budget.ts` / `projectHourlyForgeCalls` and a
  `codev doctor` spend report. **None of these exist on `main`.** They were part of PR #1646,
  which was closed unmerged, and the #1645 rebuild explicitly left the doctor budget check out.
  The architect has decided this project creates them (see Decision 7).
- GitHub's REST *search* resource is limited to 30 requests per minute, not 5,000 per hour
  (measured `{"limit":30,"remaining":30}`), so moving the searches to REST buys nothing. The
  issue rules this out.

## Desired State

On a GitHub workspace with no forge customisation, Tower fetches the four overview sections with
**one** forge command per refresh window. That command is a single `gh api graphql` request that
returns open PRs, open issues, and both 24-hour windows. The overview payload keeps its shape,
`forgeStatus` and degraded-mode text included. Consumers (dashboard, cloud UI, VS Code) need no
change.

- **A new forge concept, `overview-bundle`**, with the composite contract below. The contract is declared as a contract type beside the existing concept contracts. The GitHub preset
  implements it; the gitlab, gitea, linear and jira presets disable it explicitly.
- **The four-call path stays as it is**, and is used whenever the bundle does not apply:
  - a provider whose preset does not implement the bundle (gitlab, gitea, linear, jira), unless
    the project supplies its own `overview-bundle` command;
  - a project that disables `overview-bundle`;
  - a project that has customised any of the four constituent concepts without supplying its own
    bundle (Decision 2).
- **Spend on the bundle path**, per watched workspace:

  | | calls/h | points/h, ≤ 100 open issues | points/h, > 100 open issues |
  |---|---|---|---|
  | steady state | 20 (was 52) | 60 (was 72) | 100 (was 112) |
  | ceiling (invalidated every minute) | 60 (was 132) | 180 (was 192) | 300 (was 312) |

  At 13 watched workspaces the steady state is 260 calls/h and 780–1,300 points/h (16–26 %).
  GraphQL cost depends only on the query's shape, never on the data returned, so these figures
  are fixed per query. The bundle's costs, in the same model as the Current State table:
  - 30 PRs (31 requests), plus the newest 100 issues (201), plus the closed window (101), plus the
    merged window (1): 334 requests, **3 points**;
  - adding the oldest 100 issues (another 201): 535 requests, **5 points**.

  Both figures were confirmed as the charged `rateLimit.cost` of real requests on 2026-11-29. The
  searches are cheaper inside the bundle than as separate calls because the per-call minimum of 1
  point no longer applies to each of them. `user-identity` keeps its own 1 call/h on the REST
  budget on both paths.
- **Net, at the 180 s window.** Calls fall 62 %, from 52 to 20 per hour. That is the issue's
  acceptance, and #1645's measure: each call is a `gh` process Tower spawns. GraphQL points fall
  only 11–17 %: 72 → 60 per hour for a repo with ≤ 100 open issues, and 112 → 100 above that.
  The points saving is modest because today the two searches refresh every 600 s, and the bundle
  refreshes them every 180 s. The refresh window is the lever for points (Decision 4).
- **Rates and counts.** Every figure in this spec is a rate in calls per hour. A test that counts
  fetches over an interval also sees the initial fetch. Under constant invalidation it counts one
  initial fetch plus at most one per 60 s: at most 1 + 5 over 300 s, which is a rate of 60/h.
- **A spend projection module** owns the overview refresh constants (the TTLs and the
  invalidation debounce) that `OverviewCache` uses, so the projection cannot drift from what
  Tower does. Its `projectHourlyForgeCalls` covers every forge call the overview makes,
  `user-identity` included, for the path in effect. It gives calls per hour per watched workspace,
  as a steady-state floor and an under-churn ceiling, for each budget the calls spend: `gh`
  GraphQL, `gh` REST, `glab`, `linear` and so on.
- **`codev doctor`** lists `overview-bundle` in its concept table (as it does every concept) and
  adds one informational line for the workspace. The line names the overview path in effect, the
  reason when it is the four-call path, and the projected calls per hour (floor–ceiling, per
  budget). It never warns (Decision 7).

### The `overview-bundle` contract

An adopter who writes their own bundle needs exactly this.

**Inputs** (environment variables, as for every concept):

| variable | required | meaning |
|---|---|---|
| `CODEV_SINCE_DATE` | yes | ISO-8601 instant. `recentlyClosed` and `recentlyMerged` hold what was closed or merged after it. A script run without it exits non-zero. |
| `CODEV_INCLUDE_OLDEST_ISSUES` | no; `true` or `false`, default `true` | `false` permits the script to return only the newest slice of open issues (Decision 1). A script may ignore it, since returning everything is always correct. |

**Output**: one JSON object on stdout. Every key is required.

| key | type | meaning |
|---|---|---|
| `prs` | `PrListItem[]` | open PRs, newest first |
| `issues` | `IssueListItem[]` | open issues, newest first, no duplicates |
| `openIssueCount` | non-negative integer | the total number of open issues on the forge; it may exceed `issues.length`. A forge that cannot know the total reports `issues.length` and must ignore `CODEV_INCLUDE_OLDEST_ISSUES`. |
| `recentlyClosed` | `IssueListItem[]`, each with `closedAt` | issues closed after `CODEV_SINCE_DATE` |
| `recentlyMerged` | `MergedPrItem[]` | PRs merged after `CODEV_SINCE_DATE` |

Tower treats any other output as a failed bundle, never as partial data. That covers a non-zero
exit, output that is not a JSON object, a missing key, a section that is not an array, and an
`openIssueCount` that is not a non-negative integer. Tower applies its 24-hour filter to the two
windows, as it does for the search concepts today.

What users see change:

- Nothing on the overview for a workspace with ≤ 200 open issues. The only exception is a moment
  when the open count first rises above 100 (Decision 1).
- **A workspace with more than 200 open issues** (this one has 434) shows a different set of 200.
  Today it shows the **newest 200**. After this change it shows the **newest 100 and the oldest
  100**. For `cluesmith/codev` on 2026-11-29:
  - shown today: #1542–#2017, everything created since 2026-08-22;
  - shown after: #1752–#2017 (created since 2026-09-29) and #457–#1080 (created 2026-02-20 to
    2026-06-19);
  - newly hidden: the open issues created between 2026-08-22 and 2026-09-29 (ranks 101–200 by age);
  - newly shown: the 100 oldest open issues.

  The same slice feeds the dashboard and VS Code backlogs, and the builder-row title and `area`
  enrichment. A builder working on an issue from the hidden middle range shows its slug instead
  of the issue title, as a builder on an issue outside today's 200 already does.
- The 24-hour windows return at most 100 items each (today up to 1,000). The dashboard's
  "recently closed" list never approaches that.
- The two 24-hour windows refresh every 180 s instead of every 600 s, because they come with the
  bundle at no extra call.

## Success Criteria

- [ ] On a GitHub workspace with no forge customisation, one overview refresh spawns exactly
      **one** forge command for PRs, issues and both 24 h windows. `user-identity` keeps its own
      1 h schedule.
- [ ] 40 polls 2.5 s apart against a permanently rate-limited `gh` spawn exactly one bundle (plus
      the one REST identity call), then zero until the suspension lifts. The real cache, real forge
      layer and shipped script run against a fake `gh` on PATH.
- [ ] With no invalidation, a watched GitHub workspace issues one bundle per 180 s (20/h). With an
      invalidation every second, it issues the initial bundle plus at most one per 60 s (60/h):
      at most 1 + 5 over 300 s. One workspace's refresh never suppresses another's.
- [ ] The bundle's mapped output for a fixture GraphQL response equals, item for item, what the
      four concepts' contracts specify. Covered: reviewer logins flattened and team reviewers
      dropped; a null `reviewDecision` emitted as `""` as gh does; the newest and oldest slices
      deduplicated when the repo has between 101 and 199 open issues, in newest-first order; the
      24 h windows filtered to the last 24 h as today.
- [ ] A bundle request omits the oldest-issues slice when the previous bundle for that workspace
      reported ≤ 100 open issues, and includes it otherwise, including on the first fetch.
- [ ] gitlab, gitea, linear and jira workspaces take the four-call path and make the same calls
      they make today. The bundle's GitHub script never runs on them.
- [ ] `"overview-bundle": null` in a project's forge config gives the four-call path. Overriding
      or disabling any of `pr-list`, `issue-list`, `recently-closed`, `recently-merged` gives the
      four-call path. An explicit `overview-bundle` override is used as the bundle.
- [ ] A bundle that fails is a single cached failure with the #1645 escalating window. Failure
      means any output the contract does not allow: a non-zero exit, a GraphQL `errors` array
      (partial data included), a missing key, a section that is not an array, or a missing or
      invalid `openIssueCount`. All four sections then read as unavailable (`forgeStatus:
      'unavailable'`), and Tower does not retry through the four-call path. A rate-limit error
      suspends the `gh` budget exactly as a list concept's does.
- [ ] Every #1645 invariant listed under Current State holds on both paths, each pinned by a test
      that fails with its guard removed. The existing #1645 suite keeps its assertions and runs on
      the four-call path: its workspace disables `overview-bundle` explicitly, since a config-less
      workspace now takes the bundle path. A separate bundle-path suite pins each invariant once
      more. There is no parameterized double run.
- [ ] `projectHourlyForgeCalls` returns calls per hour (floor / ceiling) per budget:
      - bundle path on GitHub: `gh` GraphQL 20 / 60 and `gh` REST (`user-identity`) 1 / 1;
      - four-call path with all four enabled: `gh` GraphQL 52 / 132 and `gh` REST 1 / 1.

      A disabled constituent drops out of the four-call figure. The cache reads its TTLs from the
      same constants the projection uses.
- [ ] `codev doctor` shows `overview-bundle` in the concept table (default `gh` on GitHub;
      `disabled` on the other presets). It also prints the overview path, the reason for a
      four-call path, and the projection. It never adds a warning.
- [ ] The forge concept reference, the repo's forge skill (both twins) and `arch.md`'s concept
      list document the new concept and its contract.
- [ ] Checked once against real GitHub, with the results recorded in the review:
      - the shipped script, run on `cluesmith/codev` both with and without the oldest slice,
        returns output that satisfies the contract;
      - `getOverview` run on the bundle path and on the four-call path against that repo, within
        the same minute, yields the same `pendingPRs`, `recentlyClosed` and `backlog`. Two
        documented differences are allowed: the backlog above 200 open issues, and the 100-item
        cap on each 24 h window;
      - the bundle request's wall-clock time is recorded next to the four calls' times.

      After merge, the Verify phase checks the Work view in a browser against the installed
      Tower.
- [ ] `npm run build` and the unit suite (`npm test -- --exclude='**/e2e/**'`) pass in
      `packages/codev`.

## Constraints

- No Baked Decisions section in the issue. The issue's own correction is binding: no REST search.
- The forge abstraction is shipped to adopters. The new concept follows the existing concept
  conventions: an on-disk provider script, `CODEV_*` inputs, JSON on stdout, a non-zero exit on
  failure, and a `# forge-executable:` declaration where the first line is not the CLI.
- A concept script never pipes its CLI's output into another process unless it captures the CLI's
  exit status first (POSIX `sh` has no `pipefail`; #1645 pitfall A4).
- The overview payload type (`OverviewData`) and its consumers do not change.
- Server/client isolation (#1189) is untouched: everything here is in `codev-core`.
- No new runtime dependency.
- Fail fast: an unexpected bundle response is a failure, never partially used. A failed bundle
  is never retried through the four calls (Decision 3).
- #1650 (workspace-scoped invalidation), #1648 (manual escape from a suspension) and #1651
  (remaining `jq` pipes) stay out of scope.

## Assumptions

- `gh api graphql` fills `{owner}` and `{repo}` inside `-F` field values from the checkout's
  remotes, the same base-repo resolution `gh pr list` uses today. It exits 1 whenever the
  response carries `errors`, partial data included. Both were verified on 2026-11-29.
- GraphQL cost is computed from the query's `first`/`last` arguments and structure, and an
  `@include(if: false)` selection is not charged. Verified with the charged `rateLimit.cost` of
  real requests: 5 with the oldest slice, 3 without.
- The overview's needs stay as today's concept contracts describe. The bundle carries exactly the
  fields those contracts name, no more.
- GitHub Enterprise Server supports the GraphQL fields used. The bundle uses the long-standing
  `ISSUE` search type, not the newer `ISSUE_ADVANCED`. Neither is deprecated on github.com: the
  live schema was introspected on 2026-11-29 (`SearchType.ISSUE.isDeprecated: false`).

## Solution Approaches

### Approach 1: A new `overview-bundle` forge concept, chosen by forge-config resolution (recommended)

Add the concept to the known set with a composite contract. GitHub implements it with one
`gh api graphql` request that maps the response into the contract inside the script. Every other
preset disables it. `OverviewCache` picks the bundle path or the four-call path per workspace
from the same resolution that `codev doctor` reports. On the bundle path, one cached entry, with
the list TTL and all the #1645 machinery, feeds the four sections.

- **Pros:** stays inside the forge abstraction, so adopters can supply or disable a bundle like any
  other concept. Non-GitHub forges and customised projects are untouched. One decision is shared
  by Tower and doctor.
- **Cons:** a second path through the overview to keep correct. Tests must cover both.
- **Risk:** medium. The cache's spend invariants must be re-proven on the new path.

### Approach 2: Tower issues the GraphQL query itself for GitHub workspaces

`OverviewCache` calls `gh api graphql` directly when the provider is GitHub and skips the forge
layer for these sections.

- **Pros:** no new concept or contract.
- **Cons:** it bypasses the forge abstraction. A project's override of `issue-list` would be
  silently ignored, adopters could not disable or replace the bundle, and doctor would have
  nothing to report. It also puts GitHub-specific knowledge in Tower.
- **Rejected.**

### Approach 3: Keep the four concepts and share one GraphQL response between them

The first of the four scripts to run fetches everything and writes it somewhere the other three
read.

- **Pros:** no change to `OverviewCache`'s structure.
- **Cons:** on-disk shared state between concurrently spawned scripts, races, and staleness rules
  inside shell scripts. It is still four process spawns.
- **Rejected.**

### Approach 4: Move the two searches to REST `search/issues`

- **Rejected by the issue.** The REST search resource allows 30 requests per minute, not 5,000
  per hour.

### Decisions within Approach 1

Each decision is open to the owner at the spec gate; the alternatives are recorded.

**Decision 1: which open issues the bundle returns (architect: option (a)).** Use the newest 100
open issues by creation date, plus, in the same request, the oldest 100 (`last: 100` on the same
ordering), deduplicated and in newest-first order.
- (a) *chosen:* identical to today for ≤ 200 open issues. Above 200 it shows the newest 100 and
  the oldest 100 instead of the newest 200 (see Desired State for this repo's numbers). Measured
  cost: 5 points.
- (b) newest 100 only. 3 points, but any repo with more than 100 open issues loses ranks 101–200.
- (c) a second call when more than 100 are open. Keeps today's exact result, but a large repo
  (this one) costs 2 calls per window, which misses the acceptance.

What the oldest slice buys, stated plainly for the owner's ruling. Its real value is exact parity
for repos with 101–200 open issues. That is the range where (b) would silently drop up to 100
issues from the backlog and from builder-title enrichment. Above 200 it is a different truncation,
not a better one: it gives up the 101st–200th newest issues for the 100 oldest. For a dashboard
backlog, the oldest open issues are the least likely to be in active work. So for a repo like
this one, (a) shows a less useful 200 than today's newest 200, at the same count.

Refinement within (a), added after measuring. GraphQL charges the oldest-100 slice whether or not
the repo has that many issues, so a repo with ≤ 100 open issues would pay 5 points for what 3
buy. That would make its points/h *rise* from 72 to 100 while its calls fell. So the bundle
reports the total open-issue count, and Tower requests the oldest slice only when the previous
bundle for that workspace reported more than 100 open issues. It always requests the slice on a
workspace's first fetch, while no count is remembered yet.

The remembered count describes the repository, not the fetch. So only a successful bundle updates
it; a failed bundle neither clears nor changes it.

A forge that cannot know its total reports the number of issues it returned, and it **must
ignore the toggle** and always return everything it has. Otherwise a total of 100 or fewer would
latch it onto a newest-only slice for good. The shipped GitHub script always knows the total.

The cost: when a repo's open count first rises above 100, it shows the newest 100 for at most one
refresh window. Alternative: always request the slice (simpler; 100 points/h for every repo).

**Decision 2: when the bundle path applies.** A workspace uses the bundle when `overview-bundle`
resolves to a command and either:
- the project configured `overview-bundle` itself, on any provider. The project then takes
  responsibility for the composite, and its constituent overrides do not matter to the overview;
  or
- the bundle comes from the default or the preset (only GitHub has one), and the project's forge
  config neither overrides nor disables any of `pr-list`, `issue-list`, `recently-closed`,
  `recently-merged`.

Otherwise it uses the four-call path, with each concept resolved as today. Tower and doctor use
the same decision. Alternatives:
- (i) use the bundle whenever it resolves. This silently ignores a project's override of a
  constituent concept.
- (ii) use the bundle only when the project has no forge config at all. Any unrelated setting
  would then forfeit the saving.

**Decision 3: no runtime fallback.** A failed bundle is a cached failure; Tower does not then try
the four calls. Trying them would double spend in exactly the conditions (rate limit, broken
`gh`) where spend matters most, and it would hide a broken bundle behind working sections.
Alternative: fall back to the four calls on a non-rate-limit failure.

**Decision 4: one refresh window for the whole bundle, at 180 s.** The bundle follows the open
lists' invalidation rule: it goes stale on invalidation, at most once per 60 s per workspace. The
24 h windows come with it.

The window is the largest lever on spend, so it is costed here for the owner to rule on. The table
gives per-workspace figures in steady state:

| window | GraphQL calls/h | points/h, ≤ 100 / > 100 open | at 13 workspaces: GraphQL calls/h | at 13 workspaces: all `gh` spawns/h (+ `user-identity`) | worst staleness for changes made outside Codev |
|---|---|---|---|---|---|
| **180 s (chosen)** | 20 | 60 / 100 | 260 | 273 | 3 min |
| 300 s | 12 | 36 / 60 | 156 | 169 | 5 min |
| 780 s | ≈ 4.6 | ≈ 14 / 23 | 60 | 73 | 13 min |
| 1,000 s | 3.6 | ≈ 11 / 18 | ≈ 47 | ≈ 60 (meets #1647's target) | ≈ 17 min |

#1647's target counts `gh` processes, so it is read on the all-spawns basis. On that basis it needs
a window of about 1,000 s, not 780 s.

Two things hold at every window:
- Changes Codev itself makes (porch, cleanup, the VS Code review queue) invalidate the lists, so
  they still show within 60 s.
- The ceiling under constant invalidation stays at 60 calls/h.

So a longer window costs freshness only for what people do directly on github.com: a PR opened in
the browser, or an issue filed by someone else. 180 s keeps today's freshness for the open lists.
#2017 asks for the call collapse, not a freshness change.

Other alternative: keep the 24 h windows on 600 s with a separate call. That is two calls per
window, which misses the acceptance.

**Decision 5: PR slice parity.** The newest 30 open PRs, matching gh's `pr list` default today.
Alternative: 100 PRs, for +1 point per call.

**Decision 6: `user-identity` stays separate.** It is on the REST budget at 1 call/h and is not one
of the four calls the issue names. Folding `viewer { login }` into the bundle would move that call
onto the GraphQL budget for a saving of 1 REST call per hour. Not worth the coupling.

**Decision 7: spend projection and doctor line (architect: create them).** A new overview budget
module owns the overview TTLs and the invalidation debounce, and `OverviewCache` imports them, so
there is one source of truth. Its pure `projectHourlyForgeCalls` returns calls per hour per watched
workspace: a steady-state floor and a ceiling under constant invalidation, per backend, for the
path in effect. `codev doctor` prints this as an informational line with no threshold and no
warning. #1645's review found the same check wrong three times: calls compared with points, floor
compared with ceiling, a warning that contradicted its own test (pitfalls 33–36). So:
- the line states calls, never a percentage of a points budget;
- it states the floor and the ceiling together;
- it never warns.

Alternatives:
- also project points. Exact for the bundle, but data-dependent on the four-call path.
- not ship a doctor line. The issue's acceptance asks for it.

## Open Questions

**Critical:** none. Both blocking questions were answered by the architect on 2026-11-29
(Decisions 1 and 7).

**Important:**
- #1645 assigned to #1647 a target of **≤ 60 Tower `gh` spawns per hour across 13 workspaces**.
  This issue's acceptance does not repeat it, and at 180 s it is not reachable: 273 `gh`
  spawns/h, `user-identity` included. Decision 4 costs the window that would meet it, which is
  about 17 minutes. This spec treats #2017's acceptance as governing and keeps 180 s; the owner
  rules at the gate.
- Whether #1647 closes along with #2017. The two issues ask for the same change.

**Nice-to-know:**
- Asking the bundle for `rateLimit { remaining resetAt }` would give Tower a trustworthy reading
  of the GraphQL budget on every refresh, unlike the REST probe that misreports a healthy bucket.
  This is a follow-up, not part of this change.

## Test Scenarios

1. **One spawn per window (happy path).** A GitHub workspace with no config: the first overview
   spawns one bundle and one identity call. Polls within 180 s spawn nothing. The sections equal
   the fixture's data.
2. **Rate-limited `gh`.** The real cache, real forge layer and shipped script run against a fake
   `gh`. 40 polls 2.5 s apart produce one bundle and one identity call, then nothing until the
   fallback suspension ends, then exactly one more bundle. Payload: `forgeStatus:
   'rate-limited'`, `forgeResetAt` set, and errors that name `gh`.
3. **Steady and churn spend.**
   - Over one simulated hour with no invalidation, one bundle per 180 s.
   - With an invalidation every second for 300 s across two workspaces, at most 1 + 5 bundle calls
     per workspace.
   - A's refreshes never suppress B's.
4. **Single-flight.** Two pollers plus an invalidation while the bundle is in flight produce one
   bundle call.
5. **REST independence.** An identity success inside a bundle suspension does not lift it. An
   identity rate-limit failure does not suspend the bundle.
6. **`invalidate()` limits.** It neither clears a bundle suspension nor a cached bundle failure.
7. **Output mapping (script against a fake `gh` returning canned GraphQL JSON).**
   - reviewer logins flattened and teams dropped;
   - a null `reviewDecision` becomes `""`;
   - a null author is handled;
   - with 150 open issues, the newest and oldest slices overlap, and the union is deduplicated
     in newest-first order;
   - the `openIssueCount` field;
   - a missing `CODEV_SINCE_DATE` fails;
   - a GraphQL `errors` response fails.
8. **Adaptive tail.** The first fetch requests the oldest slice. After a bundle that reports 80
   open issues, the next request omits it. After one that reports 150, the next includes it.
9. **Malformed bundle.** Each of the following is a cached failure, with `forgeStatus:
   'unavailable'` and no four-call retry:
   - output missing `recentlyMerged`;
   - an `issues` that is not an array;
   - a missing or negative `openIssueCount`;
   - output that is not a JSON object.
10. **Path choice.**
    - No config, or `provider: github`: bundle.
    - `provider: gitlab | gitea | linear | jira`: four calls, with the existing backends (the
      Linear `pr-list` still suspends `gh`).
    - `"overview-bundle": null`: four calls.
    - `"issue-list": "<cmd>"` or `"recently-merged": null`: four calls.
    - `"overview-bundle": "<cmd>"` together with a constituent override: bundle.
    - `provider: gitlab` with `"overview-bundle": "<cmd>"`: bundle, running the project's command.
11. **Existing four-call tests.** The #1645 spend-control suite and its real-`gh` harness keep
    their assertions, with their workspace pinned to the four-call path by
    `"overview-bundle": null`.
12. **Projection.** Bundle 20/60. Four calls 52/132. Linear splits 26/66 to `gh` and 26/66 to
    `linear`. A disabled constituent drops out.
13. **Doctor.** The concept table includes `overview-bundle` (as `disabled` on gitlab). The
    overview line names the path, the reason and the projection. No warning is added on any path.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| The bundle's item shapes drift from what the four concepts return, breaking a consumer quietly | Medium | Medium | Fixture test compares mapped output with the contract shapes; the consumer validates the four arrays and fails fast on anything else |
| A preset forgets to disable the concept and runs `gh` on a non-GitHub workspace | Medium | High | Every non-GitHub preset disables it explicitly; a test asserts the bundle resolves to `null` on each |
| A spend invariant from #1645 regresses on the new path | Medium | High | Each invariant re-tested on the bundle path; every new test confirmed to fail with its guard removed |
| Backlog content changes on repos with > 200 open issues | Certain (on such repos) | Low–Medium | Stated plainly in this spec for the owner's ruling (Decision 1); identical below 200 |
| Wider blast radius of one failure (Decision 3): a failed bundle makes all four sections unavailable for its failure window (60 s escalating to 15 min). Today a failure of a single call degrades only its own section, though a broken or rate-limited `gh` already takes all four. | Medium | Low–Medium | The cached failure keeps the existing escalating window, and `forgeStatus` and the error text name the cause. A persistently failing bundle can be switched off with `"overview-bundle": null`. The live check records the bundle's wall-clock time so a slow combined request is caught before merge. |
| A 24 h window holds more than 100 items (today's limit is 1,000) and is truncated. A truncated `recentlyMerged` also costs some `recentlyClosed` items their `prUrl` link. | Low: needs more than 100 merges or closures in a day | Low | The dashboard list is short. The truncation is documented in the contract. If it ever matters, the closed and merged search counts are one field away in the same query (follow-up). |
| GHES lacks a field or search type used | Low | Medium | Uses `ISSUE` search type and long-standing fields; a failure surfaces as `unavailable`, and `"overview-bundle": null` restores the four calls |
| Doctor's projection misleads, as it did three times in #1646 | Medium | Low | Calls only, floor and ceiling together, no threshold, constants shared with the cache, unit-tested values |

## References

- Issue #2017; #1645 (the bugfix and its pitfall list, in the issue comments); #1647 (original
  filing); #1641, #1629; #1650, #1648, #1651 (out of scope).
- Spec 0126 (overview cache); Spec 589 (non-GitHub forge support); Spec 719 (hybrid providers);
  #1455 (`# forge-executable:` declarations).
- GitHub GraphQL rate limits: cost is computed from the requested connections' `first`/`last`,
  minimum 1 point per request.
