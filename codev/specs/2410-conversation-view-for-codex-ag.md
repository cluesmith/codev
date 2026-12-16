# Specification: A conversation view for Codex agents

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue #2410, the owner's request. It builds on Spec 2136 (the conversation view, Claude Code first;
its R15 sets the check a second harness needs), Spec 2141 (typing and answering from the page),
Spec 1595 (the lifecycle reporter and agent state) and Spec 2093 (which already reads Codex's
session files for token counts). Requirement numbers below are this spec's (R1…R12); "2136 R5" and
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
inferred, it says so; the real-session check (R12) confirms what can only be confirmed by running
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
   location (R4); finding and reading Codex's record (R5, R6); the view on Codex tabs with asks and
   typing in the terminal (R7, R8); the fit check and format check (R9); the prefix and the phone
   (R10, R11). It is useful alone: a person can read every Codex agent as a conversation.
2. **Sending from the page is the next issue, proposed here** (filed by the architect): the input
   box, Stop, Press Enter and drafts for Codex agents, built on the same seam after Codex's input box
   has been measured on a running Codex (R12 lists the measurements). Until then a Codex tab has no
   box (R7.4).
3. **Not in this project:** answering Codex's asks from the page (R15 (2) does not hold as needed); a
   live card built from Codex's screen (needs Codex's screen measured); a Codex sub-agent's own
   steps; the Machine Manager on Codex (its pane keeps its terminal, as today); Gemini; VS Code's
   terminal; shells; exporting Codex conversations with a workspace; resuming Codex agents.

### R2. The seam: one definition per harness

1. **One definition per harness** carries everything that differs between harnesses, and only that:
   - its id (`claude`, `codex`) and the name the page shows ("Claude Code", "Codex");
   - where its records live (its home directory, from Tower's environment) and the check a record
     path must pass to be read;
   - how the agent's current session and its record are found (from the agent's reports; from its
     launch session or the directory, only where that is safe);
   - reading a record: what the record's first line tells (the history mode, the version), and
     turning each line into the entries the page draws, or a drop, or a misfit (its allowlist);
   - what the page may do for its agents (its capabilities, R2.3): take lines and keys, take
     images and drafts, answer asks, show a live card, arm the interrupt watch;
   - its contract: the versions its format check has passed, and that check (R9).
2. **Everything else is shared, once**: reading a record file (windows, "Show earlier", cursors,
   the tail, file identity, replacement, line limits), the streams and routes, the setting, the
   agent directory, the store of reported state, and in the page the items, folding, message
   parsing, cards, state line and control. A harness is added by writing its definition, its
   reporter and the cards for its tools; no stream, route or reader is copied. A test proves this
   with a third, test-only harness defined in the test alone (SC-SEAM-2).
3. **Capabilities reach the page in `hello`.** For a harness other than Claude Code, `hello` adds
   `harness` (its id) and `capabilities`; for Claude Code `hello` carries neither and means what it
   means today (R8.1). A page that receives no `capabilities` treats the
   agent as Claude Code.
4. **Claude Code goes through the same seam and behaves exactly as now.** Its record, allowlist,
   live card, input, asks, interrupt watch, routes and frames are unchanged, byte for byte on the
   wire. Every existing test of Claude Code's behaviour stays as it is and passes. One existing test
   changes, because its subject changes: the stream test asserting that a Codex builder is refused
   (`reason: 'not-claude-code'`) now asserts that it is offered. The `not-claude-code` reason keeps
   its name on the wire (an older page knows it) and now means "a harness the view does not read"
   (OpenCode, Gemini, a custom command, an unidentified one).

### R3. Where the view appears

1. On the terminal of an architect or builder whose agent Tower identifies as Codex, by the
   identification the mailbox already uses (Issue #2083), in the dashboard's desktop and phone
   layouts. A workspace with several architects offers it on each Codex architect's tab.
2. The same one control as for Claude Code (2136 R2.4), the same per-tab switch remembered per
   device (2136 R2.5), the same switching without loss (2136 R2.6).
3. **The setting and its meaning stay as they are**: one per person, held by Tower, off by default;
   no new setting. With it off, Codex tabs behave as today apart from the "Turn on" offer in the
   control, which every view-capable tab shows.

### R4. Codex's reporter: turn state and the record's location

1. **A Codex lifecycle reporter**, installed beside Claude Code's under its own names in Codev's
   hooks directory, dependency-free, speaking the same harness-neutral vocabulary to the same route
   (`POST /api/agent-lifecycle`), with the same failure rules as Claude Code's (Spec 1595): every hook
   asynchronous, nothing written to standard output, no decision ever made, one request with a
   sub-second deadline, always exit 0, the local key read at hook time, nothing secret in its files.
2. **What it reports:**

   | Codex hook | Reported event | Detail |
   |---|---|---|
   | `SessionStart` | `session-started` | the session id |
   | `UserPromptSubmit` | `turn-started` | |
   | `PreToolUse`, `PostToolUse` | `tool-activity` | |
   | `PermissionRequest` | `needs-input` | `kind: 'permission'`, `tool` = the tool's name, `summary` = the approval's description when Codex gives one, cut to the route's limit |
   | `Stop` | `turn-ended` | |
   | `Interrupt` | `turn-ended` | |

   Every report carries `record` = the hook's `transcript_path` when it is a non-empty string.
   `SessionEnd` and every other hook report nothing.
3. **Identity** comes only from the launch environment, as for Claude Code's reporter: a builder
   (`CODEV_BUILDER_WORKTREE`) or an architect (`CODEV_ARCHITECT_WORKSPACE` with
   `CODEV_ARCHITECT_NAME`). With neither set it sends nothing.
4. **How Codex is given it, per launch:** the hooks are declared through Codex's command-line
   configuration overrides (`-c`), and every Codex architect and builder is launched with
   `--no-daemon`. Nothing is written to the person's Codex home, to a repository, or to a worktree
   for it. Why `--no-daemon`: with the shared server the hooks run in the server's process with the
   server's environment, where no agent's identity is; without it they run in the agent's own
   process with the environment Codev gave it, so two agents in one directory each report as
   themselves. Every launch path gets it: an architect's start and restart, a builder's launch
   script and its relaunch loop.
5. **Only for a Codex that has both.** Whoever writes a Codex launch (Tower for an architect, `afx
   spawn` for a builder's launch script) learns from `codex --help`, once per process and with no
   model call or sign-in, whether the installed Codex lists `--no-daemon`. A Codex that does not list
   it, or whose help cannot be read, is launched exactly as today, and its view says that this Codex
   shows the start-up card (R7.6).
6. **Trust.** Codex runs a hook given this way only after the person has trusted it in Codex's
   `/hooks`. The declarations are the same for every agent on the machine (the same script path, no
   per-agent text), so one trust covers every Codex agent until a Codev release changes them, when
   Codex asks again. Until trusted, Codex skips them: the agent works exactly as today and its view
   says how to trust them (R7.6). Codev never passes `--dangerously-bypass-hook-trust` and never
   writes Codex's trust state (open question Q2).
7. **Effects beyond the view, stated.** As for Claude Code, the reporter runs whether the view's
   setting is on or off: once trusted, a Codex agent's row on the overview and in `afx status` shows
   the state Codex reports instead of liveness alone. What does **not** change for Codex agents:
   `afx interrupt`'s handling of a reported ask, and Tower's interrupt watch (Spec 2141 R7.5), stay
   Claude Code's only; message delivery to Codex is unchanged.

### R5. Finding a Codex agent's record

1. **The session** is the one the agent's latest report names (the store, Spec 1595). There is no
   fallback: Codex has no launch session in Codev, and no record is looked for by directory (the
   check above). An agent that has not reported has no session for the view.
2. **The record** is the latest `record` reported for that session, accepted only when, after
   resolving every symbolic link, it is a regular file named
   `rollout-<anything>-<session id>.jsonl` or `rollout-<anything>-<session id>_<id>.jsonl`, directly
   inside `<Codex home>/sessions/<4 digits>/<2 digits>/<2 digits>/`, where `<Codex home>` is
   `CODEX_HOME` in Tower's environment when set, else `~/.codex`, itself resolved. Anything else
   (outside that tree, archived, compressed `.jsonl.zst`, another session's name) is ignored and
   counted by reason. Tower never writes, moves or deletes anything in Codex's home.
3. **Following.** A report naming another session (a new conversation, a resume, a fork): Tower
   follows within 2 s and the page draws the "New session" divider (2136 R3.2). A report naming a
   different record for the same session (after an edit of an earlier message): Tower reads the new
   file, sends `reset` and a new window (2136 R3.5). A file that shrinks or is replaced: as 2136
   R3.5.
4. **Before there is a record** (no report yet, or a report with no record path because Codex has
   not written the file yet): the stream says so (`session { recordFound: false }`) and the page
   shows the start-up card (R7.6).
5. **After a Tower restart** the store is empty (reported state is never written to disk, Spec
   1595), so a Codex agent's view shows the start-up card until the agent's next report, at its next
   prompt or tool step. This is stated in the card.
6. **A report about another folder's session.** Issue #2274's check (a report whose session is
   positively not the named agent's is refused) is per harness. Claude Code's is unchanged. For Codex,
   a report is foreign when its record exists, is accepted by R5.2, and its first line's
   `session_meta.cwd`, resolved, is not the agent's own directory, resolved; a record not yet written
   or unreadable is not judged and the report is applied. This catches a report from a process that
   ran with another agent's identity; it cannot tell apart two agents in one directory, which R4.3
   and R4.4 keep apart.

### R6. Reading Codex's record: what leaves Tower

The same principle as 2136 R4: an allowlist, never a filter; every entry the page gets is built
afresh from named fields.

1. **The first line** must be `session_meta` with `payload.id` equal to the session id. Tower reads
   from it the history mode (`legacy` when absent) and the version (`payload.cli_version` when a
   string). A first line that is not that is a misfit (R9.2).
2. **Paginated records** pass only `event_msg` lines of type `item_completed`, by item kind:

   | Item | Passes as |
   |---|---|
   | `UserMessage` | the person's message: its text parts; an image part as a placeholder |
   | `AgentMessage` | Codex's answer: its text parts (commentary and final alike) |
   | `Reasoning` | a thinking block with no text |
   | `CommandExecution` | a tool step, **command**: the command, its status and exit code, its output |
   | `FileChange` | a tool step, **file change**: per path, added, deleted or updated, with its diff |
   | `McpToolCall` | a tool step, **MCP call**: server, tool, arguments, status, result text, error message |
   | `WebSearch` | a tool step, **web search**: the query |
   | `Plan` | a tool step, **plan**: its text |
   | `ContextCompaction` | the compaction divider |

   Every other item kind is skipped and counted.
3. **Legacy records** pass `event_msg` `user_message` (the person's message, its images as
   placeholders), `agent_message` (Codex's answer), `agent_reasoning` (a thinking block with no text)
   and `context_compacted` (the compaction divider); and, for tool steps, `response_item` function,
   custom-tool and shell calls with their outputs, paired by call id: a command for Codex's shell
   tools, a patch for its patch tool, a plan for its plan tool, any other by name and arguments.
   No `response_item` message of any role passes, in either mode: that is where injected context is.
4. **Both modes:** `turn_aborted` with reason `interrupted` passes as the interrupt marker, drawn as
   Claude Code's is ("Interrupted"). Every other line type (`session_meta` after its reading,
   `turn_context`, `token_count`, `compacted`, `token_usage_record`, settings, goals, anything new)
   is skipped and counted.
5. **Never passed:** the working directory, git details, the model, base instructions, account ids,
   token usage and rate limits, approval policy, environment context, `AGENTS.md` text, a compaction's
   summary, reasoning text, image data, and any field not named here.
6. **Cuts, logs and who can read** are 2136 R4.3, R4.6 and R4.7: a tool input string is cut at 64 KiB,
   output text at 16 KiB, each cut marked with the bytes left out; Tower never logs conversation
   text; every route is behind Tower's key.
7. **Ids.** Each entry's `uuid` is the item's own id where Codex gives one, else made from the line's
   byte offset, so the page never draws two items with one id. A step Codex records whole (a command
   with its output) becomes a call and its result, as the page pairs them for Claude Code.
8. **The entries are the page's existing model** (the shared types package). Codex's tool steps carry
   names of their own, all beginning `codex.` (`codex.command`, `codex.file-change`, `codex.patch`,
   `codex.mcp`, `codex.web-search`, `codex.plan`, `codex.tool`), so none can be taken for a Claude
   Code tool.

### R7. What the page shows for a Codex agent

1. **The column** as for Claude Code (2136 R5): the person's messages on the left, answers as
   markdown, messages from other agents in their own look (they are Tower's frames, typed into the
   terminal, and read the same in any harness), open and closed defaults per kind, Expand all,
   Collapse all, Hide messages, long sessions, "Show earlier".
2. **Tool cards:** a command as the command card draws one (the command, then its output, its exit
   code when not zero); a file change as one diff per file; a patch as its text, monospaced; a web
   search as the web card; a plan as text; an MCP call and anything else by the generic card.
3. **The state line** (2136 R7.1) from the reported state: the teamwork word and elapsed time while
   Codex works, "Needs you: permission for <tool>", "Idle", and "State not known yet" before any
   report.
4. **No input box.** In its place, one line: "Codex takes typing in its terminal." with **Open
   terminal**. No Stop button, no Esc-to-stop.
5. **An approval waiting.** While the reported state is needs-input, the waiting card (2136 R9.9):
   "Codex is waiting for your answer in the terminal: permission for <tool>." with **Open terminal**;
   it goes when the state leaves needs-input.
6. **The start-up card** for Codex, while there is no record, one text for every cause (Tower does not
   tell them apart): "No conversation yet. If Codex is asking something as it starts (trusting this
   folder, signing in, reviewing hooks), answer it in the terminal. The conversation shows here once
   you have trusted Codev's reporter in Codex's /hooks; after a Tower restart, from Codex's next prompt
   or tool step. A Codex too old to have hooks shows none: update it and restart the agent." with
   **Open terminal**.
7. **No live card.** While Codex works the state line shows it; an answer appears when Codex records
   it, which for a long answer is when it is complete.
8. **The words name the harness.** Wherever the view names the agent's program (the start-up card,
   the misfit banner, the waiting card, the "not checked against" note), a Codex tab says "Codex" and
   its version; a Claude Code tab's words are unchanged.

### R8. The wire contract

1. **`hello`** gains two optional fields, sent only for a harness other than Claude Code:
   `harness: 'codex'` and `capabilities: { input: boolean, asks: 'page' | 'terminal', live: boolean }`.
   For Codex: `{ input: false, asks: 'terminal', live: false }`. Absent means Claude Code with its
   present abilities. `version` is the version the record names (R6.1); `verified` says whether
   Codex's format check has passed it (R9.4).
2. **The input channel** (Spec 2141's frames) refuses lines, keys and drafts for a Codex terminal, as
   it does today, and its `input-ready` is unchanged; the page does not send them, by `capabilities`.
3. **The reporter's route** is unchanged: Codex's reports use its existing fields and limits.
4. **Mixed versions.** An older page with a newer Tower: Codex tabs show no control, as today. A
   newer page with an older Tower: the stream answers `not-claude-code` and the tab hands itself back
   to its terminal, as for any harness the view does not read.

### R9. Codex's format: what is relied on, the checks, who is told

1. **Relied on, and not documented as stable:** the record's location and names; the line envelope;
   `session_meta` (`id`, `history_mode`, `cli_version`); the persisted item and event kinds of R6 and
   their fields; the shell, patch and plan tools' names in legacy records; hooks reporting
   `session_id` and `transcript_path`, given by `-c`, run under `--no-daemon` with the launch
   environment; `--no-daemon` listed in `codex --help`. **Documented:** the hook events and their input,
   `async`, trust, `--no-daemon`.
2. **The runtime fit check** (2136 R11.2, for Codex): an unknown line type or item kind is skipped and
   counted; a line or item the view relies on that does not fit (a first line that is not a fitting
   `session_meta`, an unknown history mode, an item of a passed kind without its required fields, a
   line without its `timestamp`) sends `misfit`, and the page switches that tab to its terminal with
   "The conversation view can't read this session: Codex <version> writes something it doesn't
   recognise. Showing the terminal." and "Try the conversation view again". Tower logs it once per
   version and reason, without text.
3. **The format check**: a script in the repository that checks a given Codex record and a capture of
   the reporter's posts against every item of R9.1 and reports pass or fail per item with Codex's
   version. Its tests run on fixtures; on a real session it runs as part of R12. Not run in CI against
   Codex.
4. **Versions.** Codex's passed versions are kept in the repository, apart from Claude Code's, and
   start empty: until the real-session check passes one, the view's menu says "Not yet checked against
   Codex <version>". The view works on any version that passes the runtime fit check.

### R10. Through Codev Cloud's path prefix

As 2136 R12, unchanged: every request relative to the page's base, the stream as server-sent events
read with `fetch`, Codev Cloud's content policy, and the browser tests of a Codex tab run through the
prefix stand-in with zero requests outside the prefix and zero policy violations.

### R11. Accessibility and the phone

As 2136 R14, for the Codex tab's view, its "takes typing in its terminal" line, its waiting card and
its start-up card: a log region, keyboard order, accessible names, AA contrast in both themes, and at
390×844 with touch no sideways scrolling and controls at least 44 px high.

### R12. The check against a real session (asked for separately)

Nothing here runs without the architect's word, which the architect asks of the owner. What would be
run and read, exactly:

1. **A scratch Tower** (its own `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder, its
   own port, no IDE), with the setting on. Preferably a **scratch Codex home** too (`CODEX_HOME` in a
   scratch folder, signed in for this run by the owner), so nothing of the owner's own Codex sessions
   is touched; else the owner's Codex home, reading only the files named below.
2. **One Codex builder** spawned there on the PR's head, the model fixed on its command line
   (`--model`), never by `/model`. The owner (or I, on the owner's word) trusts Codev's reporter once in
   `/hooks`.
3. **A scripted handful of turns**: a prompt with a plain answer; a command needing approval (approved
   once, declined once); a file edit; `/compact`; an edit of an earlier message (Esc Esc); `/new`; a
   second builder in a second scratch worktree at the same time, and a second architect in the same
   folder as a first, both on Codex.
4. **What is read**: the scratch Tower's log of reports received (event, session id, record path; no
   text), and the record files those reports name, and no other file in the Codex home; the format
   check (R9.3) is run on them; screenshots of the view at phone width, then desktop.
5. **What it confirms**: everything R9.1 relies on, and the inferred points of the check above (hooks
   given by `-c` are honoured and keep their trust between launches; under `--no-daemon` they run in the
   agent's process with its environment; `transcript_path` names the new file after an edit of an
   earlier message; `cli_version` is in `session_meta`; which history mode the owner's Codex writes;
   `PermissionRequest` fires for a command approval and the dialog stays in the terminal); and, for the
   sending issue (R1.2), measurements of Codex's input box: how Enter, a paste, a line typed mid-turn
   and Esc behave.

## Success Criteria

**The seam and Claude Code**
- [ ] SC-SEAM-1: Every existing test of Claude Code's conversation view, input, live card, asks and
      interrupt watch passes unchanged; the one stream test that asserted a Codex builder was refused
      now asserts it is offered, and is the only existing test changed.
- [ ] SC-SEAM-2: A test defines a third harness in the test file alone (its record home, check, line
      reader and capabilities) and gets its conversation streamed and paged by the shared stream and
      routes, with no change outside the test.
- [ ] SC-SEAM-3: Claude Code's `hello`, `session`, `entries` and every other frame are byte-identical
      to today's for the same record (a recorded comparison).

**The reporter**
- [ ] SC-REP-1: Fed each Codex hook's documented input as fixture stdin, the reporter script posts the
      event of R4.2 with the identity from its environment and `record` from `transcript_path`; with no
      identity it posts nothing; it never writes to stdout and exits 0 when Tower is down, slow or
      refusing.
- [ ] SC-REP-2: Every Codex launch path (an architect's start and restart, a builder's script and its
      relaunch) carries `--no-daemon` and the hook declarations when `codex --help` lists `--no-daemon`,
      and is exactly today's command when it does not; the declarations are byte-identical for every
      agent and contain no per-agent text.
- [ ] SC-REP-3: A Codex agent's reports set its served state (working, needs-input with the tool, idle),
      seen on the overview; `askReported` and the interrupt watch stay false and idle for it.

**Finding and reading the record**
- [ ] SC-REC-1: A reported record is accepted only inside `<Codex home>/sessions/YYYY/MM/DD/` with the
      session's id in its name (both name forms); a path outside, a link leading outside, an archived or
      compressed file and another session's name are each refused and counted by reason.
- [ ] SC-REC-2: From fixture records written from the public format, in both history modes, the
      entries match R6 exactly: the person's messages, answers, thinking without text, each tool step
      kind, the compaction divider, the interrupt marker; no `response_item` message passes; no field
      outside R6 appears (checked by walking every entry's keys).
- [ ] SC-REC-3: Unknown line types and item kinds are skipped and counted, and the rest is drawn; a
      record whose first line is not a fitting `session_meta`, or whose passed item lacks a required
      field, sends `misfit` with Codex's version.
- [ ] SC-REC-4: A report naming a new session moves the stream to it with a `session` event within 2 s;
      a report naming a new record for the same session gives `reset` and a new window; a record that
      shrinks or is replaced gives `reset`; reconnecting by cursor loses and repeats nothing.
- [ ] SC-REC-5: Two Codex agents in one directory, each reporting its own session, each get only their
      own record, including when their reports interleave.
- [ ] SC-REC-6: An agent with no report, a report with no record, and a Tower just restarted each give
      `session { recordFound: false }`; an unreadable record gives `misfit { reason: 'record-unreadable' }`
      and the end of the stream.

**The page**
- [ ] SC-PAGE-1: A Codex tab shows the control; turned on, it shows the conversation from a fixture
      stream: messages, answers, each tool card of R7.2, the state line, "Codex takes typing in its
      terminal." with Open terminal and no box; Hide messages, Expand all and Collapse all work.
- [ ] SC-PAGE-2: needs-input shows the waiting card naming the tool, and it goes when the state
      changes; the start-up card shows while there is no record.
- [ ] SC-PAGE-3: The misfit banner, waiting card and start-up card say "Codex" on a Codex tab, and a
      Claude Code tab's words are unchanged.
- [ ] SC-PAGE-4: Through the prefix stand-in, a Codex tab makes no request outside the prefix and
      triggers no content-policy violation.
- [ ] SC-PAGE-5: At 390×844 with touch, a Codex tab has no sideways scrolling and its controls are at
      least 44 px high; screenshots at phone width, then desktop, are saved with the review.
- [ ] SC-PAGE-6: The dashboard browser suite is dispatched once on the gate head and passes.

**Limits kept**
- [ ] SC-LIM-1: No test, script or CI job launches Codex or reads a real Codex home; every Codex input
      is a fixture written from the public format.
- [ ] SC-LIM-2: The format check script passes its fixtures and reports per item.

## Constraints

- **The architect's limits for this work:** Codex's public source and documentation read on the web
  only; no real Codex launched and no real Codex home read without the architect's word; tests and CI
  on fixtures, with no model and no sign-in; never the live Tower on port 4100 (a trial Tower needs its
  own `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR`, port, and no IDE); no downloads; whole-suite runs one
  at a time, asked for first; public text names no person, quotes no conversation, and carries no
  machine names, paths or session ids.
- **No new setting**; the setting's meaning unchanged (R3.3).
- **Claude Code unchanged** (R2.4), on the wire and in behaviour.
- **Server and client isolation** (#1189): shared shapes live in the types package; Tower and the page
  import only it.
- **Reported state stays in Tower's memory** (Spec 1595); nothing of it is written to disk.
- **The allowlist principle** (2136 R4) for everything that leaves Tower.
- **Codex's home is read-only to Codev**; nothing is installed into it or into a repository.
- **Windows:** the hook declarations name the reporter with forward slashes, as Claude Code's do
  (#1658); the reporter is run by Node with no shell features. A PR touching launch code dispatches
  the Windows workflow.
- **Codex versions:** the reporter needs a Codex with hooks and `--no-daemon` (R4.5); older Codex keeps
  working as today.

## Assumptions

- Codex's behaviour is as its source showed at commit `93fa3c4` (release 0.178.0); the owner's Codex
  may be older or newer, which R4.5, R9 and R12 cover.
- Hooks declared by `-c` are loaded and trusted like any other non-managed hook, and their trust
  persists between launches (read from code; R12 confirms).
- Under `--no-daemon` the hooks run in the agent's own process with the environment Codev gave it (read
  from code; R12 confirms).
- After an edit of an earlier message, the next hook's `transcript_path` names the new file (inferred;
  R12 confirms). If it does not, the view keeps showing the earlier file until the next new session,
  and R5.3 is amended after the check.
- `session_meta` carries `cli_version` (from a source summary, not seen verbatim). If it does not, the
  version is "unknown" and every Codex session reads as not yet checked.
- The page's existing entry model and pairing of a call with its result hold Codex's tool steps without
  new shapes.

## Solution Approaches

### Tying an agent to its record

**Approach A (recommended): Codex's own hooks, under `--no-daemon`, through a Codev reporter.**
Each Codex process reports its session and record path from its hooks, with the identity Codev gave it
in its environment. It also gives turn state, and tells Tower that an approval waits. Pros: documented
events; per-process, so two agents in one directory never cross; one source for the record, the
session, turn state and asks, as for Claude Code. Cons: the person must trust the hooks once; it
changes every Codex agent's launch (`--no-daemon`: Codex's phone pairing and `codex queue` do not reach
these agents); hooks by `-c` and their trust are read from code, not documented. Risk: medium, bounded
by R4.5 and R12.

**Approach B: find the record by directory and start time.** The newest rollout whose `session_meta.cwd`
is the agent's directory, begun after its terminal started. Pros: no launch change, nothing to trust.
Cons: cannot tell two agents in one directory apart, nor a Codex the person runs by hand in the same
folder; resume appends to an older file; no turn state beyond the record's turn events, no approval
signal. It cannot meet "never show each other's conversation". Rejected.

**Approach C: Codex's `notify` program**, given by `-c notify=[…]` with the agent's identity in its
arguments. Pros: no trust step. Cons: fires only when a turn completes, so nothing is known until the
first turn ends, no turn start, no approval signal, and whether a shared server runs it per client is
unknown. Rejected as the primary; not kept as a fallback, to keep one source.

**Approach D: a Codex app-server per agent**, with the terminal program attached to it. Pros: the full
protocol, approvals included, which could one day give (2). Cons: changes how every Codex agent runs far
more deeply, undocumented for this use, much larger. Not now.

### Reading the record

**Approach 1 (recommended): what Codex itself shows**, from `event_msg` lines (by history mode), and
in legacy records the call and output `response_item`s for tool steps. The person's message is its own
kind, so injected context never passes by construction; it matches how Codex's own app-server rebuilds a
thread. Cons: two paths, one per history mode.

**Approach 2: the model's history**, from `response_item` lines alone, the same in both modes. Cons:
injected context is in the same kind as the person's messages and would have to be recognised by its
markers, which fails open when Codex adds a new kind. Rejected.

### The seam

**Recommended: one definition per harness, consumed by the shared code** (R2). The alternative, a
parallel Codex stream, route and reader, is what the issue rules out.

## Open Questions

### Critical (blocks progress)
- None blocks writing the plan or building on fixtures. Before the view is offered to anyone, R12 must
  run; the architect asks the owner for it when the rest is ready.

### Important (shapes design): for the architect
- **Q1. `--no-daemon` for every Codex agent** (R4.4). Recommended yes: without it no hook can say which
  agent it serves. The cost: Codex's phone pairing and `codex queue` do not reach Codev's Codex agents.
- **Q2. Trust.** Recommended: the person trusts Codev's reporter once in `/hooks` (R4.6). Two other ways
  exist and are not taken: Codev also passes the trust itself through a `-c` override of Codex's hook
  trust state (read from code, undocumented, and it would be Codev trusting its own hook on the person's
  behalf); or `--dangerously-bypass-hook-trust` (it runs every enabled hook untrusted, not only Codev's).
- **Q3. Reading now, sending next** (R1). Recommended: sending from the page is its own issue, after R12's
  input measurements.

### Nice-to-know
- Whether to show Codex's reasoning summaries, which its own terminal shows (this spec passes thinking
  without text, as for Claude Code).
- Whether a paginated fork should draw its parent's history (this spec draws what the file holds).

## Test Scenarios

1. **Happy path, paginated:** a fixture record with a prompt, commentary, a command with output, a file
   change, an MCP call, a web search, a plan and a final answer; the page draws each as R7.
2. **Happy path, legacy:** the same conversation in a legacy record; the same items are drawn.
3. **Injected context:** a legacy and a paginated record whose `response_item`s carry environment
   context and `AGENTS.md` text in user and developer roles; none of it reaches the page.
4. **Unknown kinds:** a record with an unknown line type and an unknown item kind between known ones;
   the known ones are drawn, the counts rise, no misfit.
5. **Misfit:** a first line that is not `session_meta`; a `UserMessage` without content; an unknown
   history mode; each sends `misfit` and the tab shows the banner and its terminal.
6. **Location refusals:** each refusal of R5.2, counted.
7. **Session changes:** `/new`, resume, fork and an edit of an earlier message, as report sequences
   with fixture files; the stream follows as R5.3.
8. **Two agents in one directory:** interleaved reports from two architects in one folder; each stream
   holds only its own record's entries.
9. **No reporter:** an agent that never reports (untrusted hooks, or launched before this version), and
   a Tower restart; the start-up card. A Codex without `--no-daemon`: the launch unchanged and the
   start-up card.
10. **Reporter robustness:** Tower down, slow, refusing; malformed stdin; missing identity; the reporter
    exits 0 silently.
11. **Asks:** a `needs-input` report; the state line and waiting card; a `tool-activity` or `turn-ended`
    clears them.
12. **Claude Code unchanged:** the existing suites, and a recorded comparison of frames.
13. **Prefix and phone:** a Codex tab through the prefix stand-in; at 390×844.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Codex changes its record format | High over time | The view misreads or stops | Allowlist, runtime fit check (unknown skipped, misfit hands over to the terminal), format check per version, versions noted in the menu |
| Hooks given by `-c` are not honoured, or their trust does not persist | Medium | No reports, so no view | R12 before release; the start-up card says what is missing; the agent itself unaffected |
| `--no-daemon` changes something the owner relies on | Low–medium | Phone pairing or `codex queue` lost for Codev agents | Q1 to the architect before building |
| An older Codex rejects the new arguments | Medium | Every Codex agent fails to start | R4.5: arguments added only when `codex --help` lists `--no-daemon`; launch otherwise unchanged |
| A Codex agent's reports change something outside the view | Low | Overview state changes for Codex | Stated (R4.7); `afx interrupt` and the interrupt watch kept Claude Code's only |
| Tower restart leaves Codex views empty until the next report | Certain after a restart | Brief blank view | Said in the start-up card (R5.5, R7.6) |
| A refactor behind the seam changes Claude Code | Medium | Regression for most users | Existing tests unchanged (SC-SEAM-1) and a frame comparison (SC-SEAM-3) |
| The owner's Codex writes legacy records | Medium | Only one mode exercised | Both modes read and tested on fixtures |

## References

- Issue #2410; Spec 2136 (`codev/specs/2136-a-conversation-view-for-agent-.md`), R11 and R15; Spec 2141
  (`codev/specs/2141-conversation-view-step-2-type-.md`); Spec 1595 (the lifecycle reporter); Spec 2093
  (`codev/specs/2093-tower-page-an-informative-over.md`, Codex's rollouts read for tokens); Issue #2083
  (harness identification); Issue #2274 (reports naming another session).
- Codex source, `github.com/openai/codex` at `93fa3c4`: `codex-rs/rollout/src/policy.rs` (what is
  persisted), `codex-rs/history/src/lib.rs` and `rollout_payload.rs` (the line), `codex-rs/protocol/src/
  items.rs` and `protocol.rs` (items, events, history mode), `codex-rs/rollout/src/recorder.rs` (writing),
  `codex-rs/hooks/src/` (hook discovery, trust, `notify`), `codex-rs/tui/src/cli.rs` (`--no-daemon`),
  `codex-rs/features/src/lib.rs` (`daemon_auto_start`, `hooks`, `steer`).
- Codex documentation: `learn.chatgpt.com/docs/hooks`, `learn.chatgpt.com/docs/app-server.md`, the CLI and
  configuration references.
