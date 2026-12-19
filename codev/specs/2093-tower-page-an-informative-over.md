# Specification: Tower page, an informative Overview

> **Amended at plan**, as the owner directed at spec approval ("Quota is possible for Claude! …
> Same Gemini. Really explore. Machine load should be first. Then decisions. Then quota."):
> the figures are shown through Codev Cloud too (R9); the Overview's order is Machine, Decisions,
> Harnesses, Workspaces (R0); Claude quota is read from its undocumented usage endpoint (R7b) and
> Gemini quota from `agy usage` (R7d); what "per account" means is stated per harness (R7a).
> The owner's time (R4) is unchanged. The plan lists each amendment.
>
> **Amended at plan approval**, as the owner directed: a machine setting turns the Claude and
> Gemini quota reads off (R7f; on by default), with what the Harnesses rows show then, a test that
> nothing is read, called or run while it is off, and a line in the 4.0.0 notes.

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

The Tower page's **Overview** tab is the first thing the owner sees on the machine's home page.
Today it lists the open decisions, one text line per running workspace, and one line of machine
figures. The owner finds it uninformative: it does not show how busy each workspace is, what the
agents are costing, how much of the owner's own time each workspace took, how the machine has been
loaded over the day, or how close each harness account is to its limit. It also calls workspaces
"teams", a word the owner has now ruled out.

The 4.0.0 release candidate waits on this work, so it must stay small enough to ship: one table,
one chart component, one new read, no new runtime dependency. Behind the page it still needs three
small background jobs in Tower and one `global.db` table; Open Question 4 names the cut if the
candidate cannot wait for all of it.

The owner gave seven points as **suggestions, not requirements**. This spec weighs each, says
where one cannot be done as asked, and says what is done instead.

## Current State

The page is `templates/tower.html` with the Site view bundle (`apps/web/src/site/`) drawn into its
Overview, Decisions and Teams tabs; Machine is the page's own script (Specs 2041 and 2045, issues
#2060 and #2061).

**Overview today** (`OverviewView.tsx`, `overview.ts`), three blocks:

1. **Decisions · N open**: the oldest five open items, one line each, and "and N more".
2. **Teams · N running · N stopped**: every asking agent (one line each), one line per running
   workspace (`alpha  2 decisions  1 asking  2 working · 1 idle`), and "36 stopped · 2 with open
   decisions".
3. **Machine**: one line of figures from `GET /api/site` (load, memory, lowest disk, Codev
   version, harness sign-in, cloud and peer warnings) and a "Machine details" link.

**What Tower knows and does not:**

| Fact | Today |
|---|---|
| Each workspace's live architects and builders, and each one's state (working, asking, idle, exited) | Known: `GET /api/site/agents`, built into the tree by `siteTree.ts` |
| Machine load and memory | One reading per `GET /api/site` (10 s while shown); **no history** is kept |
| Tokens per workspace | **Not read anywhere** |
| The owner's time per workspace | **Not read anywhere**. Tower's terminals see every keystroke a person's terminal client sends (`PtySession.handleUserInput`, the one path every live client takes), but keep only the last input time, in memory |
| Harnesses | `claude`, `codex`, `opencode` (`CHECKED_HARNESSES`): installed and signed in, refreshed every 10 min. **Gemini (`agy`) is not reported** |
| Quota | **Not read anywhere** |

**The word.** `SITE_NOUN = { one: 'team', many: 'teams' }` in `apps/web/src/site/siteNoun.ts` and
its twin in `tower.html` put "Teams" on the tab, headings, rows, empty states and the Add form; the
Site Manager's role, `arch.md`, `agent-farm.md`, the testing guide and the v4.0.0 release notes say
"Teams" too. Routes, types, ids and error text already say "workspace".

### What each harness exposes (findings, read on a development machine)

These were read from the harnesses' own records and documentation, without launching codex and
without touching any running agent. At plan time, with the owner's leave, the Claude usage endpoint
was called once and `agy usage --json` run once, to confirm their shapes; neither token nor figure
was printed or kept. No figure from that machine appears in this spec.

| | Claude Code | Codex | Gemini (Antigravity CLI, `agy`) |
|---|---|---|---|
| **Session records** | `~/.claude/projects/<folder>/<session>.jsonl` (or under `$CLAUDE_CONFIG_DIR`), one JSON object per line, append-only, in time order. Each line carries `timestamp` and `cwd`. On a heavy machine: thousands of files, over ten gigabytes, single files past 100 MB. | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (or under `$CODEX_HOME`), filed by the session's **start** date and appended to for its whole life. First line `session_meta` carries `cwd`. Thousands of files, gigabytes. | `~/.gemini/antigravity-cli/conversations/<id>.db`: one SQLite database per conversation, its content in undocumented protobuf blobs. |
| **Tokens** | Each `assistant` line's `message.usage`: `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`. One API message spans several lines that repeat the same usage, so lines are counted once per `message.id`. | `event_msg` lines of type `token_count`: `info.total_token_usage` (cumulative for the session: `input_tokens`, `cached_input_tokens`, `output_tokens`, `total_tokens`) and `info.last_token_usage`. | **Not readable.** Usage, if recorded, is inside undocumented protobuf; decoding it would be guessing field numbers that can change in any release. |
| **Quota** | **Available through an undocumented endpoint** (amended at plan, see below). `GET https://api.anthropic.com/api/oauth/usage` with Claude Code's stored OAuth access token and `anthropic-beta: oauth-2025-04-20`, as community tools (`cswap`) read it. It answers `five_hour` and `seven_day` (`utilization` as a percentage, `resets_at`; either may be null), a `limits[]` list whose entries with `scope.model.display_name` are per-model weekly windows (`percent`, `resets_at`), and `extra_usage`. A live read confirmed the shape; the answer carries no rate-limit headers. Its request budget is unpublished: `cswap`'s authors measured about 28–30 requests per trailing hour, conservatively per account, with a 429 clearing only as requests age out over about an hour. A status-line command inside a live session also gets `rate_limits` (documented), and transcripts record a limit when one is hit; neither is used now. The plan is `subscriptionType` from `claude auth status --json`, which Tower's check already runs. | **Available, as of the last model call.** Every `token_count` line carries `rate_limits`: `plan_type`, `primary` and `secondary` windows (`used_percent`, `window_minutes`, `resets_at`), `credits`, `rate_limit_reached_type`. Each rollout's `session_meta.creator_account_id` names the account it ran under; `$CODEX_HOME/auth.json`'s `tokens.account_id` names the current sign-in. | **Available through agy's own command** (amended at plan). `agy usage --json`, which agy's release notes describe as checking "account quota from the command line without starting a conversation", answers `command.data.groups[]` ("Gemini Models", "Claude and GPT models"), each with `buckets[]` (`id`, `name`, `window`: `weekly` or `5h`, `remaining_fraction`, `reset_time`). One run confirmed it: zero turns, zero tokens, no conversation file left behind. With a `GEMINI_API_KEY` sign-in it exits 2 (a key has no account quota). |
| **Signed in** | `claude auth status` (Tower's check today) | `codex login status` (Tower's check today) | A model call (`codev doctor`'s `agy --print` probe, which spends quota and opens a browser sign-in tab when signed out), or now `agy usage` succeeding, which makes no model call. The consult lane keeps its probe's verdict in `~/.cache/codev/agy-auth.json` with its time. |
| **Credential** | macOS: the Keychain item `Claude Code-credentials` (suffixed `-<first 8 hex of sha256>` of `CLAUDE_SECURESTORAGE_CONFIG_DIR` or `CLAUDE_CONFIG_DIR` when set), readable by `/usr/bin/security`; elsewhere `<config dir>/.credentials.json`. Its `claudeAiOauth` carries the access token, `expiresAt`, `accountUuid` and `subscriptionType`. The token lasts several hours and Claude Code renews it on a session's next call after it lapses. | Not needed (rollouts carry the quota) | Not needed (`agy usage` reads its own) |

## Desired State

### The page, drawn

The Overview tab after this work, with made-up figures and a made-up account. Four blocks, top to
bottom, in the order the owner set at spec approval: **Machine, Decisions, Harnesses (quota),
Workspaces**. Every heading and every workspace row is a link to its tab and row, as today.

```
 Overview   Decisions 3   Workspaces 1 asking   Machine
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Machine                                                            Machine details › │
│   Load · 24 h                              Memory in use · 24 h                      │
│   18 ┤- - - - - - - - - - - - - - CPUs     64 GB ┤- - - - - - - - - - - - - - total  │
│      │            ▁▃▅▇▅▃        ▂▄▆▃         │              ▄▅▆▆▅▄▄▅▆▆▇▇▆▆▅          │
│      │▁▁▂▂▁▁▁▁▂▃▅▇██▇▅▃▂▁▁▂▂▄▆██▆▄▃▂ 6.2     │▃▃▃▃▃▃▄▄▅▅▆▆████████████████ 41 GB   │
│    0 └┬──────┬──────┬──────┬──────┬        0 └┬──────┬──────┬──────┬──────┬           │
│      15:00  21:00  03:00  09:00  now          15:00  21:00  03:00  09:00  now         │
│   Disk 148 GB free · Codev 4.0.0                                                      │
│                                                                                      │
│ Decisions · 3 open                                                                   │
│   alpha › main-14    Ship the cache change behind a flag?                       2 d  │
│   beta › main-3      Which region for the staging database?                     5 h  │
│   alpha › main-15    Keep the old route for one release?                     40 min  │
│                                                                                      │
│ Harnesses                                                                            │
│   Claude    signed in · Max · owner@example.com                          as of 14:20 │
│               5-hour           ▓▓▓░░░░░░░  31% · resets 16:10                        │
│               weekly           ▓▓▓▓▓▓░░░░  58% · resets Tue 09:00                    │
│               weekly · Opus    ▓▓░░░░░░░░  17% · resets Tue 09:00                    │
│             other account seen today: second@example.com · weekly 74%   as of 09:05  │
│   Codex     signed in · Pro                                              as of 14:22 │
│               5-hour           ▓░░░░░░░░░  12% · resets 15:40                        │
│               weekly           ▓░░░░░░░░░   6% · resets Tue 09:00                    │
│   Gemini    signed in                                                    as of 14:18 │
│               Gemini models    5-hour ▓░░░░ 10% · weekly ▓▓░░░ 35% · resets Mon 00:00 │
│               Claude and GPT   5-hour ░░░░░  0% · weekly ▓░░░░ 12% · resets Mon 00:00 │
│   OpenCode  sign-in not checked: multi-provider                                      │
│   Claude and Gemini quota come from endpoints their makers do not document.          │
│                                                                                      │
│ Workspaces · 3 running                                                               │
│   ◆ beta › spir-12   at a permission prompt: Bash · 4 min                            │
│                                                                                      │
│   Workspace                Agents                            Tokens · 24 h  Your time │
│   ───────────────────────  ────────────────────────────────  ─────────────  ───────── │
│   alpha   2 decisions      1 architect · 3 builders · 2 working     18.4M  1 h 48 min │
│   beta    1 asking         2 architects · 1 builder · 1 working      6.1M     36 min  │
│   gamma                    1 architect                                 0      0 min  │
│   delta                    stopped                                   2.2M     12 min  │
│   Not in a workspace                                                 0.4M      6 min  │
│   ──────────────────────────────────────────────────────────────────────────────────  │
│   All                                                               27.1M  2 h 42 min │
│   Tokens from Claude and Codex session records, as of 14:20; Gemini keeps none Codev  │
│   can read. Your time is an estimate from what you sent to Tower's terminals, in      │
│   6-minute blocks: reading and thinking away from them are missed.                    │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### The owner's seven points, weighed

| # | Point | Verdict | What is done |
|---|---|---|---|
| 1 | Decisions stay at the top | **Superseded by the owner at spec approval** | "Machine load should be first. Then decisions. Then quota." The order is Machine, Decisions, Harnesses (quota), Workspaces. The Decisions block's content is unchanged. |
| 2 | "Workspaces", not "Teams" | **As asked (decided)** | Everywhere the Tower page says it: tab, headings, row text, empty states, the Add form, the Site Manager's role, tests and docs. |
| 3 | Do not say how many workspaces are stopped | **As asked** | The Overview's heading says only "N running"; the "36 stopped · 2 with open decisions" line is gone. A stopped workspace appears in the table only when it has tokens or time in the last 24 h, marked "stopped", never counted. (The Workspaces tab's stopped group, which lists them, keeps its label.) |
| 4 | Workspaces as a table: name; architects and builders running and how many are active; tokens over 24 h; the owner's minutes over 24 h | **As asked, with limits** | One table, below. Tokens: Claude and Codex only (Gemini's records cannot be read). Minutes: from what Tower sees the owner send to its terminals, not from transcripts (see R4). |
| 5 | Machine load as charts | **As asked** | Two charts, load and memory in use, over 24 h, from samples Tower keeps in memory. Disk and the version stay as words. |
| 6 | Report on Gemini (`agy`) too | **As asked** | Gemini is a harness row. Installed is checked; signed in and quota come from `agy usage --json`, which makes no model call; until it has run, signed in is the consult lane's last probe verdict with its age. |
| 7 | Quota per account | **As asked, for the accounts Codev can see** (amended at plan) | Claude: the signed-in account's windows from the undocumented usage endpoint, and the last reading of each other account seen signed in since Tower started (an account switch, e.g. by `cswap`). Codex: each account's windows from its newest rollout in the window, as of that call. Gemini: the signed-in account's groups from `agy usage`. What "per account" can mean for each is in R7. |

### Requirements

**R0. Block order** (amended at plan, the owner's word at spec approval): Machine, Decisions,
Harnesses (quota), Workspaces.

**R1. Decisions block.** Unchanged in content; second, after Machine.

**R2. "Workspaces" everywhere on the Tower page.** The noun constant and its twin become
`{ one: 'workspace', many: 'workspaces' }`, and every string, label, heading, empty state, the Add
form's text, the footer's text, the escape hatch's lists, the Machine tab's table, the tab label
("Workspaces"), and the Site view's tests say it. The Site Manager's role and the docs that
describe the page (R12) say it, and the role drops "the page calls a workspace's agents a team".
**Not touched:** the workspace dashboard's **Team** tab (Spec 587, people and their GitHub
activity), which is a different feature, and anything already saying "workspace".

**R3. Workspaces block.**

- Heading: "Workspaces · N running" (no stopped count; "Workspaces" before the first read).
- The asking agents, one line each, above the table, as today.
- Then **one table**, one row per workspace. Rows, in order:
  1. each running workspace, in the Workspaces tab's order (by name, as `compareWorkspaces`; until
     Issue #2138 it was attention first);
  2. each stopped workspace with tokens or time in the window, by name (`compareWorkspaces`), its
     Agents cell "stopped";
  3. **"Not in a workspace"**, when any tokens or time belong to no known workspace (the Site
     Manager, sessions started elsewhere): shown, never dropped;
  4. a total row, **"All"**: the sum of the tokens and of the minutes above it.
- Columns:

| Column | Shows | Source |
|---|---|---|
| **Workspace** | Its name (a link to its row on the Workspaces tab), its open decisions chip and its asking chip, as the line shows them today | The agents and decisions reads, as today |
| **Agents** | "1 architect · 3 builders · 2 working": its architects and its unfinished builders whose agent has not exited, and how many of those are working (the owner's "active"). "no agents" for a running workspace with none; "stopped" for a stopped one | Derived from the tree's architect nodes (each live architect, and each architect node's `builders`, which leave out the finished fold), not from the tree's `summary`/`builderCount`, which count finished builders too. The working count equals the tree's `activity.working` for the same read |
| **Tokens · 24 h** | The total tokens its agents used in the window, compact ("18.4M", "920K", "0"); its tooltip splits it by harness and kind (input, cached input, output) | R5 |
| **Your time** | The owner's estimated minutes on it in the window ("1 h 48 min", "36 min", "0 min") | R4 |

- Under the table, one note naming the sources and the limits: which harnesses' tokens are counted
  and as of when; that the time is an estimate and what it misses (R4's limits); and, when Tower's
  record of the owner's input starts less than 24 h ago, "since 09:12".
- **A cell never shows zero for what could not be read.** Token states are decided per harness
  source, not per cell, because attribution is the same for every row:
  - every source read (a harness with no session directory at all counts as read, with no
    records): the cells are figures, zero included;
  - any source still on its first pass: every token cell, "All" included, says **"reading…"**;
  - some sources read and others not (a directory that cannot be listed): the cells sum the sources
    read, the column heading names them ("Tokens · 24 h · Codex only"), and the note says which
    harness is missing and why. "All" is the sum of the rows, under the same heading;
  - no source read: every token cell says **"not known"** (muted), the reason in its tooltip.

  Time cells are figures, or **"not known"** with the reason when the input record cannot be read.
  "All" is always the sum of the rows above it, in the same state as they are.

**R4. The owner's time.** The signal and the method:

- **Signal: what a person's terminal sends to Tower.** Tower counts each chunk of input a live
  terminal client sends to one of its terminals (the dashboard, the VS Code extension, the Tower
  page through Codev Cloud). Keys, pastes, Enter, and the scrolls and clicks a TUI listens for all
  count; the terminal's own automatic replies (DA, CPR, focus, …) do not.
- **Where it is counted, and what is left alone.** The delivery gate's input signal (#1473) is
  taken in `PtySession.write()` for every `'external'` writer, the raw
  `POST /api/terminals/:id/write` route and operator `^C`/ESC included, so it cannot tell a live
  client from a script. This count is therefore taken one level up, in
  `PtySession.handleUserInput()`, the wrapper only live-client sockets call, by applying the same
  pure reply filter (`stripTerminalReplies`) to the chunk and counting it when anything is left. The
  gate's own signal (`write()`, `inputSeq`, `lastInputAt`, `WriteOrigin`) is **not changed**:
  no new origin, no change to what it records. Mailbox deliveries (`write(…, 'delivery')`: agent
  messages, role prompts) and the raw write route never reach `handleUserInput`, so they never
  count.
- **A message the owner sends through a UI** travels by the mailbox, so it is counted separately:
  once, when Tower persists a message whose sender is a person through a UI (the senders whose
  header reads `### [USER via VS Code]` or `### [USER via Decisions tab]`, the Decisions tab's
  ruling notices included) to the mailbox, in the recipient's workspace, at that time. Every
  accepted local message is persisted exactly once, and a refused one never is.
- **Attribution:** the terminal's workspace, as Tower records it. Architect, builder and shell
  terminals all count: a person typing into a builder's terminal is the owner's time on that
  workspace. A terminal of no workspace (the Site Manager's) counts toward "Not in a workspace".
- **Record:** per 6-minute block (aligned to the epoch) and workspace, the number of counted
  inputs, in one new `global.db` table, `owner_input_blocks` (`block_start` epoch ms,
  `workspace_path` text, NULL for no workspace as elsewhere in `global.db`, `inputs` integer),
  added by a new global migration (v23). Nothing else is kept: no content, no keystrokes, no
  terminal ids. The current block's counts are held in memory and written when the block ends and
  at shutdown, so a crash loses at most one block.
- **Coverage:** for every block it runs through, Tower writes a row even when nothing was typed
  (`workspace_path` NULL, `inputs` 0, which adds no minutes). So the oldest row in the window is
  when the record begins, across restarts and with no input at all; when it is younger than the
  window, the page says "since <time>". Tower deletes its rows older than 25 hours and touches no
  other table.
- **The window,** for time and tokens alike: the 240 most recent 6-minute blocks, the current
  in-progress block included, so it starts on a block boundary between 23 h 54 min and 24 h ago.
- **Minutes (the issue's method):** over that window, a block with at least one counted input is
  active. If several workspaces have inputs in it, the one with the most wins;
  a tie goes to the previous block's workspace, and with no previous block, to the first by name.
  A run of one or two empty blocks between two active blocks is filled with the workspace of the
  block before the gap. Longer silence counts as nothing. A workspace's minutes are its blocks
  times six. Each block goes to exactly one workspace, so the "All" row is the owner's total.
- **Known limits, said on the page:** it measures interaction with Tower's terminals, so reading
  without scrolling, thinking, review in a browser and work outside Tower are missed, and it leans
  low; one keypress claims a whole block, so scattered touches lean high. It is labelled an
  estimate. A script that drives a terminal through Tower's terminal socket counts as a person (no
  rule can tell them apart there); the mailbox and `POST /api/terminals/:id/write` do not count.
  The record starts when this version first runs: before 24 h have passed, the note says "since
  <time>". If `global.db` cannot be written, the counts of the current run are still served from
  memory and the note says the record could not be saved, with the reason.
- **Why not transcripts (the issue's starting method):** see Approach 2.

**R5. Tokens per workspace.**

- **Sources:** Claude Code transcripts and Codex rollout files, as found under the directories the
  harnesses use in Tower's environment (`$CLAUDE_CONFIG_DIR` or `~/.claude`, `$CODEX_HOME` or
  `~/.codex`). Gemini: none (unreadable, R-findings). OpenCode: not read in this release; the note
  says so only when OpenCode is installed.
- **Counting, per file, into per-block sums** (the window of R4: 240 six-minute blocks):
  - Claude: each `assistant` line's usage goes into the block of its `timestamp`, once per
    `message.id`: input = `input_tokens` + `cache_creation_input_tokens`, cached input =
    `cache_read_input_tokens`, output = `output_tokens`. The ids already counted are kept per file
    with their block and dropped when their block leaves the window, so an id repeated across a
    block boundary counts once and the set never outgrows the window.
  - Codex: `total_token_usage` is cumulative per file, so each `token_count` line adds to its
    block the growth since the file's previous `token_count`: input = `input_tokens` −
    `cached_input_tokens`, cached input = `cached_input_tokens`, output = `output_tokens`. A
    repeated event adds nothing. The **baseline** for a file's first read is the last `token_count`
    line before the window's start (found by reading back from where the binary search lands), or
    zero when the file has none before the window; so a session begun days ago contributes only
    its growth inside the window.
  - A workspace's figure is the sum of its files' blocks in the window; the cell's total is the sum
    of the three kinds.
- **Attribution:** a session's working directory (Claude: the first `cwd` in the file; Codex:
  `session_meta.cwd`) is matched to the known workspace whose root is its **longest path prefix**,
  by whole path segments. So a builder's worktree under `<root>/.builders/` and a consultation run
  from one count toward that workspace: they are its agents' tokens. A directory under no known
  workspace counts toward "Not in a workspace". Both sides are compared after resolving symbolic
  links where the path exists, and on Windows in `workspaceKey()`'s canonical spelling
  (case and separators), as Tower keys workspaces.
- **What cannot be read:** a harness whose session directory does not exist has no records (read,
  nothing found). A directory that exists but cannot be listed makes that harness's source
  unreadable (R3's partial state). A single file that cannot be opened, and a line that does not
  parse, are skipped and counted; the source's note says how many ("2 Claude session files could
  not be read") and the other files still count.
- **Cost, on a machine with dozens of agents and large files:**
  - Never on a request's path. A background job in Tower refreshes the figures every 2 minutes and
    the read serves the last result with its time ("as of 14:20").
  - Each refresh lists the harnesses' session files and reads only those modified within the
    window (a stat walk; tens of thousands of files take well under a second).
  - Reads are **incremental**: each file's read position, identity (device and inode), its
    attribution, its per-block sums, its seen ids (Claude) or last cumulative value (Codex) are
    cached in memory; a refresh reads only the bytes appended since. A file replaced, truncated or
    with a new inode is read again from its window start. Each refresh drops blocks that have left
    the window, and drops a file's whole entry once its last modification is older than the
    window, so the cache holds only files active in the last 24 h.
  - A file's **first** read starts at the window's start, found by a binary search on the lines'
    timestamps, so a 100 MB transcript with a quiet day costs a few seeks, not 100 MB.
  - **Time budget:** a refresh works in slices of at most 1 MB of input each and yields to Tower's
    event loop between them; only lines that can carry what is counted are parsed (a cheap text
    test first). It stops after 5 s of wall time; what is left continues on the next refresh, and
    until the first pass completes the cells say "reading…". A refresh still running when the next
    is due is not doubled.
  - A line without a trailing newline (cut off mid-write) is left for the next refresh; a line that
    does not parse is skipped and counted, never guessed at.

**R6. Machine block: charts.**

- Tower samples, **every 60 s, from its start**: the 1-minute load average and memory in use
  (total minus the available figure `/api/site` uses). It keeps 24 h of samples **in memory
  only**; a Tower restart starts them again, and the chart then says "since <time>". A sample whose
  memory read fails records the load alone, and the chart leaves a gap there.
- The read serves them as **5-minute buckets holding each bucket's peak**, so a spike is never
  averaged away, plus the latest sample.
- Two charts, each a fixed 24 h axis ending now, with time ticks every 6 h and the latest value
  labelled at its right end:
  - **Load · 24 h**: the load, with the CPU count as a dashed reference line; drawn in the warning
    colour where it rises above the CPU count (the threshold the machine line uses today). Where
    the OS keeps no load average (Windows), the chart is replaced by "Windows keeps no load
    averages".
  - **Memory in use · 24 h**: memory in use against the total (a dashed reference line); the
    warning colour where less than 10% is available (today's threshold). The agents' share stays a
    figure on the Machine tab, as today.
- Each chart carries a text equivalent for assistive technology: "Load now 6.2 of 18 CPUs; peak
  14.1 at 11:20".
- The rest of today's machine line stays as words: lowest free disk (with its warning), Codev
  version, Codev Cloud and peer warnings, and the "Machine details" link. The harness figures move
  to the Harnesses block.
- **Cost:** one sample a minute is a load-average call and the memory read `/api/site` already
  makes (one `sysctl` on macOS); 1,440 samples of two numbers.

**R7. Harnesses block** (amended at plan: Claude and Gemini quota are read). One row per harness
Tower checks, now `claude`, `codex`, `gemini` and `opencode`; a harness not installed is left out,
as on the machine line today. Each row: the harness, its sign-in, its plan where known, the account
its quota belongs to, and its quota windows, each with a bar, the percentage used and its reset
time, and the reading's time ("as of 14:20"). A window whose reset has passed since the reading
says "reset since; no newer reading". Under the rows, one note: "Claude and Gemini quota come from
endpoints their makers do not document."

**R7a. What "per account" means, per harness** (the owner's point 7, stated honestly):

| Harness | Accounts Codev shows | Why no more |
|---|---|---|
| Claude | The account Claude Code is signed in as in Tower's environment (the credential of Tower's `CLAUDE_CONFIG_DIR`, else the default), read live; **plus** the last reading of each other account Tower has seen signed in there since it started, muted, with its age ("other account seen today: … · weekly 74% · as of 09:05"). An account switch (by `cswap` or `claude /login`) changes the credential, so Tower sees each account that is active while the page is open. | Other accounts' credentials are held by whatever tool switches them (`cswap` keeps its own store); reading that store would make Codev depend on a third-party tool's private files and use credentials Claude Code is not using. Not done. |
| Codex | Every account that made a model call in the window: rollouts carry `session_meta.creator_account_id`, so the newest `rate_limits` per account is kept. The one matching `$CODEX_HOME/auth.json`'s `tokens.account_id` is labelled the current sign-in; others "another account · …<last 4 of its id>". | Codex's files carry no account name outside its tokens, which Codev does not open. An account with no call in the window has no reading. |
| Gemini | The account agy is signed in as (`agy usage` answers for it), without a label: the answer names no account, and `~/.gemini/google_accounts.json` (the older Gemini CLI's file) does not follow agy's sign-in. | agy reads only its signed-in account. |
| OpenCode | None. | It is multi-provider; no quota of its own. |

An account's label (an email address) is shown on the page only; it is never logged and never
appears in a test, a screenshot or a fixture (made-up addresses there).

**R7b. Claude: the undocumented usage endpoint.**

- **The read.** `GET https://api.anthropic.com/api/oauth/usage`, headers `Authorization: Bearer
  <access token>`, `anthropic-beta: oauth-2025-04-20`, `User-Agent: codev-tower/<version>`, 10 s
  timeout. From the answer Tower takes only: `five_hour` and `seven_day` (each null, or an object
  with a numeric `utilization` and a `resets_at`), and each `limits[]` entry whose
  `scope.model.display_name` is a string and whose `percent` is a number (a per-model weekly
  window, labelled "weekly · <name>"). Nothing else is read. A null `five_hour` shows as "5-hour:
  no window open".
- **When it changes or refuses** (it is undocumented; the page never guesses):
  - **Shape not recognised** (not an object, or `five_hour` and `seven_day` both missing or of
    another type): no figures; "Claude's usage answer changed shape; Codev cannot read it" (state
    `changed`), and Tower tries again only after an hour.
  - **401 or 403:** "Claude refused the usage read (HTTP 401)" (state `refused`); no further call
    until the stored credential changes (its `expiresAt` or `accountUuid`).
  - **429:** "Claude is limiting usage reads; next try at 15:42" (state `refused`); no call for
    one hour, or `Retry-After` + 15 minutes if that is longer, capped at two hours (`cswap`
    measured that a 429 clears only as the trailing hour ages out).
  - **Other HTTP status, a timeout or a network error:** the last reading stays with its age, and
    the reason is shown beside it; the next try waits for the next 10-minute slot.
  - In every case the last good reading, if any, is still shown with its age.
- **Polling rate.** Ordinarily on demand, when the Overview asks for the usage read (R10) or
  the quota read (#2452) is requested, and the last attempt (success or failure) is
  at least **10 minutes** old; at most one call in flight; the read is answered at once with the
  last result and the call runs beside it. So at most **6 calls an hour**, a fifth of the measured
  ~30-per-hour budget, which leaves the rest to Claude Code itself, `cswap` (whose own policy
  averages at most one call per 3 minutes) and manual commands. Several open pages share the one
  rate, since the floor is Tower's, not the page's.
  **Quota watch exception (#2453):** the watch may ask the same reader in the background only
  for a harness with a running agent on this Tower and only if the last attempt is more than
  30 minutes old (or there has been none). This adds at most two background attempts per hour;
  the shared floor, single flight and every refusal/back-off still apply. An empty
  `quota.alarmLines` turns off the watch, including these background asks.
- **The credential.** Read fresh for each call and dropped after it: on macOS by `/usr/bin/security
  find-generic-password -s <service> -a <user> -w`, the service named as Claude Code names it
  (`Claude Code-credentials`, suffixed `-<first 8 hex of sha256(NFC value)>` of
  `CLAUDE_SECURESTORAGE_CONFIG_DIR` when set, else of `CLAUDE_CONFIG_DIR` when set); on Linux and
  Windows `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`. From it Tower keeps only
  `expiresAt`, `accountUuid` and `subscriptionType`. **Never** refreshed (a refresh rotates the
  token under the running sessions), never written, never logged, never in an error message, never
  sent anywhere but that one request. Error text carries the step and the HTTP status only, never a
  response body or header.
- **Stale.** When the stored token's `expiresAt` has passed, Tower makes no call; the last reading
  shows with "stale: Claude Code's sign-in has lapsed; it renews when a Claude session next runs"
  (state `stale`). With sessions running this is rare: Claude Code renews the token on a session's
  next call once it lapses, and it lasts several hours.
  It is expected on a machine where no Claude session has called the API since the token lapsed,
  such as after a night with nothing running.
- **The account's label:** `oauthAccount.emailAddress` from `<config dir>/.claude.json` (default
  `~/.claude.json`) when that file's `oauthAccount.accountUuid` equals the credential's; else
  "signed-in account".

**R7c. Codex: its rollouts.** Tower lists the rollout files modified in the window (newest first)
and, for each account not yet read, reads the file's first line (`session_meta`) for its
`creator_account_id`, then reads back from the file's end, in 64 KB steps up to 1 MB, to the last
`token_count` line carrying `rate_limits`. Windows come from `primary` and `secondary`
(`window_minutes` named "5-hour", "weekly", else "N-minute"; `used_percent`; `resets_at`), the plan
from `plan_type`, the reading's time from the line's `timestamp`. A file without a `rate_limits`
line is passed over. Off the request path, at most once a minute while the read is asked for; a 5 s
budget per pass. With no rollout in the window: "No Codex call in the last 24 h".

**R7d. Gemini: `agy usage --json`.** Tower runs the installed agy (`resolveAgyBin`) as
`agy usage --json`, stdin closed, its working directory Tower's state directory, a 20 s timeout,
and reads `command.data.groups[]`: each group's `name` and each bucket's `window` ("5h" → "5-hour",
"weekly"), `1 − remaining_fraction` as the share used, and `reset_time`. (`agy --help` lists the
subcommand as "Show account quota usage".) Same rate as Claude's: only
while the read is asked for, at least 10 minutes between runs, one at a time. Exit code 2 is the
API-key sign-in: "No account quota with an API key" (state `unavailable`). Any other failure: the
last reading stays with its age and the reason (the first line of agy's error, capped at 200
characters). **Tower never runs agy's model probe.** agy opens a browser sign-in when it needs one, and
its credentials are not in a file Tower can check (a signed-in agy can have none of the consult
lane's candidate files; it may keep them elsewhere), so Tower runs `agy usage` only on a known
signed-in verdict: its own last run succeeded, or else the consult lane's cached verdict
(`~/.cache/codev/agy-auth.json`) says signed in, whatever its age. With a signed-out verdict the row
says "signed out"; with none, "sign-in not known: a Gemini consultation or `codev doctor` records
it", and nothing runs.

**R7e. States**, for each harness's quota: `read`; `reading` (no attempt finished yet); `stale`
(Claude, token lapsed); `refused` (with the next try's time); `changed` (shape not recognised);
`signed-out`; `unavailable` (with the reason: API key, OpenCode); `unreadable` (with the reason);
`off` (R7f). Sign-in and plan come from the harness checks and show regardless.

**R7f. Turning the Claude and Gemini quota reads off** (amended at plan approval, the owner's
word). A machine setting, `tower.quotaCalls`, in `~/.codev/config.json`, read through the machine
config as `siteManager.enabled` is (never from a project's `.codev/config.json`: Tower is the
machine's). It is `true` by default; any value but `true` or `false` is an error naming the key.

- **Off (`false`):** Tower reads no Claude credential (neither the Keychain nor
  `.credentials.json`), reads no `.claude.json` for the label, makes no call to the usage
  endpoint, and runs no `agy usage`. It is checked on every usage read, before any reader starts,
  so turning it off takes effect on the next read without a Tower restart; a call already in
  flight finishes and its answer is dropped.
- **What the rows show then:** the Claude and Gemini rows keep their sign-in and plan (from the
  harness checks, as R7e says, and for Gemini the consult lane's cached verdict with its age), and
  in place of the quota windows say "Quota reading is turned off (tower.quotaCalls in
  ~/.codev/config.json)" (state `off`). No earlier reading is shown, so nothing stale passes for
  current.
- **A malformed value** (`"no"`, `0`): the same as off, with the reason "tower.quotaCalls in
  ~/.codev/config.json must be true or false" (state `unreadable`). Tower does not call on a
  setting it cannot read.
- **Codex is not covered.** Its quota comes from rollout files Codex has already written on the
  machine (R7c): no credential, no call, no process. It shows whatever the setting says. The
  setting is named for what it stops: calls out of the machine's files.

**R8. Gemini in the harness checks.** `gemini` joins the harnesses `GET /api/site` reports
(`SiteHarnessName`). Installed: `resolveAgyBin`. Signed in: the latest `agy usage` result when one
has run (it succeeded: yes; reported signed out: no), else the consult lane's cached verdict with
its age, else not known. The harness refresher runs no agy command but the existing resolver's
read-only `agy --version` check of an untrusted PATH candidate (`resolveAgyBin`; the trusted
`~/.local/bin/agy` is not run): never a model call, never `agy usage`. `codev doctor` is unchanged.

**R9. Privacy** (amended at plan: the figures are shown through Codev Cloud too). Tokens, time,
quota and account labels are the owner's own:

- They are computed and kept on the machine (memory, and the 25 h input counts in `global.db`);
  nothing pushes them anywhere.
- They are served **only** on the new usage read (R10), behind the same key check as the other
  `/api/site/*` reads, and that read answers through Codev Cloud's tunnel as the other site reads
  do, so the owner sees them remotely (the owner's word at spec approval). They are **not** added to
  `GET /api/site`, so no agent-facing surface carries them: not `afx site`, not the Site Manager's
  tools or role. (That is what is enforced. An agent on the machine holds Tower's key and could
  call the read, or open `global.db`, as it could any of Tower's state; this work adds no path that
  hands the figures to an agent.)
- Credentials: R7b's rules. Tower reads Claude Code's token for the one call and keeps nothing of
  it; it reads no Codex or Gemini credential (Codex quota is in its rollouts; agy reads its own).
- Tower's log lines about this work carry file counts, timings, HTTP statuses and errors, never a
  token, a figure, an account label or a path under a harness's home.

**R10. The usage read.** `GET /api/site/usage` answers a `SiteUsageReport`, defined with the
other site reads in `packages/types/src/site-reads.ts`. (Not "overview": Tower already has
`GET /api/overview`, a workspace read, and this one carries the machine's load and the owner's
usage, not the Overview's decisions or rows.)

```ts
interface SiteUsageReport {
  generatedAt: string;                 // ISO 8601
  load: SiteLoadHistory;
  usage: SiteUsage | null;             // null only with usageReason
  usageReason: string | null;          // why usage is null, for a person: "not read: under a test"
}
interface SiteLoadHistory {
  since: string | null;                // first sample this run; null before it
  bucketMinutes: 5;
  cpus: number;
  memoryTotal: number;                 // bytes
  loadReason: string | null;           // why load is null (Windows)
  buckets: Array<{ at: string; loadPeak: number | null; memoryUsedPeak: number | null }>;
  latest: { at: string; load: number | null; memoryUsed: number | null } | null;
}
interface SiteUsage {
  windowStart: string;                 // a block boundary (R4)
  windowEnd: string;
  rows: SiteUsageRow[];                // every workspace with tokens or minutes; path null = not in a workspace
  tokens: {
    state: 'read' | 'reading' | 'partial' | 'unreadable';   // R3's cell states
    asOf: string | null;               // when the last refresh finished
    sources: SiteTokenSource[];
  };
  time: {
    state: 'read' | 'unsaved' | 'unreadable';
    since: string | null;              // the record's oldest block, when younger than the window
    reason: string | null;
  };
  quota: SiteHarnessQuota[];
}
interface SiteUsageRow {
  path: string | null;
  tokens: Array<{ harness: 'claude' | 'codex'; input: number; cachedInput: number; output: number }>;  // sources read only
  minutes: number;
}
interface SiteTokenSource {
  harness: 'claude' | 'codex' | 'gemini' | 'opencode';
  state: 'read' | 'reading' | 'unreadable' | 'not-recorded';  // not-recorded: Gemini, OpenCode
  reason: string | null;               // also "2 files could not be read" on a read source
}
interface SiteHarnessQuota {
  harness: SiteHarnessName;
  state: 'read' | 'reading' | 'stale' | 'refused' | 'changed' | 'signed-out' | 'unavailable' | 'unreadable' | 'off';
  reason: string | null;               // for a person, for every state but read and reading
  nextTryAt: string | null;            // refused, changed: when Tower will try again
  accounts: SiteQuotaAccount[];        // the current account first; empty before a first reading
}
interface SiteQuotaAccount {
  label: string | null;                // an email (Claude), "…a1b2" (Codex); null when none (Gemini)
  current: boolean;                    // signed in now (Claude, Gemini) or the current sign-in (Codex)
  plan: string | null;
  asOf: string;                        // when this reading was taken
  groups: Array<{
    name: string | null;               // Gemini's model groups; null for Claude and Codex
    windows: Array<{ label: string; usedPercent: number; resetsAt: string | null }>;
  }>;
}
```

The page reads it at once when the Overview is shown, then every 60 s while the Overview is shown
and the browser tab is visible, and never otherwise. A failed read keeps the last answer with its
time and says why in each block, as the other reads do; the first failing says so in place of the
figures. A Tower that answers 404 (a page left open across a downgrade) gets "not available on this
Tower's version" in the new blocks, and the Decisions and Workspaces blocks work as before. The
Overview's rows and names still come from the agents read; the usage rows are joined to them by
path (attribution only ever names a workspace Tower knows, so every row's path is in the agents
read; one removed between the two reads is shown under its path's last segment).

After a Tower restart: the load history starts again ("since <time>"); the input counts are read
back from `global.db`; the token figures say "reading…" until the reader's first pass completes;
quota says "reading…" until its first attempt finishes, and other accounts seen before the restart
are forgotten.

**R11. Test isolation** (amended at plan review: keyed on the override's presence, because a
browser-suite Tower is not "under test"). Tower reads no real session records, credentials or
account files, calls no real endpoint and runs no real agy for this work when:

- **`CODEV_TOWER_USAGE_HOME` is set** (under a test or not). It names a directory that stands in
  for the home directory: its `.claude/projects`, `.claude/.credentials.json` (Claude's credential
  then comes only from this file: **the Keychain is never read**), `.claude.json`,
  `.codex/sessions`, `.codex/auth.json` and `.cache/codev/agy-auth.json`. The Claude endpoint is
  called only when `CODEV_TOWER_CLAUDE_USAGE_URL` names a loopback stub (`127.0.0.1`, `::1`,
  `localhost`), and refused for any other host. agy runs only when `CODEV_AGY_BIN` names a stub.
- **It runs under a test (`isUnderTest()`) without that variable.** The read answers
  `usage: null` with "not read: under a test", and Tower reads, calls and spawns nothing for it.

Every Tower a browser suite starts sets `CODEV_TOWER_USAGE_HOME` (a test fails if one does not).
No test, screenshot or fixture carries a real path, name, account or figure.

**R12. Docs.** Both trees where the page is described: `docs/releases/v4.0.0-mughal.md` (its
Tower-page section: "Workspaces", and the new Overview), `codev/resources/arch.md` (the landing
page paragraph and the routes table), `agent-farm.md` in `codev/resources/commands/` and
`codev-skeleton/resources/commands/`, `codev-skeleton/roles/site-manager.md`, and the testing
guide's example. The 4.0.0 notes also say the database goes from version 19 to **23** (it says 22
on main) and name the Overview's blocks; the CHANGELOG/release notes mention Gemini in the harness
checks and that Claude's and Gemini's quota come from undocumented endpoints, and, beside that
wording, how to turn those reads off (`tower.quotaCalls: false`, R7f).

## Success Criteria

- [ ] The Overview shows, top to bottom: Machine (two charts, then disk and version), Decisions
      (unchanged), Harnesses (sign-in, plan, account and quota), Workspaces (asking lines, then the
      table).
- [ ] No text on the Tower page (all four tabs, the escape hatch, the Machine tab, the Add form,
      footers, empty states) says "team" or "teams"; the dashboard's Team tab is untouched. A test
      fails if either noun constant says "team".
- [ ] The Overview never states how many workspaces are stopped.
- [ ] The table has the four columns of R3 and the row order of R3, with "Not in a workspace" and
      "All" rows; "All" equals the sum of the rows above it for both figures.
- [ ] A workspace's Agents cell counts its live architects, its unfinished builders and how many of
      those are working, matching the Workspaces tab's tree for the same read.
- [ ] Given fixture Claude transcripts and Codex rollouts, the token figures equal hand-computed
      totals: Claude lines repeating a `message.id` count once; a Codex event repeated in a file
      counts once; lines outside the window, cut-off last lines and unparseable lines count zero;
      a worktree's session counts toward its workspace; a session under no workspace counts toward
      "Not in a workspace"; a Codex session begun before the window counts only its growth inside
      it; `/x/codev-cloud` is not attributed to `/x/codev`.
- [ ] Token cells follow R3's states: an unlistable session directory gives "not known" with a
      reason (never 0) when it is the only source, and the "· Codex only" heading with the note
      when another source was read; before the first pass completes every token cell, "All"
      included, says "reading…"; a missing session directory counts as no records.
- [ ] Given recorded input counts, the minutes follow R4 exactly: most-inputs wins a block; a tie
      goes to the previous block's workspace; gaps of one or two empty blocks are filled, three are
      not; the total equals active blocks × 6.
- [ ] Input delivered by the mailbox or `POST /api/terminals/:id/write` does not count; input from a
      live terminal client does, and a chunk of terminal replies alone does not; a `USER via`
      message counts once in the recipient's workspace. The delivery gate's existing input-signal
      tests pass unchanged.
- [ ] The input counts and the record's start survive a Tower restart, with no input at all
      included; rows older than 25 h are pruned.
- [ ] A refresh reads only appended bytes (a test with a large fixture file shows the second
      refresh reading only the new lines); a first read starts at the window's start (Codex: at its
      baseline line); the reader yields between slices of at most 1 MB and stops at its 5 s budget,
      resuming next refresh; a file older than the window leaves the cache.
- [ ] The charts render 24 h axes from the served buckets, keep peaks, show the CPU reference line,
      say "since <time>" after a restart, and say why on Windows.
- [ ] The Harnesses block lists Claude, Codex and Gemini with their quota windows, reset times,
      plan, account and "as of"; before a first reading each says "reading…".
- [ ] Claude (against a stub endpoint): the windows of R7b are read from a recorded-shape answer;
      an answer of another shape reads `changed` with no figures; 401/403 stop calls until the
      credential changes; a 429 stops calls for an hour (or `Retry-After` + 15 min); an expired
      token makes no call and reads `stale` with the last reading; a credential is never written
      and no refresh request is ever made; at most one call per 10 minutes, and none while no read
      is asked for; an account switch keeps the earlier account's last reading as "other account".
- [ ] With `tower.quotaCalls: false`: no Claude credential is read (a Keychain spy and a file-reader
      spy record nothing), no call is made (the fetch stub sees none), and no agy runs (the stub
      agy's invocation log stays empty); the Claude and Gemini rows keep sign-in and plan and say
      quota reading is turned off, naming the setting; a malformed value behaves as off and says
      why. Codex quota still shows.
- [ ] Codex: quota per `creator_account_id` from fixture rollouts, the current sign-in labelled.
- [ ] Gemini (against a stub agy): groups and windows read from a recorded-shape answer; exit 2
      reads "No account quota with an API key"; with a signed-out verdict or none, agy is not run and
      the row says so; the harness refresher runs no agy command but the resolver's `--version`
      check; at most one run per 10 minutes.
- [ ] The usage read answers the same through Codev Cloud's prefix as locally; `GET /api/site` and
      `afx site` carry no tokens, time, quota or account label.
- [ ] Under a test Tower reads no real home directory or Keychain, calls no real endpoint and runs
      no real agy.
- [ ] Verified in a browser with Playwright against a scratch Tower and scratch workspaces with
      fixture session records; screenshots in the PR show no real path, name or figure.
- [ ] `docs/releases/v4.0.0-mughal.md` and the docs of R12 updated in both trees.
- [ ] The Windows workflow passes on the branch (the sampler and the session reads touch
      platform paths and process reads).
- [ ] Build and unit tests pass; no new runtime dependency.

## Constraints

- **Decided by the owner:** the page says "Workspaces", not "Teams" (tab name, headings, row text,
  empty states, the Add form, tests, docs).
- Ships in 4.0.0: the release candidate waits. Few plan phases; no new runtime dependency without a
  stated reason (none is needed: the charts are a hand-drawn SVG component).
- Tower state lives in `global.db`; this adds one table for the input counts through a new global
  migration (v23), and touches no other table. The tests that pin the current version
  (`GLOBAL_CURRENT_VERSION = 22` in `spec-2041-migration-v22.test.ts` and
  `send-architect-identity.test.ts`) move with it. Harness-reported agent state stays Tower-memory
  only (unchanged).
- The delivery gate's input signal (`PtySession.write()`, `inputSeq`, `lastInputAt`,
  `WriteOrigin`) is not changed (R4).
- Server/client isolation: types in `@cluesmith/codev-types`; Tower code in `packages/codev`; the
  view in `apps/web`. The page's bundle stays one script and one stylesheet.
- Everything on the page works under Codev Cloud's `/t/<tower>/` prefix (relative URLs), as today.
- Tests and screenshots use scratch Towers, scratch workspaces and made-up figures only.
- Do not launch codex, and do not touch any running agent, to build or test this.
- Never refresh, write, log or keep a harness's credential (R7b). The Claude endpoint and agy's
  quota command are polled no faster than R7b and R7d allow.

## Assumptions

- Claude Code transcripts keep their current line shapes (`type`, `timestamp`, `cwd`,
  `message.id`, `message.usage`), and Codex rollouts keep `session_meta.cwd`,
  `session_meta.creator_account_id` and `token_count` with `total_token_usage` and `rate_limits`. A shape that
  changes must not read as zero: when a harness's files in the window hold lines but not one line
  of a shape the reader knows, that source is reported "not known: unrecognised record format".
- Both files are append-only and in time order (seen to hold; the binary search relies on it, and a
  file found out of order is read whole instead).
- Every person-facing terminal of an agent runs through Tower, so Tower's live-client path sees the
  owner's input to agents.
- One Tower per machine (as today), so one record of the owner's input.
- The Claude usage endpoint and its budget are undocumented and may change at any time; R7b says
  what the page does then. `agy usage --json` is agy's own command, described in its release notes,
  but its JSON is not a published contract either; a shape agy changes reads `changed`, never as
  zero.
- Versions: the shapes above are those of current Claude Code (2.1.x) and Codex; a Codex file
  without `rate_limits` simply yields no quota reading. Platforms: macOS, Linux and Windows; the load chart is absent
  on Windows (no load average), as the load figure is today.

## Solution Approaches

### Approach 1 (recommended): one usage read fed by three background sources in Tower

A load sampler (memory), an input counter (`global.db`), a session-record reader (memory cache,
incremental) and three quota readers (Claude's endpoint, Codex's rollouts, `agy usage`), all off
the request path; one new read serves them; the view adds one table, one chart component and one
harness block.

- **Pros:** request cost is a copy of cached results; each source fails on its own and says so;
  private figures sit on one read, kept off the agent-facing `/api/site`; no dependency.
- **Cons:** three new background jobs in Tower; a `global.db` migration; a counting point beside
  the delivery gate's input path (in `handleUserInput`, deliberately not in `write()`); an
  incremental reader for two formats Codev does not own.
- **Risk:** medium; the session reader is the part with real cost (bounded by R5) and the most
  correctness risk (pinned by fixture tests).

### Approach 2: the owner's time from transcripts (the issue's starting method)

Read the `user` lines of Claude transcripts in the workspace root's folder, keep only typed prompts
(`origin.kind: human`, `promptSource: typed`), and exclude tool results, meta lines, sidechains,
compaction summaries, role prompts, notifications, command output and agent message banners.

- **Pros:** works backward over 24 h at once, with no new record.
- **Cons:** Claude only (an owner who works in a Codex or Gemini architect is not counted); the
  "human" stamp is also on agent messages delivered through the terminal, so correctness rests on
  recognising every banner, now and in future formats; builder sessions must be skipped wholesale,
  losing real typing there; it is another full read of the largest files.
- **Rejected** in favour of R4: Tower's live-client path is harness-neutral and needs no exclusion
  list. Its one cost, starting empty on first install, passes within a day.

### Approach 3: Claude quota through a status-line relay

Codev would install, in each Claude session it spawns, a status-line command that records the
session's `rate_limits` for Tower and then runs the person's own status line.

- **Pros:** the only documented way to read Claude's 5-hour and weekly use.
- **Cons:** changes every spawned Claude session's status line, a visible surface the person
  configured; only live sessions report, so an idle machine has no figure; per-session figures are
  reported to drift.
- **Not taken:** Approach 4 gives the same figures without touching the sessions.

### Approach 4: the undocumented quota endpoints (taken for Claude, amended at plan)

Call the subscription usage endpoint with Claude Code's stored OAuth token, as `cswap` does. At the
spec gate this was rejected as undocumented and as Tower using the person's credential; the owner
reversed that ("Quota is possible for Claude! … Really explore"). It is taken with R7b's limits:
read the credential only for the call and never refresh it, poll only while the page is viewed and
no faster than once per 10 minutes, back off on 429 for an hour, and show a changed or refused
answer as such. For Gemini the same need is met by agy's own `agy usage` command (R7d), not by
calling Google's quota RPC directly.

### Approach 5: a chart library

`recharts` is already a dependency of the dashboard bundle. **Rejected** for this page: it would
add a large chunk to the Tower page's one-script pane bundle for two time series. One small SVG
chart component covers both.

## Open Questions

**Critical** (block progress): none.

**Important** (put to the owner at spec approval; how each was settled):

1. **Through Codev Cloud.** Settled at spec approval: the figures are shown there too (R9). The
   withholding rule is dropped.
2. **Claude quota.** Settled at spec approval: read it, as `cswap` does (R7b, Approach 4).
3. **Stopped workspaces with activity in the table.** Default kept: shown, marked "stopped", not
   counted, so the totals add up.
4. **Scope for the release candidate.** Settled at spec approval: all of it is planned ("plan it").
   The text below is kept as the record of the cut that was offered. This is more than a page change: a rename across both
   trees, a `global.db` migration, a per-minute sampler, a counting point beside the terminal input
   path, an incremental reader of two harnesses' records, quota for two harnesses, a new harness,
   one read and one chart component. Default: all of it ships in 4.0.0, built in an order where
   each phase stands on its own (the rename and the table's agents column; the charts; the
   harnesses; the owner's time; the tokens). **If the candidate cannot wait for all of it**, the
   natural cut is the last two (R4 and R5, the two new subsystems and the most correctness risk):
   the table then ships with its Tokens and Your time columns saying "not read in this release",
   and they follow in a 4.0.x. The owner's word at the gate decides.

**Nice-to-know:**

5. Whether the Workspaces tab's "Stopped workspaces · 36" label should also drop its count
   (point 3 read strictly). Default: it keeps it; that group is where they are listed.
6. A breakdown of each workspace's minutes by terminal (architect, builder) on hover. Default: no.

## Test Scenarios

**Unit (pure, no Tower):**

1. Minutes: blocks with one workspace; two workspaces with a clear winner; a tie broken by the
   previous block; a tie at the window's first block (by name); gaps of 1, 2 and 3 empty blocks;
   inputs from no workspace; coverage rows with no input add nothing; the window as 240 blocks
   ending with the in-progress one; inputs older than the window ignored; "since" from the oldest
   row when younger than the window.
2. Claude token reading: duplicate `message.id` lines, within a block and across a block boundary;
   seen ids dropped with their block; lines outside the window; a cut-off last line; a malformed
   line; a session with no `cwd`; a worktree path and a nested workspace path (longest prefix
   wins); a path that is a string prefix but not a path prefix (`/x/codev` vs `/x/codev-cloud`); a
   workspace reached through a symbolic link; files with lines but no known shape reported as
   unrecognised.
3. Codex token reading: the baseline taken from the last `token_count` before the window; no
   baseline (session begun inside the window); a repeated event; a file started days ago and
   appended today.
4. Incremental reads: a second refresh after an append reads only the new bytes; a truncated or
   replaced file is reread; the binary search lands on the first in-window line; a file out of time
   order is read whole; blocks leaving the window are dropped; a file older than the window leaves
   the cache; the 5 s budget stops a pass and the next refresh resumes it.
5. Token source states: all read; one reading (every cell "reading…"); one unlistable directory
   beside a read one (the "· Codex only" heading); none read ("not known"); a missing directory
   counted as no records; one unopenable file counted in the note.
6. Load history: 5-minute peaks; the latest sample; "since" after a restart; Windows load null; a
   failed memory read leaving a gap.
7. The Overview model: row order; stopped rows only with activity; "Not in a workspace"; "All"
   sums in every state; the Agents cell derived from the architect nodes (finished builders and
   exited agents left out) matching `activity.working`; the heading without a stopped count.
8. The harness block model: each harness's sign-in, plan, account label and quota wording in
   every R7e state; "reset since; no newer reading"; other accounts muted with their age; Gemini's
   cached verdict and its age before `agy usage` has run; not-installed rows left out.
8a. Claude quota parsing and policy (pure, fake clock and fake fetch): the recorded shape (null
   `five_hour`, a model-scoped `limits[]` entry, unknown keys ignored); a changed shape; 401, 403,
   429 with and without `Retry-After`, 500, a timeout; the 10-minute floor; one call in flight;
   no call while no read is asked for; an expired token; an account switch; the Keychain service
   name for each of `CLAUDE_SECURESTORAGE_CONFIG_DIR`, `CLAUDE_CONFIG_DIR` and neither; no code path
   that writes a credential or posts to a token endpoint (a test asserts the fetch stub saw only
   GETs to the usage URL).
8b. Codex quota from rollouts: newest reading per `creator_account_id`; the current sign-in from
   `auth.json`; a file without `rate_limits` passed over; the 1 MB read-back cap.
8c. Gemini quota from `agy usage --json` (stub agy printing recorded-shape JSON): groups and
   windows; `remaining_fraction` turned into used; exit 2; a malformed answer (`changed`); no
   verdict and a signed-out verdict (agy not run in either).
8d. The setting (R7f): with `tower.quotaCalls: false`, the Keychain and credential-file spies,
   the fetch stub and the stub agy's log record nothing, and both rows read `off` naming the
   setting; turned back on, the next read starts the readers; a malformed value reads
   `unreadable` and calls nothing; Codex quota unaffected.
9. The noun: both constants say "workspace"; no Site view string says "team".

**Tower (integration, scratch Tower):**

10. A live-client input counts; a chunk of terminal replies alone does not; a mailbox delivery and
    a raw `POST /api/terminals/:id/write` do not; a `USER via` message counts once. The existing
    delivery-gate input-signal tests pass unchanged.
11. The input counts and the record's start persist across a restart, with no input included, and
    are pruned past 25 h.
12. `GET /api/site/usage` answers the same with and without the tunnel marker;
    `GET /api/site` has no usage fields.
13. Under a test with no `CODEV_TOWER_USAGE_HOME`, the read says "not read: under a test", and
    nothing under the real home directory is opened.
14. The harness refresher reports Gemini without spawning agy; the usage read with a stub endpoint
    and a stub agy fills the Harnesses data, and a second read within 10 minutes makes no call.

**Browser (Playwright, scratch Tower, fixture records):**

15. The Overview renders the four blocks; the table's links land on the Workspaces tab's rows; the
    charts render with made-up samples; screenshots for the PR.
16. A failed usage read keeps the last answer and says so; the first read failing says so; a 404
    says "not available on this Tower's version".
17. The page served under the Codev Cloud prefix stand-in, with the stand-in adding Tower's tunnel
    marker as the tunnel client does, shows the same blocks and figures as locally.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Reading large session files slows Tower | Medium | High | Background only; incremental; binary search to the window; 1 MB slices with a yield between; 5 s budget per refresh (R5) |
| Codex totals overcount a long-lived session | Medium | High | Baseline from the last `token_count` before the window; fixture test of a session begun days earlier |
| The new count disturbs mail delivery | Low | High | Taken in `handleUserInput`, not in the gate's `write()`; the gate's signal and its tests unchanged |
| A harness changes its record format | Medium | Medium | Figures become "not known" with a reason, never wrong zeros; per-harness isolation |
| Token, time or quota figures leak (logs, tests, the Site Manager) | Low | High | One read, absent from `/api/site`, never logged; tests isolated from home, Keychain, endpoint and agy (R9, R11) |
| Tower's polling gets the owner's Claude account limited | Low | High | Only while the page is viewed; one call per 10 min at most (a fifth of the measured budget); an hour's silence after a 429; no call with an expired token (R7b) |
| A Claude token is refreshed, written or leaked by Tower | Low | High | Read only for the call and dropped; no refresh code path, asserted by a test; error text carries the HTTP status only (R7b) |
| The Claude endpoint changes or is withdrawn | Medium | Medium | Read as `changed` or `refused` with the last reading and its age; never a wrong figure; the rest of the page unaffected |
| macOS asks for Keychain access when Tower reads the credential | Low | Medium | Read through `/usr/bin/security`, the tool Claude Code's item is written with, so no prompt is expected; a failure reads `unreadable` with the reason, and Tower does not retry within the 10-minute floor |
| `agy usage` opens a browser sign-in when signed out | Low | Medium | Run only on a known signed-in verdict (Tower's last run, else the consult lane's cache); never on a signed-out or unknown one |
| The time estimate is read as exact | Medium | Low | Labelled an estimate with its limits on the page |
| The input record misses typing outside Tower | Medium | Low | Stated as a limit; every agent's terminal runs through Tower |
| Agy sign-in shown stale | Low | Low | Read from `agy usage` while the page is viewed; the cached verdict, with its age, only before that; Tower never runs the model probe |
| Scope too large for the release candidate | Medium | High | Phases ordered so each stands alone, the riskiest (time, tokens) last; a stated cut for the owner (Open Question 4); no status-line relay; OpenCode tokens not read; no agents' memory series |

## References

- Issue #2093 (this work); #2060 (Overview tab, the "team" noun); #2061 (Add, Stop)
- Spec 2041 (Site status, `/api/site`, harness checks); Spec 2045 (Site view, its reads)
- Spec 1595 (agent attention state); Issue #1473 (input signal, terminal replies)
- Claude Code docs: status line (`rate_limits`), CLI reference, hooks reference
- `packages/codev/src/agent-farm/servers/site-status.ts`, `packages/codev/src/lib/harness-checks.ts`,
  `apps/web/src/site/`, `packages/codev/templates/tower.html`
