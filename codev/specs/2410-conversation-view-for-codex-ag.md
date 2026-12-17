# Specification: A conversation view for Codex agents

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue #2410, the owner's request. It builds on Spec 2136 (the conversation view, Claude Code first;
its R15 sets the check a second harness needs), Spec 2141 (typing and answering from the page),
Spec 1595 (the lifecycle reporter and agent state) and Spec 2093 (which already reads Codex's
session files for token counts). Requirement numbers below are this spec's (R1…R13); "2136 R5" and
the like name another spec's.

## Problem Statement

A Codex architect or builder has only its terminal in Tower. A Claude Code agent beside it can be
read as a conversation: the person's prompts, the agent's answers, its tool steps folded to one
line, messages from other agents in their own look, a state line, and from step 2 a box that
answers every key at once. For a Codex agent the person still reads a terminal: messages fill the
screen, a phone is slow and error-prone, and nothing is folded.

The owner reaches the machine through Codev Cloud, often from a phone, and runs Codex agents as
well as Claude Code agents. The conversation view should not depend on which program an agent
runs, as far as each program allows.

A second cost: Tower knows nothing of a Codex agent's turns. Its row on the overview and in
`afx status` says only whether the process is alive; Claude Code agents report working,
needs-input and idle through Codev's lifecycle reporter (Spec 1595), Codex agents report nothing.

Who is affected: everyone who runs Codex agents under Codev and reads them in Tower's dashboard,
most of all through Codev Cloud or on a phone. Gemini comes after this, on the seam this makes.

## Current State

**The view is Claude Code's only.** Tower serves the conversation stream and "Show earlier" only
when the agent's harness is `claude`: the stream answers any other harness with
`hello { supported: false, reason: 'not-claude-code' }`, the entries route with `404
NOT_CLAUDE_CODE`, the live card and the interrupt watch act only on Claude Code agents, the input
channel takes lines and keys only for Claude Code (its box is read with Claude Code's screen
profile), and the dashboard offers the Conversation control only on a tab whose harness is
`claude`. Finding the record (`<Claude home>/projects/<folder>/<session>.jsonl`, checked to be
inside Claude Code's directory), turning each record line into what the page draws (the
allowlist), and the version a record names are written for Claude Code's record alone. The rest
(reading a file of one JSON object per line from its end, cursors, the tail, file identity,
streams, the setting, the page's items, cards and folding) does not depend on the harness, but no
seam separates the two.

**Codex agents under Codev today.** Codev launches Codex with its role as `-c
model_instructions_file=<role file>`. Codex has no session capability in Codev: no session id is
pinned at launch, none is stored, and no Codex agent is resumed. No lifecycle reporter is
installed, so Tower holds no turn state for a Codex agent; only its liveness. Messages reach it
through the mailbox and the render gate with a Codex screen profile. Spec 2093 reads Codex's
session files (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`, `session_meta.cwd` on the first
line, `token_count` events) for the Tower page's token figures and quota.

### The check Spec 2136 R15 asks for

Read on 2026-12-16 from Codex's public source (`openai/codex`, `main` at commit `93fa3c4`; latest
release `rust-v0.178.0`, 2026-12-15) and documentation (`learn.chatgpt.com/docs`: hooks, app-server,
CLI and configuration references). Nothing was cloned, downloaded or launched, and nothing on this
machine under `~/.codex` was read. Where a finding is read from code rather than documentation, or
inferred, it says so; the real-session check (R13) confirms what can only be confirmed by running
Codex.

**(1) A record of the conversation: holds.**

- **Where.** Codex's home is `CODEX_HOME`, else `~/.codex`. Each conversation ("thread") is written
  to `sessions/YYYY/MM/DD/rollout-<YYYY-MM-DDThh-mm-ss>-<thread id>.jsonl`, filed by the thread's
  start date and appended to for its life. The thread id (a UUID) is the session id: it is the
  name's last part, `session_meta.payload.id`, the hooks' `session_id` and `notify`'s `thread-id`.
  After the person edits an earlier message (Esc Esc), Codex writes the thread again to a new file,
  `rollout-<time>-<thread id>_<rollout id>.jsonl`, and leaves the old one in place. `codex archive`
  moves a file into `archived_sessions/`. A file idle for at least seven days may be compressed to
  `.jsonl.zst` and is restored before anything appends to it. A SQLite database beside them indexes
  threads and holds queued lines; the code calls it "a rebuildable view" that "must never get ahead
  of canonical history", the canonical history being the JSONL file.
- **Format.** One JSON object per line: `{"timestamp", "ordinal"?, "type", "payload"}`, where
  `type` is one of `session_meta`, `response_item`, `event_msg`, `compacted`, `turn_context`,
  `token_usage_record`, and a few others. `response_item` holds what the model sees (messages by
  role, reasoning, function and tool calls and their outputs); `event_msg` holds what Codex's own
  interface shows.
- **Two history modes.** `session_meta.payload.history_mode` is `legacy` (also when absent) or
  `paginated`; the app-server documentation says "New persistent local threads use paginated
  history by default." What reaches the file differs by mode (the persistence policy,
  `codex-rs/rollout/src/policy.rs`):

  | | Both modes | Legacy only | Paginated only |
  |---|---|---|---|
  | `event_msg` | `task_started`, `task_complete`, `turn_aborted`, `token_count`, thread settings and goal | `user_message`, `agent_message`, `agent_reasoning`, `patch_apply_end`, `mcp_tool_call_end`, `web_search_end`, `context_compacted` | every `item_completed` (the person's message, the agent's message, reasoning, a command with its output, a file change, an MCP call, a web search, a plan, a compaction), command and MCP output cut at 64 KiB |
  | `response_item` | every message, reasoning, function, custom-tool and shell call and output, web search | | |

  Never written, in either mode: streamed text, command begin and end events, and **every approval
  and question request**.
- **The person's own text and injected text are apart.** Codex injects its environment, the
  `AGENTS.md` instructions and other context as user-role and developer-role `response_item`
  messages. The person's typed message is its own `event_msg` (`user_message` in legacy,
  `item_completed` with a `UserMessage` item in paginated). Codex's own app-server rebuilds a
  thread's visible history from `event_msg` lines, not from `response_item`.
- **When written.** Item by item: each line is written and flushed as its item completes (before
  the first such write the file may not exist yet). A long answer reaches the file only when it is
  complete, as with Claude Code.
- **How stable.** Not promised. The hooks documentation: the transcript "format isn't a stable
  interface for hooks and may change over time." There is no schema version; the line type is
  serialised one way and "JSONL readers must use codex_rollout's canonical parser". The code keeps
  old names readable (`task_started` for a turn's start) and writes some fields "to keep older
  rollout readers usable". Paginated history was experimental in mid-2026 and is now the default.

**Tying an agent to its own record.**

- No launch flag pins a thread id. The id becomes visible in the file name, in `session_meta`, in
  every hook's input (`session_id`, `transcript_path`), in `notify`'s `thread-id` at the end of each
  turn, and in `/status`.
- `session_meta` holds the id, the start time, the working directory and the program's origin; no
  process information. Two Codex processes started at once in one directory differ only by id and
  time. **Finding an agent's file by its directory cannot be made safe**: it cannot tell two agents
  in one directory apart, nor an agent from the person's own Codex run by hand in the same folder.
- **The shared background server.** Codex's interactive program now attaches to a shared local
  server by default (feature `daemon_auto_start`, Stable, on by default: "Automatically start the
  shared local daemon for eligible interactive launches"), and the conversation runs there. Hooks
  run with the environment of the process that loads them (read from code), and the server gives
  its clients no environment of their own. `--no-daemon`: "Run without the shared background
  server, even if it is already running."
- **What becomes of the record:**

  | When | The file | Confidence |
  |---|---|---|
  | `codex resume <id>` | The same file, appended to | High (code) |
  | A new conversation inside the program (`/new`) | A new thread, a new file; hooks report `SessionStart` | Medium |
  | A fork (`codex fork`, `/fork`) | A new thread, a new file naming `forked_from_id`; a paginated fork may point at its parent's history instead of copying it | Medium |
  | An edit of an earlier message (Esc Esc) | A new file for the same thread id (`…_<rollout id>.jsonl`); the old file kept | High (code) |
  | Compaction (`/compact` or automatic) | The same file: a `compacted` line, and a compaction item or event | Medium |

**(2) Approvals and questions from outside: only in a form that hides Codex's own dialog.**

- Approval and question requests are never written to the record.
- Codex has hooks (feature `hooks`, Stable, on by default). A `PermissionRequest` hook "runs when
  Codex is about to ask for approval"; if a hook allows or denies, the request proceeds "without
  surfacing the approval prompt"; if none decides, "Codex uses the normal approval flow". So a hook
  holding an ask keeps Codex's own dialog off the screen for as long as it holds it: the person at
  the terminal cannot answer meanwhile. Spec 2136 R15 asks for the opposite (Claude Code's dialog
  stays usable during a `PermissionRequest` hold). Asynchronous hooks "can't block, approve,
  rewrite, or otherwise control the operation". The documentation says nothing of questions
  (`request_user_input`) reaching any hook.
- The shared server speaks a JSON-RPC protocol to its clients, approvals included, and `codex
  remote-control` pairs it with OpenAI's apps; neither is documented for a third party answering a
  running terminal session's asks.
- **Conclusion:** asks are answered in the terminal. An asynchronous `PermissionRequest` hook can
  tell Tower that an approval waits and for which tool, which is enough for the view to say so.

**(3) Turn state: holds, through hooks; also in the record.**

- Hooks: `SessionStart` (its `source`: `startup`, `resume`, `clear`, `compact`, `fork`),
  `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Stop`, `Interrupt`,
  `SessionEnd`, and others. Every hook gets `session_id`, `transcript_path` (a string or null) and
  `cwd`; turn events add `turn_id`. Hooks wait to finish by default (600 s); `async: true` runs one
  in the background.
- The record: `task_started`, `task_complete` and `turn_aborted` (with its reason: `interrupted`,
  `replaced`, `review_ended`, `budget_limited`) in both modes. Nothing in the record says that an
  approval waits.

**How hooks are given to Codex, and trusted.**

- From `hooks.json` files (system, `$CODEX_HOME`, a trusted project's `.codex/`) or `[hooks]` tables
  in each configuration layer. Codex's hook discovery walks every configuration layer, including the
  one the command line's `-c key=value` overrides make (read from code, not documented).
- `-c` takes only keys from a fixed list, checked segment by segment, and **an unknown key stops
  Codex before it starts** ("unknown configuration field … for -c/--config"). The list
  (`codex-rs/utils/cli/src/legacy_fields.rs`, marked frozen: "Do not regenerate with new config
  fields") holds `hooks`, each event name under it, `hooks` and `matcher` under an event, and
  `type`, `command`, `async`, `timeout` and others under a handler; also `hooks.state` and
  `model_instructions_file` (which Codev passes today).
- `codex features list` prints, with no sign-in and no model call, one row per feature: its key,
  its stage and whether it is on for this user (`true`/`false`), from the effective configuration.
- **Measured before, by Spec 1595** (live, on Codex 0.162.1, recorded in that spec and in issue #1796):
  hooks supplied per launch with `-c hooks.<Event>=[…]` fire, an environment variable set at launch
  reaches the hook process, and an untrusted hook is skipped silently.
- **An untrusted hook stops Codex at start-up.** Whenever any hook Codex finds is new or changed
  (`Untrusted` or `Modified`), the terminal program, before its main screen, shows "Hooks need review"
  with three choices (Review hooks; Trust all and continue; Continue without trusting (hooks won't
  run)) and waits for a key, every start, until the hook is trusted
  (`codex-rs/tui/src/startup_hooks_review.rs`, `review_is_needed`; called from `codex-rs/tui/src/
  lib.rs` after sign-in). Only `--dangerously-bypass-hook-trust` skips it. So hooks declared before the
  person has trusted them would stop every Codex agent Codev starts unattended, and hold every message
  to it.
- **Trust is kept per declaration**, in the user's Codex configuration, under a key made of the
  declaring layer and the hook's place (for `-c`: `<session-flags>/config.toml:<event>:<group>:<handler>`)
  with a hash of the declaration (event, matcher and handler, not the file a command runs)
  (`codex-rs/hooks/src/engine/discovery.rs`, `hook_key` in `codex-rs/hooks/src/lib.rs`). The same
  declaration at the same place is trusted for every launch; a changed one is `Modified` and asks again.
- **When the hooks fire:** `SessionStart` when the session's first turn starts, not when the program
  opens (`run_pending_session_start_hooks`, `codex-rs/core/src/hook_runtime.rs`), so an agent reports
  nothing until its first prompt (a builder at once, since its task is its first turn; an architect when
  first typed to); `SessionEnd` when the session shuts down, with or without a turn
  (`run_session_end_hooks`).
- **Codex's screen stays quiet for such a hook** (`codex-rs/tui/src/history_cell/hook_cell.rs`): a hook
  that finishes in under 300 ms is never drawn; a slower one shows only as "Running hook" in the
  activity line while it runs; a hook that succeeds with no output leaves nothing in the transcript.
  (Issue #1796 asked for this check after `codex exec` printed a line per hook.)
- "Non-managed hooks must be reviewed and trusted before they run." Trust is given with `/hooks`
  in the program and recorded "against the hook's current hash", the hash being taken over the
  hook's event, matcher and handler; a new or changed hook is skipped until trusted. Managed hooks
  (system and administrator layers) need no review. `--dangerously-bypass-hook-trust` runs every
  enabled hook untrusted for that invocation.

**Input (for the follow-up, R1).** Enter submits at once even while a turn runs (it steers the
running turn; Tab queues for the next one); a fast burst of characters followed within 120 ms by
Enter is taken as a paste and the Enter becomes a new line; queued lines live in the SQLite
database, not the record. None of this has been measured against a running Codex.

**What the check concludes.** (1) and (3) hold; (2) holds only in a form that hides Codex's own
dialog. By Spec 2136 R15 a Codex agent can have the view with its asks answered in the terminal.
Typing from the page could be made safe only after measuring Codex's input box on a running Codex,
as Spec 2141 measured Claude Code's.

## Desired State

A person who has turned the view on opens a Codex architect's or builder's tab and gets the same
one control, Conversation | Terminal, and the same column as for Claude Code: their prompts on
the left, Codex's answers as formatted markdown, its commands with their output, its file changes
as diffs, messages from other agents in their own look, everything critical open and the rest
folded to one line, Expand all, Collapse all, Hide messages. The state line shows the teamwork
word while Codex works and "Needs you: permission for <tool>" while it waits on an approval; a card
says the approval is waiting in the terminal, with **Open terminal**. Where the Claude Code tab has
its input box, the Codex tab says that Codex takes typing in its terminal, with **Open terminal**.
New items appear as Codex records them. Anything in Codex's record this version does not know is
skipped; a record that cannot be found or read says so plainly. Claude Code agents behave exactly
as now, and Codex agents report their turns to Tower, so their rows on the overview say working,
needs-input or idle.

### R1. Scope and delivery: reading now, sending next

1. **This project builds reading**: the seam (R2); Codex's reporter for turn state and the record's
   location, and the one command that asks for it (R4); finding and reading Codex's record (R5, R6); the view on Codex tabs with asks and
   typing in the terminal (R7, R8); the fit check and format check (R9); the prefix and the phone
   (R10, R11). It is useful alone: a person can read every Codex agent as a conversation.
2. **Sending from the page is the next issue, proposed here** (filed by the architect): the input
   box, Stop, Press Enter and drafts for Codex agents, built on the same seam after Codex's input box
   has been measured on a running Codex (R13 lists the measurements). Until then a Codex tab has no
   box (R7.4).
3. **Not in this project:** answering Codex's asks from the page (R15 (2) does not hold as needed); a
   live card built from Codex's screen (needs Codex's screen measured); a Codex sub-agent's own
   steps; the Machine Manager on Codex (its pane keeps its terminal, as today); Gemini; VS Code's
   terminal; shells; exporting Codex conversations with a workspace; resuming Codex agents.

### R2. The seam: one definition per harness

1. **One definition per harness** carries everything that differs between harnesses, and only that:
   - its id (`claude`, `codex`) and the name the page shows ("Claude Code", "Codex");
   - the agent kinds it serves (Claude Code: architect, builder and the Machine Manager; Codex:
     architect and builder only);
   - where its records live (its home directory, from Tower's environment) and the check a record
     path must pass to be read;
   - how the agent's current session and its record are found (from the agent's reports; from its
     launch session or the directory, only where that is safe);
   - reading a record: what the record's first line tells (the head: the history mode, the version),
     and turning each line into the entries the page draws, or a drop, or a misfit (its allowlist);
   - what the page may do for its agents (its capabilities, R2.3): take lines and keys, take
     images and drafts, answer asks, show a live card; and whether Tower's interrupt watch, the
     session follow of Issue #2274 and `afx interrupt`'s ask handling act for it;
   - its contract: the versions its format check has passed, and that check (R9).
2. **Everything else is shared, once**: reading a record file (windows, "Show earlier", cursors,
   the tail, file identity, replacement, line limits, and reading the head line once per file
   identity, bounded like any line), the streams and routes, the setting, the agent directory, the
   store of reported state, and in the page the items, folding, message parsing, cards, state line
   and control. A harness is added by writing its definition, its reporter, its row in the page's
   harness table (R2.3) and the cards for its tools; no stream, route or reader is copied. A test
   proves the server half with a third, test-only harness defined in the test alone (SC-SEAM-2).
3. **Where the page learns what a harness may do: one table in the shared types package**, keyed
   by harness id: its name and its capabilities `{ input: boolean, asks: 'page' | 'terminal', live:
   boolean }`. Claude Code's row is `{ input: true, asks: 'page', live: true }`, Codex's `{ input:
   false, asks: 'terminal', live: false }`. The page reads the tab's harness as `/api/state` serves
   it today and looks it up at its first render, before any stream opens: a harness in the table gets
   the control, the view's sizing rule (2136 R2.6), the misfit banner and, when `input` is true, the
   line channel; a harness not in it gets the terminal exactly as today. Tower reads the same table
   for its definitions' capabilities. Nothing about capabilities is added to `hello`.
4. **Claude Code goes through the same seam and behaves exactly as now.** Its record, allowlist,
   live card, input, asks, interrupt watch, session follow, routes and frames are unchanged, byte for
   byte on the wire. **No existing test of Claude Code's behaviour changes.** The existing tests that
   change are exactly those asserting that a Codex **architect or builder** is refused the view, each
   now asserting what this spec gives it:
   - the stream's `hello` for a Codex builder (`not-claude-code`) and the entries route's `404
     NOT_CLAUDE_CODE` for it (`servers/conversation/__tests__/stream.test.ts`);
   - a Codex tab has no control, is not held unsized while the setting loads, and is lent nothing
     (`apps/web/__tests__/AgentPane.test.tsx`);
   - with the setting off, the page shows two controls and the Codex pane has a bare terminal's props
     and no button (`apps/web/__tests__/App.agent-pane-off.test.tsx`);
   - the browser scenarios that a Codex tab shows no control and is sized as a shell
     (`apps/web/playwright/conversation/view.scenarios.ts`).

   Tests that must **not** change: a Codex Machine Manager refused with `not-claude-code`, and every
   terminal refused by the machine's root route (`stream.test.ts`); a Codex terminal's lines and keys
   rejected by the input channel (`input/__tests__/line-channel.test.ts`); a Codex tab's connection
   carrying no frame of the box (`playwright/conversation/channel.scenarios.ts`); the agent directory's
   identification of a Codex agent (`agents.test.ts`). The `not-claude-code` reason keeps its name on the
   wire (an older page knows it) and now means "a harness or agent kind the view does not read".

### R3. Where the view appears

1. On the terminal of an architect or builder whose agent Tower identifies as Codex, by the
   identification the mailbox already uses (Issue #2083), in the dashboard's desktop and phone
   layouts. A workspace with several architects offers it on each Codex architect's tab.
2. The same one control as for Claude Code (2136 R2.4), the same per-tab switch remembered per
   device (2136 R2.5), the same switching without loss (2136 R2.6).
3. **The setting and its meaning stay as they are**: one per person, held by Tower, off by default;
   no new setting. With it off, Codex tabs behave as today apart from the "Turn on" offer in the
   control, which every tab of a harness in the table shows (as Claude Code tabs do today).
4. **A Codex Machine Manager keeps its terminal**: the Codex definition serves no Machine Manager,
   its stream answers `not-claude-code` as today, and the Tower page's pane is unchanged.

### R4. Codex's reporter: turn state and the record's location

1. **A Codex lifecycle reporter**, installed beside Claude Code's under its own names in Codev's
   hooks directory, dependency-free, speaking the same harness-neutral vocabulary to the same route
   (`POST /api/agent-lifecycle`), with the same failure rules as Claude Code's (Spec 1595): nothing
   written to standard output, no decision ever made, one request with a sub-second deadline, always
   exit 0, the local key read at hook time, nothing secret in its files.
2. **What it reports:**

   | Codex hook | Reported event | Detail |
   |---|---|---|
   | `SessionStart` | `session-started` | |
   | `UserPromptSubmit` | `turn-started` | |
   | `PostToolUse` | `tool-activity` | |
   | `PermissionRequest` | `needs-input` | `kind: 'permission'`, `tool` = `tool_name`, `summary` = `tool_input.description` when a string, each cut to the route's limits |
   | `Stop` | `turn-ended` | |
   | `Interrupt` | `turn-ended` | |

   Every report carries `sessionId` = the hook's `session_id`, and `record` = its `transcript_path`
   when a non-empty string. `SessionEnd` reports nothing to Tower; on it, and on `SessionStart`, the
   reporter writes the trust mark (R4.6). Every other hook reports nothing.

   *Amended after R13 (2026-12-17):* `PreToolUse` is not declared. Codex runs it for a call at the same
   moment as that call's `PermissionRequest`, and the asynchronous reports arrive in either order; in the
   real session its `tool-activity` arrived second once and ended the ask, so the view said working while
   Codex waited. It never says an ask was answered (it comes before the ask); `PostToolUse` does.
3. **Identity** comes only from the launch environment, as for Claude Code's reporter: a builder
   (`CODEV_BUILDER_WORKTREE`) or an architect (`CODEV_ARCHITECT_WORKSPACE` with
   `CODEV_ARCHITECT_NAME`). With neither set it sends nothing.
4. **How Codex is given it, per launch.** For each event of R4.2, one `-c` override
   `hooks.<Event>=[{ hooks = [{ type = "command", command = "<the reporter's command>", async = true,
   timeout = 3 }] }]`, with no matcher (every tool); for `SessionEnd` the same without `async`, so Codex
   waits (at most 3 s) for the mark to be written as it shuts down; and `--no-daemon`. The declarations
   are byte-identical for every agent and kept so between Codev releases (Codex hashes the declaration,
   not the script it runs, so the script can change without asking for trust again). The launch also sets
   `CODEV_CODEX_DECLARATIONS` to a hash of the declarations' text, for the mark (R4.6). Nothing is written
   to the person's Codex home, to a repository, or to a worktree for it. Why `--no-daemon`: with the shared
   server the hooks run in the server's process with the server's environment, where no agent's
   identity is; without it they run in the agent's own process with the environment Codev gave it, so
   two agents in one directory each report as themselves. Every launch path gets the same arguments: an
   architect's start and restart, a builder's launch script and its relaunch loop.
5. **Only for a Codex that supports both, learned by probing.** Whoever writes a Codex launch (Tower
   for an architect, `afx spawn` for a builder's launch script) runs, once per process, `codex features
   list` and `codex --help`, each with no sign-in and no model call, each given 5 s:
   - the hooks are declared only when `features list` has a `hooks` row that is `true`, **and** the
     trust mark names these declarations and this Codex home (R4.6);
   - `--no-daemon` is added only together with the hooks, when `--help` lists it (decision D1);
   - when the hooks would be declared but `--help` does not list `--no-daemon`, they are declared only if
     `features list` has no `daemon_auto_start` row that is `true` (a Codex with no shared server runs
     hooks in the agent's own process); otherwise nothing is added (the hooks could not know their agent);
   - a probe that fails, times out, or prints nothing recognisable adds nothing.

   Otherwise the launch is exactly today's, with no Codex flag added: an unknown `-c` key would stop
   Codex from starting, so no argument is ever passed that the probe has not shown Codex takes. A Codex
   upgraded while Tower runs is probed again at Tower's next start; the trust mark is read at each
   launch.
6. **Trust, asked for once, before any agent gets the hooks.** Codex stops at start-up while a hook is
   untrusted (the check above), so Codev never declares its hooks to an agent until it has seen Codex run
   them on this machine:
   - **The person asks, once, with `afx codex-view`**, run in a terminal of theirs. It probes Codex
     (R4.5), then runs Codex in the foreground in the current folder with exactly the agents'
     declarations and `--no-daemon`, and no prompt. Codex shows its own "Hooks need review"; the person
     trusts Codev's hooks there (or reviews them in Codex's `/hooks` browser), then quits Codex. No model
     call is needed. When Codex shuts down it runs the trusted `SessionEnd` hook, and the reporter writes
     the mark. The command then says either "Codex runs Codev's reporter: Codex agents started from now
     on show their conversation" or "Codex did not run Codev's reporter, so nothing changes", and exits.
   - **The trust mark** is Codev's own file in its hooks folder, never Codex's: for each Codex home, the
     hash of the declarations Codex ran and when. Only the reporter writes it, and only from a hook Codex
     actually ran (on `SessionStart` and `SessionEnd`, from `CODEV_CODEX_DECLARATIONS` and the Codex home
     in its environment), so the mark is proof that Codex trusts exactly those declarations.
     `afx codex-view --off` deletes it.
   - **Launches read the mark** (R4.5): no mark for the current declarations and Codex home, no hooks and
     no `--no-daemon`, so the launch is exactly today's and Codex shows no review on Codev's account.
     With the mark, Codev's hooks are trusted and Codex counts none of them as needing review. When a
     Codev release changes the declarations, their hash changes, so launches go back to today's until the
     person runs `afx codex-view` again; the start-up card says how.
   - Codev never passes `--dangerously-bypass-hook-trust`, never writes Codex's trust state, and never
     reads Codex's configuration (decision D2). This is the smallest way I found for the person to ask
     (decision D4): it adds no setting to Codev's settings, only the record of that one act.
7. **Effects beyond the view, stated.** As for Claude Code, the reporter runs whether the view's
   setting is on or off: once trusted, a Codex agent's row on the overview and in `afx status` shows
   the state Codex reports instead of liveness alone. What does **not** change for Codex agents:
   `afx interrupt`'s handling of a reported ask (`askReported` stays false), Tower's interrupt watch
   (Spec 2141 R7.5), and the session follow of Issue #2274, which never writes a Codex session to an
   architect's row or a builder's `.builder-session-id`; a Codex agent's session lives in Tower's memory
   only. Message delivery to Codex is unchanged.
8. **A declined approval.** After the person declines, Codex either goes on with the turn (its next
   `PostToolUse` or `Stop` ends the needs-input) or is interrupted (`Interrupt`). R13
   confirms that one of these always follows; if it finds a case where none does, a rule that ends the
   needs-input is added in this project before it merges.

### R5. Finding a Codex agent's record

1. **The session** is the one the agent's latest report names (the store, Spec 1595), or after a Tower
   restart the one remembered for it (R5.5). There is no other source: Codex has no launch session in
   Codev, and no record is looked for by directory (the check above). An agent that has not reported has
   no session for the view; a Codex agent first reports at its first turn (the check above).
2. **The record** is the latest `record` reported for that session, accepted only when, after
   resolving every symbolic link, it is a regular file named
   `rollout-<anything>-<session id>.jsonl` or `rollout-<anything>-<session id>_<id>.jsonl`, directly
   inside `<Codex home>/sessions/<4 digits>/<2 digits>/<2 digits>/`, where `<Codex home>` is resolved
   exactly as Spec 2093's Codex readers resolve it (`CODEX_HOME` in Tower's environment when set, else
   `~/.codex`; one shared function), itself resolved. Anything else (outside that tree, archived,
   compressed `.jsonl.zst`, another session's name) is ignored and counted by reason. Tower never writes,
   moves or deletes anything in Codex's home.
3. **Following.** A report naming another session (a new conversation, a resume, a fork): Tower
   follows within 2 s (the stream's session check runs every second) and the page draws the "New
   session" divider (2136 R3.2). A report naming a different record for the same session (after an edit
   of an earlier message): Tower reads the new file, sends `reset` and a new window (2136 R3.5). A file
   that shrinks or is replaced: as 2136 R3.5.
4. **Before there is a record** (no report yet, or a report with no record path because Codex has not
   written the file yet): the stream says so (`session { recordFound: false }`) and the page shows the
   start-up card (R7.6).
5. **After a Tower restart: the last record, remembered while the agent's process lives** (the
   architect's decision; it narrows Spec 1595's rule that reported state lives in Tower's memory only, for
   these two values and for Codex agents only). For each accepted report from a Codex agent that names a
   record, Tower writes the session id and the record path, and nothing else (no turn state, no text), to
   a new table in `global.db` (a schema change: migration 36 adds one table), keyed by the agent's terminal
   and recording that terminal's process as `terminal_sessions` records it (its shellper's id and start
   time, or its own process's when it has no shellper). After a restart, when the stream finds no reported
   session for a Codex agent, it uses the remembered one only while that terminal's process is the same
   process (the id is running and its start time matches, as Issue #2221's checks match it); otherwise the
   row is deleted and unused. The next report replaces the row. A row whose terminal no longer has a row in
   `terminal_sessions`, or whose process does not match, is deleted when found: at use, and in one sweep
   after Tower's reconcile at start. (Not by a cascading key: Tower deletes and re-inserts each terminal's
   row, under the same id, at every restart, which would wipe the remembered record exactly when it is
   needed.) Nothing
   reads the table but the conversation view: it is apart from the architect's `session_id` and the
   builder's `.builder-session-id`, so no resume, relaunch or session follow sees a Codex session. The
   served state stays unknown ("State not known yet") until the agent's next report.
6. **Issue #2274's check** (a report whose session is positively not the named agent's is refused)
   stays Claude Code's. A Codex report's record lies outside Claude Code's projects folder, so that
   check does not judge it, exactly as today.

### R6. Reading Codex's record: what leaves Tower

The same principle as 2136 R4: an allowlist, never a filter; every entry the page gets is built
afresh from named fields. "Required" below means: missing or of another type makes the line a
misfit (R9.2); everything else named is optional and simply left out when absent or of another type.

1. **Every line** is a JSON object with `type` (string) and `payload` (object); a line whose `type`
   names a kind that passes (below) also requires `timestamp` (string). A line of any other type is
   skipped and counted, with or without a `timestamp`.
2. **The head.** The first line must be `session_meta` whose `payload.id` (required, string) equals the
   session id. Tower reads from it `payload.history_mode` (`"legacy"`, `"paginated"`, or absent meaning
   legacy; any other value is a misfit) and the version, `payload.cli_version` when a string, else
   "unknown". The head is read once per file identity and its history mode applies to every line. A first
   line not yet complete (Codex writes item by item) is waited for, as an empty record is: never a misfit.
3. **Paginated records** pass only `event_msg` lines with `payload.type` `"item_completed"` and
   `payload.item` (required, object, with `type` a string), by `item.type`:

   | `item.type` | Required | Passes as |
   |---|---|---|
   | `UserMessage` | `id`, `content` (array) | the person's message: each part `{ type: "text", text }` as text; `{ type: "image" }` and `{ type: "local_image" }` as an image placeholder; other parts skipped |
   | `AgentMessage` | `id`, `content` (array) | Codex's answer: each part `{ type: "Text", text }` as text (commentary and final alike) |
   | `Reasoning` | `id` | a thinking block with no text |
   | `CommandExecution` | `id`, `command` (array of strings), `status` (string) | **command**: the command (joined with spaces), status, `exit_code` and `aggregated_output` when present |
   | `FileChange` | `id`, `changes` (object) | **file change**: per path, `add`, `delete` or `update` (from each change's `type`) and `unified_diff` for an update; `status` when present |
   | `McpToolCall` | `id`, `server`, `tool`, `status` (strings) | **MCP call**: server, tool, `arguments`, status, the text parts of `result.content`, `error.message` |
   | `WebSearch` | `id`, `query` | **web search**: the query |
   | `Plan` | `id`, `text` | **plan**: its text |
   | `ContextCompaction` | `id` | the compaction divider |

   Every other `item.type` is skipped and counted, as is every other `event_msg` type in a paginated
   record (apart from R6.5's).
4. **Legacy records** pass these lines:

   | Line | Required | Passes as |
   |---|---|---|
   | `event_msg` `user_message` | `message` (string) | the person's message; each of `images` and `local_images` as an image placeholder |
   | `event_msg` `agent_message` | `message` (string) | Codex's answer |
   | `event_msg` `agent_reasoning` | | a thinking block with no text |
   | `event_msg` `context_compacted` | | the compaction divider |
   | `response_item` `function_call` | `name`, `arguments` (strings), `call_id` | a tool step (below); `arguments` parsed as JSON, kept as its text when it does not parse |
   | `response_item` `custom_tool_call` | `name`, `input` (strings), `call_id` | a tool step (below) |
   | `response_item` `local_shell_call` | `action` (object) | **command** from `action.command` |
   | `response_item` `function_call_output`, `custom_tool_call_output` | `call_id`, `output` | the step's result: `output` as text when a string, the text parts when an array of content items |

   A call named `shell`, `exec_command` or `local_shell` is a **command** (its command from the
   arguments' `command`, a string or an array of strings); `apply_patch` is a **patch** (its input text);
   `update_plan` is a **plan**; any other is **a tool by name** with its arguments. A name not on this list
   falls to the generic card; nothing breaks. **Pairing is the page's**, exactly as for Claude Code's tool
   calls and results: Tower passes each call and each output as its own entry, the output carrying its
   `call_id`, and keeps no state across lines (it reads windows backwards, so an output often comes before
   its call). The page attaches an output to its call by `call_id` over every entry it holds, "Show
   earlier" included; an output whose call the page does not hold draws nothing, a call with no output is
   drawn without a result, and for a second output of one call the later is attached, as the page does
   for Claude Code today. Every other
   `event_msg` type in a legacy record (`patch_apply_end`, `mcp_tool_call_end`, `web_search_end`, and the
   rest) and every `item_completed` are skipped and counted. No `response_item` message of any role
   passes, in either mode: that is where injected context is.
5. **Both modes:** `event_msg` `turn_aborted` with `payload.reason` `"interrupted"` passes as the
   interrupt marker (R8.2). Every other line type (`turn_context`, `token_count`, `compacted`,
   `token_usage_record`, settings, goals, anything new) is skipped and counted.
6. **Never passed:** the working directory, git details, the model, base instructions, account ids,
   token usage and rate limits, approval policy, environment context, `AGENTS.md` text, a compaction's
   summary, reasoning text, image data or paths, `text_elements`, and any field not named here.
7. **Cuts, logs and who can read** are 2136 R4.3, R4.6 and R4.7: a tool input string is cut at 64 KiB,
   output text at 16 KiB, each cut marked with the bytes left out; Tower never logs conversation text;
   every route is behind Tower's key.
8. **Ids.** An entry's `uuid` is `codex:<byte offset of its line>`, unique within a file whatever Codex's
   own ids are; a line that becomes two entries (a paginated `CommandExecution`, `McpToolCall` or
   `FileChange`: the call and its result) gives them `…:call` and `…:result`. Pairing goes by the call's
   id inside the entries (R6.4), never by `uuid`. The page never draws two items with one id (2136 R3.5).
9. **The entries are the page's existing model** (the shared types package), with one addition (R8.2).
   Codex's tool steps carry names of their own, all beginning `codex.` (`codex.command`,
   `codex.file-change`, `codex.patch`, `codex.mcp`, `codex.web-search`, `codex.plan`, `codex.tool`), so none
   can be taken for a Claude Code tool.

### R7. What the page shows for a Codex agent

1. **The column** as for Claude Code (2136 R5): the person's messages on the left, answers as
   markdown, messages from other agents in their own look (they are Tower's frames, typed into the
   terminal, and read the same in any harness), open and closed defaults per kind, Expand all,
   Collapse all, Hide messages, long sessions, "Show earlier".
2. **Tool cards:** a command as the command card draws one (the command, then its output, its exit
   code when not zero); a file change as one diff per file; a patch as its text, monospaced; a web
   search as the web card; a plan as text; an MCP call and any other tool by the generic card.
3. **The state line** (2136 R7.1) from the reported state, with its existing words: the teamwork word
   and elapsed time while Codex works, "Needs you: permission for <tool>", "Idle", and "State not known
   yet" before any report.
4. **No input box.** In its place, one line: "Codex takes typing in its terminal." with **Open
   terminal**. No Stop button, no Esc-to-stop, no line channel opened.
5. **An approval waiting.** While the reported state is needs-input, the waiting card (2136 R9.9) with
   its existing words, the program's name changed: "Codex is asking in the terminal", the tool, the
   summary when there is one, and **Open terminal**; it goes when the state leaves needs-input.
6. **The start-up card** for Codex, while there is no record, says only what applies to this agent, in
   short sentences (the architect's decision, 2026-12-16), and always "If Codex is asking something in
   the terminal, answer it there." Tower tells the page which case it is, from whether this agent was
   launched with Codev's reporter and, if not, whether the trust mark (R4.6) is there now:
   - launched with the reporter: "No conversation yet. If Codex is asking something in the terminal,
     answer it there. The conversation shows here from Codex's first prompt."
   - launched without it, no mark: "If Codex is asking something in the terminal, answer it there.
     Codev's reporter is not set up for Codex, so this agent's conversation does not show here. Run afx
     codex-view once in a terminal and trust it in Codex. Agents started after that show their
     conversation."
   - launched without it, the mark there now (the agent was started before it was made): "If Codex is
     asking something in the terminal, answer it there. This agent was started before Codev's reporter
     was set up, so its conversation does not show here. Agents started from now on show theirs."

   The card has no **Open terminal** of its own: the line in place of the box (R7.4) has it, and the
   button is not repeated on the screen.
7. **No live card.** While Codex works the state line shows it; an answer appears when Codex records
   it, which for a long answer is when it is complete.
8. **The words name the harness.** Wherever the view names the agent's program (the start-up card, the
   misfit banner, the waiting card, the "not checked against" note), a Codex tab says "Codex" and its
   version where it gives one; a Claude Code tab's words are unchanged.

### R8. The wire contract

1. **The stream's frames keep their shapes**, and `CONVERSATION_PROTOCOL` stays 1. For a Codex agent,
   `hello.version` is the version its record names (R6.2) and `hello.verified` whether Codex's format
   check has passed it (R9.4); `hello` gains no field.
2. **One addition to the entry model**: a `system` entry of subtype `interrupted` (no other field but
   the shared ones), drawn as "Interrupted", as the page draws Claude Code's interrupt today. It is sent
   only for a harness other than Claude Code; Claude Code's interrupt stays as it is recorded.
3. **The harness table** (R2.3) is the other addition to the types package. Beside it, `session` gains
   an optional `reporter` for a Codex agent whose record is not found: `launched`, `not-set-up` or
   `set-up-since`, the start-up case of R7.6. It is absent for every other harness and once the record
   is found, so a Claude Code tab's frames are unchanged.
4. **The input channel** (Spec 2141's frames) refuses lines, keys and drafts for a Codex terminal, as
   it does today; the page opens no line channel for a harness whose `input` is false.
5. **The reporter's route** is unchanged: Codex's reports use its existing fields and limits.
6. **Mixed versions.** An older page with a newer Tower: Codex tabs show no control, as today. A newer
   page with an older Tower: the stream answers `not-claude-code` and the tab hands itself back to its
   terminal, as for any harness the view does not read.

### R9. Codex's format: what is relied on, the checks, who is told

1. **Relied on, and not documented as stable:** the record's location and names; the line envelope;
   the head (`id`, `history_mode`, `cli_version`); the lines, kinds and fields of R6; the shell, patch
   and plan tools' names in legacy records; hooks given by `-c` (the keys of R4.4 in Codex's `-c` list),
   honoured, and run under `--no-daemon` with the launch environment; trust kept per declaration, a
   trusted hook raising no review, and `SessionEnd` run at shutdown; `codex features list`'s rows and
   `--no-daemon` in `codex --help`. **Documented:** the hook events and their input, `async`, trust,
   `--no-daemon`.
2. **The runtime fit check** (2136 R11.2, for Codex): an unknown line type, `event_msg` type or item kind
   is skipped and counted; a line R6 passes that lacks a required field, or a head that does not fit
   (not `session_meta`, another session's id, an unknown history mode), sends `misfit`, and the page
   switches that tab to its terminal with "The conversation view can't read this session: Codex
   <version> writes something it doesn't recognise. Showing the terminal." and "Try the conversation
   view again". Tower logs it once per version and reason, without text.
3. **The format check**: a script in the repository that checks a given Codex record and a capture of the
   reporter's posts against every item of R9.1, and reports pass or fail per item with Codex's version.
   Its tests run on fixtures; on a real session it runs as part of R13. Never run in CI against Codex.
4. **Versions.** Codex's passed versions are kept in the repository, apart from Claude Code's, and start
   empty: a version R13 passes is added. Until then the view's menu says "Not yet checked against Codex
   <version>". The view works on any version that passes the runtime fit check.

### R10. Through Codev Cloud's path prefix

As 2136 R12, unchanged: every request relative to the page's base, the stream as server-sent events
read with `fetch`, Codev Cloud's content policy, and the browser tests of a Codex tab run through the
prefix stand-in with zero requests outside the prefix and zero policy violations.

### R11. Accessibility and the phone

As 2136 R14, for the Codex tab's view, its "takes typing in its terminal" line, its waiting card and its
start-up card: a log region, keyboard order, accessible names, AA contrast in both themes, and at
390×844 with touch no sideways scrolling and controls at least 44 px high.

### R12. The early check: before the reporter and the launch change are built

The design rests on four things read from Codex's code and not yet seen running: hooks given by `-c` are
honoured; trust given in Codex's screen lasts between launches; under `--no-daemon` a hook runs with the
launching process's environment, so two agents in one folder each report as themselves; and an untrusted
hook stops Codex at start-up, as read, while a trusted `SessionEnd` hook runs when Codex quits with no turn
(R4.6). A small check of just these runs before the reporter and the launch change are built (the seam,
record reading and the page do not depend on it). Nothing runs without the architect's word, passed on
from the owner. It uses no Codev Tower and no Codev code:

1. **Read only:** `codex --version`, `codex --help` (is `--no-daemon` listed) and `codex features list`
   (the `hooks` and `daemon_auto_start` rows). No sign-in, no model call.
2. **A scratch folder** holding a scratch Codex home (`CODEX_HOME`) and a work folder. The owner signs in
   once in the first launch's screen (Codex's device sign-in, from any device). The alternative, the owner's
   own Codex home, needs no sign-in but leaves the check's trust entries in the owner's Codex configuration.
3. **Two hooks given by `-c`**, shaped as Codev's would be: `SessionStart` (with `async = true`) and
   `SessionEnd` (without), each running a one-line shell command that appends a tag from the launch
   environment and the hook's input (session id, record path, folder, event name; no conversation text)
   to a file in the scratch folder.
4. **Launch A** (`--no-daemon`, the work folder, tag A), driven in a private terminal multiplexer and its
   screen captured: expected, Codex's "Hooks need review", still waiting half a minute later; then "Trust
   all and continue"; then quit. Read: whether `SessionEnd` ran in this same launch.
5. **Launches B and C at once**, the same command and folder, tags B and C: expected, no review screen;
   then quit both. Read: one `SessionEnd` line tagged B and one tagged C, with different session ids.
6. **Optional, only if the owner allows one model call:** one short prompt in launch B before quitting,
   to see `SessionStart` with its record path, and that one record file's first line (`cli_version`,
   `history_mode`).
7. **Afterwards nothing is left:** the scratch home signed out, the multiplexer ended, no Codex process of
   the check running, the scratch folder deleted. It takes about ten minutes, most of it the sign-in.

What it finds is written in the thread and, where it differs from what was read, changes R4 before the
reporter is built.

**Run on 2026-12-16, on the owner's word, with the owner's own Codex home (0.177.4); every assumption
held, and R4 stands as written.** Four launches, one short prompt. `--no-daemon` is listed and `hooks` and
`daemon_auto_start` are on. Hooks given by `-c` ran. Untrusted, they stopped Codex at "Hooks need review"
(still waiting 30 s later, no hook run); trusted there, `SessionEnd` ran at quit, with no turn, in that same
launch, and the next three launches showed no review. Two launches at once in one folder each reported
their own launch environment and their own session id. Also seen: `SessionStart` fires at the first turn
only (`source: startup`), its `transcript_path` naming `sessions/YYYY/MM/DD/rollout-…-<session id>.jsonl`;
`SessionEnd`'s `transcript_path` is a string even with no turn; the record's first line is `session_meta`
with `payload.id` the session id, `cli_version`, and `history_mode: "paginated"`; nothing of the hooks
showed on Codex's screen; no folder-trust question in a folder outside git. And one screen not expected,
which concerns every Codex agent Codev starts, hooks or not: Codex's start-up update question (R12a).

### R12a. Codex's update question: a finding of the early check, and a proposal

**What was found.** When a newer Codex release is out, the interactive program opens, before any other
screen, on a question that waits for a key:

    Update available · 0.177.4 → 0.178.0
    Release notes: https://github.com/openai/codex/releases/latest

    › 1. Update now (runs `npm install -g @openai/codex`)
      2. Skip
      3. Skip until next version

    enter continue · esc skip

"Update now" is marked, so Enter runs a global install. By Codex's source (`tui/src/update_prompt.rs`,
`updates.rs`), Esc or "Skip" writes nothing and asks again at the next start; "Skip until next version"
writes the dismissed version to the Codex home; a start with a prompt on the command line is not asked
(read from a summary of `tui/src/lib.rs`, not verbatim; not seen running). So with an update out, a Codex
**architect** (started with no prompt), any relaunch started without one, and a Codex Machine Manager stop
at this screen today until a person answers it in their terminal; a builder started with its task as the
prompt likely does not. This is not of this project's making; Codev's Codex launches have always met it.

**What Codev's delivery gate does there.** It holds every message, so none is typed into the question and
no Enter starts the install. It holds as `no-region-end`: Codex's profile takes the marked `›` row for its
composer marker, and nothing under it closes a composer. That is the screen's shape, not a recognition of
it; a future Codex that drew a status line under the question could let it through.
`codex1774-update-120x40.busy.txt` (the screen's rows rebuilt into bytes) and
`spec-2410-codex-update-gate.test.ts` pin the verdict and its reason on every cursor state, so a change to
Codex's profile that would let it through fails there. The hold is right; its words are not: the gate's
notices name Claude Code's first-run screens and dialogs (`first-run-screens.ts`) but no Codex screen, so
this one reads like any busy terminal, with nothing saying that Codex asks whether to update.

**Decided (D5, the architect's word, 2026-12-16): item 1 as proposed, with two additions, and then (20:23Z)
moved out of this project: it ships sooner as its own fix, issue #2417, because the update question stopped
newly created Codex architects in two workspaces that day. This project takes it from main once merged and
does not build it. Item 2 is issue #2415, after this merge, on this fixture.**
1. Every Codex agent launch carries `-c check_for_update_on_startup=false` (a key in Codex's `-c` list; in
   the early check it took both the question and the update banner away): an architect's start and restart,
   a builder's launch script and its relaunch loop, and the Machine Manager's launch. Like every argument
   added to a Codex launch (R4.5), only when a probe shows Codex takes it: `codex -c
   check_for_update_on_startup=false features list` succeeding (a refused `-c` key stops Codex before the
   subcommand runs), run with R4.5's probes, once per process, 5 s. Independent of the hooks and the trust
   mark. Cost: Codex agents Codev starts never offer an update; the person's own Codex runs still do, and
   `codex update` is unchanged. Built by issue #2417 (not here). The release notes say it
   in one plain line: Codex agents Codev starts no longer offer Codex's update; the person's own Codex still
   does. R13 sees on a real agent that the question is gone, and that Codex still starts, as today, when the
   stand-in probe refuses the key.
2. The gate recognizes the screen by its own lines (Codex's update question, and its "Hooks need review"),
   as it recognizes Claude Code's first-run screens: held for that reason rather than by its shape, and
   named in every notice ("waiting for your answer in its terminal: Codex asks whether to update; Esc
   skips"). Issue #2415 (Tower's gate words), not this project.

### R13. The check against a real session: before the merge

Nothing here runs without the architect's word, which the architect asks of the owner when the rest is
ready. **It is a condition of merging**: the PR merges only with R13 passed on its head (the report in the
review folder, the version added to Codex's passed list), or with the owner's explicit word to merge
without it, recorded in the review. A failed item is fixed in this PR, or the part that relies on it is
taken out of it, before the merge. What would be run and read, exactly:

1. **A scratch Tower** (its own `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder, its
   own port, no IDE), with the setting on. Preferably a **scratch Codex home** too (`CODEX_HOME` in a
   scratch folder, signed in for this run by the owner), so nothing of the owner's own Codex sessions is
   touched; else the owner's Codex home, reading only the files named in R13.4.
2. **Codex builders and architects** spawned there on the PR's head, the model fixed on the command line
   (`--model`), never by `/model`. Before any agent starts, the owner (or I, on the owner's word) runs
   `afx codex-view` against the scratch Tower and trusts Codev's hooks in Codex's screen; one agent is
   started before that too, to see it launched exactly as today.
3. **A scripted handful of turns**: a prompt with a plain answer; a command needing approval (approved
   once, declined once); a file edit; `/compact`; an edit of an earlier message (Esc Esc); `/new`; a
   second builder in a second scratch worktree at the same time; a second architect in the same folder
   as a first, both on Codex; an agent relaunched after its Codex exits.
4. **What is read**: the scratch Tower's log of reports received (event, session id, record path; no
   text); `codex features list` and `codex --help`; the record files those reports name, and no other
   file in the Codex home; the format check (R9.3) is run on them; screenshots of the view at phone width,
   then desktop.
5. **What it confirms**: every item of R9.1, and the inferred points of the check above: hooks given by
   `-c` are accepted, honoured, and keep their trust between launches; under `--no-daemon` they run in the
   agent's process with its environment; `transcript_path` names the new file after an edit of an earlier
   message; `cli_version` is in the head; which history mode the owner's Codex writes; `PermissionRequest`
   fires for a command approval with `async`, and the dialog stays in the terminal; after a declined
   approval a report ends the needs-input (R4.8); the reporter leaves no line in Codex's screen; with the
   trust mark, no agent stops at Codex's review screen, and without it an agent's launch is today's; after
   a restart of the scratch Tower an idle Codex agent's view shows its last conversation (R5.5); no Codex
   agent stops at Codex's update question (R12a, D5, with issue #2417 in main). Two more start-up screens
   learned on 2026-12-16 (issues #2415, #2417; not this project's to fix) are noted when met: Codex's
   folder-trust dialog ("Trust this folder?", "Trust and continue" marked) in a folder Codex has not been
   told to trust, drawn after an ordinary-looking composer; and a line starting with a skill's slash name
   (such as `/arch-init`) left unsent in Codex's box, since Codex does not run skills as slash commands.
   And, the architect's addition (2026-12-16): typing `/skills` (or `$`) in a real Codex agent lists
   Codev's skills with repo scope, seeing once what issue #2419's builder read in Codex's source (0.178.0),
   that a project's `.codex/skills` is still read.
6. **Optional, for the sending issue (R1.2)**, in the same session if the owner agrees, to spare a second
   one: how Codex's input box takes Enter, a paste, a line typed mid-turn, and Esc.

## Success Criteria

**The seam and Claude Code**
- [ ] SC-SEAM-1: Every existing test of Claude Code's behaviour passes unchanged; the existing tests that
      change are exactly R2.4's list, each now asserting that a Codex architect or builder is offered
      the view; the tests R2.4 names as unchanging pass unchanged.
- [ ] SC-SEAM-2: A test defines a third harness in the test file alone (its record home, check, head and
      line reader, agent kinds and capabilities) and gets its conversation streamed and paged by the
      shared stream and routes, with no change outside the test.
- [ ] SC-SEAM-3: Claude Code's `hello`, `session`, `entries` and every other frame are byte-identical to
      today's for the same records (a comparison recorded before the change and checked after).
- [ ] SC-SEAM-4: A Codex Machine Manager is refused with `not-claude-code`, and its pane is unchanged.

**The reporter**
- [ ] SC-REP-1: Fed each Codex hook's documented input as fixture stdin, the reporter script posts the
      event of R4.2 with the identity from its environment, `sessionId` from `session_id` and `record`
      from `transcript_path`; with no identity it posts nothing; it never writes to stdout and exits 0
      when Tower is down, slow or refusing, and on malformed input.
- [ ] SC-REP-2: Every Codex launch path (an architect's start and restart, a builder's script and its
      relaunch) carries R4.4's arguments exactly when R4.5's probe allows each, and is exactly today's
      command otherwise; tested with fixture outputs of `features list` and `--help` for: both present;
      hooks without a shared server or flag; hooks with a shared server but no flag; no hooks; a probe
      that fails or times out; each with and without a trust mark for the current declarations and Codex
      home (and with one for other declarations or another home). `--no-daemon` never appears without
      the hooks. The declarations are byte-identical for every agent.
- [ ] SC-REP-3: A Codex agent's reports set its served state (working, needs-input with the tool, idle),
      seen on the overview; for it `askReported` stays false, the interrupt watch never arms, and the
      session follow writes nothing to an architect's row or a builder's `.builder-session-id`.
- [ ] SC-REP-4: Fed `SessionStart` and `SessionEnd` input with `CODEV_CODEX_DECLARATIONS` set, the reporter
      writes the trust mark for that hash and Codex home (atomically, leaving other homes' entries), and
      writes none without it. `afx codex-view`, run against a stand-in `codex` program (a test
      script, never Codex), launches it with exactly the agents' declarations and `--no-daemon` and no
      prompt, and reports success exactly when the mark for those declarations appears; `--off` deletes
      the mark.
- [ ] SC-EARLY: The early check (R12) has run on the owner's word, its findings are in the thread, and
      R4 agrees with them, before the reporter and the launch change are committed.

**Finding and reading the record**
- [ ] SC-REC-1: A reported record is accepted only inside `<Codex home>/sessions/YYYY/MM/DD/` with the
      session's id in its name (both name forms); a path outside, a link leading outside, an archived or
      compressed file and another session's name are each refused and counted by reason.
- [ ] SC-REC-2: From fixture records written from the public format, in both history modes, the entries
      match R6 exactly: the person's messages, answers, thinking without text, each tool step kind with
      its result, the compaction divider, the interrupt marker, the ids of R6.8; no `response_item`
      message passes; no field outside R6 appears (checked by walking every entry's keys).
- [ ] SC-REC-3: Unknown line types, unknown `event_msg` types (in each mode) and unknown item kinds are
      skipped and counted while the rest is drawn; a head that does not fit and a passed line lacking a
      required field each send `misfit` with Codex's version; an incomplete first line is waited for. On
      the page, a legacy call and its output pair across a window boundary once "Show earlier" brings the
      call; an output whose call is not held draws nothing; a second output for a call replaces the
      first.
- [ ] SC-REC-4: A report naming a new session moves the stream to it with a `session` event within 2 s; a
      report naming a new record for the same session gives `reset` and a new window; a record that
      shrinks or is replaced gives `reset`; reconnecting by cursor loses and repeats nothing.
- [ ] SC-REC-5: Two Codex agents in one directory, each reporting its own session, each get only their own
      record, including when their reports interleave.
- [ ] SC-REC-6: An agent with no report and a report with no record each give `session { recordFound:
      false }`; an unreadable record gives `misfit { reason: 'record-unreadable' }` and the end of the
      stream.
- [ ] SC-REC-7: After a Tower restart, a Codex agent whose terminal's process is the one its row recorded
      is streamed from the remembered session and record; one whose process is gone or whose id now
      belongs to a process started at another time gets `session { recordFound: false }` and its row is
      deleted; the next report replaces the row; a row whose terminal is gone is deleted by the sweep after
      reconcile; a terminal row deleted and re-inserted under the same id (as Tower's reconcile does) keeps
      its remembered record. Only the session id,
      record path and process identity are stored (checked on the table's columns). Claude Code agents
      write nothing to the table, and no resume or session-follow path reads it.

**The page**
- [ ] SC-PAGE-1: A Codex tab shows the control; turned on, it shows the conversation from a fixture
      stream: messages, answers, each tool card of R7.2, the interrupt marker, the state line, "Codex
      takes typing in its terminal." with Open terminal, and no box; its connection sends no frame of the
      box; Hide messages, Expand all and Collapse all work.
- [ ] SC-PAGE-2: needs-input shows the waiting card naming the tool, and it goes when the state changes;
      the start-up card shows while there is no record.
- [ ] SC-PAGE-3: The misfit banner, waiting card and start-up card say "Codex" on a Codex tab, and a
      Claude Code tab's words are unchanged.
- [ ] SC-PAGE-4: Through the prefix stand-in, a Codex tab makes no request outside the prefix and
      triggers no content-policy violation.
- [ ] SC-PAGE-5: At 390×844 with touch, a Codex tab has no sideways scrolling and its controls are at
      least 44 px high; screenshots at phone width, then desktop, are saved with the review.
- [ ] SC-PAGE-6: The dashboard browser suite is dispatched once on the gate head and passes.

**Limits kept, and the real session**
- [ ] SC-LIM-1: No test, script or CI job launches Codex or reads a real Codex home; every Codex input is
      a fixture written from the public format.
- [ ] SC-LIM-2: The format check script passes its fixtures and reports per item.
- [ ] SC-R13: R13 has passed on the PR's head (its report in the review folder, the version in Codex's
      passed list), or the owner's word to merge without it is recorded in the review.

## Constraints

- **The architect's limits for this work:** Codex's public source and documentation read on the web
  only; no real Codex launched and no real Codex home read without the architect's word; tests and CI on
  fixtures, with no model and no sign-in; never the live Tower on port 4100 (a trial Tower needs its own
  `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR`, port, and no IDE); no downloads; whole-suite runs one at a
  time, asked for first; public text names no person, quotes no conversation, and carries no machine
  names, paths or session ids.
- **No new setting**; the setting's meaning unchanged (R3.3). The trust mark (R4.6) records one act of
  the person's and is not a setting.
- **Claude Code unchanged** (R2.4), on the wire and in behaviour.
- **Server and client isolation** (#1189): shared shapes, the harness table included, live in the types
  package; Tower and the page import only it.
- **Reported state stays in Tower's memory** (Spec 1595), with one exception by the architect's decision:
  a Codex agent's last session id and record path, bound to its terminal's process (R5.5).
- **The allowlist principle** (2136 R4) for everything that leaves Tower.
- **Codex's home is read-only to Codev**; nothing is installed into it or into a repository.
- **No argument Codex might refuse, and no review screen on Codev's account**: an unknown `-c` key stops
  Codex starting and an untrusted hook stops it at a review screen, so arguments are added only as R4.5's
  probe and R4.6's trust mark allow.
- **Windows:** the reporter's command names the script with forward slashes, as Claude Code's does
  (#1658), and is run by Node with no shell features. A PR touching launch code dispatches the Windows
  workflow.

## Assumptions

- Codex's behaviour is as its source showed at commit `93fa3c4` (release 0.178.0); the owner's Codex may be
  older or newer, which R4.5, R9 and R13 cover.
- A trusted `SessionEnd` hook runs when Codex quits with no turn, including in the launch where the person
  has just trusted it. **Confirmed by R12 on 0.177.4.**
- Hooks declared by `-c` fire and see the launch environment (measured on 0.162.1 by Spec 1595); they are
  trusted like any other non-managed hook, and their trust persists between launches. **Confirmed by R12
  on 0.177.4**; R13 sees it again on a real agent.
- Under `--no-daemon` the hooks run in the agent's own process with the environment Codev gave it.
  **Confirmed by R12** (two launches at once, each its own); R13 sees it again.
- After an edit of an earlier message, the next hook's `transcript_path` names the new file (inferred; R13
  confirms). If it does not, the view keeps showing the earlier file until the next new session, and R5.3
  is amended before the merge.
- The head carries `cli_version`. **Confirmed by R12** (the first line is `session_meta`, with `payload.id`
  the session id, `cli_version`, and `history_mode: "paginated"` on the owner's Codex). A head without it
  still reads as version "unknown", every session not yet checked.
- `SessionStart` fires at the first turn, not at launch (read from code; **seen in R12**: only the launch
  given a prompt reported one), so a Codex agent has no session for the view before its first turn and
  the page shows the start-up card (R5.1, R5.4).
- The legacy tools' names (`shell`, `exec_command`, `apply_patch`, `update_plan`) were not seen verbatim; the
  plan reads them from Codex's tool definitions, and a name that differs only changes which card is drawn.
- The page's existing entry model and pairing of a call with its result hold Codex's tool steps, with the
  one addition of R8.2.

## Solution Approaches

### Tying an agent to its record

**Approach A (chosen): Codex's own hooks, under `--no-daemon`, through a Codev reporter.** Each Codex
process reports its session and record path from its hooks, with the identity Codev gave it in its
environment. It also gives turn state, and tells Tower that an approval waits. Pros: documented events;
per-process, so two agents in one directory never cross; one source for the record, the session, turn
state and asks, as for Claude Code. Cons: the person asks for them once (`afx codex-view`) and trusts
them in Codex's screen; it changes every Codex
agent's launch (`--no-daemon`: Codex's phone pairing and `codex queue` do not reach these agents); hooks by
`-c` and their trust are read from code, not documented, and Codex calls its `-c` key list frozen. Risk:
medium, bounded by R4.5 and R13.

**Approach B: find the record by directory and start time.** The newest rollout whose `session_meta.cwd` is
the agent's directory, begun after its terminal started. Pros: no launch change, nothing to trust. Cons:
cannot tell two agents in one directory apart, nor a Codex the person runs by hand in the same folder;
resume appends to an older file; no turn state beyond the record's turn events, no approval signal. It
cannot meet "never show each other's conversation". Rejected.

**Approach C: Codex's `notify` program**, given by `-c notify=[…]` with the agent's identity in its
arguments. Pros: no trust step. Cons: fires only when a turn completes, so nothing is known until the first
turn ends, no turn start, no approval signal, and whether a shared server runs it per client is unknown.
Rejected as the primary; not kept as a fallback, to keep one source.

**Approach D: a Codex app-server per agent**, with the terminal program attached to it. Pros: the full
protocol, approvals included, which could one day give (2). Cons: changes how every Codex agent runs far
more deeply, undocumented for this use, much larger. Not now.

### Reading the record

**Approach 1 (chosen): what Codex itself shows**, from `event_msg` lines (by history mode), and in legacy
records the call and output `response_item`s for tool steps. The person's message is its own kind, so
injected context never passes by construction; it matches how Codex's own app-server rebuilds a thread.
Cons: two paths, one per history mode.

**Approach 2: the model's history**, from `response_item` lines alone, the same in both modes. Cons:
injected context is in the same kind as the person's messages and would have to be recognised by its
markers, which fails open when Codex adds a new kind. Rejected.

### The seam

**Chosen: one definition per harness, consumed by the shared code, and one table the page reads** (R2).
The alternative, a parallel Codex stream, route and reader, is what the issue rules out. For the page's
gate, a per-tab flag served by Tower was weighed against the shared table: the table is known at the
page's first render with no new field on `/api/state`, and is where the page needs a harness's name and
cards anyway.

## Open Questions

### Decided here (the builder's decisions; the architect reads the spec before building and may overrule)
- **D1. `--no-daemon` for every Codex agent that gets the hooks, and only for those** (R4.4, R4.5; the
  architect confirmed, adding "only together with the hooks"): without it no hook can say which agent it
  serves. The cost: Codex's phone pairing and `codex queue` do not reach those agents. The architect tells
  the owner, who may overrule.
- **D2. Trust is the person's, once, in Codex's own screen** (R4.6; the architect confirmed). Not taken: Codev passing the trust itself through
  a `-c hooks.state` override (in Codex's `-c` list, undocumented, and Codev trusting its own hook on the
  person's behalf), and `--dangerously-bypass-hook-trust` (it runs every enabled hook untrusted, not only
  Codev's).
- **D3. Reading now, sending next** (R1; the architect confirmed and files the sending issue).
- **D4. How the person asks for the hooks: `afx codex-view`, once** (R4.6; the name is the architect's).
  Not taken: declaring the hooks when the view's setting is turned on (every unattended Codex agent would
  then stop at Codex's review until someone answers it); reading Codex's trust table and recomputing its
  hash (reads the person's Codex configuration, relies on an internal hash).

- **D5. Every Codex launch by Codev carries `-c check_for_update_on_startup=false`** (R12a; the architect's
  word): only when the probe shows Codex takes it, independent of the hooks and the trust mark; said in the
  release notes; seen by R13. Built by issue #2417, not this project (the architect's word, 20:23Z). Not taken: Esc typed by Codev (it would type into a
  screen it does not know); leaving it (every Codex agent started without a prompt waits on a person while
  an update is out).

### Critical (blocks progress)
- None blocks the plan, the seam or record reading. The early check (R12) blocks the reporter and the
  launch change; the real-session check (R13) blocks the merge (SC-R13).

### Important (shapes design)
- None open.

### Nice-to-know
- Whether to show Codex's reasoning summaries, which its own terminal shows (this spec passes thinking
  without text, as for Claude Code).
- Whether a paginated fork should draw its parent's history (this spec draws what the file holds).

## Test Scenarios

1. **Happy path, paginated:** a fixture record with a prompt, commentary, a command with output, a file
   change, an MCP call, a web search, a plan and a final answer; the page draws each as R7.
2. **Happy path, legacy:** the same conversation in a legacy record; the same items are drawn.
3. **Injected context:** a legacy and a paginated record whose `response_item`s carry environment context
   and `AGENTS.md` text in user and developer roles; none of it reaches the page.
4. **Unknown kinds:** a record with an unknown line type, an unknown `event_msg` type and an unknown item
   kind between known ones, in each mode; the known ones are drawn, the counts rise, no misfit.
5. **Misfit:** a first line that is not `session_meta`; a head with another session's id; an unknown
   history mode; a `UserMessage` without content; a `function_call` without `call_id`; each sends `misfit`
   and the tab shows the banner and its terminal.
6. **Location refusals:** each refusal of R5.2, counted.
7. **Session changes:** `/new`, resume, fork and an edit of an earlier message, as report sequences with
   fixture files; the stream follows as R5.3.
8. **Two agents in one directory:** interleaved reports from two architects in one folder; each stream
   holds only its own record's entries.
9. **No reporter:** an agent that never reports (no trust mark, or launched before this version); the
   start-up card. Each probe and mark outcome of SC-REP-2, and the launch it gives.
9a. **Tower restart:** an idle Codex agent, its process still running, shows its last conversation; one
   whose process was replaced shows the start-up card.
9b. **Asking for the hooks:** `afx codex-view` against a stand-in `codex`: trusted (the stand-in runs
   the `SessionEnd` declaration it was given), not trusted (it does not), and Codex missing or too old.
10. **Reporter robustness:** Tower down, slow, refusing; malformed stdin; missing identity; the reporter
    exits 0 silently.
11. **Asks:** a `needs-input` report; the state line and waiting card; a `tool-activity` or `turn-ended`
    clears them.
12. **Claude Code unchanged:** the existing suites, and a recorded comparison of frames; a Codex Machine
    Manager still refused.
13. **Prefix and phone:** a Codex tab through the prefix stand-in; at 390×844.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Codex changes its record format | High over time | The view misreads or stops | Allowlist, runtime fit check (unknown skipped, misfit hands over to the terminal), format check per version, versions noted in the menu |
| Hooks given by `-c` are refused, ignored, or lose their trust | Medium | No reports, so no view; a refused key would stop Codex starting | R4.5's probe adds nothing Codex has not shown it takes; R13 before the merge; the start-up card says what is missing |
| Codex drops `-c` for hooks (its key list is marked frozen) | Medium over time | No reports on a later Codex | The probe and the format check per version catch it; the agent keeps working as today |
| `async` not honoured on `PermissionRequest` | Low | The approval dialog waits for the reporter | The script finishes in under a second and the timeout is 3 s; it never decides, so the normal dialog follows; R13 confirms |
| A declined approval leaves needs-input standing | Low–medium | A stale waiting card | R4.8: R13 checks; a clearing rule is added before the merge if needed |
| `--no-daemon` changes something the owner relies on | Low–medium | Phone pairing or `codex queue` lost for Codev agents | D1, stated to the architect before building |
| A Codex agent's reports change something outside the view | Low | Overview state changes for Codex | Stated (R4.7); `afx interrupt`, the interrupt watch and the session follow kept Claude Code's only |
| Tower restart leaves Codex views empty until the next report | Certain after a restart | Blank view on the phone | The last record remembered while the agent's process lives (R5.5) |
| Untrusted hooks stop unattended agents at Codex's review screen | Certain if declared untrusted | Builders stall, messages held | Hooks declared only with the trust mark, which only a hook Codex ran can write (R4.6); the early check (R12) confirms the screen and the mark |
| The person later revokes trust in Codex | Low | Agents stop at the review screen again | `afx codex-view --off`; R13 shows the screen's words so the start-up card can name it |
| A Codev release changes the declarations | Low | Launches go back to today's until asked again | Declarations kept stable; the script can change without a new trust; the card says how to ask again |
| A refactor behind the seam changes Claude Code | Medium | Regression for most users | Claude Code's tests unchanged (SC-SEAM-1) and a frame comparison (SC-SEAM-3) |
| The owner's Codex writes legacy records | Medium | Only one mode exercised | Both modes read and tested on fixtures; R13 shows which |

## References

- Issue #2410; issue #1796 (the Codex reporter, carried by this project: R4 is its scope, its trust and
  screen-noise questions answered above and in D2); Spec 2136 (`codev/specs/2136-a-conversation-view-for-agent-.md`), R11 and R15; Spec 2141
  (`codev/specs/2141-conversation-view-step-2-type-.md`); Spec 1595 (the lifecycle reporter); Spec 2093
  (`codev/specs/2093-tower-page-an-informative-over.md`, Codex's rollouts read for tokens); Issue #2083
  (harness identification); Issue #2274 (reports naming another session, the session follow).
- Codex source, `github.com/openai/codex` at `93fa3c4`: `codex-rs/rollout/src/policy.rs` (what is
  persisted), `codex-rs/history/src/lib.rs` and `rollout_payload.rs` (the line), `codex-rs/protocol/src/
  items.rs`, `protocol.rs`, `models.rs` and `user_input.rs` (items, events, response items, history mode),
  `codex-rs/rollout/src/recorder.rs` (writing), `codex-rs/hooks/src/` (hook discovery, trust, `notify`),
  `codex-rs/utils/cli/src/config_override.rs` and `legacy_fields.rs` (what `-c` takes), `codex-rs/cli/src/
  main.rs` (`features list`), `codex-rs/tui/src/cli.rs` (`--no-daemon`), `codex-rs/features/src/lib.rs`
  (`daemon_auto_start`, `hooks`, `steer`).
- Codex documentation: `learn.chatgpt.com/docs/hooks`, `learn.chatgpt.com/docs/app-server.md`, the CLI and
  configuration references.
