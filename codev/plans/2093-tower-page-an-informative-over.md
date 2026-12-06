# Plan: Tower page, an informative Overview

**Specification**: [codev/specs/2093-tower-page-an-informative-over.md](../specs/2093-tower-page-an-informative-over.md)

## Spec amendments (made in this plan's first commit)

The owner approved the spec with additions ("Quota is possible for Claude! Have a look at the
locally installed cswap command for example. Same Gemini. Really explore. Machine load should be
first. Then decisions. Then quota. Agree with you re tower usage."). The spec is amended in the
same commit as this plan, as follows:

1. **Figures through Codev Cloud.** The rule that withheld tokens, time and quota through Codev
   Cloud's tunnel is dropped: R9, R10 (`usageWithheld` becomes `usageReason`, used only under a
   test), R3's "shown on this machine only", the success criterion, the risk row and Open
   Question 1. Test scenarios 12 and 17 now check that the read and the page are the same through
   the tunnel marker and the Codev Cloud prefix as locally. The figures stay off `GET /api/site` and `afx site`.
2. **Page order.** Machine, Decisions, Harnesses (quota), Workspaces: new R0, R1, the drawing, the
   owner's point 1 and the first success criterion.
3. **The owner's time (R4) stands**, unchanged.
4. **Claude quota is read** from the undocumented `GET https://api.anthropic.com/api/oauth/usage`,
   as `cswap` does (new R7b; Approach 4 taken; the findings table). The spec says it is
   undocumented, what the page shows when it changes or refuses (`changed`, `refused`, with the
   last reading and its age), the polling rate (only while the page is viewed, at most once per
   10 minutes, an hour's silence after a 429), and the credential rules (read for the one call,
   never refreshed, written, logged or kept; `stale` when the token has lapsed). The transcript
   "last limit hit" is dropped: the endpoint supersedes it.
5. **Gemini quota is read** with agy's own `agy usage --json` (new R7d; findings table; R8's
   signed-in check).
6. **"Quota per account"** is stated per harness (new R7a, below in brief).

**Amendment at plan approval** (the owner's addition, decision main-140), made in the first
implement commit:

7. **A setting turns the Claude and Gemini quota reads off** (new R7f; R7e's `off` state; R10's
   state union; a success criterion; test scenario 8d). `tower.quotaCalls` in
   `~/.codev/config.json`, `true` by default, read through `loadMachineConfig()` as
   `siteManager.enabled` is. Off, Tower reads no Claude credential or `.claude.json`, calls no
   endpoint and runs no `agy usage`; the rows keep sign-in and plan and say "Quota reading is
   turned off (tower.quotaCalls in ~/.codev/config.json)". Codex quota, read from rollout files on
   the machine with no credential or call, is not covered. Built in Phase 3; its line in the 4.0.0
   notes is written there, beside the "undocumented" wording.

## What the exploration found (evidence)

All of it read-only, with no token printed, logged or kept, and no live agent touched.

**Claude.**

- One GET to the usage endpoint, with Claude Code's stored token and the header
  `anthropic-beta: oauth-2025-04-20`, answered HTTP 200. The answer carries:
  - `five_hour`, which can be null;
  - `seven_day`, with `utilization`, `resets_at` and dollar fields;
  - many nullable legacy keys (`seven_day_opus`, …);
  - `extra_usage`;
  - `limits[]` entries (`kind`, `group`, `percent`, `severity`, `resets_at`, `is_active`, and a
    `scope` that is null or names a model).

  It returned no rate-limit headers.
- The credential is the Keychain item `Claude Code-credentials`, read by `/usr/bin/security`
  without a prompt. `claudeAiOauth` holds the access and refresh tokens, `expiresAt`,
  `accountUuid`, `subscriptionType` and `rateLimitTier`.
- **Token lifetime.** The access token lasts several hours, and Claude Code renews it on a
  session's call once it lapses. So with sessions running, a lapsed token should be rare: it lasts
  only from expiry to the next call. It is expected on a machine where no Claude session has run
  since the token lapsed, such as overnight. Tower logs a count of reads skipped as `stale` (a
  count, no figures), and the verify phase reports how often that happened over a day of use.
- **Which account.** The credential's `accountUuid` equals `~/.claude.json`'s
  `oauthAccount.accountUuid`, which also carries the account's email and plan name.
- **cswap** (read from its installed source):
  - The endpoint's budget is about 28–30 requests per trailing hour. Plan for it per account: a
    burst saturates the budget for up to an hour, and a 429 does not reliably clear at its
    `Retry-After`.
  - cswap's own steady rate averages at most one call per 3 minutes. Another tool polling the
    same account, such as cswap, shares the account's budget with Codev, which is why Codev's
    floor is 10 minutes and it polls only while the page is viewed.
  - Keychain service names for a non-default config dir are `Claude Code-credentials-<first 8 hex
    of sha256(NFC value)>`. The value is `CLAUDE_SECURESTORAGE_CONFIG_DIR` when it is set,
    otherwise `CLAUDE_CONFIG_DIR`.

**Gemini.**

- `agy --help` lists `usage` ("Show account quota usage"), and the binary's release notes say it
  checks "account quota from the command line without starting a conversation", with `--json`.
  Two runs answered:
  - `command.data.groups`: "Gemini Models" and "Claude and GPT models";
  - each group's buckets `gemini-weekly`, `gemini-5h`, `3p-weekly` and `3p-5h`, with
    `remaining_fraction` and `reset_time`.

  The runs had zero turns and zero tokens, and left no conversation file.
- The answer names no account, and the older Gemini CLI's `~/.gemini/google_accounts.json` need
  not name the account agy is signed in as (it follows the older CLI, not agy). So the Gemini row
  carries no label.
- A signed-in agy can have none of the consult lane's agy credential candidate files (it may keep
  its credentials elsewhere), so a file check cannot gate the run. agy opens a browser sign-in when it needs one, so Tower runs
  `agy usage` only on a known signed-in verdict (R7d).
- With a `GEMINI_API_KEY` it exits 2.
- The running agy process listens on two loopback ports (a language server with a
  `RetrieveUserQuotaSummary` RPC). It is not used: it is a live agent's private server, and the
  documented command gives the same answer.

**Codex.**

- Every rollout's `session_meta` has `creator_account_id`, and its `token_count` lines have
  `rate_limits` (`plan_type`, `primary`, `secondary`, `credits`, …).
- `~/.codex/auth.json` has `tokens.account_id`, so the current sign-in can be told from other
  accounts.

**Per account, in brief (R7a).**

- **Claude:** the signed-in account, live, plus the last reading of each other account Tower has
  seen signed in since it started (a `cswap` switch changes the credential). Codev does not read
  `cswap`'s own store of other accounts: that would depend on a third-party tool's private files.
- **Codex:** every account with a call in the last 24 h, from its rollouts.
- **Gemini:** the account agy is signed in as, without a label (agy names none).
- **OpenCode:** none.

## Executive Summary

This is the spec's Approach 1, amended. All of these work off the request path:

- a load sampler (memory);
- quota readers for Claude (the endpoint), Codex (rollouts) and Gemini (`agy usage`);
- an owner-input counter (`global.db`, migration v23);
- an incremental session-record reader for tokens.

One new read, `GET /api/site/usage`, serves them. The Site view gains one table, one SVG chart
component and one Harnesses block. No new dependency.

There are five phases. Each is one commit, delivers a visible part of the page, and depends only
on earlier ones. The two new subsystems with the most correctness risk (the owner's time and
tokens) come last.

1. "Workspaces" and the new order, with the table's Workspace and Agents columns.
2. Load history and the Machine charts, which brings in the usage read.
3. The Harnesses block: Gemini, and quota per account.
4. The owner's time.
5. Tokens.

Phases 2–4 serve the parts not yet built in their honest contract states (`unreadable`, "not read
by this build"). The view shows a column only from the phase that fills it, so no interim
placeholder is ever drawn.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "Workspaces noun, block order and the Agents table"},
    {"id": "phase_2", "title": "Load history, the usage read and the Machine charts"},
    {"id": "phase_3", "title": "Harnesses block: Gemini and quota per account"},
    {"id": "phase_4", "title": "The owner's time: input counts and the Your time column"},
    {"id": "phase_5", "title": "Tokens per workspace from Claude and Codex records"}
  ]
}
```

## Phase Breakdown

### Phase 1: Workspaces noun, block order and the Agents table

**Dependencies**: None

#### Objective

The page says "Workspaces" everywhere (R2). The Overview's blocks are in the owner's order (R0):
the machine line as today first, then Decisions, then the Workspaces block, which is last. The
Workspaces block (R3) has no stopped count and gains the table's Workspace and Agents columns.

#### Files to Create / Modify

**View** (`apps/web/src/site/`):

- `siteNoun.ts`: `{ one: 'workspace', many: 'workspaces' }`.
- `overview.ts`: the heading without a stopped count, and a new pure
  `overviewWorkspaceTable(tree, decisions)`. It returns the rows in R3's order, each with its
  Agents cell, derived from the architect nodes and each node's `builders` (finished and exited
  left out). Its working count equals `activity.working`.
- `OverviewView.tsx`: the block order Machine line → Decisions → Workspaces (the Harnesses block
  arrives in Phase 3), and the table.
- `site.css`: table styles, scoped to `.codev-site`.
- Every other file whose text says "team", found by
  `git grep -n -i "\bteams\?\b" -- apps/web/src/site apps/web/src/pane packages/codev/templates`.
  Today that is `SiteView.tsx`, `SiteParts.tsx`, `siteActions.ts`, `siteTree.ts`, `siteOrder.ts`,
  `siteInput.ts`, `SiteTreeView.tsx`, `site.css`, `pane/main.tsx` and `pane/paneApi.tsx`, comments
  included.

**Page:** `packages/codev/templates/tower.html`: the `SITE_NOUN` twin, the tab label, the escape
hatch's lists, the Machine tab's text and the Add form's text.

**Playwright suite:**

- `packages/codev/playwright.config.ts`: add `'**/spec-2093-*.test.ts'` to `SITE_MANAGER_SUITE`,
  so `dashboard-e2e.yml`'s site-manager job runs the new suite.
- New: `packages/codev/src/agent-farm/__tests__/e2e/spec-2093-overview.test.ts`. It runs
  against the existing site-manager Tower in this phase; Phase 3 moves it to its own Tower
  (below, "Test isolation in the browser suites").

**Tests that name the noun or the old order:**

- `apps/web/__tests__/site/`: `siteNoun.test.ts`, `overview.test.ts`, `SiteView.test.tsx`,
  `SiteViewBoundaries.test.tsx`, `SiteTreeView.test.tsx`, `siteActions.test.ts`,
  `paneBundle.test.ts`.
- `packages/codev/src/agent-farm/__tests__/spec-2045-tower-page.test.ts` (the twin check).
- `e2e/spec-2045-site-view.test.ts` and `e2e/spec-2041-*.test.ts`, wherever they name "Teams".

**Docs (R12, the noun):**

- `codev-skeleton/roles/site-manager.md`: drop "the page calls a workspace's agents a team".
  There is no `codev/roles/` copy.
- `codev/resources/arch.md`: the landing-page paragraph and the routes table's wording.
- `agent-farm.md` in both `codev/resources/commands/` and `codev-skeleton/resources/commands/`.
- `codev/resources/testing-guide.md`: the example's treegrid name.
- `docs/releases/v4.0.0-mughal.md`: the Tower-page section says "Workspaces" and the new order.

**Thread:** `codev/state/spir-2093_thread.md`.

#### Deliverables

- [ ] The noun, both constants, and every Tower-page string say "workspace(s)". The dashboard's
      Team tab (`apps/web/src/index.css` "Team Tab (Spec 587)" and its component) is untouched.
- [ ] The Overview in the new order, with no stopped count and the two-column table.
- [ ] Docs in both trees.
- [ ] Tests (below).

#### Acceptance Criteria

- [ ] `siteNoun.test.ts` fails if either constant says "team". The twin test in
      `spec-2045-tower-page.test.ts` holds them equal.
- [ ] `overview.test.ts` covers:
  - row order: running rows in `compareWorkspaces` order;
  - the Agents cell (finished builders and exited agents left out; working = `activity.working`);
  - "no agents";
  - the heading with no stopped count.
- [ ] The Playwright test `spec-2093-overview.test.ts` shows:
  - the four tab labels;
  - no visible "team" on any tab;
  - the block order;
  - each table row's link landing on its Workspaces-tab row.
- [ ] `pnpm build`, `pnpm test` (root: `@cluesmith/codev`) and
      `pnpm --filter @cluesmith/codev-web test` pass; every phase's acceptance includes both test
      commands, since the root script runs only `@cluesmith/codev`'s suites. The site-manager
      Playwright suite passes locally with `TOWER_TEST_PORT` set.

#### Test Plan

- **Unit:** the model and noun tests above, with the existing fixtures in
  `apps/web/__tests__/site/fixtures.ts`.
- **Browser:** the Playwright suite against the scratch Tower that
  `playwright.site-manager.config.ts` starts. It uses a throwaway port and home and the stub Site
  Manager and architect, with scratch workspaces only.

### Phase 2: Load history, the usage read and the Machine charts

**Dependencies**: Phase 1

#### Objective

Tower keeps 24 h of load and memory samples in memory (R6) and serves them on
`GET /api/site/usage` (R10). The Overview's Machine block, now first, draws two charts. Disk,
version and the warnings stay as words.

#### Files to Create / Modify

**Types:** `packages/types/src/site-reads.ts` gets the whole R10 contract (`SiteUsageReport`,
`SiteLoadHistory`, `SiteUsage`, `SiteUsageRow`, `SiteTokenSource`, `SiteHarnessQuota`,
`SiteQuotaAccount`), exported from the package index as the other site reads are.

**Tower:**

- New: `packages/codev/src/agent-farm/servers/load-history.ts`. It holds `LoadHistory`, which
  samples every 60 s from Tower's start: `os.loadavg()[0]`, and memory in use from the same
  reading `/api/site` uses. It keeps a ring of 1,440 samples and returns 5-minute peak buckets and
  the latest sample. It reports `loadReason` on Windows and leaves a gap for a failed memory read.
  The clock and readers are injected.
- New: `packages/codev/src/agent-farm/servers/site-usage.ts`: the report builder. In this phase it
  serves `usage: null` with `usageReason: 'not read by this build'`; Phase 3 replaces that.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `'GET /api/site/usage'` beside the
  other `/api/site/*` reads, behind the same key check.
- `packages/codev/src/agent-farm/servers/tower-server.ts`: start the sampler beside
  `startHarnessRefresher(log)` and stop it beside `stopHarnessRefresher()`.

**View:**

- `apps/web/src/site/reportShapes.ts`: `isSiteUsageReport`.
- `apps/web/src/site/siteReads.ts`: the usage read. It is read at once when the Overview is shown,
  then every 60 s while the Overview is shown and the tab is visible. Reads are coalesced and keep
  the last answer, like the agents and decisions reads, and a 404 means "not available on this
  Tower's version".
- `apps/web/src/site/SiteView.tsx`: hand the usage snapshot to the Overview.
- New: `apps/web/src/site/machineCharts.ts`. This is the pure model:
  - a fixed 24 h axis ending now, with ticks every 6 h;
  - the peaks;
  - the CPU and total reference lines, with the warning segments;
  - "since <time>";
  - the Windows text;
  - the text equivalent.
- New: `apps/web/src/site/LoadChart.tsx`, one SVG component used for both charts.
- `apps/web/src/site/OverviewView.tsx`: the Machine block (two charts, then the machine line's
  disk, version and warnings; the harness figures stay on the line until Phase 3).
- `apps/web/src/site/MachineLineView.tsx` and `machineLine.ts`: the line without load and memory,
  which are now charted. `apps/web/__tests__/site/machineLine.test.ts` (its load and memory
  assertions), `SiteView.test.tsx` and `SiteViewBoundaries.test.tsx` change with them.

**Docs:**

- `codev/resources/arch.md`: the routes table gains `GET /api/site/usage`.
- `agent-farm.md` in both trees, where the site reads are listed.
- `docs/releases/v4.0.0-mughal.md`: the Machine charts.

#### Deliverables

- [ ] Sampler, read, route and lifecycle.
- [ ] The chart component and the Machine block.
- [ ] Docs.
- [ ] Tests.

#### Acceptance Criteria

- [ ] The sampler's timer is `unref()`ed, as `HarnessRefresher`'s is, so Tower and the suites
      that start one can exit; a test asserts it.
- [ ] New `packages/codev/src/agent-farm/__tests__/spec-2093-load-history.test.ts`, on a fake
      clock, covers:
  - the 5-minute peaks (a spike survives);
  - the latest sample;
  - the 24 h ring;
  - "since" on a fresh start;
  - a null load on Windows;
  - a failed memory read leaving a gap.
- [ ] New `apps/web/__tests__/site/machineCharts.test.ts` covers:
  - axis and ticks;
  - the reference line;
  - the warning segments above the CPU count and under 10% available;
  - the text equivalent;
  - "since";
  - the Windows text.
- [ ] New `packages/codev/src/agent-farm/__tests__/spec-2093-usage-route.test.ts` (route-level,
      as `spec-2041-site-status.test.ts` is built) checks three things. The read is behind the key.
      It answers the same with and without `x-codev-tunnel-proxy`. `GET /api/site` gains no usage
      fields.
- [ ] Playwright: the Machine block draws both charts from the scratch Tower's samples.
- [ ] Playwright, spec scenario 16 (`page.route` on `**/api/site/usage`): a first read failing says
      so in place of the figures; a later failure keeps the last answer with its time and says
      why; a 404 says "not available on this Tower's version" while Decisions and Workspaces work.
- [ ] Playwright, spec scenario 17: the page served through the existing Codev Cloud prefix
      stand-in (`e2e/prefix-stand-in.ts`, as `spec-2041-proxy-prefix.test.ts` uses it) reads
      `api/site/usage` under the prefix and draws the same blocks as locally.
- [ ] New `apps/web/__tests__/site/siteReads.test.ts` cases (the file exists): the usage read's
      schedule (at once when shown, every 60 s while shown and visible, never otherwise).
- [ ] The pane bundle's size before and after is measured (`apps/web/dist/pane/site-manager-pane.js`)
      and stated in the PR. The chart component adds no dependency.
- [ ] Build and tests pass.

#### Test Plan

Unit tests on a fake clock, the route test with an in-process Tower route table, and Playwright.

### Phase 3: Harnesses block: Gemini and quota per account

**Dependencies**: Phase 2

#### Objective

The Harnesses block (R7) shows each harness's sign-in, plan, account and quota, with Gemini added
(R8). Claude quota comes from the undocumented endpoint (R7b), Codex's from its rollouts (R7c) and
Gemini's from `agy usage --json` (R7d), each per account as R7a states.

#### Files to Create / Modify

**Types:**

- `packages/types/src/site-status.ts`: `SiteHarnessName` gains `'gemini'`.
- The quota types from Phase 2 are now filled.

**Harness checks:**

- `packages/codev/src/lib/harness-checks.ts` is **unchanged**: its `CHECKED_HARNESSES` and
  `checkHarness` stay the shared CLI checks. `checkHarness` sends every name but `claude` to
  `checkCliHarness`, which throws `no install check for <name>`, so `'gemini'` must not reach it.
- `packages/codev/src/agent-farm/servers/site-status.ts`:
  - `SITE_HARNESSES = [...CHECKED_HARNESSES, 'gemini']` replaces `CHECKED_HARNESSES` in the
    refresher's loops and in the not-checked-yet list.
  - `createTowerHarnessRefresher`'s check port sends `'gemini'` to `checkGeminiHarness` and the
    rest to `checkHarness`, as today. Under a test, `checkGeminiHarness` uses only `CODEV_AGY_BIN`;
    without it the row is "not checked under a test", like the others without
    `CODEV_TOWER_HARNESS_PATH`.
- New: `packages/codev/src/agent-farm/servers/quota/gemini-harness.ts`, holding
  `checkGeminiHarness`:
  - Installed: `resolveAgyBin()` from `commands/consult/index.ts`. Servers already import from
    `commands/` (`analytics.ts`, `overview.ts`); `lib/` does not, so the check lives here.
    `resolveAgyBin()` takes the trusted `~/.local/bin/agy` path without running it; for a PATH
    candidate it runs `agy --version` (read-only). That is the only agy command the refresher can
    cause, and it is never a model call or `agy usage`.
  - Signed in: the quota reader's latest `agy usage` result, otherwise the consult cache's verdict
    read without probing, otherwise null.
- `e2e/spec-2041-machine-tab.test.ts:108` lists `['claude','codex','opencode']` and gains
  `'gemini'`.

**Quota readers.** All are new files in `packages/codev/src/agent-farm/servers/quota/`, and every
reader takes injected clock, fetch, spawn and file readers.

- `claude-usage.ts` reads the credential and calls the endpoint.
  - **Credential.** The service name comes from the environment, as R7b states. On macOS it runs
    `/usr/bin/security find-generic-password … -w` through `execFile`, with no shell and a 10 s
    timeout. On Linux and Windows it reads the `.credentials.json` file.
  - **Account label.** It reads `.claude.json` for the label.
  - **The call.** It makes the one GET. Its parse keeps only R7b's fields.
  - **Policy.** A 10-minute floor; one call in flight; a 401/403 stop that holds until the
    credential changes; a 429 hold of max(1 h, `Retry-After` + 15 min), capped at 2 h; a 1 h hold
    after an answer of unrecognised shape (`changed`); no call when the token has expired
    (`stale`). Every hold sets `nextTryAt` and keeps the last good reading. Other accounts seen
    this run are kept in a `Map<accountUuid, reading>`.
  - **Secrets.** The token lives only in a local of the call. No refresh code exists. Errors carry
    the step and the status.
- `codex-quota.ts` handles the Codex rollouts. It:
  - lists the rollouts modified in the window, newest first;
  - reads each file's `session_meta` line for the account;
  - reads back from the end in 64 KB steps, up to 1 MB, to the last `rate_limits`;
  - keeps the newest reading per `creator_account_id`;
  - marks the current sign-in from `auth.json`'s `tokens.account_id`.

  It runs at most once a minute while the read is asked for, with a 5 s budget.
- `agy-quota.ts` runs `agy usage --json` through `execFile` with stdin ignored, a 20 s timeout and
  Tower's state directory as its working directory. Rules:
  - It runs only on a known signed-in verdict: its own last run succeeded, or else the consult
    cache's entry says signed in, whatever its age. The entry is read by a new exported
    `readAgyAuthVerdict(cacheDir, agyBinPath)` in `agy-auth-cache.ts`, which:
    - takes the cache directory as an argument, so the usage-home helper passes
      `<CODEV_TOWER_USAGE_HOME>/.cache/codev` and production passes `agyAuthCacheDir()`;
    - does not apply the TTL or `agyAuthCacheDisabled()` (that guard returns true under vitest
      without `CODEV_AGY_AUTH_CACHE_DIR`, and the explicit directory makes it unnecessary);
    - keeps the existing check that the entry's `agyBinPath` equals the resolved agy, so a fixture
      must write `agyBinPath` equal to the stub's path.

    With a signed-out verdict or none, it does not run.
  - Exit 2 means `unavailable`.
  - It parses `command.data.groups[].buckets[]`. The row has no account label.
  - The floor is 10 minutes, with one run at a time.
- `index.ts`, the `QuotaReaders` facade. `site-usage.ts` asks it on each usage read; it returns
  the last results at once and starts any reader whose floor has passed.
  - **The setting (R7f).** On each ask, before starting any reader, it reads `tower.quotaCalls`
    through an injected port (production: `loadMachineConfig().tower?.quotaCalls`). `false`: the
    Claude and Gemini entries are `off`, with the reason naming the setting and no accounts, and
    neither reader is started; an answer from a call already in flight is dropped. A malformed
    value: `unreadable`, the same reason `loadMachineConfig()` throws, and nothing started. The
    Codex reader runs regardless.

**Config:** `packages/codev/src/lib/config.ts`: `CodevConfig.tower?: { quotaCalls?: boolean }`,
documented as machine-level like `siteManager`, and validated in `loadMachineConfig()` (a value
other than `true`/`false` throws "tower.quotaCalls in ~/.codev/config.json must be true or
false"). `spec-2041-site-manager-config.test.ts`'s pattern gains a case for it.

**Tower wiring:**

- `site-usage.ts`: serve `usage` with `quota` filled. Tokens and time are `unreadable` "not read by
  this build" until Phases 4 and 5.
- `packages/codev/src/commands/consult/agy-auth-cache.ts`: the new `readAgyAuthVerdict` above.
  The consult lane's own use is unchanged.

**Test isolation (R11)** sits in one helper, `quota/usage-home.ts`, which the session-token
reader (Phase 5) also uses. It keys on `CODEV_TOWER_USAGE_HOME`'s **presence**, not only on
`isUnderTest()`, because a Playwright Tower is not "under test" (`isUnderTest()` is `VITEST`,
`CODEV_TEST_ISOLATION` or `NODE_ENV=test`, and those configs set none of them):

- **When `CODEV_TOWER_USAGE_HOME` is set** (under a test or not), every home path comes from it;
  the Keychain is never read (Claude's credential comes only from its `.claude/.credentials.json`);
  `CODEV_TOWER_CLAUDE_USAGE_URL` is honoured only if it names a loopback host (`127.0.0.1`,
  `::1` or `localhost`), else the reader refuses; agy runs only when `CODEV_AGY_BIN` is set.
- **Under a test without it**, the read answers `usage: null`, "not read: under a test", and
  nothing is read, called or spawned.
- **Otherwise** (a real Tower), the real home, Keychain, endpoint and agy.

**Test isolation in the browser suites.** Two changes keep every Playwright Tower off the real
Keychain and endpoint:

- Every webServer that starts `tower-server.js` sets `CODEV_TOWER_USAGE_HOME`: in
  `playwright.config.ts`, `playwright.decisions.config.ts`, `playwright.peers.config.ts` and both
  of `playwright.site-manager.config.ts`'s. It points at an empty directory under the run's
  scratch root, so their Overviews show quota and tokens as not found. The default config's Tower
  otherwise runs with the developer's real `HOME`. New
  `packages/codev/src/agent-farm/__tests__/spec-2093-playwright-isolation.test.ts` reads each
  config and fails if a Tower webServer lacks the variable.
- `spec-2093-overview.test.ts` gets its **own Tower**: a third webServer in
  `playwright.site-manager.config.ts`, with its own port and directories, made as `offTower()`
  makes the off-Tower's. It sets:
  - `CODEV_TEST_ISOLATION=1`, so the harness checks and agy run only against stubs. Not
    `NODE_ENV=test`, which would switch the database file to `test.db` (`db/index.ts:125`) and miss
    Phase 4's seeded `global.db`;
  - `CODEV_TOWER_HARNESS_PATH`, a directory of stub `claude` and `codex` scripts written the way
    `spec-2041-site-status.e2e.test.ts` writes its stubs, so the rows count as installed;
  - `CODEV_AGY_BIN`, a stub agy;
  - `CODEV_TOWER_USAGE_HOME`, the fixture home;
  - `CODEV_TOWER_CLAUDE_USAGE_URL`, the stub usage server.

  The stub usage server is a fourth webServer entry (`${process.execPath} <stub script> <port>`,
  the pattern the config already uses for its stubs), so Playwright starts it, waits on its port
  and tears it down. It is not started at the config's module scope, which Playwright also loads
  in worker processes.

**View:**

- New: `apps/web/src/site/harnesses.ts`, the pure model. It holds each row's sign-in, plan,
  account label, the windows' bars and words, every R7e state, "reset since; no newer reading",
  and other accounts muted with their age.
- `OverviewView.tsx`: the Harnesses block after Decisions.
- `MachineLineView.tsx` and `machineLine.ts`: the harness figures leave the machine line.
- `packages/codev/templates/tower.html`: the Machine tab's harness table shows a Gemini row from
  `/api/site`.

**Docs:**

- `docs/releases/v4.0.0-mughal.md`: the Harnesses block; Gemini in the harness checks; the quota
  sources named as undocumented, and beside that wording the line on turning them off:
  `"tower": { "quotaCalls": false }` in `~/.codev/config.json` stops Tower reading Claude Code's
  credential, calling its usage endpoint and running `agy usage`; Codex quota still shows.
- `agent-farm.md` in both trees, where the usage read is described: the same setting.
- `arch.md`: a short note under the site reads on the quota readers and their rates.

#### Deliverables

- [ ] The three readers and the facade, with the `tower.quotaCalls` setting.
- [ ] Gemini in the harness checks.
- [ ] The Harnesses block.
- [ ] Docs.
- [ ] Tests.

#### Acceptance Criteria

- [ ] New `packages/codev/src/agent-farm/__tests__/spec-2093-claude-usage.test.ts`, with a fake
      fetch and a fake clock, covers:
  - **Answers:** the recorded shape (made-up values: a null `five_hour`, a model-scoped `limits[]`
    entry, unknown keys ignored); a changed shape gives `changed` with no figures.
  - **Refusals:** 401 and 403 stop until the credential changes. A 429 stops for 1 h, or for
    `Retry-After` + 15 min when that is longer, capped at 2 h. A 500 or a timeout keeps the last
    reading with its reason.
  - **Pacing:** the 10-minute floor; one call in flight; no call while no read is asked for.
  - **Credential:** an expired token gives `stale` and no call; an account switch keeps the
    earlier account's reading as "other".
  - **Keychain names:** the service name for each of the three environment cases, pinned to
    literal hex constants computed once by hand (`printf '%s' <path> | shasum -a 256`) for made-up
    paths, including one with a decomposed accent to prove the NFC step. The test does not
    recompute the formula it is testing.
  - **No writes or refresh:** the fetch stub saw only GETs to the usage URL; no file under the
    test home changed.
  - **No leaks:** no log line or error contains the token. This includes a `security` stub that
    exits non-zero with credential-shaped stdout: Node's `execFile` error carries `stdout`, and the
    reader must drop it before building any message.
  - **Changed shape:** a 1 h hold with `nextTryAt`, and the last good reading kept.
- [ ] New `spec-2093-codex-quota.test.ts`, with fixture rollouts under a temporary
      `CODEV_TOWER_USAGE_HOME`, covers:
  - the newest reading per account;
  - the current sign-in label;
  - a file without `rate_limits` passed over;
  - the 1 MB cap;
  - window names from `window_minutes`.
- [ ] New `spec-2093-agy-quota.test.ts` uses a stub agy script set by `CODEV_AGY_BIN`, which
      prints recorded-shape JSON or exits 2 or 1. It covers:
  - the groups and the used share;
  - exit 2;
  - a malformed answer (`changed`);
  - no verdict and a signed-out verdict, in which cases the stub is never run (it records each
    invocation to a file the test reads);
  - the 10-minute floor.
- [ ] New `spec-2093-quota-setting.test.ts` (R7f), through the `QuotaReaders` facade with every
      port a spy:
  - with `tower.quotaCalls: false`, the Keychain reader and the credential/`.claude.json` file
    reader are never invoked, the fetch stub records no request, and the stub agy's invocation log
    stays empty, across several asks past the 10-minute floor;
  - the Claude and Gemini entries read `off`, the reason naming the setting, no accounts; Codex's
    entry is still read from its fixture rollouts;
  - set back to `true`, the next ask starts the readers;
  - a malformed value reads `unreadable` with the config error and calls nothing;
  - a call in flight when it turns off: its answer is dropped.
- [ ] `spec-2041-site-manager-config.test.ts` (or a sibling): `loadMachineConfig()` throws naming
      `tower.quotaCalls` for a non-boolean.
- [ ] `harnesses.test.ts` covers the `off` words for both rows, with sign-in and plan still shown.
- [ ] `spec-2041-harness-refresh.test.ts` is extended: Gemini appears, and the refresher spawns
      nothing for it.
- [ ] New `apps/web/__tests__/site/harnesses.test.ts` covers every R7e state's words, the bars,
      reset-since, other accounts, and not-installed rows left out.
- [ ] The usage-route test checks three things. Under a test without `CODEV_TOWER_USAGE_HOME`,
      the read says "not read: under a test" and the stubs record no call. With it set, the
      Keychain reader is never invoked (its port is a spy). A non-loopback
      `CODEV_TOWER_CLAUDE_USAGE_URL` is refused.
- [ ] Each quota reader's timer, if any, is `unref()`ed.
- [ ] Playwright: the scratch Tower's environment gains
  - `CODEV_TOWER_USAGE_HOME`, a fixture home with a made-up `.credentials.json`, `.claude.json`,
    rollouts and a signed-in `agy-auth.json` verdict;
  - `CODEV_TOWER_CLAUDE_USAGE_URL`, a local stub server started by the config;
  - `CODEV_AGY_BIN`, the stub.

  The Harnesses block then shows the three harnesses' windows.
- [ ] Build and tests pass.

#### Test Plan

Unit tests with fakes; harness tests with stub binaries and a stub HTTP server. Nothing touches
the real Keychain, endpoint or agy. Playwright runs with fixtures and made-up accounts
(`owner@example.com`).

### Phase 4: The owner's time: input counts and the Your time column

**Dependencies**: Phase 2 (`site-usage.ts` and the usage read) and Phase 3 (the first to serve a
`usage` object rather than null); the time code itself stands alone

#### Objective

Tower counts live-client input and `USER via` messages per 6-minute block and workspace into
`global.db` (R4). The table gains the Your time column and its note.

#### Files to Create / Modify

**Database:**

- `packages/codev/src/agent-farm/db/schema.ts`: `OWNER_INPUT_BLOCKS_SCHEMA`, a table
  `owner_input_blocks(block_start INTEGER NOT NULL, workspace_path TEXT, inputs INTEGER NOT
  NULL)` with an index on `block_start`, added to `GLOBAL_SCHEMA`.
- `packages/codev/src/agent-farm/db/migrations.ts`: migration v23 creates it;
  `GLOBAL_CURRENT_VERSION = 23`.
- The tests that pin v22 move with it. `spec-2041-migration-v22.test.ts:138` keeps its v22
  marker checks, and its `GLOBAL_CURRENT_VERSION` pin becomes 23.
  `send-architect-identity.test.ts:255` becomes `'GLOBAL_CURRENT_VERSION = 23'`.
- New: `spec-2093-migration-v23.test.ts`. A v22 database walks to v23, and a fresh one gets the
  table from `GLOBAL_SCHEMA`.

**The count:**

- `packages/codev/src/terminal/pty-session.ts`: `handleUserInput` calls the optional
  `PtySessionConfig.onLiveInput?.()` when `stripTerminalReplies(data)` leaves anything.
  `write()`, `recordUserInput`, `inputSeq`, `lastInputAt` and `WriteOrigin` are unchanged.
- `packages/codev/src/terminal/pty-manager.ts`: `TerminalManager.setLiveInputListener(fn)`. Both
  constructors (`createSession` and `createSessionRaw`, the only two `new PtySession` sites) pass
  an `onLiveInput` that calls the manager's current listener with the session id. Sessions created
  before the listener is set are covered too.
- New: `packages/codev/src/agent-farm/servers/owner-time.ts`, holding `OwnerInputRecorder`:
  - **Counting.** It counts per block and workspace in memory.
  - **Lookup.** It finds a terminal's workspace by scanning `getWorkspaceTerminals()`'s
    `architects`, `builders` and `shells` maps. An unknown terminal, the Site Manager's included,
    counts as no workspace.
  - **Timer.** It is aligned to block boundaries.
  - **Flush.** It flushes at each boundary and at shutdown, in one transaction per block (below).
  - **Coverage.** It writes a coverage row for every block it runs through.
  - **Pruning.** It prunes rows older than 25 h.
  - **Start.** At start it loads the current block's rows back into memory, so a restart inside a
    block adds to them rather than replacing them.
  - **Failure.** If `global.db` cannot be written, it keeps serving from memory with
    `time.state: 'unsaved'` and the reason.
- New: `packages/codev/src/agent-farm/lib/owner-minutes.ts`, the pure method of R4:
  - the 240-block window ending with the in-progress block;
  - most inputs wins a block;
  - a tie goes to the previous block's workspace, else the first by name;
  - gaps of 1–2 empty blocks are filled;
  - minutes are blocks × 6;
  - "since".
- **The `USER via` count**, at one seam. The headers are chosen in `formatMessageForTarget`
  (`tower-routes.ts`), a pure formatter with six call sites, so the count is not taken there.
  Every accepted local message is persisted exactly once by `enqueue()` in
  `packages/codev/src/agent-farm/db/mailbox.ts` (the persist-first step; a refused send never
  reaches it). Two changes there:
  - `enqueue()` gains an optional observer, `setLocalEnqueueObserver(fn)`, called after the
    INSERT succeeds with `{ fromAgent, workspacePath, at }`. A throwing observer is caught and
    logged, so a count can never refuse or lose a message.
  - The recorder counts one input in `workspacePath` when `fromAgent` is `VSCODE_USER_SENDER` or
    `DECISIONS_TAB_SENDER`. The Decisions tab's ruling notice (`notifyHubOfRuling`) is the owner's
    ruling and counts.

  The invariant is one count per persisted message, at persist time. A delayed send counts when
  it enters the mailbox; the senders that count never delay.
- `packages/codev/src/agent-farm/servers/tower-server.ts`: create the recorder after the database
  opens, set it as the terminal manager's listener, and flush it at shutdown.
- `site-usage.ts`: serve `time` and each row's `minutes`.

**View:** `overview.ts` and `OverviewView.tsx`: the Your time column, the "All" sum, the note with
its limits and "since", and "not known" with the reason.

**Docs:** `docs/releases/v4.0.0-mughal.md`: the database goes from version 19 to **23**, and the
Your time column with its limits.

#### Atomicity and restart

- **Flush.** Each block's flush is one SQLite transaction: delete that block's rows, then insert
  its counts and its coverage row. A crash loses at most the in-progress block.
- **Restart.** A restart in mid-block reads that block's saved rows back before counting on.
- **Pruning** is a single `DELETE … WHERE block_start < ?` in the same transaction as the flush.
- **Why not an upsert.** A NULL `workspace_path` in a `UNIQUE` key never conflicts in SQLite, so
  an upsert cannot be relied on.

#### Deliverables

- [ ] Migration, recorder, hook, `USER via` count, the minutes method and the column.
- [ ] Docs.
- [ ] Tests.

#### Acceptance Criteria

- [ ] New `packages/codev/src/agent-farm/__tests__/spec-2093-owner-minutes.test.ts` (pure) covers:
  - one workspace;
  - a clear winner;
  - a tie broken by the previous block;
  - a tie at the first block, broken by name;
  - gaps of 1, 2 and 3 empty blocks;
  - no-workspace inputs;
  - coverage rows add nothing;
  - the 240-block window;
  - inputs older than the window;
  - "since".
- [ ] New `spec-2093-owner-input.test.ts` (Tower-level, scratch `CODEV_AGENT_FARM_DIR`) covers:
  - **Counts:** a live-client chunk counts; a chunk of replies alone does not.
  - **Does not count:** a mailbox delivery (`write(…, 'delivery')`) and
    `POST /api/terminals/:id/write`.
  - **`USER via`:** a message counts once in the recipient's workspace, through each of the send
    routes that can carry it (`POST /api/send` from the VS Code sender, a Decisions-tab ruling); a
    refused send counts nothing; another sender counts nothing.
  - **The in-progress block:** the served minutes include counts still in memory, before any
    flush.
  - **Timers:** the block timer is `unref()`ed.
  - **Persistence:** counts and the record's start survive a restart, with no input; a mid-block
    restart adds to the block.
  - **Pruning:** rows past 25 h are pruned.
  - **Failure:** an unwritable database gives `unsaved`.
- [ ] The delivery gate's input-signal tests pass unchanged (`#1473` suites, run by name in the
      PR).
- [ ] The migration tests pass.
- [ ] Playwright: the Your time column, with made-up counts seeded in the scratch Tower's
      `global.db` before it starts.
- [ ] Build and tests pass.

#### Test Plan

Pure tests for the method, Tower-level tests with a scratch agent-farm directory, the migration
tests, and Playwright.

### Phase 5: Tokens per workspace from Claude and Codex records

**Dependencies**: Phase 4 (the table's last column; the reader itself stands alone)

#### Objective

A background reader in Tower turns Claude transcripts and Codex rollouts into per-workspace token
sums over the window, incrementally and within a time budget (R5). The table gains the Tokens
column with R3's states and the per-kind tooltip.

#### Files to Create / Modify

**The reader** (new files in `packages/codev/src/agent-farm/servers/session-tokens/`):

- `listing.ts`: a stat walk of `<claude home>/projects` and `<codex home>/sessions` for files
  modified in the window. A missing directory means no records; an unlistable one makes the
  source unreadable.
- `seek.ts`: a binary search on line timestamps to the window's start. A file out of time order
  is read whole.
- `claude.ts`: usage once per `message.id`, into blocks, with seen ids expiring with their block.
- `codex.ts`: the baseline (the last `token_count` before the window), then growth per line.
- `attribute.ts`: the longest whole-segment path prefix over known workspaces, after `realpath`
  and `workspaceKey()`, with no workspace as the fallback row.
- `reader.ts`: the cache keyed by device and inode, read position, per-block sums and eviction,
  with:
  - 1 MB slices and a yield between them;
  - the cheap text test before parsing;
  - a 5 s budget per pass, resuming on the next;
  - no doubling of an overlapping refresh;
  - cut-off last lines left for later;
  - unreadable files and bad lines counted;
  - "unrecognised record format".

**Tower wiring:**

- `tower-server.ts`: refresh every 2 minutes, started and stopped beside the sampler, its timer
  `unref()`ed. Homes come from the usage-home helper (R11).
- `site-usage.ts`: serve `tokens` and each row's per-harness sums.

**View:**

- `overview.ts` and `OverviewView.tsx`: the Tokens column with `read`, `reading`, `partial` (the
  "· Codex only" heading and the note) and `unreadable`.
- The per-kind tooltip.
- The "All" sum in every state.
- The note naming the sources and "as of".

**Playwright:**

- `spec-2093-overview.test.ts`: the fixture home gains made-up transcripts and rollouts.
- The suite takes the PR's screenshots of the whole Overview and of each block, into
  `test-results/`, then attached to the PR.

**Docs:**

- `docs/releases/v4.0.0-mughal.md`: the Tokens column and its sources.
- `arch.md`: the reader's budget, in the note from Phase 3.
- `agent-farm.md` in both trees: one paragraph on the usage read.

#### Deliverables

- [ ] The reader and its job.
- [ ] The Tokens column.
- [ ] The screenshots.
- [ ] Docs.
- [ ] Tests.

#### Acceptance Criteria

- [ ] New `spec-2093-session-tokens.test.ts`, with fixtures written into a temporary directory,
      computes hand-checked totals for:
  - a repeated `message.id`, within a block and across a boundary;
  - a repeated Codex event;
  - lines outside the window;
  - a cut-off last line;
  - an unparseable line;
  - a worktree path, a nested workspace, and `/x/codev-cloud` vs `/x/codev`;
  - a symbolic link;
  - a Codex session begun days earlier counting only its growth;
  - no `cwd`;
  - an unrecognised format.
- [ ] Its incremental cases:
  - a second refresh after an append reads only the new bytes (asserted on bytes read);
  - truncation or a new inode is reread;
  - the binary search lands on the first in-window line;
  - an out-of-order file is read whole;
  - blocks and files leave the cache;
  - the 5 s budget stops a pass and the next resumes it (fake clock);
  - slices are at most 1 MB with a yield between them.
- [ ] Its source states:
  - all read;
  - reading (every cell, "All" included);
  - one unlistable directory beside a read one ("· Codex only");
  - none read ("not known");
  - a missing directory;
  - an unopenable file counted in the note.
- [ ] `overview.test.ts`: the Tokens column in each state, and "All" as the sum of the rows.
- [ ] Playwright: the full Overview with fixture records. Screenshots carry only made-up names,
      paths and figures.
- [ ] Windows workflow:
  `gh workflow run windows.yml --ref builder/spir-2093 -f purpose='Spec 2093: load sampler, session-record paths, Claude credential file path, agy spawn' -f suites=true`,
  with the run linked in the PR.
- [ ] Build and tests pass; `scripts/tmp-residue-check.mjs` is clean.

#### Test Plan

Fixture-driven unit tests on the reader (fake clock for the budget), view-model tests, Playwright
with screenshots, and the Windows workflow.

## Build, packaging and CI

- **No new dependency** in any package. The charts are a hand-drawn SVG component.
- **Build order.** `@cluesmith/codev-types` gains the new types, and the root `pnpm build` builds
  types before `packages/codev` and `apps/web`, as today.
- **Pane bundle.** The bundle is still one script and one stylesheet
  (`apps/web/dist/pane/site-manager-pane.{js,css}`), copied by `copy-dashboard` into
  `packages/codev`'s `dashboard-dist/pane/`. Nothing new to declare.
- **CI.** `test.yml` runs the unit suites. `dashboard-e2e.yml`'s site-manager job runs
  `playwright.site-manager.config.ts` (port 14103), which picks up `spec-2093-*.test.ts` once it is
  added to `SITE_MANAGER_SUITE`.
- **Stubs.** New scripts under `packages/codev/src/agent-farm/__tests__/helpers/`: the stub usage
  server (`node:http`, run as a webServer entry), the stub agy, and stub `claude`/`codex` for
  `CODEV_TOWER_HARNESS_PATH`. All are referenced by absolute path with no whitespace, as the
  existing stubs are.
- **Windows** has no automatic CI. The Windows workflow is dispatched as in Phase 5.

## Measurements (what has a cost)

| Cost | Bound | How it is shown |
|---|---|---|
| Claude endpoint | ≤ 6 calls/hour, only while the Overview is viewed; none after a 429 for ≥ 1 h | Policy unit tests (fake clock); the PR states the rate |
| `agy usage` | ≤ 6 runs/hour, only while viewed; never without a signed-in verdict | Stub-agy invocation log in tests |
| Codex quota read-back | ≤ 1 MB per file, one pass per minute while viewed, 5 s budget | Unit test on bytes read |
| Load sampler | one `loadavg` and one memory read per minute; 1,440 samples | Unit test of ring size |
| Session reader | 2-min refresh; 1 MB slices; 5 s per pass; appended bytes only | Unit tests on bytes read and budget; a timing on a large fixture stated in the PR |
| Pane bundle size | Measured before and after Phase 2 and after Phase 5 | Stated in the PR |
| Usage read from the page | 60 s while shown and visible; never otherwise | View test on the read's schedule |

## Process notes

- **Review trial.** This project is in the review trial: one spec round (done), one plan round,
  and no per-phase code consultations.
- **Porch and #836.** Porch cannot advance past a plan phase with reviews off (issue #836) until
  its fix, PR #2094, is installed: it is merged (`23ff8d40e`) but not yet installed on this Tower's
  porch. I message the architect before Phase 1 ends and do not use
  `porch skip-phase` without the owner's word relayed.
- **Commits** are `[Spec 2093][Phase: <id>] …`, staging explicit paths only. The thread file is
  committed with the PR.
- **Privacy.** No real figure, account, email or path from this machine goes into a commit, test,
  screenshot, PR or issue. Fixtures use `owner@example.com`, `/tmp/…` scratch roots and made-up
  numbers.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Polling gets the owner's Claude account limited | Low | High | Viewed-only, 10-min floor, 1 h after a 429, no call with a lapsed token; ~a fifth of the measured budget, leaving room for `cswap` |
| Tower refreshes, writes or leaks a Claude token | Low | High | No refresh code path; token only in the call's local; tests assert GET-only and no token in logs or errors |
| The Claude endpoint changes shape or is withdrawn | Medium | Medium | `changed`/`refused` with the last reading and its age; rest of the page unaffected |
| macOS prompts for Keychain access | Low | Medium | `/usr/bin/security`, the tool the item is written with, so no prompt is expected; failure reads `unreadable` |
| `agy usage` opens a browser sign-in when signed out | Low | Medium | Run only on a known signed-in verdict; never on a signed-out or unknown one |
| The input hook disturbs mail delivery | Low | High | Hook only in `handleUserInput`; `write()` and the gate untouched; gate suites run unchanged |
| Large session files slow Tower | Medium | High | Background, incremental, binary search, 1 MB slices, 5 s budget |
| Codex totals overcount a long session | Medium | High | Baseline before the window; fixture test |
| The rename misses a string | Medium | Low | Repo-wide grep in Phase 1; Playwright asserts no visible "team" on any tab |
| Phase 4/5 slip past the release candidate | Medium | Medium | Phases 1–3 are a complete page on their own; the owner can cut 4 and 5 to a 4.0.x |

## Documentation Updates

- `docs/releases/v4.0.0-mughal.md`: "Workspaces", the block order, the charts, the Harnesses block
  (Gemini; Claude and Gemini quota from undocumented endpoints, and `tower.quotaCalls: false` to
  turn those reads off), Your time, Tokens, and the database going from version 19 to 23.
- `codev/resources/arch.md`: the landing-page paragraph, the routes table (`/api/site/usage`), and
  a note on the background readers and their rates.
- `agent-farm.md` in `codev/resources/commands/` and `codev-skeleton/resources/commands/`.
- `codev-skeleton/roles/site-manager.md`.
- `codev/resources/testing-guide.md`.
- The review at `codev/reviews/2093-tower-page-an-informative-over.md`, at the end.
