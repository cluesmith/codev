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
