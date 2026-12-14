### Iteration 1 Reviews
- codex: REQUEST_CHANGES — The plan is comprehensive and well sequenced, but several concrete contradictions and safety gaps must be resolved before implementation.
- claude: COMMENT — Thorough, well-grounded plan with sound contract-module and no-rebuild-migration choices; needs a handful of file-target and dependency corrections before human review.

### Builder Response to Iteration 1
# Plan 1967, iteration 1: responses to review

Codex asked for changes, and Claude commented. I checked every point against the tree before taking
it. All were accepted and nothing is disputed. The plan now has thirteen phases.

## Codex (REQUEST_CHANGES)

1. **Playwright could reuse the live Tower.** Accepted, and verified: `playwright.config.ts` falls
   back to port 4100 with `reuseExistingServer: true`. Phase 12 adds `playwright.peers.config.ts`,
   modelled on `playwright.decisions.config.ts`:
   - it refuses to start unless `TOWER_TEST_PORT` is set and is not 4100, and unless
     `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` are throwaway directories (the database lives
     in the agent-farm directory);
   - it always starts a fresh Tower (`reuseExistingServer: false`) and skips the default global
     setup;
   - the default config ignores the peers suites;
   - the exact invocation is in the file's header, and an acceptance criterion checks the refusals.
2. **"One module" against the independent stand-in.** Accepted. The invariant and its structural test
   now cover production files only. They explicitly exempt `__tests__/` directories, where the
   stand-in and the tests that craft raw requests live, and say why (choice 2).
3. **Raw schema equality is not viable.** Accepted, and verified: v17 and v18 append columns. Phase 3
   now compares normalised schemas:
   - tables;
   - columns by name (`PRAGMA table_xinfo`: type, nullability, default, primary-key position);
   - foreign keys and unique constraints;
   - indexes with their columns, uniqueness and partial clause;
   - `CHECK` expressions with whitespace normalised.

   `mailbox`'s `CHECK`s are asserted unchanged by the migration.
4. **`OverviewData` and the scope of the counts.** Accepted. Phase 11 names `OverviewData` in
   `packages/types/src/api.ts`. All three counts are workspace-scoped as `heldCount` is:
   - `heldCount` keeps its meaning and now excludes `release_hold = 1`;
   - `heldForReleaseCount` counts remote mail for recipients in the workspace;
   - `waitingForPeerCount` counts `peer_outbox` rows whose *sending* workspace is this one.

   For that, `peer_outbox` now stores the sending workspace path (phase 3).

## Claude (COMMENT)

1. **The wrong file for the held counts.** Accepted, and verified. Phase 11 now names
   `servers/overview.ts`, where the counts are computed and `OverviewData` is assembled, the fallback
   object in `servers/tower-routes.ts`, and `OverviewData`. Phase 12 names every `apps/web` consumer:
   `src/lib/api.ts`, `src/components/App.tsx`, `src/lib/heldMail.ts`, `HeldCountBadge.tsx`, and the
   tests `heldMail.test.ts` and `HeldCountBadge.test.tsx`.
2. **`not-registered` depends on #1871.** Accepted, and verified: deregistration on `main` deletes
   `cloud-config.json`.
   - Phase 8 builds the half that needs no marker: a key the cloud rejects (`401`) refuses as
     `not-registered`.
   - The pre-call check against #1871's marker is written against whatever marker #1871 lands.
   - If #1871 has not merged by phase 13, that check and its scenario are named in the review as
     waiting for it, and the architect is told.
   - The Executive Summary's dependency section and the risk row now say this.
3. **The harness cannot pre-write `cloud-config.json` through `startTower`.** Accepted, and
   verified.
   - Phase 2 spawns each Tower directly, following `bugfix-1515-tower-isolation.e2e.test.ts`. The
     harness owns the agent-farm directory, with `cloud-config.json` and `local-key` written before
     the spawn, a socket directory and a throwaway `HOME`, and it cleans them up itself.
   - The same directories serve the restart that phase 9 needs, and the throwaway `HOME` keeps test
     Towers away from the owner's `~/.codev/config.json`.
4. **R's 50-undelivered cap has no criterion.** Accepted. Phase 6 now asserts both of R's limits on an
   injected clock: the 31st message in a minute with `retryAfterSec`; the 51st undelivered with no
   `retryAfterSec`; and acceptance again once one is delivered or dismissed.
5. **Phase 8 oversized; phase 6 less so.** Accepted, with the split the reviewer suggested:
   - **Phase 8** is the outbox and the sender's checks, proven in-process (layer A, including the
     pipeline test);
   - **Phase 9** is the routing in `tower-messages.ts`, the CLI and the layer B headline scenarios;
   - discovery moves out of phase 6 into its own **phase 10**, with R's answer and `afx peer show`
     together.

   Phases 9 to 11 became 11 to 13, and every table and cross-reference was renumbered.
6. **Path and type imprecisions.** Accepted:
   - `utils/agent-names.ts`;
   - `held-for-release` joins the reason union in `packages/types/src/api.ts`;
   - `packages/sdk/src/hold-verdict.ts` renders it by name instead of falling back to a bare `held`
     (phase 3).
7. **Where the `*.e2e.test.ts` exclusion comes from.** Accepted. Choice 4 now attributes it to
   `vitest.config.ts`'s exclude list, which porch's `--exclude` adds to. Phase 2 has a criterion: run
   porch's exact command once with the new `two-towers-harness.e2e.test.ts` in place and confirm it
   does not run.

## Also changed

- `afx peer list` (phase 7) no longer claims the not-verifying, clock and cloud-error marks before
  phase 8 sets them. They are added to its output in phase 11, with a criterion.


### Iteration 2 Reviews
- codex: REQUEST_CHANGES — The revised plan resolves prior feedback well, but accepted-once retention remains underspecified and can violate an explicit inherited scenario.
- claude: COMMENT — Paths, precedents and iteration-1 fixes all verify against the tree; four minor gaps (grant-mode CLI flags, pulling the existing 1313 Playwright suite out of the default run, phase 12's DB seeding vs route mocks, record pruning).

### Builder Response to Iteration 2
# Plan 1967, iteration 2: responses to review

Codex asked for changes, and Claude commented. I checked every point against the tree and took
all of them. Nothing is disputed.

## Codex (REQUEST_CHANGES)

1. **Accepted-once state must outlive mailbox retention.** Accepted, and verified: `pruneTerminal`
   deletes delivered and dismissed rows after `mailbox.retentionDays`, which can be shorter than the
   protocol's 30 days.
   - `peer_accepted` now carries the message's current state and reason itself. It is written in
     the same transaction as every status change of the remote mailbox row it names.
   - A duplicate is answered from `peer_accepted` alone, and the row is pruned only after its
     30-day expiry.
   - Phase 3 tests the transaction (rolled back together), and that a 1-day mailbox retention
     leaves the accepted-once state in place.
   - Phase 6 adds the approved spec's short-retention scenario: a retry on day 5 of a message
     delivered on day 1, with its mailbox row already pruned, answers `delivered` with
     `duplicate: true`. A message past its lifetime is `expired`.
2. **The Playwright guard and cleanup.** Accepted. `playwright.peers.config.ts` no longer takes its
   directories from the caller:
   - It creates an agent-farm directory, a socket directory and a `HOME` with `mkdtemp`, once, in
     Playwright's main process. Its workers inherit them through the environment.
   - It resolves each path with `realpath` and refuses any that is not under the system temp
     directory, or is or contains `~/.agent-farm`, the default socket directory or the real home.
   - Its `globalTeardown` removes exactly what it created.
   - The invocation needs only `TOWER_TEST_PORT`, which must not be 4100.
   - A unit test covers the path check, and a criterion checks that nothing remains after a run.
3. **Replay after `no-grant` was claimed in phase 5, before grants exist.** Accepted. Phase 5 now
   tests that a statement whose first presentation was refused by its stub handler cannot be
   presented again; the statement is used up whatever the outcome. The real `no-grant` replay is in
   phase 6, with a retry under a new statement after the grant is added. The scenario table says 5
   and 6.

## Claude (COMMENT)

1. **The grant mode's flags.** Accepted. Phase 4 carries
   `afx peer grant … [--deliver | --hold]`:
   - deliver is the default for my own Towers (Decision 4; walkthrough step 4);
   - `--hold` is the only way to reach phase 6's held-for-release path;
   - both flags together are refused;
   - `afx peer grants` shows the mode.

   Each has a criterion.
2. **Do not pull the held-count suite out of the default run.** Accepted, and verified: it
   route-mocks `/api/state` and `/api/overview`. It is extended in place and stays in the default
   run. Only `peers-panel.test.ts` goes through the peers config. `testIgnore` becomes an array, and
   `PEERS_SUITE` is exported beside `DECISIONS_SUITE`.
3. **Seeded database versus route mocks.** Accepted, keeping one real case:
   - the panel's marked states come from route-mocking its one read-only route;
   - one case reads the real route unmocked, on a fresh Tower with the switch off and a cloud with
     no relay, so the route itself is exercised and not only its rendering;
   - the custom seeding setup is dropped.
4. **No pruning for records and resolved outbox rows.** Accepted.
   - Phase 3's store gains a prune that is never shorter than 30 days. It removes records, resolved
     outbox rows and expired accepted-once rows, and never a held outbox row.
   - Phase 4 adds `peer.recordRetentionDays` (default 30, raised to 30 if set lower) beside
     `mailbox.retentionDays`, and runs the prune in the existing prune pass.
5. **Nits.** Both accepted.
   - (a) The claim now reads "every query that reads held mail", and names the
     `canonicalize-workspace-paths.ts` update. Phase 3's test greps for any `mailbox` statement
     outside the two files, so the claim is checked.
   - (b) Phase 7 has a criterion that `afx peer list` works with the switch off and says so.

## Also changed: contract revision 4

The architect relayed a cloud correction while this round ran. It was committed separately to the
spec as revision 4 (`68cff8fe4`). The plan now reflects it:

- the stand-in enforces the 600-a-minute ceiling across every `/api/peer/…` route, and answers a
  bad switch-state body with `400 malformed` (phase 2);
- a query that gets the ceiling's `429` is refused and never held (phase 10);
- a message that gets it is handled like any other `429` (phase 8).


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
