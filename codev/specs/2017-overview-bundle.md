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
charged `rateLimit.cost` of real requests.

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

- **A new forge concept, `overview-bundle`**, whose output is a composite contract: the four
  sections, each in the item shape its own concept already promises (`PrListItem`,
  `IssueListItem`, `IssueListItem` with `closedAt`, `MergedPrItem`), plus the total number of
  open issues. It takes the 24-hour lower bound as input, like the two search concepts do. The
  GitHub preset implements it; gitlab, gitea, linear and jira disable it explicitly.
- **The four-call path stays as it is** and is used whenever the bundle does not apply: a
  non-GitHub provider, a project that disables `overview-bundle`, or a project that has customised
  any of the four constituent concepts (Decision 2).
- **Spend on the bundle path**, per watched workspace:

  | | calls/h | points/h, ≤ 100 open issues | points/h, > 100 open issues |
  |---|---|---|---|
  | steady state | 20 (was 52) | 60 (was 72) | 100 (was 112) |
  | ceiling (invalidated every minute) | 60 (was 132) | 180 (was 192) | 300 (was 312) |

  At 13 watched workspaces the steady state is 260 calls/h and 780–1,300 points/h (16–26 %).
  The bundle costs 3 points without the oldest-issues slice and 5 with it, measured. GraphQL cost
  depends only on the query's shape, never on the data returned, so these figures are fixed per
  query. `user-identity` keeps its own 1 call/h on the REST budget on both paths.
- **A spend projection module** owns the overview refresh constants (the TTLs and the
  invalidation debounce) that `OverviewCache` uses, so the projection cannot drift from what
  Tower does. Its `projectHourlyForgeCalls` gives, for the path in effect, the calls per hour per
  watched workspace as a steady-state floor and an under-churn ceiling, broken down by the
  backend that pays for them.
- **`codev doctor`** lists `overview-bundle` in its concept table (as it does every concept) and
  adds one informational line for the workspace. The line names the overview path in effect, the
  reason when it is the four-call path, and the projected calls per hour (floor–ceiling, per
  backend). It never warns (Decision 7).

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
- [ ] Over one simulated hour with no invalidation, a watched GitHub workspace issues 20 bundle
      calls. With an invalidation every second, it issues at most 60 (plus the initial one), and
      one workspace's invalidation never suppresses another's refresh.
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
- [ ] A bundle that fails is a single cached failure with the #1645 escalating window. This covers
      a non-zero exit, a GraphQL `errors` array (partial data included), and output missing any
      of the four section arrays. All four sections read as unavailable (`forgeStatus:
      'unavailable'`) and Tower does not retry through the four-call path. A rate-limit error
      suspends the `gh` budget exactly as a list concept's does.
- [ ] Every #1645 invariant listed under Current State holds on both paths, each pinned by a test
      that fails with its guard removed.
- [ ] `projectHourlyForgeCalls` returns 20 / 60 calls per hour (floor / ceiling) for the bundle
      path and 52 / 132 for the four-call path with all four concepts enabled, each attributed to
      the backend that pays it. A disabled constituent drops out of the four-call figure. The
      cache reads its TTLs from the same constants the projection uses.
- [ ] `codev doctor` shows `overview-bundle` in the concept table (default `gh` on GitHub;
      `disabled` on the other presets). It also prints the overview path, the reason for a
      four-call path, and the projection. It never adds a warning.
- [ ] The forge concept reference, the repo's forge skill (both twins) and `arch.md`'s concept
      list document the new concept and its contract.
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
  `ISSUE` search type, not the newer `ISSUE_ADVANCED`.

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

Refinement within (a), added after measuring. GraphQL charges the oldest-100 slice whether or not
the repo has that many issues, so a repo with ≤ 100 open issues would pay 5 points for what 3
buy. That would make its points/h *rise* from 72 to 100 while its calls fell. So the bundle
reports the total open-issue count, and Tower requests the oldest slice only when the previous
bundle for that workspace reported more than 100 open issues. It always requests the slice on a
workspace's first fetch, and whenever the count is unknown. The cost: when a repo's open count
first rises above 100, it shows the newest 100 for at most one refresh window. Alternative: always
request the slice (simpler; 100 points/h for every repo).

**Decision 2: when the bundle path applies.** A workspace uses the bundle when `overview-bundle`
resolves to a command and either:
- the project configured `overview-bundle` itself, which takes responsibility for the composite;
  or
- the project's forge config neither overrides nor disables any of `pr-list`, `issue-list`,
  `recently-closed`, `recently-merged`.

Otherwise it uses the four-call path, with each concept resolved as today. Alternatives:
- (i) use the bundle whenever it resolves. This silently ignores a project's override of a
  constituent concept.
- (ii) use the bundle only when the project has no forge config at all. Any unrelated setting
  would then forfeit the saving.

**Decision 3: no runtime fallback.** A failed bundle is a cached failure; Tower does not then try
the four calls. Trying them would double spend in exactly the conditions (rate limit, broken
`gh`) where spend matters most, and it would hide a broken bundle behind working sections.
Alternative: fall back to the four calls on a non-rate-limit failure.

**Decision 4: one refresh window for the whole bundle.** The bundle is cached at the open-list TTL
(180 s) and follows the open lists' invalidation rule (stale on invalidation, at most once per
60 s per workspace). The 24 h windows come with it. Alternatives:
- Keep the windows on 600 s with a separate call. That is two calls per window, which misses the
  acceptance.
- A longer bundle window. Fewer calls, but staler PR and issue lists. That is a freshness decision
  this issue does not ask for.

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
  This issue's acceptance does not repeat it, and at the 180 s window it is not reachable: 13
  watched workspaces × 20 = 260/h. Meeting it would need a bundle window of about 13 minutes
  (Decision 4). This spec treats #2017's acceptance as governing and keeps 180 s. If the owner
  wants the #1647 number, the window is the one knob to turn.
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
3. **Steady and churn spend.** Over one simulated hour: 20 bundle calls with no invalidation. With
   an invalidation every second across two workspaces: at most 60 + 1 bundle calls per
   workspace, and A's refreshes never suppress B's.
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
9. **Malformed bundle.** Output missing `recentlyMerged`, or not an object, is a cached failure:
   `forgeStatus: 'unavailable'`, and no four-call retry.
10. **Path choice.**
    - No config, or `provider: github`: bundle.
    - `provider: gitlab | gitea | linear | jira`: four calls, with the existing backends (the
      Linear `pr-list` still suspends `gh`).
    - `"overview-bundle": null`: four calls.
    - `"issue-list": "<cmd>"` or `"recently-merged": null`: four calls.
    - `"overview-bundle": "<cmd>"` together with a constituent override: bundle.
11. **Existing four-call tests.** The #1645 spend-control suite still passes when pinned to the
    four-call path.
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
| GHES lacks a field or search type used | Low | Medium | Uses `ISSUE` search type and long-standing fields; a failure surfaces as `unavailable`, and `"overview-bundle": null` restores the four calls |
| Doctor's projection misleads, as it did three times in #1646 | Medium | Low | Calls only, floor and ceiling together, no threshold, constants shared with the cache, unit-tested values |

## References

- Issue #2017; #1645 (the bugfix and its pitfall list, in the issue comments); #1647 (original
  filing); #1641, #1629; #1650, #1648, #1651 (out of scope).
- Spec 0126 (overview cache); Spec 589 (non-GitHub forge support); Spec 719 (hybrid providers);
  #1455 (`# forge-executable:` declarations).
- GitHub GraphQL rate limits: cost is computed from the requested connections' `first`/`last`,
  minimum 1 point per request.
