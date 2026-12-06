# spir-2093 thread: Tower page, an informative Overview

## 2026-12-05: Specify

Read the Overview code (`apps/web/src/site/`), Tower's site reads (`site-status.ts`,
`site-reads.ts`), the harness checks, and the harnesses' own records, read-only and structure only
(no figures copied anywhere; no codex launched; agy conversation DBs opened `immutable=1`, an idle
one only).

Findings that shaped the spec:

- **Claude quota is not available to a program outside a session.** Only a status-line command
  inside a live session gets `rate_limits` (docs). Transcripts record a limit only when one is hit
  (`rate_limit_info`, `status: rejected`). Plan comes from `claude auth status --json`
  (`subscriptionType`, already parsed by `claude-cli.ts`).
- **Codex quota is available**, as of its last model call: every `token_count` line in a rollout
  carries `rate_limits` (plan, windows, used %, resets_at). Its token totals are cumulative per
  file (difference them; repeated events then cost nothing).
- **Gemini (agy) keeps conversations as SQLite + undocumented protobuf**: tokens and quota not
  readable. Its only live sign-in check is a model call; the consult lane caches the verdict in
  `~/.cache/codev/agy-auth.json`, which Tower can show with its age.
- **Claude transcripts repeat usage across lines of one `message.id`**: count once per id. Files
  are huge (single files past 100 MB): reads must be incremental, start at the window via binary
  search, and run off the request path.
- **Owner's time**: chose Tower's live-client input path (`handleUserInput`, every terminal client
  goes through it) over the transcript method: harness-neutral, no banner-exclusion list, counts
  typing into builder terminals too. Mailbox deliveries never take that path. Persisted per
  6-minute block in a new `global.db` table, 25 h.
- **Privacy**: usage served on a new read only (`GET /api/site/overview`), not `/api/site` (which
  feeds `afx site` and so the Site Manager's model context); withheld through Codev Cloud's tunnel
  by default (Tower's tunnel client always stamps `x-codev-tunnel-proxy`). Flagged for the owner.
- The dashboard's **Team** tab (Spec 587) is a different feature: not renamed.
- `recharts` is already a dashboard dependency, but the pane bundle is one script: hand-drawn SVG
  chart instead.

Open for the owner at spec approval: withhold through the cloud (default yes); Claude quota relay
via status line (default deferred); stopped workspaces with activity shown in the table (default
yes).

### Spec review, iteration 1 (codex, claude: both REQUEST_CHANGES)

Both were right on the substance; verified each against the code before changing anything.
- The input count moved to `handleUserInput` (live clients only) applying `stripTerminalReplies`
  itself: the gate's `write()` records every `'external'` writer, the raw write route included, so
  it could not be the seam. The gate's signal is untouched. `USER via` messages counted at
  acceptance (they travel by the mailbox).
- Codex baseline: the last `token_count` before the window, else a long session counts its whole
  life. Per-block sums for both harnesses; seen ids expire with their blocks; cache eviction.
- Token states per source (read / reading / partial / unreadable) instead of per cell.
- Window snapped to 240 six-minute blocks; coverage rows make "since" survive restarts with no
  input.
- Quota now has a stated data path (same reader pass) and a "reading…" state.
- Migration v23 named, with the two tests that pin v22.
- Read renamed `/api/site/usage` (Tower already has `/api/overview`). Agents' memory series cut.
- Scope: Open Question 4 offers the owner the cut (time and tokens to 4.0.x) if the candidate
  cannot wait.

## 2026-12-05: Plan

Spec approved by the owner with additions: show the figures through Codev Cloud; order Machine →
Decisions → quota → Workspaces; "Quota is possible for Claude! … Same Gemini. Really explore."
The spec is amended in the first plan commit; the plan lists each amendment at its top.

Exploration, read-only, no token printed or kept, no live agent touched:
- **Claude quota: readable.** One GET to the undocumented `api.anthropic.com/api/oauth/usage`
  (as `cswap` does) returned 200: `five_hour`/`seven_day` utilization and resets, per-model weekly
  entries in `limits[]`, `extra_usage`. Token from the Keychain via `/usr/bin/security`.
  `cswap`'s source puts the budget at ~28–30 requests per trailing hour, conservatively per
  account, and another tool polling the same account (such as `cswap`) shares it: so Codev reads only while the Overview is
  viewed, at most every 10 min, silent for an hour after a 429, never refreshes a token, and says
  "stale" when the token has lapsed.
- **Gemini quota: readable** with agy's own `agy usage --json` (listed in `agy --help`, "Show
  account quota usage"): groups "Gemini Models" and "Claude and GPT models", 5-hour and weekly
  windows with `remaining_fraction` and reset times. Zero turns, zero tokens, no conversation left.
  It names no account. agy's credentials are not in any file Codev can check, and agy opens a
  browser sign-in when it needs one, so Tower runs it only on a known signed-in verdict.
- **Codex quota per account**: rollouts carry `session_meta.creator_account_id`; `auth.json`
  names the current sign-in.
- "Per account": Claude: the signed-in account live, plus the last reading of each other account
  seen this run (cswap switches); not cswap's private store. Codex: each account with a call in
  24 h. Gemini: its one sign-in.

Plan: five phases, each one commit: (1) "Workspaces" + order + Agents table; (2) load history,
the usage read, charts; (3) Harnesses block + quota; (4) owner's time (migration v23); (5) tokens.

### Plan review, iteration 1 (codex, claude: both REQUEST_CHANGES)

All points verified and accepted. The serious one (claude): the Playwright Towers are not "under
test" (`isUnderTest()` needs VITEST, CODEV_TEST_ISOLATION or NODE_ENV=test; the configs set none),
and the default config's Tower runs with the real HOME. As planned, a local browser run could have
read the real Keychain and called the real endpoint. Fixed: the readers key on
`CODEV_TOWER_USAGE_HOME`'s presence (Keychain never read; endpoint override loopback-only), every
Playwright Tower sets it (guarded by a test), and the 2093 suite gets its own isolated Tower with
stub CLIs. Also: Gemini's check dispatched in site-status (lib's checkHarness throws for unknown
names); the agy verdict reader takes its directory; the `USER via` count moved to one seam, the
mailbox's `enqueue()`; the 1 h hold after a changed Claude answer; browser scenarios 16–17;
`codev-web` tests in every phase's acceptance; timers unref'd.

## 2026-12-06: State saved for a machine shutdown (resume from here)

**Where it stands.** Porch phase `plan`, gate `plan-approval` **requested, not approved**. The
architect (main) did the gate check and left the decision to the owner. Branch `builder/spir-2093`
is pushed at `01bcdffd7` (the docs-only wording fix the architect asked for). Nothing else is
committed or uncommitted besides this entry. No background job, consult or server is running. No
PR is open yet.

**What is waiting on others.**
- The owner's word on `plan-approval`, relayed by the architect. Only then run
  `porch approve 2093 plan-approval --a-human-explicitly-approved-this`, then `porch next 2093`.
- The architect will say when PR #2094 (the #836 fix: porch cannot advance past a plan phase
  with reviews off) is installed. It is merged (`23ff8d40e`) but not installed.
- Open with the architect, unanswered: whether to rewrite the branch's history (commits
  `3bb959da7` and `f363b099a` still word the machine facts specifically). Leave it alone unless
  told.

**Next, once approved.** Implement Phase 1 of the plan: the "Workspaces" noun, block order
Machine → Decisions → (Harnesses later) → Workspaces, and the Agents table. **Message the
architect before Phase 1 ends** (the #836 note). Never `porch skip-phase` without the owner's
relayed word. Review trial: no per-phase consults. Commits `[Spec 2093][Phase: phase_N] …`,
explicit paths only.

**Standing limits (from the owner, via the architect).**
- Never print, log, store or refresh a token. No further live calls to the Claude usage endpoint
  or `agy usage` are needed: both shapes are confirmed. Do not run `cswap` with any option that
  switches accounts.
- Read-only under `~/.claude` and `~/.codex`. Do not launch the interactive `codex`. Do not
  touch a live agy agent.
- No real figure, account, email or path from this machine in the spec, plan, tests,
  screenshots, PR or issues. Fixtures use `owner@example.com` and made-up numbers.
- Before the PR: Playwright against a scratch Tower with screenshots; update
  `docs/releases/v4.0.0-mughal.md` (database 19 → 23, the blocks, "Workspaces"); run the
  Windows workflow on the branch.

## 2026-12-06: Plan approved

The owner approved `plan-approval` (decision main-140, at plan commit `01bcdffd7`), relayed by
the architect; `porch approve` run. The approval carries one addition, to be made in the first
implement commit: a setting that turns the Claude and Gemini quota reads off (on by default),
named in `.codev/config.json` terms, with what the Harnesses rows show when it is off, a test that
no credential is read, no call made and no agy run while it is off, and a line in the release
notes beside the "undocumented" wording. The architect is installing main on this Mac (Tower
restarts briefly) and will say when the porch fix (PR #2094) is live; if the first coding step is
done before that, stop and message the architect. No `porch skip-phase`.

## 2026-12-06: Implement, Phase 1 (Workspaces noun, block order, Agents table)

**The owner's addition, in this first implement commit.** Spec R7f and plan amendment 7: the
machine setting `tower.quotaCalls` in `~/.codev/config.json` (read through `loadMachineConfig()`,
like `siteManager.enabled`; `true` by default) turns off Claude's credential read and usage call
and the `agy usage` run. Off, the Claude and Gemini rows keep sign-in and plan and say "Quota
reading is turned off (tower.quotaCalls in ~/.codev/config.json)" (new state `off`); a malformed
value calls nothing and says why. Codex quota is not covered: it is read from rollout files on the
machine, with no credential, call or process. Built and tested in Phase 3 (a spy test: no
Keychain or file read, no fetch, no agy run); its line goes into the 4.0.0 notes there.

**Phase 1 built.**
- `SITE_NOUN` and its `tower.html` twin say workspace(s); every Site view string, comment, test and
  doc that said team(s) now says workspace(s). The dashboard's Team/People tab is untouched.
- Overview order: Machine, Decisions, Workspaces. The Workspaces heading is "Workspaces · N
  running" (no stopped count, no stopped line). The block keeps its asking lines and gains a table
  (Workspace, Agents). The Agents cell is counted from the tree's architect nodes: live,
  non-exited architects, and unfinished, non-exited builders, with how many of them are working
  (equal to the tree's `activity.working`, asserted).
- `overviewWorkspaceTable(tree)` takes only the tree: the decisions chips are already on its
  nodes, so the plan's second argument would be unused.
- New Playwright suite `spec-2093-overview.test.ts`, added to `SITE_MANAGER_SUITE`.

**Environment note.** This Mac's default node is 26, where Node's own global `localStorage`
hides jsdom's: 97 web tests (Terminal, VirtualKeyboard, one Site view mount test) fail there
with `localStorage.getItem` undefined, unrelated to this change. Under Node 22 (CI's version) the
web suite passes in full. (Homebrew's `node@22` link points at 26 here; fnm's 22.22.0 is real.)

**Porch.** The architect reported main installed (7fbb5e953) with the #836 porch fix (PR #2094)
live, so `porch done` should advance past this phase with impl reviews off. If it does not:
report what porch printed; no `porch skip-phase`.

## 2026-12-06: Implement, Phase 2 (load history, the usage read, the Machine charts)

**Built.**
- Tower: `servers/load-history.ts` samples the 1-minute load and memory in use (total less the
  available figure `/api/site` reads, through the same `readAvailableMemory`) at Tower's start and
  every 60 s on an unref'd timer, in a ring of 1,440. It serves 5-minute peak buckets (a bucket with
  no sample is absent; an unreadable figure is null, a gap) and the latest sample. A failed memory
  read is logged once until it works again. Started beside the harness refresher, stopped beside it.
- `GET /api/site/usage` (`servers/site-usage.ts`), behind the key like the other site reads, serves
  the load history with `usage: null` and `usageReason: 'not read by this build'`. Phase 3 fills
  usage. `/api/site` is unchanged (a route test holds its field list).
- View: a third read in `siteReads.ts`, run at once when the Overview is shown and every 60 s while
  it is shown and the page visible. The decisions read and this one now share one poller
  (`shownRead`). A 404 to it is a new failure kind, `absent` ("not available on this Tower's
  version"). `machineCharts.ts` is the pure model (24 h axis ending at the read's own
  `generatedAt`, so Tower's clock places the samples; 6-hourly ticks on the viewer's clock, none
  within an hour of "now"; steps per bucket, runs broken at a missing or unread bucket and split by
  tone, joined across a tone change; text equivalents; "since"; Windows' reason). `LoadChart.tsx`
  draws both charts as SVG. The machine line drops load and memory; the `/api/site` shape check no
  longer reads them.
- The prefix stand-in can stamp the tunnel client's marker (`tunnelMarker`), for scenario 17.

**Choices worth knowing.**
- Each bucket is drawn as a step across its five minutes, at its peak: a single bucket (a Tower
  that just started) is visible, and nothing is interpolated between peaks.
- The axis ends at the answer's `generatedAt`, not the browser's clock: through Codev Cloud the
  browser may be on another machine with another clock.
- On a 404 the last charts are not drawn: they came from the newer Tower it replaced.

**Pane bundle.** `site-manager-pane.js` 1,084,491 → 1,090,516 bytes (+6,025; gzip 322,367 →
324,392, +2,025); the stylesheet 55,628 → 56,775. No dependency added.

**Verified.** `pnpm build`; codev unit suite 12,503 passed; web suite 950 passed under Node 22;
site-manager Playwright suite 71 passed, 2 skipped (the screenshot tests); residue check OK.

## 2026-12-06: Implement, Phase 3 (Harnesses block: Gemini and quota per account)

**Built.**
- `servers/quota/`: three pull-only readers behind one facade (`QuotaReaders`), asked only by
  `GET /api/site/usage`; each answers at once with its last result and refreshes beside it, one
  attempt in flight, no timers.
  - Claude (`claude-usage.ts`): the undocumented usage endpoint, at most one attempt per 10 min.
    The credential is read per call (Keychain through `/usr/bin/security` on macOS, the item named
    as Claude Code names it, NFC-hashed; else `.credentials.json`) and dropped; never refreshed,
    written or logged. A failed `security` read drops its stdout before the message is built.
    Holds: 401/403 until the credential's `expiresAt|accountUuid` changes; 429 an hour, or
    Retry-After + 15 min, capped at 2 h; a changed shape an hour. An expired token is `stale`
    with no call. Readings are kept per account, so a switched-away account stays as "other".
  - Codex (`codex-quota.ts`): rollouts modified in 24 h, newest first, first line for the
    account, read back from the end in 64 KB byte steps (partial lines carried as bytes) to 1 MB;
    newest reading per account; the `auth.json` account is the current one. Once a minute, 5 s
    budget.
  - Gemini (`agy-quota.ts`): `agy usage --json` at most once per 10 min, only on a known
    signed-in verdict (its own last run, else the consult lane's cache, read with
    `readAgyAuthVerdict`, no TTL, bin path must match). Exit 2 is the API-key sign-in.
  - `tower.quotaCalls` (machine config, validated in `loadMachineConfig`) is read on every ask:
    off gives `off` for Claude and Gemini and drops an in-flight answer; malformed gives
    `unreadable` with the error; Codex is read either way.
- Gemini joins `/api/site`'s harnesses through Tower's own check (`gemini-harness.ts`): installed
  by `resolveAgyBin` (pinned-only under a test or a fixture home), signed in from the reader's
  `signIn`. The refresher runs no agy command. With a fixture home and no pinned agy, the quota
  says "not checked" as the row does, not "agy is not installed" (the first browser run showed
  the two disagreeing).
- `/api/site` harnesses gain `plan` (Claude's `subscriptionType`, from the shared checks).
- View: `site/harnesses.ts` (pure) and the Harnesses block after Decisions; the harness figures
  leave the machine line. Machine tab: Gemini's row shows its verdict's age beside "yes".
- R11: `quota/usage-home.ts` keys on `CODEV_TOWER_USAGE_HOME`. Every Playwright Tower sets it
  (`e2e/usage-home-env.ts`, an empty home); `spec-2093-playwright-isolation.test.ts` reads the
  configs and fails on a Tower webServer without it. The site-manager config gains a third Tower
  (`e2e/site-manager-usage-tower.ts`: fixture home, stub claude/codex/agy, `CODEV_TEST_ISOLATION=1`)
  and a fourth webServer, the stub usage endpoint (`helpers/stub-claude-usage-server.mjs`).
- Docs: the 4.0.0 notes (block, Gemini, undocumented sources, `"tower": { "quotaCalls": false }`),
  `agent-farm.md` in both trees, `arch.md` (route row, Overview blocks, a quota-readers note).

- `commands/consult/agy-bin.ts`: `resolveAgyBin`, `isRealAgyCli` and `agyRespondsToVersion` moved
  out of `consult/index.ts` (which re-exports them), so Tower imports the resolver alone. Importing
  `consult/index.ts` pulled the consult command's whole module graph into Tower, and the Windows
  console guard (#1919) flagged 24 of its spawns as reachable from a console-less process.

**Deviations from the plan.**
- `lib/harness-checks.ts` changed (the plan said unchanged): `HarnessCheck` gains `plan`, so the
  Claude row's plan shows from the sign-in check even with quota off (R7e, R7f).
- `SiteQuotaWindow.usedPercent` is nullable: Claude's null `five_hour` is "no window open".
- Gemini signed out is decided only from the consult cache's `unauth`: agy's own signed-out output
  is unknown and was not probed, so any other failed run falls back to the cache.
- `spec-2093-overview.test.ts`: only its new Harnesses test runs on the usage Tower; the Phase 1
  workspace tests stay on the main Tower, which needs no quota.
- The 429 note is the spec's words ("Claude is limiting usage reads; next try at 15:42"); Codex's
  other accounts read "another account · …2222" (R7a). Gemini's unknown sign-in says R7d's sentence
  once, not again as the quota note.

**Pane bundle.** `site-manager-pane.js` 1,090,516 → 1,097,151 bytes (+6,635; gzip 324,392 →
326,481, +2,089); the stylesheet 56,775 → 58,859. No dependency added.

**Verified.** `pnpm build`; codev unit suite 12,570 passed; web suite 986 passed under Node 22;
site-manager Playwright suite 72 passed, 2 skipped (the screenshot tests), on four servers: the
main Tower, the off-Tower, the usage Tower and its stub endpoint; residue check OK. No real
credential, endpoint or agy was touched: the readers ran only against fakes, stubs and fixture
homes with made-up accounts.

## 2026-12-06: Implement, Phase 4 (the owner's time: input counts and the Your time column)

- `owner_input_blocks` (migration v23, `GLOBAL_CURRENT_VERSION` 23), no key: each write replaces
  a block's rows. The v22 pins moved to 23; `spec-2093-migration-v23.test.ts` walks v22 → v23 and
  checks the table matches a fresh install.
- The count: `PtySession.handleUserInput` calls `onLiveInput` when `stripTerminalReplies` leaves
  anything (the gate's `write()`, `inputSeq`, `lastInputAt`, `WriteOrigin` untouched);
  `TerminalManager.setLiveInputListener`, read per call so earlier sessions count too. `USER via`:
  `mailbox.enqueue()` tells `setLocalEnqueueObserver` after the INSERT (a throwing observer is
  caught and logged); the recorder counts `VSCODE_USER_SENDER` and `DECISIONS_TAB_SENDER`.
- `servers/owner-time.ts`: `OwnerInputRecorder` (memory per block; an unref'd timer at each
  boundary + 50 ms; flush at start, boundary and shutdown; coverage rows; 25 h prune; the current
  block read back at start; `unsaved` with the reason when a write fails, `unreadable` when the
  record cannot be read). Wired in `tower-server.ts` after the load history, stopped before the
  terminals are torn down. `lib/owner-minutes.ts`: the R4 method, pure.
- `site-usage.ts` serves `time` and each row's `minutes`; with the record stopped the time is
  `unreadable`, "the record of your input is not running".
- View: the Your time column (`overviewTimeColumn`), rows for stopped or no longer known
  workspaces with time (sorted by name; a removed one by its last segment, no link), "Not in a
  workspace", "All" in a `tfoot`, the note with its limits and "since", "not known" with the
  reason as the cell's tooltip. `isUsageReport` checks `rows` and `time`.
- Docs: the 4.0.0 notes (database 19 → 23; the Your time column and its limits); `arch.md` (the
  route row, the Overview table, a paragraph on the owner's time).

**Deviations from the plan.**
- One transaction per flush, covering every unsaved block plus the current one, rather than one per
  block: a write is all or nothing, so no block is ever half-written either way.
- The minutes are worked out on each read, from the saved rows plus the blocks in memory (memory
  wins for a block it holds), rather than kept as a running total.
- The tie rule's "previous block" is the last assigned block in the window (a filled gap counts).
- The window and block math moved from `site-usage.ts` to `lib/usage-window.ts`, shared by the
  recorder and the read.
- The route-level `USER via` tests (`POST /api/send` from each sender, a Decisions ruling, a
  refused send) are in `tower-routes.test.ts`, whose mocks already carry those routes; the new
  `spec-2093-owner-input.test.ts` covers the terminals, the recorder, and the read through a real
  Tower request handler.
- A record not running gives `unreadable` with its own reason (the plan named only `unsaved`).
- "since" adds "yesterday" when the record began on the day before the read: a time of day alone
  read as a time still to come.
- Table rows gained `kind` and `path`.
- The Playwright test sends one message as `vscode-user` to a scratch workspace on the usage Tower,
  whose `global.db` is made before it starts with made-up blocks (a workspace it does not know,
  one in no workspace, a record begun 8 h ago).
- `spec-2045-site-view.test.ts`'s fixed-report tests now answer the usage read from a made-up
  fixture too (a day of load, no quota, the fixture's minutes): Tower's own record of the owner's
  input depends on what other tests typed, and a rerouted live read could still be in flight when a
  test closed its page. Its Overview test checks the column, the "All" row and the note.
- `peer-storage-migration.test.ts` pins every migration's log line after v21; v23's is added.

**Pane bundle.** `site-manager-pane.js` 1,097,151 → 1,100,508 bytes (+3,357; gzip 326,481 →
327,626, +1,145); the stylesheet 58,859 → 59,324. No dependency added.

**Verified.** `pnpm build`; codev unit suite 12,620 passed, then the one log-chain pin it caught
fixed and rerun with the #1473 gate suites by name (`pty-session-input-signal`, `terminal-replies`,
`pir-1473-input-race-gate`, `bugfix-1664-composer-stability-gate`,
`bugfix-1573-delivery-verification`, `spec-1658-conpty-gate-replay`: 242 passed, files unchanged);
web suite 1,007 passed under Node 22; site-manager Playwright: 63 passed in the full run, and
`spec-2045-site-view.test.ts`, the one file changed after it, 26 passed on its rerun (2 skipped,
the screenshot tests); residue check OK.

## Phase 5: tokens per workspace from Claude and Codex records (2026-12-06)

**Built.**
- `servers/session-tokens/`: `listing.ts` (Claude's `projects/<folder>/*.jsonl` and their
  `subagents/`, Codex's `sessions/YYYY/MM/DD/rollout-*.jsonl`, by mtime within the window; Codex's
  quota reader now lists through it), `seek.ts` (the binary search to the window, over counted
  lines only), `counts.ts`, `claude.ts`, `codex.ts`, `attribute.ts`, `reader.ts` (the incremental
  reader, its 2-minute refresh, and Tower's start, stop and report).
- Tower starts and stops the reader beside the load sampler, from the usage home (off under a test
  without a fixture home). `site-usage.ts` serves `usage.tokens` (per source: read, reading,
  unreadable, not-recorded) and each row's tokens per harness, merging token and minute rows by
  path; Gemini is always listed as not recorded, OpenCode only when installed.
- The view: a "Tokens · 24 h" column before Your time (figures, "reading…", "· Codex only" with
  the note, "not known" with the reason), a per-harness, per-kind tooltip, "All" as the sum in
  every state, stopped rows for paths with tokens as well as time, and the note's opening sentence
  naming the sources and "as of". `isUsageReport` checks the tokens.
- Playwright: the usage Tower's fixture home holds made-up Claude transcripts and a Codex rollout
  naming a scratch workspace made before it starts (`usageWorkspace`), and a transcript in no
  workspace; the table test launches the workspace and checks both columns, the tooltip and the
  note, then takes the PR's screenshots (the whole Overview and each block) with made-up machine
  figures (`made-up-machine.ts`, shared with the machine-charts suite). `spec-2045-site-view`'s
  made-up usage carries tokens.
- Docs: the 4.0.0 notes (the Tokens column, its sources and costs), `arch.md` (the route row, the
  Overview table, a paragraph on the reader), `agent-farm.md` in both trees.

**Deviations from the plan.**
- Subagent transcripts (`<session>/subagents/*.jsonl`) are counted: they are the session's agents'
  tokens, under the same message-id rule.
- Attribution happens at report time, not when a file is read: a file keeps its directory's key,
  and the report matches it against `getListedWorkspacePaths()` (extracted from `getInstances`, the
  set the agents read lists). A workspace launched after its records were read gets them at once.
- The seek keys on counted lines only: on real transcripts, other line types run up to hours out
  of time order. It probes the file's first counted line before searching, and probes out of time
  order with each other, or a counted line stepping back in a file entered by seeking, read the
  file whole.
- A file with no counted line in reach is read whole from its start (short files), so an
  unrecognised format is still seen.
- "unrecognised record format" is decided on usage-shaped lines only (Claude's `assistant` lines,
  Codex's `token_count` with `info`) of an unknown shape, with none counted; a fresh Codex rollout
  whose only `token_count` has `info: null` is read, not unrecognised.
- Codex: a read-back that finds no `token_count` within 1 MB reads the file from its start; a
  cumulative figure that falls adds nothing for that kind and becomes the new baseline.
- Lines over 16 MB are skipped and counted as bad.
- The site-manager teardown now also stops the usage Tower, ends its shellpers and removes its
  scratch workspace (before, nothing stopped it).

**Pane bundle.** `site-manager-pane.js` 1,100,508 → 1,103,723 bytes (+3,215); the stylesheet
59,324, unchanged. No dependency added.

**Verified.** `pnpm build`; the changed tests and the web app type-check; codev unit suite 12,653
passed (549 files); web suite 1,019 passed under Node 22; site-manager Playwright 73 passed (2
skipped, the opt-in 2045 screenshot tests), the screenshots looked at; residue check OK.

## 2026-12-06: Review

**Found at review, fixed in the PR.**
- Gemini's sign-in (R8): the Harnesses row took it from the 10-minute harness check, so for up to
  10 minutes after Tower's start it showed the consult lane's cached verdict beside a fresh
  `agy usage` reading (visible in the PR's own screenshot). The view now takes it from a `read`
  Gemini quota entry. A view test and a Playwright assertion pin it.
- The charts' time labels: "12:00 AM" was drawn over "now" on a 12-hour clock (the one-hour
  clearance fit only 24-hour labels). The clearance now follows each label's width; a unit test
  covers both clocks, and a pinned-time browser test measures the drawn boxes (run once against
  the old rule: it failed).
- Three test-file type errors (one from this branch, two from `main`'s #2061) fixed.

**Measured.** The session reader on 844 MB of made-up records: first pass 358 ms for the 310 MB in
the window; 8 ms with nothing new; 9 ms after a 0.3 MB append; event-loop delay at most 13 ms;
sums equal to a hand count.

**Windows** workflow dispatched on the branch (run 47631193260, platform code as of Phase 5).

## 2026-12-06: Review, the PR's consultation

**Windows.** Run 47631193260 failed three unit tests: two were a real attribution bug (a missing
path under an 8.3-named directory kept its short spelling; fixed in `attribute.ts`, `dc984c9cb`),
one was `bugfix-2084`'s, fixed on `main`. A targeted run at `dc984c9cb` passed.

**Consultation (PR, round 1).** Codex: REQUEST_CHANGES, only for the failed and stale Windows run.
Claude: COMMENT, seven minor findings, each checked in the code first and all addressed:
- the kept quota readers had no log (the harness refresher made them first, without one); they now
  adopt the first log a caller gives (route test; failed against the old memo);
- Gemini's sign-in follows any `agy usage` answer (`signedInAt` on its quota entry), API-key
  sign-ins included;
- `existingTowerQuota()` deleted; the listing's root read once per pass; the listed workspaces'
  keys kept per set until the next pass (about 1.4 ms per read for 50 workspaces; test fails
  without the cache); the review's wording and its "Pending" section.

**Merged `main`** (60 commits, no conflict, no new migration: v23 stays the latest), so the Windows
run validates the branch as it lands. At `37598d1af`: codev 12,874 passed, web 1,021, site-manager
Playwright 74 passed + 2 skipped; Windows run 47633612204 passed every job, Tower start included.

## 2026-12-06: Review, the architect's integration review

The architect relayed two points from a Codex review on the final head (not a gate ruling), both
checked in the code and both right:
- `CODEV_TOWER_USAGE_HOME=""` was read as absent, so a Tower not under test took the real home
  (a control run got `real`). Set but empty is now `off` with its reason; `emptyUsageHome()`
  refuses an empty or relative path.
- The Workspaces block kept tokens and time after a failed later usage read without saying so; it
  now says when they were read and why the latest read failed (R10).
The optional bound on the session listing is a follow-up: a cut-off listing would drop cached
counts. History left as is, by the architect's ruling. CI green on `272589c55`.
