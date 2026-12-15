# Specification: A conversation view for agent terminals (Claude Code first)

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue #2136. Starts from experiment 2122 (issue #2122; write-up, prototype and measurements on branch
`builder/experiment-2122` under `codev/experiments/2122-chat-wrapper/`), from the held input-line spec
of issue #2120 (branch `builder/spir-2120`, `codev/specs/2120-local-input-line-for-tower-s-w.md`,
closed in favour of this work), and from measurements made for this spec
(`codev/experiments/2136-conversation-view-measurements/`). Requirement numbers (R1…R15) are referred
to throughout; success criteria are tagged with the step that ships them ([S1]…[S4]).

## Problem Statement

Tower shows every agent as its raw terminal. For Claude Code agents, which are most of them, that
costs the person three things:

- **Messages fill the screen.** Each `afx` message takes 7–9 terminal rows at 100 columns, and the
  agent's replies to it more (experiment 2122, question 4). An architect's terminal on a busy day is
  mostly messages.
- **Dialogs are terminal widgets.** Permission prompts, questions and plan approvals are answered
  with arrow keys and Enter inside a terminal. On a phone that is slow and error-prone.
- **Typing goes through the terminal.** Every key is a round trip: 0.2 s per key at 100 ms of delay
  each way, 1.2 s at 600 ms (experiment 2116). A half-written prompt is lost on a reload or a dropped
  connection.

The owner reaches this machine only through Codev Cloud, often from a phone, so all three bite daily.
After experiment 2122 the owner decided to **wrap** the terminal (draw the conversation in the page,
with the page's own input) rather than patch it.

Who is affected: everyone who uses Tower's dashboard for Claude Code architects and builders, most of
all through Codev Cloud's path prefix or on a phone.

## Current State

- **The dashboard** draws each architect, builder and shell tab as an xterm.js terminal over Tower's
  terminal websocket, in desktop and phone layouts. **The Tower page**'s left pane shows the Machine
  Manager's terminal (Spec 2041). VS Code shows the same terminals through its own pseudoterminal.
- **Claude Code writes a session record**, one JSON object per line, at
  `<Claude home>/projects/<encoded working directory>/<session id>.jsonl`. Its location and entry
  format are not documented by Anthropic; the hooks reference documents only that every hook receives
  `transcript_path` and that the file "is written asynchronously and may lag". The record holds far
  more than the conversation: request shapes, prompt snapshots with loaded instructions, an account's
  organisation, hook commands (experiment 2122). In this spec's runs a session record held 19 entry
  types, of which three carry conversation and a fourth the queue.
- **Tower's lifecycle reporter** (Spec 1595) is installed for every Claude Code agent Codev launches:
  one dependency-free script plus a settings file passed with `--settings`. Every hook is `async`, the
  script never writes to stdout and so can never make a permission decision, and it reports turn
  state (working, needs-input with a tool and summary, idle) that Tower serves from memory.
- **Messages between agents** go through the mailbox first, then the render gate, then the
  per-terminal submit lock (Spec 1313, #1365, #1664). Tower types each into the PTY; nothing about it
  is visible as structure.
- **Tower's screen mirror** (`SessionScreen`): a headless terminal fed every byte of each session's
  output, at the PTY's size, with 1,000 rows of scrollback. After a Tower restart it is seeded from the
  last 1 MiB of output and can start torn (#1361).
- **The experiment's prototype** (behind `?view=chat`, never merged) handled 8 of 13 interactive
  items in the page, 4 in part and 1 not at all; it called its routes at the server root and so failed
  under Codev Cloud's `/t/<tower>/` prefix; it hid a line queued while the agent worked; it passed an
  allowlist of record entries to the page.
- **Known faults:** the served state stays `working` for up to a minute after an interrupt (#2128,
  open); stopped before any output, Claude Code puts the prompt back into its own input box, where the
  next line typed from a page is appended to it (experiment 2122).

### Measured for this spec (Claude Code 2.1.340, scratch Towers, 2026-12-08)

All on the person's own unmodified Claude Code, the model fixed by `--model` on its command line, on
scratch Towers with their own HOME, state and ports. Detail and raw metrics:
`codev/experiments/2136-conversation-view-measurements/`.

**A long reply on a large model** (`claude-opus-5-5`, thinking on, 110×40 terminal):

| Reply | Thinking | First text on screen | Record has the reply | Record behind the screen |
|---|---|---|---|---|
| 1,976 words of prose | 2.0 s | 2.0–4.3 s after Enter | 39.7 s after Enter | **35.4–37.6 s** behind the first text |
| 3,728 words of prose | 8.7 s | (not measured) | 81.7 s after Enter | at least **35.3 s** (behind the middle of the text) |
| 1,299 words of prose | 0.3 s | (not measured) | 26.4 s after Enter | at least 12.4 s (behind the middle) |
| a Read, then 955 words of markdown | 7.3 s | (not measured) | 20.6 s after Enter | at least 9.6 s (behind the middle) |

- The terminal streams the reply at about 55–60 words a second; the record gets it **27–88 ms after
  the terminal paints its last words**. The record is late by the time the reply took to stream.
- Nothing of a reply reaches the record until its message completes; its thinking block (recorded
  with **empty text**) arrives in the same write. A tool call is its own message and arrives early.

**The screen while a reply streams** (`haiku`, 1,074 words, raw output replayed into a 110×40
emulator with 1,000 rows of scrollback): Claude Code draws on the normal screen; the reply scrolls
into scrollback and stays there once and contiguous; every reply row is indented two spaces under a
`⏺` bullet; the first row below the reply is always the spinner line (`✻ … (4s · ↓ 496 tokens …)`),
the composer's rule (`────`) or the turn-end line.

**Asks held by a blocking hook** (`haiku`):

- While a **PermissionRequest** hook is held, the terminal **already shows Claude Code's own dialog**
  (a Bash permission and AskUserQuestion alike). The terminal answering mid-hold wins: the command ran
  at once, the hook was not killed, and the hook's later `deny` was **ignored**.
- **Esc** at the terminal mid-hold cancelled the dialog; Claude Code sent the hook **SIGTERM 86 ms**
  later and recorded the tool as rejected plus `[Request interrupted by user for tool use]`.
- A **PreToolUse** hold on AskUserQuestion **hides** the dialog (the spinner reads `running PreToolUse
  hooks… 1/2`); when it returns undecided, the same question arrives **again on PermissionRequest**.
- A PermissionRequest hook **can answer a question**: `allow` with `updatedInput.answers` was taken
  (`Allowed by PermissionRequest hook`).
- `queue-operation` entries have a third kind besides enqueue and dequeue: **popAll**, written when
  Up pulls queued lines back into Claude Code's input box.

## Desired State

A person who turns the view on sees each Claude Code architect and builder as a conversation drawn by
the page, in one column: their own prompts inline on the left with a background of their own, the
agent's replies as formatted markdown, tool calls as cards (an edit as a diff, a command with its
output), and messages from other agents in a look of their own. Everything is present; what is
critical to the person (their prompts, the agent's replies, asks, errors) is drawn open, and the rest
(messages, tool calls, thinking notes) is drawn closed to one line that opens on a click. "Expand
all", "Collapse all" and "Hide messages" are the person's choices. While the agent
works, a teamwork word and the elapsed time say it is on the job ("Coordinating · 12 s"), and while a
long reply is being written they see it arrive. From
step 2 they type in a box that answers every key at once and keeps their draft, and they answer
permission prompts, questions and plan approvals with buttons. The terminal is one click away, nothing
about how agents run or how messages are delivered changes, and anything the page cannot draw is shown in
the terminal with a sentence saying so.

### R1. Delivery: four steps, each releasable alone

Each step ships behind the setting (R2), leaves the terminal one click away, and does not depend on a
later step.

| Step | Ships |
|---|---|
| **1. Read the conversation** | The setting and the per-tab switch (R2); the conversation from the record through the allowlist (R3, R4); drawing: one column with the person's prompts on the left, everything present with open/closed defaults per item kind and Expand all / Collapse all, messages and Hide messages, markdown, a renderer per common tool, the sub-agent card (call and result), compaction, local commands, long sessions (R5); **the reply in progress: the live card and its fallback (R6)**; turn state with its teamwork word (R7.1); asks shown as "waiting in the terminal" cards (R9.9); queued lines (R8.10); the start-up card and the other terminal-only notices that apply without a box (R10); the runtime fit check and the release contract check for what step 1 relies on (R11); the Codev Cloud prefix (R12); accessibility and the phone (R14). |
| **2. Type and answer from the page** (#2141) | First, before anything is built on hooks, the skip-permissions measurement (R9.0). The input box: keys, history and draft, delivery under the per-terminal lock, queued and unconfirmed lines (R8.1–R8.11); Stop, with the early-interrupt hand-back (R7.2–R7.4); the #2128 fix, if not already merged (R7.5); answering permissions, questions and plans through the lifecycle reporter (R9); the menu-command guard (R10.2); the contract check extended to hooks, input and interrupt. |
| **3. The rest of the surface** (#2142) | Image paste (R8.12); the mode button (R8.13); a sub-agent's own steps (R5.10); the Machine Manager's pane on the Tower page, once the Machine Manager has a lifecycle-reporter identity (R2.2). |
| **4. The contract check runs itself** (#2143) | The release contract check (R11.4) run automatically when a new Claude Code version is found, filing an issue on failure. |

Changes from the experiment's proposed order, with the reason for each:

- **The start-up card moves to step 1.** A read-only view of a session that has no record yet would
  otherwise be a blank page with no hint that Claude Code is waiting on a trust or sign-in screen.
- **The live card is in step 1.** It is the owner's main open question, and without it a long reply
  leaves the page silent for 35–80 s (measured above), which would sink the read-only step's trial.
- **The contract check grows with each step instead of coming last.** A check that comes last
  protects nothing that shipped before it. Each step ships the part of the check covering what it
  relies on; step 4 only automates running it.
- **The menu-command guard ships with the box (step 2)**, not with "slash commands typed in full":
  from the moment the page can send a line, a bare `/model` sent from it would open a picker nobody
  can see.
- **A sub-agent's own steps move to step 3.** Its call and result, which step 1 draws, are enough to
  follow the conversation; its steps live in a second file per sub-agent.

**How the steps map onto projects: decided by the owner at spec-approval, 2026-12-09 (C1, Option B).**
This project builds step 1. Step 2 is issue #2141, step 3 is issue #2142, step 4 is issue #2143; each
cites this spec. Why: porch can carry several sequential PRs in one SPIR project (`porch done --pr`,
`pr_history`, Spec 653), but a SPIR project has exactly **one** `pr` gate and one review phase, at its
end, so each step as its own issue gets its own plan, review and gate.

### R2. Where the view appears, and the setting

1. **Agents.** The view is offered for an architect's or builder's terminal whose agent Tower
   identifies as Claude Code, by the identification the mailbox already uses (the running command,
   then the launch script, then the configured harness; Issue #2083). A workspace with several
   architects offers it on each architect's tab. Shells and agents on any other harness keep their
   terminal, unchanged, and show no switch.
2. **Surfaces.** The dashboard, in its desktop and phone layouts. The **Tower page's Machine Manager
   pane** gets the view in step 3, after the Machine Manager has a lifecycle-reporter identity (today
   it has none: the reporter knows only architects and builders); until then that pane keeps its
   terminal and says nothing about a missing view. **VS Code keeps its terminal.** `afx attach` is
   unchanged.
3. **The setting: one per person, held by Tower.** Tower serves one person, its owner, so the setting
   is Tower's and follows that person to every device and through Codev Cloud. Tower keeps it in
   `global.db`, in a new table `owner_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL,
   updated_at INTEGER NOT NULL)`, under key `conversation-view`, value `on` or `off`; **no row means
   off**. It is never written to a workspace's committed config (`.codev/config.json`), nor to
   `~/.codev/config.json`. It is read and written through `api/conversation-view/setting` (R13), and a
   change is announced on the event stream Tower's pages already hold, so it applies at once in every
   open page on every device. **Off by default.** Changing the default is a later decision, made after
   step 1 has been used for real; no step of this spec makes it.
4. **Where it is turned on and off.** Each Claude Code tab's floating controls (beside Refresh and
   Scroll to bottom) gain a Conversation control. With the setting off it offers "Turn on the
   conversation view (every agent, every device)". With it on it holds the per-tab switch and "Turn
   off the conversation view (every agent, every device)".
5. **The per-tab switch: Conversation | Terminal,** remembered per device in the browser's storage
   under `codev.conversationView.v1.tab:<tower path>|<workspace>|<tab id>` = `conversation` or
   `terminal`, where `<tower path>` is the page's path up to the workspace segment (so Towers sharing
   a Codev Cloud origin never share keys) and `<tab id>` is the dashboard's tab id, which survives a
   Tower restart. No key means `conversation`. Storage that is unavailable or throws leaves the
   default in force for the visit.
6. **Switching loses nothing.** The terminal stays connected under the view, so switching either way
   is immediate, keeps the conversation's scroll position, the box's draft and the terminal's screen.
   A terminal under the view imposes no size on the agent's terminal; switching to the terminal fits it
   to its pane and sends that size once, applied only if it differs.
   *Amended 2026-12-10 at review, by the architect, after the Codev Cloud trial (the owner's approved
   text read "…and does not change the terminal's size"). The trial found a phone open on the agent
   narrowed its terminal for every page, and Claude Code's redraw cost every page its live card; a page
   reading the conversation now sizes nothing.*
7. **With the setting off**, the dashboard behaves as today, apart from reading the setting once per
   page load and listening for its change: no switch, no conversation stream, and Tower does no view
   work (no record reading, no mirror reading for the live card, every ask answered at once with no
   decision, R9.3).

### R3. Where the conversation comes from

1. **The record's location.** The lifecycle reporter adds the `transcript_path` Claude Code gives its
   hooks to its `session-started` and `turn-started` reports, as a new optional field `record`. Tower
   accepts it only when, after resolving every symbolic link, it is a regular file named
   `<session id>.jsonl` for the report's own session id, directly inside a directory directly inside
   `<Claude home>/projects/` (itself resolved), where `<Claude home>` is `CLAUDE_CONFIG_DIR` in Tower's
   environment when set, else `~/.claude`. Anything else is ignored and counted. Then, and for an agent
   launched before the reporter carried the field, Tower finds the file as it already does for resume
   (`<Claude home>/projects/<encoded working directory>/<session id>.jsonl`, Issue #2066), from the
   served session id, else the launch session id (the architect's row, or the builder's
   `.builder-session-id`), under the same containment check.
2. **Which session.** The agent's current harness session, as Tower serves it (Spec 1595). It changes
   on `/clear`, `afx refresh` and a resume. Tower follows it within 2 s of the reporter's
   `session-started`, sends a `session` event, and the page draws a divider ("New session") and drops
   the previous session's items.
3. **Reading.** Tower reads the record while at least one page is streaming that agent, or while it
   holds an ask for that agent (R9.4), with one reader per record shared by all of them; it stops 30 s
   after the last such need goes. On
   connect it sends the latest 300 conversation items (R5.11), then tails the file (a read at least
   every 150 ms while it grows). Tower never writes, moves or deletes anything in Claude Code's
   directory.
4. **Lines.** Claude Code writes the record asynchronously, so a read can end inside a line. Tower
   parses only complete lines (ending in a newline) and keeps the rest for the next read. A complete
   line that is not a JSON object is skipped, counted and logged once per session (without its text);
   it is not a misfit (R11.2), since it carries nothing Tower could show.
5. **A file that shrinks or is replaced** (its size falls below what Tower has read, or its device and
   inode change): Tower re-reads it from its end as on connect, and sends a `reset` event followed by a
   new initial window; the page drops every item and draws the window, keeping the reader at the
   bottom if they were there and otherwise at the first item still present. Items carry the entry's
   `uuid`, and the page never draws two items with the same one.
6. **Cursors** (for "Show earlier" and for reconnecting) name the session, the file's identity
   (device, inode) and a byte offset. A cursor for another session or file identity is refused (`409`);
   the page then reloads the initial window.
7. **Reconnecting.** When the stream drops, the page reconnects with backoff (1 s doubling to 15 s) and
   passes the cursor of the last entry it holds (`?after=`). If the session and file identity still
   match, Tower sends the entries after it and carries on; otherwise it sends `reset` and a new window.
   Nothing is lost or drawn twice (SC1.22). A live card in progress is re-sent whole on reconnect.
8. **One stream per page.** Only the tab in view streams. A page holds at most one conversation stream
   (plus Tower's existing event stream), so a browser's per-origin connection limit is never reached by
   opening many tabs; a tab put out of view closes its stream after 30 s and resumes by cursor (R3.7).
9. **Before there is a record** (Claude Code still at a trust or sign-in screen, or not yet started),
   the stream says so and the page shows the start-up card (R10.3).

### R4. What leaves Tower (the allowlist)

The record holds more than the conversation. Tower passes the page an **allowlist**, never a filter:
anything not named here stays in Tower.

1. **Entries.** Only `user`, `assistant` and `system` entries, and `queue-operation` entries with
   operation `enqueue`, `dequeue`, `remove` or `popAll`. Every other type is dropped. That includes every type
   seen in this spec's runs (`api-request`, `api-request-blob`, `api-request-route`,
   `api-request-shape`, `cost-state`, `data-flow-records`, `session-owner`, `atis-latch`, `attachment`,
   `mode`, `permission-mode`, `ai-title`, `last-prompt`, `tools-used`, `file-history-snapshot`) and any
   type added later. A `user` entry with `isMeta: true` (Claude Code's own injected caveats and image-source
   notes) is dropped. Of `system` entries, only subtypes `local_command`, `turn_duration` and
   `compact_boundary` pass; `stop_hook_summary` and every other subtype are dropped.

   *Found while building (phase 2), accepted by the architect:* a line queued at the terminal and taken
   into the running turn is recorded as a queue `remove` and an `attachment` of type `queued_command`,
   not as a `user` entry; as first written, such prompts and notifications would vanish. So the
   `remove` operation passes like the others, and an `attachment` of type `queued_command` passes as a
   `user` entry marked `queued: true`, built by the same rules as any other user entry (its `prompt`,
   text or a list of blocks, is the message content). With `origin.kind` `human` it is the person's
   prompt, drawn where it was taken in; the line leaves the queue card at the same point and is never
   drawn twice. Every other attachment type is still dropped.
2. **Fields of an entry.** `type`, `uuid`, `timestamp`, `isSidechain`, `isCompactSummary`,
   `isApiErrorMessage`, `subtype`, `durationMs`, `thinkingDurationMs`, `permissionMode`, `origin.kind`,
   `message.id`, `message.role`, `message.content` (as R4.3), and for a queue entry its `operation` and
   string `content`. Never: `cwd`, `gitBranch`, `version`, `userType`, `sessionId`, `requestId`,
   `message.model`, `message.usage`, `toolUseResult`, or any field not named here.

   *Found while building (phase 2), accepted by the architect:* a slash command typed in the terminal,
   and its output, are `system` entries of subtype `local_command` whose text is a top-level `content`
   string. `content` passes on that subtype only, as a string, with R4.4's stripping and a tool result
   text's 16 KiB cut (R4.3); a `system` entry of any other subtype keeps its `content` in Tower. Of a
   `queued_command` attachment (R4.1), only its `prompt` (as `message.content`) and `origin.kind` pass,
   with the entry's own `uuid`, `timestamp` and `isSidechain`.
3. **Content blocks.** `text` {`text`}; `thinking` {} (no text: Claude Code records it empty, and
   Tower would not pass it if a later version recorded it); `redacted_thinking` {}; `image` {} (a
   placeholder; the data never leaves); `tool_use` {`id`, `name`, `input`, each string in `input` cut
   at 64 KiB}; `tool_result` {`tool_use_id`, `is_error`, `content`: its text parts each cut at 16 KiB,
   image parts as placeholders}. A block of any other type becomes {`type`: `unknown`} (R11.2). Every
   cut is marked where it happens, with the size left out (`{"cut": <bytes not sent>}` beside the
   value), and the page shows it as "Cut here: 1.2 MB more in the terminal" with **Open terminal**.
4. **Text Claude Code injects is removed, failing closed.** Claude Code adds `<system-reminder>`
   sections for the model; the terminal never shows them, and they can carry loaded instructions. In
   every text Tower passes from a user entry or a tool result, Tower scans for the exact tags
   `<system-reminder>` and `</system-reminder>`: each opening tag is matched with the next closing tag,
   and the whole span, tags included, is removed. If the tags are not balanced that way (a closing tag
   with no opening tag before it, an opening tag inside a span, or an opening tag never closed), the
   **whole text** is withheld and replaced by "Hidden: this text holds a Claude Code reminder that could
   not be separated safely" with **Open terminal**. Tested with nested, unterminated and stray tags
   (SC1.5).
5. **The live card** carries only the reply text R6 extracts, and nothing else from the screen.
6. **Logs.** Tower never logs conversation text, live-card text, a line's text or an answer. Its logs
   may carry ids, lengths, kinds and Claude Code's version.
7. **Who can read it.** Every route sits behind Tower's key, like every other route; through Codev
   Cloud the tunnel carries it. The stream reveals nothing a client with that key could not already
   read by opening the terminal, except tool results the terminal folds; the allowlist is about what
   the record holds beyond the conversation.

### R5. What the page draws

1. **Items.** The person's prompt; a prompt injected by Tower (a message, R5.2); the agent's text,
   formatted (R5.4); "Thought for N s" from `thinkingDurationMs` (no content exists); a tool call with
   its result (R5.5); a sub-agent (R5.10); a slash command typed in the terminal with its output
   (`<command-name>`, `<command-args>`, `<local-command-stdout>`); "Compacted" (holding the
   summary); "Interrupted" (`[Request interrupted by user]`, `… for tool use`); an API error; a queued
   line (R8.10); an ask (R9); the live card (R6); a session divider (R3.2); "Shown only in the
   terminal" for an unknown block (R11.2). One assistant message written as several entries (same
   `message.id`) is one item.
2. **Messages are present and drawn closed by default** (R5.14). Kinds: an `afx` message (Tower's frame,
   `### [FROM VERB → TO | time] ###` … `####`, which Claude Code records inside `<pasted_content>` tags
   because Tower delivers by paste), headed "From builder-x"; a task notification
   (`<task-notification>`, headed from its `<summary>`); the agent's own `afx send`, drawn from its tool
   call, headed "To architect" with Tower's verdict from the result (delivered, or held with its
   reason). Closed, each is one line ("From builder-x: <first line>"); opened with a click, it shows its
   whole message under its heading; it closes again the same way.
3. **Hide messages** removes every message item and the space it took, shows "Messages hidden (N)"
   where it would be, and is remembered per device under `codev.conversationView.v1.hideMessages`.
   **Off by default:** messages are present, closed. The agent's replies to messages stay: they are conversation.
4. **Markdown, required.** Every recorded agent text is drawn as markdown; there is no plain-text mode
   for it. CommonMark plus tables, fenced code (shown as code, in a box that scrolls sideways on
   its own), headings, lists, block quotes, inline code, emphasis and links. Raw HTML in the text is
   shown as text, never interpreted. Links open only for `http`, `https` and `mailto`, in a new tab
   without opener access; any other scheme is shown as text. Images in markdown are shown as links and
   never loaded. Nothing may require `eval` (R12.3). The live card (R6) is the one exception, and only
   until the reply is recorded: it is plain text, and the formatted markdown replaces it (R6.8).
5. **A renderer per common tool.** A tool call is drawn closed by default (R5.14), as one line: the
   tool and its primary argument (the reporter's rule: command, file path, path, URL, pattern, query,
   description, prompt), with an error result marked on that line so a failure is never hidden. Opened,
   it shows the call's input and its result:
   - Edit and MultiEdit: the file path and a diff of `old_string` → `new_string`;
   - Write: the path and the content;
   - Bash: the command, the description when given, the output, an error result marked;
   - Read: the path and line range, and the content;
   - Grep and Glob: the pattern and path, and the result;
   - TodoWrite: the list with its states;
   - WebFetch and WebSearch: the URL or query, and the result;
   - AskUserQuestion: the questions and the answers given; ExitPlanMode: the plan as markdown;
   - any other tool: its name, its primary argument (the reporter's rule: command, file path, path,
     URL, pattern, query, description, prompt), and its input and result.
   Inside an opened item, one size rule for every tool: a text longer than 20 lines (a diff, a file's
   content, an output) shows its first 20 lines and "Show all (N more lines)". R4.3's cuts stay, marked.
6. **Following the bottom.** A reader at the bottom stays at the bottom as items arrive. A reader
   scrolled up is not moved; a "New below ↓" button appears and goes to the bottom.
7. **Turn state** is shown in a line above the box (R7.1).
8. **Who sent a prompt.** Tower types messages into the terminal, so Claude Code records an `afx` message
   as typed (`origin.kind: human`, inside `<pasted_content>`); the page therefore tells a message by its
   content, Tower's frame (R5.2), not by origin. A task notification carries `origin.kind:
   task-notification` (experiment 2122). A prompt with any origin kind other than `human` is drawn as
   injected, never as the person's.
9. **Times.** Items show no time inline. A quiet time line appears between two items more than 10
   minutes apart, and each item's time (from its `timestamp`) is in its tooltip and accessible name.
10. **Sub-agents.** An Agent (Task) call is drawn as a card with its description, "Running" until it
   has a result, then its result, closed by default (R5.14) (step 1). In step 3 the card opens the sub-agent's own steps, read
   (through the same allowlist, and paged like the main conversation: the latest 300 steps, then 300
   more at a time) from `<session directory>/subagents/agent-<agent id>.jsonl`, linked by the agent id
   Claude Code records with the call's result. When no link is found the card shows the result only
   and says "Steps not available".
11. **Long sessions.** The first paint draws the latest 300 items; "Show earlier" fetches 300 more at
    a time (R13). A record of 50 MB must open as fast as a small one: Tower reads it from its end, not
    from its start, and the first transfer holds at most the 300 items.
12. **One column, the person's prompts on the left.** Every item is left-aligned in a single column;
    nothing is drawn as a right-aligned bubble. The person's own prompts are inline like every other
    item and marked by a background colour of their own, meeting R14.3's contrast in both themes, with
    an accessible name saying who wrote it ("You, 14:02"). Injected prompts (messages and notifications,
    R5.2, R5.8) have a third look, distinct from both the person's prompts and the agent's text, so
    they are never mistaken for the person's.
13. **Expand all / Collapse all.** One control in the view's menu with three positions: **Default**
    (the per-kind defaults of R5.14, the starting position), **Expand all** (every item open), and
    **Collapse all** (every item that can close is closed, the agent's text replies included, to their
    first line). It is remembered per device under `codev.conversationView.v1.fold` (`default`,
    `expanded` or `collapsed`). In every position any single item can still be opened or closed by
    itself; the size rule of R5.5 applies inside an item once it is open.
14. **Open or closed by default, per item kind** (the owner's rule: everything is present; what is not
    critical to the person is drawn closed, one line that opens on a click). The plan and the tests read
    the defaults from this table:

    | Item kind | Default | Closed, it shows | Can close |
    |---|---|---|---|
    | The person's prompt | open | (never closes) | no |
    | The agent's text reply | open | its first line | yes, under Collapse all or by itself |
    | An ask, a "waiting in the terminal" card (R9.9) | open | (never closes) | no |
    | The live card (R6) | open | (never closes) | no |
    | An API error; "Interrupted" | open | (never closes) | no |
    | A recorded AskUserQuestion or ExitPlanMode call (the questions and answers; the plan) | open | the tool and its first question, or "Plan" | yes |
    | Messages: an `afx` message received, the agent's own `afx send`, a task notification | **closed** | "From builder-x: <first line>", "To architect: <first line> · delivered", the notification's summary | yes |
    | A tool call (every other tool) | **closed** | the tool and its primary argument; an error marked | yes |
    | "Thought for N s" | **closed** | "Thought for N s" (opening shows nothing more: Claude Code records no thinking text) | yes |
    | "Compacted" | **closed** | "Compacted" | yes |
    | A sub-agent | **closed** | its description, and "Running" or "Done" | yes |
    | A slash command's output | **closed** | the command | yes |
    | A queued line; a session divider; a time line; the start-up card; "Shown only in the terminal" | open (one line, or a short card) | (never closes) | no |

### R6. A reply in progress: the live card

The record holds nothing of a reply until its message completes (measured above: 20–82 s after Enter
for 955–3,728 words on `claude-opus-5-5`). Meanwhile the page shows a **live card** at the end of the
conversation, built from Tower's screen mirror, and replaces it with the formatted reply when the
record has it. The card shows either the reply's text **from its first word**, or the fallback
(R6.6); never a part of a reply without its start, and never text after a gap.

1. **When.** Only while: the setting is on; at least one page is streaming the agent; the served state
   is `working`; and no recorded assistant text has yet matched the card (R6.8). Tower reads the
   mirror at most every 500 ms per agent and sends an update only when the card's content changed, so
   at most two updates a second.
2. **What the mirror holds** (point a). The visible screen at the PTY's current size, plus, for the
   normal screen only, up to 1,000 rows that scrolled off it. On Claude Code 2.1.340 the reply is drawn
   on the normal screen and stays in that scrollback once and contiguous (measured). Tower does not
   depend on the mirror keeping a whole reply: it keeps the card's text itself as the reply grows
   (R6.4), so a reply longer than the mirror's 1,000 rows (about 16,000 words at 110 columns, 6,000 at
   40) keeps its start. What the card shows when the mirror cannot be trusted:
   - **Claude Code on the alternate screen** (a later version, or a full-screen setting; it has no
     scrollback and its rows are redrawn in place): the fallback, never text.
   - **The mirror seeded after a Tower restart** (#1361, possibly torn): the fallback until the next
     turn starts.
   - **The page opened after the reply's start left the mirror**, or Tower began reading mid-reply
     with no anchored reading (R6.3): the fallback.
3. **Finding the reply** (points b and c). When the reporter reports a turn's start (Claude Code's
   `UserPromptSubmit` hook, which fires before the model is called), Tower marks the row just above
   Claude Code's input box (its top rule, found as the render gate finds the composer region) as the
   mirror shows it then: the turn's prompt, or the spinner below it. The mark follows that row as the
   screen scrolls and disappears when the row leaves the scrollback. The turn's rows are the mark's row
   and every row below it; when the mark has left the scrollback on the normal screen, every row (all
   of them were drawn after it). With no mark (no input box found at that moment, or no turn start seen
   since the mirror was seeded or since Tower started), there is no anchor and the card shows the
   fallback. In the turn's rows, the reply starts at the **last row that starts with
   the reply bullet** (`⏺ `) and is not a tool call's label (a bullet followed by a tool name and `(`)
   or one of Claude Code's own labels listed in the contract (for example "Answered Claude's
   questions:"). It continues over rows that are empty or start with two spaces, and ends at the first
   row that does not: measured, that row is the spinner line, the composer's rule, the turn-end line,
   a queued line (`❯ …`) or a dialog. A delivered message that arrives mid-reply is queued by Claude Code
   and drawn as `❯ …` at column 0, so it ends the reply rather than joining it. A reading in which the
   reply's bullet is found this way is **anchored**.
4. **Keeping the text, never a hole.** Tower holds the card's text for the current reply. The first
   anchored reading sets it. Each later reading must **continue** it: the reading's reply rows, from the
   bullet if it is still in the mirror or else from the top of the turn's rows, must overlap the end of
   the held text by at least its last three non-empty rows (or all of it, if shorter), and only the
   rows after the overlap are added; the held text's last row may be replaced (it may have been
   incomplete). A reading that does not continue it (something redrew the region, the reply scrolled
   past both readings, the mirror was reset) adds nothing: the card keeps the text it holds, which is a
   contiguous start of the reply, and adds a closing line, "More is being written; the whole reply
   appears here when it is complete". It never splices text after a gap. A new anchored reading of a
   **different** reply (a new text block after a tool call) starts a new card (R6.8).
5. **Unwrapping** (point b). The two-space indent and the bullet are removed. A row joins the previous
   row with one space when the previous row's length, plus one, plus the length of this row's first
   word, exceeds the wrap width (the PTY's columns less the indent): it was wrapped by the terminal.
   Otherwise the line break is kept. An empty row is a paragraph break. Colour, bold and every other
   attribute are dropped: the card is plain text, in the page's normal type, marked "Live from the
   terminal, formatting follows". Control characters are removed. Rows the reply itself draws with
   box characters (a markdown table, a boxed code block) are kept as they are. At most 64 KiB: beyond
   that the card stops growing and adds the closing line of R6.4.
6. **The fallback** (point d). Shown whenever the card has no text it may show (R6.2, R6.3), and with
   the text it holds when continuity is lost (R6.4). It reads "Claude Code is writing" (or "Thinking"
   when Claude Code's status line says `thinking`), the time since the turn began, the token count from
   Claude Code's status line (`↓ 2,410 tokens`) when that line parses and nothing about tokens when it
   does not, and one button, "Open terminal". The fallback is the floor a Claude Code update can reduce
   the view to, so it must be acceptable alone: it updates at least every second, and it is tested with
   extraction turned off (SC1.12). A word count is shown only for text the card holds.
   *Amended 2026-12-14 on the owner's word (issue #2345): the live card carries no button, as the
   fallback, with its closing line, or frozen (R6.9). The other places that offer "Open terminal" keep it, and SC1.12 no longer asks for it here.*
7. **Privacy** (point e). The screen mirror is not covered by the record's allowlist, so the card is
   bounded separately: what may leave Tower through it is the text of reply rows found by R6.3 and kept
   by R6.4, and the fallback's three facts (thinking or writing, elapsed time, token count). Never the
   spinner line's other text, the status line, the composer, a queued line, a dialog, a message, anything
   above the turn's mark, or anything from an alternate-screen or unanchored reading. Tested with
   marker strings on each of those rows, on the normal and the alternate screen (SC1.11).
8. **The swap** (point f). When the record delivers an assistant text block for the current turn
   whose text, normalised (whitespace collapsed, markdown markers removed), starts with the card's
   first 200 normalised characters, or with anything at all when the card is showing only the
   fallback, the card is replaced **in place** by the formatted item (`live-end` with reason
   `recorded`). The reader's view must not jump:
   - a reader following the bottom stays at the bottom;
   - a reader whose view is above the card is not moved (the first item on screen keeps its screen
     position);
   - a reader reading inside the card keeps the paragraph at the top of their screen at the same
     screen position, within one line: the paragraph is found in the formatted item by its first
     words; when it cannot be found, the item's top keeps the card's top position.
   This holds on desktop and at 390×844 on a phone, and is measured (SC1.13). A reply in several
   blocks (text, a tool call, more text) gets one card per text block, in order.
9. **A reply that is never recorded.** If the turn ends (the reporter's turn end, or an interrupt
   marker in the record; #2128 delays only the served state, not these) and no matching block arrives
   within 5 s, Tower sends `live-end` with reason `not-recorded`: the page **keeps** the card, frozen,
   marked "From the terminal: Claude Code did not record this reply", until the session changes.
10. **Through Codev Cloud** (point g): the card travels as events on the conversation stream (R13),
    and is part of the prefix test (SC1.16).

### R7. Turn state and interrupt

1. **State line** [step 1]: from the served agent state (Spec 1595). While the agent works it shows a
   **teamwork word** with the elapsed time, "Coordinating · 12 s", as the visible sign that the
   person's message was taken and the agent is on it. One word per turn: chosen when the turn starts,
   from the turn's start time and the agent's id (so every page shows the same word), and unchanged
   for the whole turn, with no flicker. The list, held in the page: Coordinating, Concurring, Aligning,
   Storming, Norming, Forming, Performing, Cooperating (the owner's), and Collaborating, Conferring,
   Syncing, Convening, Harmonising, Teaming up, Huddling, Rallying, Pairing, Partnering, Liaising,
   Brainstorming; none offensive, none that reads as an error. The accessible name stays "Working,
   12 seconds". "Needs you: permission for Bash" and "Idle" keep plain words; "State not known yet"
   after a Tower restart until the agent next reports. Until #2128 is fixed this shows `working` for up to a minute after an interrupt, as the
   dashboard already does; in step 1 the person interrupts in the terminal.
2. **Stop** [step 2]: a Stop button while the agent works, and Esc in an empty box. It sends Esc to the
   terminal as an operator action under the per-terminal submit lock (the same holder kind and ceiling
   as `afx interrupt`'s Esc today).
3. **Stopped before any output** [step 2]: Claude Code puts the prompt back into its own input box,
   hidden behind the view. Tower never clears that box by itself. For 4 s after a Stop sent from a
   page, Tower reads the input box through the render gate's composer check; if it comes to hold text,
   Tower tells that page (`key-result` with `composerBusy`, and `handedBack: true` when the text,
   whitespace normalised, equals the last line that connection sent; the text itself is not sent, the
   page has it). The page then puts its line back in its own box (when handed back) and shows "Claude
   Code's input box holds your stopped line" (or "holds text") with **Clear it** and **Open terminal**.
   **Clear it** is the person's explicit action: a `key` frame `clear-composer` (Ctrl+U, then Backspace
   for each remaining line, as one operator action under the lock). Until the box is empty, lines are
   refused (R8.6), so nothing is ever appended to the handed-back text.
4. **Stopped after output began**: Claude Code records `[Request interrupted by user]` (or `… for tool
   use`), drawn as "Interrupted"; its input box stays empty.
5. **#2128, conditionally** [step 2]: if no fix for #2128 has merged by the time step 2 is built, step 2
   fixes it in the lifecycle reporter's path: after an interrupt, whether output had begun or not, the
   served state leaves `working` within 2 s, from a signal Claude Code gives (the interrupt marker in
   the record when output had begun; for an interrupt sent through Tower before any output, the screen
   mirror showing Claude Code's prompt ready with no spinner), never from a timer. If a separate fix
   lands first, this requirement and its criterion (SC2.9) are dropped and nothing else changes.

### R8. The input box [step 2, except where marked]

Carried over from #2120's held spec where it still applies; what changes for a conversation view is
said.

1. **Placement.** Under the conversation, growing to six rows and then scrolling; a Stop button while
   the agent works. On a device whose primary pointer is fine, opening a tab in conversation mode puts
   focus in the box; on a touch device it does not (it would raise the keyboard on every tab switch).
2. **Keys** (focus in the box):

   | Key | Box has text | Box empty |
   |---|---|---|
   | Enter | Send the line (R8.5) | Nothing |
   | Shift+Enter | New line | New line |
   | Esc | While walking history: back to the draft. Otherwise nothing | Stop, while the agent works (R7.2). Otherwise nothing |
   | Up / Down | From the first / last line of the box: previous / next history entry, ending at the draft | Previous / next history entry |
   | Tab, Shift+Tab | The browser's own focus movement | Same |
   | Ctrl+C | The browser's copy; never sent | Nothing |
   | Anything else | Native editing, including the platform's text shortcuts | Same |

   A key that commits an IME composition (`isComposing`, or `keyCode` 229) is never taken as one of
   the keys above. Changes from #2120 and why: **Enter on an empty box sends nothing**, because a blind
   Enter can confirm a dialog the page cannot see (the folder-trust screen preselects "No, exit" when
   the folder configures hooks, experiment 2122); **Tab does not hand text to the terminal**, because
   completion menus are terminal-only (R10.1) and Tab must stay the keyboard's way out of the box;
   **Ctrl+C is never sent**, because Ctrl+C on an idle Claude Code is the first half of exiting it.
3. **History and draft, kept on the device.** In the browser's storage under
   `codev.conversationInput.v1:<tower path>|<workspace>|<tab id>` (key parts as R2.5), value
   `{ "v": 1, "w": <epoch ms of last write>, "history": [{ "t": <epoch ms>, "text": <string> }],
   "draft": { "t": <epoch ms>, "text": <string> } | null }`; a record with no history and no draft is
   removed. History: at most 200 entries of at most 8,000 characters (longer lines are sent but not
   kept), consecutive duplicates once, entries older than 30 days dropped. Draft: saved as it changes
   (debounced), dropped after 7 days. One record at most 64 KiB, all of this feature's records at most
   512 KiB (the oldest `w` dropped to fit), sizes in UTF-16 code units. Expired entries and records go
   when the page loads and whenever a record is written. Two windows on one tab share the record with
   ordinary storage semantics (each window reads fresh before every write); devices never share.
4. **Never kept** (neither as history nor as draft): text that starts with a space; text shaped like a
   credential, where any of these matches anywhere in it (a prefix counts only at the start or after a
   character that is not a letter, digit, `_` or `-`):

   | Shape | Pattern |
   |---|---|
   | OpenAI / Anthropic-style key | `sk-` then 20 or more of `[A-Za-z0-9_-]` |
   | GitHub token | `gh[pousr]_` then 30 or more of `[A-Za-z0-9]`; or `github_pat_` then 22 or more of `[A-Za-z0-9_]` |
   | GitLab token | `glpat-` then 20 or more of `[A-Za-z0-9_-]` |
   | AWS access key id | `AKIA` or `ASIA` then exactly 16 of `[A-Z0-9]`, not followed by another |
   | Google API key | `AIza` then 35 of `[A-Za-z0-9_-]` |
   | Slack token | `xox[abprs]-` then 10 or more of `[A-Za-z0-9-]` |
   | Private key | `-----BEGIN ` … `PRIVATE KEY-----` on one line |
   | JSON Web Token | `eyJ` then 10+ of `[A-Za-z0-9_-]`, `.`, 10+ of `[A-Za-z0-9_-]`, `.` |
   | Bearer header (case-insensitive `bearer`) | `bearer ` then 20 or more of `[A-Za-z0-9._~+/=-]` |
   | Assigned secret (case-insensitive keyword) | `password`, `passwd`, `pwd`, `token`, `secret`, `api_key`, `api-key` or `apikey`, optional spaces, `=` or `:`, optional spaces, then 8 or more non-space characters including a digit |

   Such text works in the box and survives a dropped connection (it is in memory) but not a reload. A
   guard against common shapes, not a guarantee; the box's menu says so. **Clear this tab's history and
   draft** and **Clear all typing history on this device** touch only keys with this prefix. Storage
   that fails is retried once after dropping the oldest records, then the box works from memory and
   says once "This browser is not keeping your typing history".
5. **Hidden input.** The box never takes hidden input, and has no masked mode. Claude Code asks for
   secrets only on its start-up and sign-in screens, which stay in the terminal (R10.3); a secret pasted
   into the box is guarded by R8.4 only. (#2120's hidden-input detection served shells, which keep
   their terminal.)
6. **Delivery.** Enter sends the whole line in one `line` frame on the terminal's own websocket (R13).
   It is the person's typing: it never goes through `/api/send`, the mailbox or the render gate's
   waiting, and is never counted, held or audited as a message. Tower writes it **under the per-terminal
   submit lock**, as a third kind of holder that waits up to 2 s for the lock and, if it is not free by
   then, writes nothing and answers `busy` (never an unserialized write, unlike the operator ceiling).
   Holding the lock, Tower writes the line **only when the render gate's composer check finds Claude
   Code's input box empty** (the check message delivery relies on, read once, without the gate's settle waits); it
   answers `composer-busy` when the box holds text and `not-ready` when no input box is on screen (a
   dialog, a start-up screen), writing nothing. So a line never merges with text in the box and never
   lands in a dialog as an answer. It takes only
   the per-terminal lock and waits on nothing per-agent inside it, so the lock order (per-agent →
   per-terminal) is unchanged. Against a delivery it is fully serialized; an operator action behind a
   line waits under its existing 2 s ceiling, and a line is not counted as an operator. Framing uses the
   message writer's constants: a single line of at most 256 UTF-8 bytes is one write then Enter 50 ms
   later; anything else is one bracketed paste (newlines as CR, paste markers inside removed) in pieces
   of at most 512 bytes 5 ms apart, then Enter as its own write 80 ms after. Claude Code takes bracketed
   paste, so a multi-line line is always bracketed. At most 64 KiB (refused in the box, and rejected by
   Tower, beyond that). It **counts as typing**: it advances the terminal's input signal (so a delivery
   that sampled before it re-holds, and the 300 ms input settle applies), counts as the owner's live
   input (Spec 2093), and fires the `submit` trigger once its Enter is written and the lock released.
7. **One line in flight per connection.** A line Entered while an earlier one from the same page awaits
   its result waits on the device, shown as "Waiting to send". Tower rejects a second `line` from one
   connection while one is pending. Results: `written`, `busy`, `composer-busy`, `not-ready`, `not-writable`, `dropped` (part
   may have reached the terminal), `interrupted` (a Stop or operator action landed inside it),
   `rejected`.
8. **After Enter.** The box clears at once. The line shows at the end of the conversation as "Sending…",
   then, on `written`, as "Sent", **visibly within 1 s of Tower's `written`**, until the record shows it
   as a prompt or a queued line; from the turn's start the state line's teamwork word (R7.1) takes
   over. On any other
   result it is never re-sent automatically: the text goes back into the box if the box is empty, else
   becomes the newest history entry (in memory only if R8.4 forbids keeping it), and a notice names the
   cause ("Not sent: a message was being delivered; press ↑ to get it back"; "Not sent: Claude Code's
   input box holds text" with **Clear it** and **Open terminal**; "Not sent: Claude Code is showing
   something in the terminal" with **Open terminal**; and so on).
9. **Disconnected.** Typing works; Enter keeps the text and says "Not connected, so nothing was sent.
   Your text is still here: press Enter again once reconnected." Nothing is ever sent on reconnect
   without a fresh Enter. The page sends no `line` on a connection until Tower has confirmed it
   supports them: on every (re)connect the page sends `line-hello`, then a `ping`; a Tower that
   supports lines answers `line-hello` with `input-ready` before its `pong` (every Tower answers `ping`
   with `pong`, in order). A `pong` with no `input-ready` before it means an older Tower: the box then
   refuses to send and says "This Tower does not support typing from the conversation view yet:
   update Tower". No timeout decides it (as #2120 decided).
10. **Queued lines are visible** [step 1 for drawing]. From the record's `queue-operation` entries: an
    enqueue adds a "Queued" item at the end of the conversation (message-shaped content drawn as a message
    item); a dequeue removes the oldest; a popAll removes them all and says "Returned to Claude Code's
    input box in the terminal"; a remove (found while building, R4.1) removes the line with its text,
    which Claude Code took into the running turn and which is drawn there as a prompt. A line this page
    sent shows as "Sent" (R8.8) until its enqueue or prompt entry arrives.
11. **Taken or not.** If 3 s after `written` the record shows neither the prompt nor an enqueue, and the
    reporter has reported no turn start, the line's item says "Claude Code has not taken this line yet"
    with a "Press Enter in the terminal" button (a `key` frame, Enter, under the lock). Never automatic.
    Composing in the box does not hold messages (as #2120 decided: the draft is on the device, so a message cannot
    merge with it).
12. **Image paste** [step 3]. An image pasted into the box is uploaded through Tower's existing paste
    route (relative to the page, R12) and shown as a chip in the box. On Enter the `line` frame carries
    the returned paths in `attachments`; Tower writes each path as a bracketed paste of its own, then
    the text, then Enter, in one hold of the lock (Claude Code attaches an image only when a paste holds
    the path alone, experiment 2122). While disconnected the image is not uploaded and the box says so.
13. **The mode button** [step 3] sends Shift+Tab as an operator action (a `key` frame). Its label comes
    from Claude Code's status line in the mirror (`⏸ manual mode on`) when that parses, else from the
    latest recorded `permissionMode`.

### R9. Answering asks from the page [step 2, except R9.9]

0. **Measured first** (an addition by the architect at spec-approval). Every agent in this workspace is
   launched with `--dangerously-skip-permissions`, and nothing measured says which asks still reach the
   PermissionRequest hook in that mode: questions (AskUserQuestion), plan approvals (ExitPlanMode), any
   permission at all. This spec's measurements (runs 3–4) ran in the default mode. Step 2's first task
   (#2141) is to measure it on a scratch Tower, with a few `haiku` turns, before anything in R9 is built
   on it, and to revise R9 for what it finds: an ask that never reaches PermissionRequest in that mode
   cannot be answered from the page that way, and stays a "waiting in the terminal" card (R9.9) or needs
   another channel, decided in #2141's own spec.
1. **Folded into the reporter.** The lifecycle reporter's settings file gains **one** blocking entry:
   `PermissionRequest`, every tool, running the same reporter script in its *ask* mode, with a hook
   timeout of 1,860 s. Its existing `async` entries are unchanged and go on reporting `needs-input`. No
   second hook file, nothing in any workspace's `.claude/`. **No blocking entry on PreToolUse**:
   measured, a PreToolUse hold hides Claude Code's dialog. Questions (AskUserQuestion) and plan approvals
   (ExitPlanMode) arrive on PermissionRequest, so the one entry covers all three. Agents launched before
   the upgrade have no ask entry until relaunched; their asks are "waiting in the terminal" (R9.9).
2. **Ask mode** posts the request (tool name, tool input with each string cut at 64 KiB and marked as
   in R4.3, permission suggestions, the agent's identity from its launch environment, its session id,
   and the sub-agent id when the hook input carries one) to Tower on the local loopback with the key, and waits
   up to 1,800 s for Tower's reply. It prints a decision only when Tower returns one a person made on a
   page, and only in the PermissionRequest shape (R13.6). On any error, timeout, malformed or non-200
   reply, missing key, or a Tower that is not running, it prints nothing and exits 0: Claude Code's own
   dialog, already on screen, stands. It never invents a decision. The async path keeps Spec 1595's
   guarantee: it never prints.
3. **Tower holds every ask while the setting is on**, whether or not a page is watching, because the
   terminal's own dialog is drawn during the hold and either side may answer (measured, Claude Code
   2.1.340). A page opened later, on a phone after a notification for example, can still answer. With
   the setting off, Tower replies at once with no decision. Each hook call is its own ask, with its own
   id; asks raised at once (parallel sub-agents) are held, drawn and settled independently, oldest
   first on the page.
4. **What ends a hold** (the first to happen). Tower knows an ask's agent, session, tool name and
   input (and the sub-agent, when the hook input names it), but not, from the hook, the call's id, so
   the terminal's answer is recognised by these signals only:
   - **a page answers**: Tower returns the decision; the terminal's dialog goes away (measured);
   - **the dialog leaves the screen**: from 2 s into the hold, every 500 ms, Tower reads the screen
     mirror for the dialog markers of R9.6; when none is on screen, every ask held for that agent is
     released with no decision (the terminal answered, measured: the dialog went at once while the
     hook ran on; a late decision is ignored by Claude Code, measured);
   - **the record shows the call's result**: a `tool_result` whose call has the ask's tool name and
     identical input (Tower tails the record of an agent with a held ask, whether or not a page
     streams it; nothing read for this leaves Tower) releases the oldest such ask;
   - **the turn moves on**: the reporter's `turn-ended` or `turn-started` for the ask's session
     releases every ask held for that session;
   - **the hook goes away** (Esc at the terminal: Claude Code ends the hook within 0.1 s, measured):
     settled as cancelled;
   - **the hold limit, 30 minutes**: no decision; the dialog stays in the terminal and the card says
     "Answer in the terminal";
   - **Tower stopping**: no decision (the hook's request fails, R9.2).
   Not signals, and never release a hold: the reporter's own `needs-input` report of the same request
   (its async twin on PermissionRequest, and on PreToolUse for a question), `tool-activity` (it does
   not say which call), and Claude Code's `Notification` events.
5. **A page's answer after the ask settled** gets `409` with how it settled. Several pages: every page
   shows the card; the first answer wins (Tower settles an ask once); the others change to "Answered
   elsewhere". A card's final line shows the outcome **as the record shows it** (Allowed, Denied,
   Answered: …, Cancelled), and where it was answered when Tower knows ("in the terminal", "on this
   page", "on another page").
6. **The guard against a blocked terminal.** Holding is safe only while Claude Code draws its dialog
   during a PermissionRequest hook. The release contract check verifies that on every release (R11.3).
   At runtime the dialog-markers signal of R9.4 is also the guard: an ask whose dialog never appears
   is released 2 s into its hold, whatever else the screen shows. The markers are part of the contract
   per version; for 2.1.340 they are `Esc to cancel` on the dialog's last line, with either `Do you want
   to proceed?` (a permission) or `Enter to select` (a question). When a version's asks are released
   this way three times running with no dialog seen, Tower stops holding for that version until it
   restarts, logging why. The cost of a wrong release is one ask answered in the terminal, as today.
7. **The cards.**
   - **Permission**: the tool and its input drawn as the tool's renderer draws it (a command, a diff);
     **Allow**; **Allow, and don't ask again** only when Claude Code offered suggestions and the
     release contract check verified `updatedPermissions` on this Claude Code version (Tower returns the
     suggestions as given); **Deny**, with an optional note sent as the deny message; **Open terminal**.
   - **Question**: each question with its options, single or multiple choice as asked, and "Other" with
     free text; **Submit** sends `updatedInput` holding the original input plus `answers`, keyed by each
     question's text, each value the chosen label (or the typed text); several labels for a multiple
     choice are joined as the contract check found Claude Code joins them.
   - **Plan**: the plan drawn as markdown; **Approve**; **Keep planning**, with optional feedback sent as
     the deny message.
   - **An ask whose input was cut** (R9.2) shows the cut and offers only **Deny** and **Open terminal**:
     nobody approves from the page what the page could not show in full.
8. **Sub-agents.** An ask raised inside a sub-agent is held and drawn the same way, labelled with the
   sub-agent when the hook input says which.
9. **Waiting in the terminal** [step 1, and whenever Tower is not holding]: from the served needs-input
   detail (kind, tool, summary), the page shows "Claude Code is asking in the terminal: Bash
   `python3 …`" with **Open terminal**, within 1 s of the served state changing.
10. **Security.** Answering needs Tower's key, as every route does, and an ask id live for that agent;
    Tower passes the hook only the decision shapes of R13.6; answers are never logged (ids and kinds
    only). Nothing here grants more than typing into the terminal already does.

### R10. What stays in the terminal, said where the person meets it

1. **Slash-command menus and argument pickers, the `@` file picker, the model picker.** Typing `/` or
   `@` as the first character in the box shows one line under it: "Menus for / and @ open in the
   terminal. A command or path typed in full works here." with **Open terminal**.
2. **A bare command that opens a menu or a full-screen screen** [step 2] (the list is part of the
   contract for the current Claude Code version; for 2.1.340 it includes `/model`, `/config`,
   `/resume`, `/permissions`, `/mcp`, `/agents`, `/hooks`, `/login`, `/logout`): the box does not send
   it and says "This opens a menu in the terminal" with **Open terminal**, which switches the tab to the
   terminal and types nothing. The same command with arguments (`/model haiku`) is sent.
3. **Trust and sign-in screens, and anything before the record exists**: the start-up card, "No
   conversation yet. If Claude Code is asking something as it starts (trusting this folder, signing
   in), answer it in the terminal." with **Open terminal**.
4. **A dialog Tower is not holding** (setting changed mid-ask, an agent launched without the ask entry,
   the runtime guard of R9.6): the "waiting in the terminal" card (R9.9).
5. **What Claude Code draws but never records** (its passing status, update notices, usage warnings):
   in the terminal; the live card's fallback carries the status that matters while a reply is written.
6. **A session the view cannot read** (R11.2): the tab switches to the terminal with a banner saying
   why, and "Try the conversation view again".

### R11. The undocumented format: what is relied on, the checks, who is told

1. **Relied on, and not documented by Anthropic:** the record's location and entry format (the types,
   fields and subtypes of R4; `message.id` spanning entries; `origin.kind`; `thinkingDurationMs`); the
   conventions inside user text (`<command-name>`, `<command-args>`, `<local-command-stdout>`,
   `<local-command-caveat>`, `<task-notification>` and `<summary>`, `<system-reminder>`,
   `<pasted_content>`, `[Request interrupted by user]` and `… for tool use`); `queue-operation` and its
   kinds (`remove` included), the `queued_command` attachment and its `prompt` and `origin.kind`, and a
   `local_command` entry's `content` (the last two found while building, phase 2); the sub-agent file layout; the screen's markers (the `⏺` bullet and two-space indent, tool-call
   labels, the spinner and status lines with `thinking` and `↓ N tokens`, the composer and its rule,
   the hooks-running status, the dialogs' markers); keystroke behaviour (Esc interrupts; an
   early interrupt hands the prompt back; Ctrl+U and Backspace clear; Shift+Tab's cycle; a lone pasted
   path becomes an attachment); that the reply is drawn on the normal screen and after the
   `UserPromptSubmit` hook fires (the live card's mark, R6.3); that the dialog is drawn during a
   PermissionRequest hold, goes away when either side answers, that a late decision is ignored, and
   that Esc ends the hook; `updatedPermissions`; how multiple-choice answers are joined; the
   menu-command list. **Documented:** hook events and their input, the PermissionRequest
   and PreToolUse decision shapes, the Messages API block types.
2. **The runtime fit check** [step 1]. Tower checks every record entry it reads against the shapes it
   relies on:
   - an unknown entry type is dropped silently (it is not conversation) and counted;
   - an unknown block type inside a fitting entry becomes a "Shown only in the terminal" item; the rest
     of the conversation is still drawn;
   - a conversation entry that does not fit (a `message.content` that is neither text nor a list of
     blocks, a block without its required fields, an unknown queue operation, a conversation entry
     without its `uuid` or `timestamp`; and, found while building (phase 2), a `queued_command` whose
     `prompt` is neither text nor a list of blocks, a `local_command` whose `content` is not text) sends a `misfit` event:
     the page switches that tab to the terminal and shows "The conversation view can't read this
     session: Claude Code <version> writes something it doesn't recognise. Showing the terminal." with
     "Try the conversation view again";
   - the screen markers not found: the live card's fallback (R6.6).
   **Who is told:** the person, by that banner; Tower's log, once per Claude Code version and reason, at
   warning level, without conversation text.
3. **The release contract check** [step 1 for what step 1 relies on; extended by each step]. A script
   in the repository that drives a scripted session of a handful of `haiku` turns on a scratch Tower,
   as this spec's measurements did (own HOME, state directory, sockets and port; Claude Code's own
   sign-in; the model fixed by `--model` on the command line, never `/model`; nothing under `~/.claude`
   edited by the script), and asserts every item of R11.1 that the shipped steps rely on. It reports
   pass or fail per item with the Claude Code version, and its passing versions are recorded in the
   repository.
4. **Who runs it, and who is told.** The Codev maintainers, before every Codev release (a step in the
   release procedure), with its report kept in the release's evidence. From step 4 it also runs by
   itself on a maintainer's machine: a scheduled job (once a day, by Tower's existing scheduled tasks)
   reads `claude --version`; a version absent from the recorded results starts the check; the result
   is recorded per version, so each version is checked once (a run that could not complete, such as
   no sign-in or no network, is recorded as not run and tried again the next day). A failing item
   files one GitHub issue (`area/terminal`) naming the version and the items; before filing, the job
   looks for an open issue with the same title and adds a comment there instead. If filing fails, the
   job logs it and tries again the next day; it never retries in a loop. The runtime fit check (R11.2)
   protects everyone else in between.
5. **Versions.** The view works on any Claude Code version that passes the runtime fit check. A version
   the release check has not passed is noted quietly in the view's menu ("Not yet checked against
   Claude Code 2.1.341"). Asks are held on any version, behind R9.6's guard.

### R12. Through Codev Cloud's path prefix

The owner may have no other way to reach the machine, so this is a hard requirement, for every step.

1. Every request the view makes is relative to the page's own base (the dashboard's API base, `./`),
   and every socket path is built from the page's path, as the terminal's is today. No root-absolute
   path (`/api/…`) anywhere in the view. The Machine Manager pane (step 3) builds from the page's
   directory, as it already does for its terminal.
2. The conversation stream uses the transport the dashboard already uses through Codev Cloud for its
   event stream: server-sent events read with `fetch`, the key in a header.
3. Everything works under Codev Cloud's content policy: same-origin requests only, no `eval`, images
   only from the same origin or `data:`.
4. **Acceptance runs under a prefix**: the browser tests of every step run through the existing prefix
   stand-in (Spec 2041's, which serves a Tower at `/t/<tower>/`, refuses any path outside the prefix and
   applies Codev Cloud's content policy), with zero requests outside the prefix and zero policy
   violations.
5. The ask hook never goes through Codev Cloud: it talks to Tower on the machine's loopback.

### R13. Wire contract

Shared types live in the shared types package (the only one both Tower and the page import). All HTTP
routes are under the workspace's base (`/workspace/<encoded path>/`, reached relatively from the page)
and behind Tower's key; `{terminalId}` is the dashboard's terminal id. The setting's route (R13.5) is
served under every workspace's base and at Tower's root, with one value.

1. **`GET api/conversation/{terminalId}/stream[?after={cursor}]`** → `text/event-stream` (R3.7 for
   `after`). Events, each a JSON `data`:
   - `hello` `{ "protocol": 1, "supported": bool, "reason"?: "setting-off" | "not-an-agent" | "not-claude-code", "agent"?: { "kind": "architect" | "builder", "id": string }, "verified": bool }`;
   - `session` `{ "sessionId": string | null, "recordFound": bool }`;
   - `entries` `{ "sessionId": string, "entries": Entry[], "initial": bool, "cursor": string, "hasEarlier": bool }`;
   - `reset` `{ "sessionId": string, "reason": "replaced" | "shrunk" | "cursor-stale" }`, followed by an
     initial `entries` (R3.5);
   - `state` `{ "activity": "working" | "needs-input" | "idle" | null, "since": epoch ms | null, "needsInput": { "kind"?: string, "tool"?: string, "summary"?: string } | null }`;
   - `live` `{ "id": string, "mode": "text" | "fallback", "activity": "writing" | "thinking", "elapsedMs": number, "tokens"?: number, "text"?: string, "more"?: bool }`
     (`text` is the whole text held so far, R6.4; `more` adds the closing line); `live-end`
     `{ "id": string, "reason": "recorded" | "not-recorded" }`: `recorded` removes the card in favour of
     the formatted item (R6.8), `not-recorded` freezes and marks it (R6.9);
   - `ask` `{ "id": string, "kind": "permission" | "question" | "plan", "tool": string, "input": object, "cut": bool, "subagent"?: string, "suggestions"?: array, "allowAlways": bool, "at": epoch ms }` and `ask-done` `{ "id": string, "by": "page" | "other-page" | "terminal" | "cancelled" | "limit" | "tower" }` (step 2);
   - `misfit` `{ "reason": string, "version": string }`;
   - `ping` every 15 s.
   `Entry` is an allowlisted record entry (R4), as Tower passes it.
2. **`GET api/conversation/{terminalId}/entries?before={cursor}&limit={n}`** (n ≤ 300) →
   `{ "entries": Entry[], "cursor": string, "hasEarlier": bool }`, or `409` for a stale cursor (R3.6).
3. **`GET api/conversation/{terminalId}/subagent/{agentId}?before={cursor}&limit={n}`** (step 3;
   n ≤ 300; no `before` gives the latest) → the same shape as R13.2.
4. **`POST api/conversation/{terminalId}/answer`** (step 2), body `{ "askId": string, "answer": { "behavior": "allow" | "deny", "always"?: bool, "message"?: string, "answers"?: object } }` →
   `200 { "settled": true }` | `409 { "by": string }` | `404`.
5. **`GET api/conversation-view/setting`** → `{ "conversationView": "on" | "off" }`; **`PUT`** with the
   same body → the same. A change is broadcast on Tower's existing event stream (`api/events`), whose
   clients are Tower-wide (every open page of every workspace, read in `tower-server.ts`), as
   `conversation-view-setting` `{ "conversationView": "on" | "off" }`.
6. **Hook side** (loopback only, with the key): the reporter's existing `POST /api/agent-lifecycle`
   gains the optional `record` field (R3.1). **`POST /api/agent-lifecycle/ask`** (step 2), body
   `{ "agent": <launch identity>, "sessionId": string, "subagent"?: string, "at": epoch ms, "tool": string,
   "input": object, "cut": bool, "suggestions"?: array }`, replies when the hold ends with `{ "decision": object | null, "by": string }`,
   where `decision` is exactly the `hookSpecificOutput` the script prints:
   `{ "hookEventName": "PermissionRequest", "decision": { "behavior": "allow", "updatedInput"?: object, "updatedPermissions"?: array } }`
   or `{ "hookEventName": "PermissionRequest", "decision": { "behavior": "deny", "message": string } }`.
7. **Terminal websocket control frames** (step 2; JSON on the existing control channel, sent only to a
   connection that used them):
   - page → Tower `line` `{ "id": integer ≥ 1, "text": string, "attachments"?: string[] }`; Tower → page
     `line-result` `{ "id": integer, "status": "written" | "busy" | "composer-busy" | "not-ready" | "not-writable" | "dropped" | "interrupted" | "rejected" }`,
     exactly one per `line`, in order;
   - page → Tower `key` `{ "id": integer, "key": "escape" | "enter" | "shift-tab" | "clear-composer" }`;
     Tower → page `key-result` `{ "id": integer, "status": "written" | "not-writable", "composerBusy"?: bool, "handedBack"?: bool }`
     (for a Stop, a second `key-result` with the same id may follow within 4 s, R7.3);
   - page → Tower `line-hello` `{}` on every (re)connect; Tower → page `input-ready` `{}` in answer,
     before the `pong` of the page's next `ping` (R8.9).
   Tower never logs a line's text.

### R14. Accessibility and the phone [every step]

1. The conversation is a log region; new items are announced politely, live-card updates are not (only
   "Reply complete" when the formatted reply replaces it). An ask card is announced when it appears,
   without taking focus from the box.
2. Everything is reachable by keyboard in a sensible order; every control has a visible label or an
   accessible name; every item that folds (a message, a long tool output, a single item under Collapse all)
   opens and closes with Enter or Space and reports its state.
3. Text and controls meet WCAG AA contrast in the dashboard's light and dark themes; motion is reduced
   when the system asks for it.
4. At 390×844 with touch: no sideways scrolling of the page (wide code and diffs scroll inside their own
   box); the box, Stop and the Conversation | Terminal switch are reachable with the on-screen keyboard
   up; buttons are at least 44 px high.

### R15. Other harnesses

Nothing is built for any harness other than Claude Code. A harness gets a view only after it has been
checked, in its own issue, for three things: (1) a record of the conversation, a session file it writes
or an event stream; (2) a way to see and answer approvals and questions from outside, a hook or a
protocol, and whether its own dialog stays usable while one is held (Claude Code's does on
PermissionRequest, not on PreToolUse); (3) its turn state, which Tower already gets per harness for
agent state. A harness with (1) and (3) but not (2) can have a read-only view with its approvals in the
terminal. The page's item model, cards, input box and message parsing are harness-neutral (the message frames
are Tower's); the per-harness part is the parser, the approval channel and its contract check.

### Not in this project

Wrapping any harness other than Claude Code; replacing the terminal for shells; changing how messages are
delivered; the VS Code terminal; making the view the default (R2.3).

## Success Criteria

Each criterion names its step. The owner decided C1 as Option B: this project's acceptance is the [S1]
criteria; the others are the starting acceptance of the issues that carry steps 2–4.

Each is also marked **(auto)** or **(evidence)**. *(auto)* criteria run in the test suites and CI, on
fixtures, captured screens and stubs, with no model and no sign-in. *(evidence)* criteria need a real
Claude Code session on a person's own sign-in: the builder runs them on a scratch Tower (Constraints),
with `--model haiku` and a handful of turns, and records the results in the review's evidence. They
never run in CI.

**Step 1: read the conversation**

- [ ] SC1.1 [S1] (auto) **Off by default, and off means today.** With no setting row, a Playwright run of
      the dashboard shows no switch, opens no conversation stream, and makes no request beyond reading
      the setting once; Tower reads no record and no mirror for the view (asserted by counters in a
      Tower test).
- [ ] SC1.2 [S1] (auto) **One setting, held by Tower.** Turned on from a page of one workspace, it applies
      within 2 s without a reload in a second browser context showing **another workspace**; it is a row
      in `owner_settings`; no `.codev/config.json` or `~/.codev/config.json` is written (asserted
      unchanged).
- [ ] SC1.3 [S1] (auto) **Per-tab switch** remembered per device and per Tower path; switching both ways
      keeps the terminal's screen and the conversation's scroll position; a page in Conversation mode
      resizes the PTY never, and switching to Terminal at most once (asserted by Tower's resize count;
      amended with R2.6, 2026-12-10).
- [ ] SC1.4 [S1] (auto) **Only Claude Code agents.** A Claude Code architect, a second architect and a
      builder get the view; a shell and an agent on another harness get no switch.
- [ ] SC1.5 [S1] (auto) **Nothing beyond the allowlist leaves Tower.** A fixture record holding every entry
      type of R4.1's list, an `isMeta` entry, `system-reminder` sections in a prompt and in a tool result
      (well formed, nested, unterminated, and a stray closing tag), unknown fields and blocks, each
      carrying a distinct marker string, is streamed and paged in full: no marker string appears in any
      byte Tower sends, every conversation item does, the malformed reminder cases are withheld whole,
      and each cut value is marked with its size.
- [ ] SC1.6 [S1] (auto) **Messages, present and closed by default.** On a fixture with three `afx` messages, a
      task notification and an outgoing `afx send`, each is present as one closed line with its sender or
      recipient (and Tower's verdict for the send); a click opens it to the whole message and closes it
      again; Hide messages is off by default and, when turned on, removes every message item and its gap, shows
      the count, is remembered per device, and keeps the agent's replies.
- [ ] SC1.7 [S1] (auto) **Renderers and markdown.** Each tool of R5.5 is present as one closed line with the
      tool and its primary argument, and a failed call's line is marked as an error; opened, each renders
      from fixture calls (Edit as a diff, Bash with its output, Read with path and range, an unknown tool
      by name and argument); inside an opened item a 21-line output shows 20 lines and "Show all (1 more
      line)", and a 20-line one shows whole; recorded agent text renders as markdown (headings, lists,
      tables, code and links); raw HTML shows as text; a `javascript:` link is not a link; a markdown
      image is a link and is not fetched.
- [ ] SC1.8 [S1] (auto) **Long sessions.** A 50 MB fixture record opens with its latest 300 items drawn
      within 2 s on a local Tower, with at most 1 MB transferred before first paint; "Show earlier" pages
      back to the start; following the bottom and the "New below" rule hold.
- [ ] SC1.9 [S1] (evidence) **Sessions follow.** `/clear` typed in the terminal of a real session on a
      scratch Tower moves the view to the new session, with a divider, within 2 s.
- [ ] SC1.10 [S1] (auto) **The live card shows the reply.** Against PTY captures of real long replies
      (recorded once on a scratch Tower with fixture prompts and committed as captures) replayed into a
      Tower session, the card's text equals the start of the reply's text, normalised, at every reading;
      wrapped rows are joined and kept breaks kept; a reply longer than the mirror's 1,000 rows keeps its
      start; a markdown table in the reply is kept; a reading that does not continue the held text (a
      forced redraw) adds nothing and sets the closing line, and no text is ever added after it.
- [ ] SC1.11 [S1] (auto) **The live card leaks nothing else.** Captures with marker strings in the spinner
      line, the status line, the composer, a queued line, a dialog, a mid-turn message and the rows above the
      turn's mark, and an alternate-screen capture with marker strings on every row: no marker string
      appears in any `live` event, and the alternate-screen capture gives only the fallback.
- [ ] SC1.12 [S1] (auto) **The fallback stands alone.** With extraction turned off (a test switch), a long
      reply shows "Claude Code is writing", elapsed time updated at least every second, the token count
      when the status line parses (and none when a capture's status line is altered), and Open terminal,
      which switches the tab. A mirror seeded mid-turn (no turn mark) gives the fallback.
- [ ] SC1.13 [S1] (auto) **The swap does not jump.** At 1280×800 and at 390×844 (touch), for a reader
      following the bottom, a reader above the card and a reader in the middle of the card: after the
      swap, the bottom is kept, the first visible item has not moved, and the paragraph at the top of the
      screen is within one line of where it was.
- [ ] SC1.14 [S1] (evidence) **Live latency, real session.** On a scratch Tower with a real Claude Code
      session (`--model haiku`), the card shows a long reply's first words within 1.5 s of the terminal
      painting them, and the formatted reply replaces it within 1 s of the record receiving it.
- [ ] SC1.15 [S1] (auto for the cards from fixtures; evidence for the real session) **Start-up, waiting
      asks, queued lines.** Before any record the start-up card shows; a permission waiting in the
      terminal shows its card with tool and summary within 1 s of the served state; a line queued at the
      terminal mid-turn shows as Queued and goes on dequeue, and popAll removes it with its note.
- [ ] SC1.16 [S1] (auto) **Through the prefix.** Every step-1 browser test above that needs a page also
      passes through the prefix stand-in, with zero requests outside `/t/<tower>/` and zero
      content-policy violations, live card included.
- [ ] SC1.17 [S1] (auto) **Fit check and record edge cases.** A fixture with an unknown entry type draws
      normally; one with an unknown block draws a "Shown only in the terminal" item; one with a misshapen
      conversation entry switches the tab to the terminal with the banner, and Tower logs one warning for
      it, without text. A record read mid-line waits for the line's end; a complete non-JSON line is
      skipped and counted; a file truncated, and one replaced, give `reset` and a new window with no
      duplicate items; a stale cursor gets `409`; a `record` path outside `<Claude home>/projects/`, or
      reaching it through a symbolic link that leads outside, is ignored.
- [ ] SC1.18 [S1] (auto) **Accessibility.** No serious or critical axe-core violations in the conversation
      view (light and dark); every control reachable and operable by keyboard; the log and live regions
      are announced as R14.1 says (asserted on roles and live attributes).
- [ ] SC1.19 [S1] (auto) **Phone.** At 390×844 (touch) no horizontal page scroll with a wide diff, a wide
      table and a long command in view; the switch and Open terminal are reachable.
- [ ] SC1.20 [S1] (evidence) **Release contract check, step-1 items**, run against the current Claude
      Code; its report is in the review.
- [ ] SC1.21 [S1] (auto) Existing unit, Tower and Playwright suites pass; `npm run build` and `npm test`
      green.
- [ ] SC1.22 [S1] (auto) **Reconnecting.** The conversation stream, dropped mid-session through a delay
      proxy while entries and a live card arrive, reconnects by cursor with no item lost or drawn twice;
      the live card resumes whole; a page with ten Conversation tabs holds at most one conversation
      stream.
- [ ] SC1.23 [S1] (auto) **Defaults per item kind, and Expand all / Collapse all.** On a fixture holding
      one item of every kind in R5.14's table, each is drawn open or closed exactly as the table says;
      "Expand all" opens every item; "Collapse all" closes every item the table lets close (the agent's
      replies to their first line) and leaves the person's prompts, asks, the live card and errors open;
      "Default" restores the table; the position is remembered per device across a reload; a single item
      opens and closes by itself in every position.
- [ ] SC1.24 [S1] (auto) **One column, the person on the left.** In Playwright at 1280×800 and 390×844, in
      light and dark themes: every item's left edge is at the same x (within 1 px) and none is
      right-aligned; the person's prompts have a background colour different from the agent's text and
      from messages, each of the three distinct; text on each meets WCAG AA contrast (4.5:1); a person's
      prompt has an accessible name starting "You"; a fixture `afx` message recorded as
      `origin.kind: human` is drawn with a message's look, not the person's.
- [ ] SC1.25 [S1] (auto) **The teamwork word.** While a fixture agent state is `working`, the state line
      shows a word from R7.1's list and the elapsed time; across re-renders, a reconnect and a second
      page, the same turn keeps the same word; a new turn start may change it; the accessible name reads
      "Working"; `needs-input` and `idle` show their plain words.
- [ ] SC1.26 [S1] (evidence) **Screenshots through the prefix.** Step 1's PR carries screenshots of the view
      at desktop width (1280×800) and phone width (390×844), taken through the prefix stand-in, light and
      dark, with invented text only (fixture conversations; no real session, path or account).
- [ ] SC1.27 [S1] (evidence) **One live-card run on a large model.** On a scratch Tower, one long reply on a
      large model (`--model opus`, on the command line, never `/model`): the card's first words and the
      swap timed against the terminal, recorded in the review with the model, word count and build.
- [ ] SC1.28 [S1] (evidence) **A scratch Tower for the owner.** Before he decides on step 1's PR, a scratch
      Tower runs the PR's build on a local port of its own (never 4100, its own state directory), with
      the view on and a fixture workspace, and the architect is told how to open it.

**Step 2: type and answer**

- [ ] SC2.1 [S2] (auto) Every key rule of R8.2, including IME composition, Up/Down at the first and last
      line, Enter and Esc on an empty box, and Ctrl+C never sent.
- [ ] SC2.2 [S2] (auto) History and draft: caps, expiry, never-kept rules (each credential pattern with a
      match and a near miss, leading space) for history and draft, both clear actions touching only the
      prefix, and storage failing, all against real browser storage.
- [ ] SC2.3 [S2] (auto) Delivery: a line never interleaves with a delivery's text and Enter (both orders,
      controlled clocks); a lock held past 2 s gives `busy` and writes nothing, never an unserialized
      write; an operator behind a line keeps its ceiling; a delivery declines while a line is queued or
      writing; framing as R8.6; the line counts as typing and fires `submit` after release; a second
      pending `line` is rejected; against captured screens, a composer holding text gives
      `composer-busy` and a dialog on screen gives `not-ready`, both writing nothing.
- [ ] SC2.4 [S2] (auto) Line text is never logged or stored by Tower (asserted over its logs and
      `global.db`).
- [ ] SC2.5 [S2] (auto) Disconnected: through a delay proxy's reset drop, every key typed stays in the box,
      the draft survives a reload, and nothing reaches the terminal on reconnect until a fresh Enter;
      against a Tower without support, the box refuses to send, decided by `ping`/`pong` order.
- [ ] SC2.6 [S2] (evidence) Key to paint in the box: median ≤ 34 ms and p95 ≤ 50 ms at 0 and 300 ms of added
      one-way delay (headless Chromium, real keyboard events), recorded in the review.
- [ ] SC2.7 [S2] (evidence) A line sent while the agent works shows as Sent, then Queued from the record,
      then as the prompt when it runs; a line not taken in 3 s offers "Press Enter in the terminal".
- [ ] SC2.16 [S2] (auto) "Sent" is visible within 1 s of Tower's `written` (asserted in Playwright against
      a stub Tower, at 0 and 300 ms of added one-way delay measured from the `written` frame's arrival).
- [ ] SC2.8 [S2] (evidence) Stop: interrupts a real turn; stopped before any output, the line comes back to
      the box and the page says Claude Code's input box holds it; **Clear it** empties Claude Code's input
      box; a line sent before clearing is refused with `composer-busy`; Tower never clears the box without
      the person's action.
- [ ] SC2.9 [S2] (evidence; dropped if #2128 is fixed separately) After an interrupt with and without
      output, the served state leaves `working` within 2 s.
- [ ] SC2.10 [S2] (evidence) Asks: a permission allowed from the page runs; denied with a note, the note
      reaches the agent; a question answered from the page (single and multiple choice, and Other) is
      taken; a plan approved and a plan kept in planning with feedback.
- [ ] SC2.11 [S2] (evidence) Arbitration: answered in the terminal first, the page's card shows "Answered in
      the terminal" within 2 s and the hook has returned; Esc at the terminal mid-hold shows "Cancelled";
      with two pages, one answer wins and the other card says "Answered elsewhere"; with the setting off,
      the hook returns within 0.5 s and the terminal is as today.
- [ ] SC2.12 [S2] (auto) The reporter's async path still never prints (Spec 1595's test kept); the ask path
      prints only a decision Tower returned, and nothing on every failure listed in R9.2 (unit tests of
      the script).
- [ ] SC2.13 [S2] (auto) The ask broker, against stubs and captured screens: the ask's own async
      `needs-input` report, `tool-activity` and `Notification` never release it; a record result with the
      same tool and input releases only the oldest matching ask; turn end releases every ask of that
      session; two concurrent asks settle independently; a screen with no dialog markers 2 s into a hold
      releases it (whatever else the screen shows), and three such releases in a row stop holding for
      that version; an ask with cut input offers only Deny and Open terminal.
- [ ] SC2.14 [S2] (auto) The menu-command guard and the `/` and `@` hint.
- [ ] SC2.15 [S2] (auto, with the contract check as evidence) Every step-2 browser test also passes through
      the prefix stand-in; the release contract check covers the step-2 items of R11.1.

**Step 3**

- [ ] SC3.1 [S3] (evidence) An image pasted in the box is attached by Claude Code (the record holds an image
      block and the reply describes it).
- [ ] SC3.2 [S3] (evidence) The mode button cycles the mode and its label follows within 1 s.
- [ ] SC3.3 [S3] (auto) A sub-agent card opens the sub-agent's own steps through the allowlist, paged.
- [ ] SC3.4 [S3] (auto) The Machine Manager's pane offers the view once it reports with its own identity,
      through the prefix stand-in too.

**Step 4**

- [ ] SC4.1 [S4] (auto) A version absent from the recorded results starts the check, once per version; a run
      that could not complete is retried the next day; a failing item files one issue naming the version
      and items, or comments on the open one with that title; a failure to file is logged and retried the
      next day (all against stand-ins for `claude --version` and the issue tracker).

## Constraints

- **Settled by the owner (issue #2136, "The chosen design", not to be re-decided):**
  - **Candidate (a):** Claude Code keeps running, unmodified, in its terminal on the person's own
    sign-in. The view reads the session record Claude Code already writes, and uses Claude Code's hooks
    to show and answer permission prompts, questions and plans. The terminal stays one click away and is
    the fallback for anything the view cannot draw.
  - Not `claude -p` and not the Agent SDK (the write-up says why).
  - Message delivery, the render gate, interrupt, refresh, attach, resume, shellper and VS Code are
    untouched.
  - The server passes the page only an allowlist of conversation entries and fields; anything unknown
    is dropped.
- **The issue has no Baked Decisions section**; the list above is honoured as one. Where this spec goes
  beyond the experiment (asks held at PermissionRequest only, held whether or not a page watches; the
  start-up card and live card in step 1; the contract check growing with each step), the requirement
  says why.
- **The owner's requirements (relayed 2026-12-09 03:17 UTC; the second corrected at his ruling, 03:21
  UTC):** markdown is required (R5.4); everything is present, and what is not critical to him is drawn
  closed, "our messages" (messages between agents) first among them (R5.14's table); a teamwork word shows his
  message was taken (R7.1, R8.8); his inputs inline on the left with their own background, one column
  (R5.12).
- **Terminology (the owner's ruling, 2026-12-09, relayed by the architect at 03:28 UTC):** communication
  between agents is called **messages**, never mail, in every label and sentence a person reads and in
  this spec's own prose; storage keys and wire names not yet shipped follow it (`hideMessages`). Names
  already in the code (the mailbox module, `afx inbox`) stay as they are; how far to rename those is a
  separate decision. Passages quoted from the issue use the ruling's word.
- **The owner's ruling (main-174, 2026-12-09):** approve, as Option B (C1), with the architect's two
  additions: the skip-permissions measurement as step 2's first task (R9.0), and step 1's PR evidence
  (SC1.26–SC1.28).
- **Architect's rulings on this spec (2026-12-08):** the Machine Manager is covered in step 3 once it has
  a reporter identity, and until then its pane says nothing about a missing view; one setting held by
  Tower, never in a workspace's committed config, plus a per-tab switch per device, off by default;
  #2128 fixed in step 2 only if not fixed first; each step releasable, with the mapping onto porch put
  to the owner (C1).
- **Mailbox rules (arch-critical).** Message writers go through mailbox, gate and per-terminal lock; the
  person's typing does not go through the mailbox. A line from the box is the person's typing that also
  takes the per-terminal lock as a leaf (R8.6); the lock order per-agent → per-terminal is unchanged;
  operator actions keep their semantics.
- **Spec 1595's reporter guarantee** holds for its async path; the new ask path is a separate entry in
  the same file that prints only a decision a person made (R9.2).
- **Server/client isolation (#1189).** New wire types live in the shared types package; Tower's code and
  the page's code never import each other.
- **Codev Cloud** (R12): relative paths, the existing SSE transport, its content policy (no `eval`).
- **Tests never touch the live Tower** (port 4100, `~/.agent-farm`). Any Tower a test needs is a scratch
  one with its own HOME, state directory, socket directory and port; a real Claude Code session in a test
  runs on the person's own sign-in with the model fixed by `--model` on its command line, **never
  `/model`** (it saves a default for the whole machine), and nothing under `~/.claude` is edited or
  deleted by the test.
- **No screenshots, fixtures or logs** with this machine's paths, account names or real conversations in
  the PR, issues or committed files; fixtures use invented text.
- **Browsers:** current Chromium, Safari (iOS and macOS) and Firefox.
- **No new native dependencies.** A markdown library may be added if it needs no `eval` and renders
  without raw HTML.

## Assumptions

- Claude Code 2.1.340's behaviour, as measured, holds for the versions the view first ships against;
  every later change is caught by R11's checks.
- The person runs Claude Code on their own subscription or key; the view adds no automated access of its
  own (experiment 2122, question 2).
- Codev Cloud passes server-sent events through unbuffered, as it does today for Tower's event stream.
- The page and Tower are the same version in normal use, since Tower serves the page; R8.9 and the
  `hello` event's `protocol` cover a stale cached page.
- A Tower serves one person; "per person" therefore means per Tower.

## Solution Approaches

### Where the conversation comes from

**(a) The record plus hooks, the terminal unchanged** — the owner's choice (Constraints). Not
re-opened.

### What the page shows while a reply is written

**Approach 1: the live card from Tower's screen mirror, with a fallback (recommended).** Tower already
mirrors every byte into a headless terminal for the render gate; reading the reply region from it is
cheap, needs no page-side terminal, works for any page size, and stays on the existing stream.
- Pros: the person sees the reply as it is written; works through Codev Cloud; independent of the page's
  own xterm.
- Cons: reads Claude Code's screen, which is undocumented and changes; hence R6.6's confidence rules,
  the fallback as a floor, and R11's checks.

**Approach 2: read the page's own hidden xterm buffer.** No Tower change, but the page's terminal can
have a different size from the PTY (wrapping garbles), it requires xterm on the page, and it would be
untestable without a browser.

**Approach 3: show only the fallback** (elapsed time, tokens). Robust and simple, but the owner's
question is about waiting 35–80 s; seeing the words arrive is the point. Kept as the floor.

**Approach 4: run Claude Code headless with streamed output** (`claude -p --output-format stream-json`).
Streams text, but is ruled out by the chosen design.

### Where an ask is held

**Approach 1: hold at PermissionRequest only, for every ask while the setting is on (recommended).**
Measured: the terminal's own dialog is drawn during the hold, either side can answer, a late decision is
ignored, Esc ends the hook. Nobody at the terminal is ever blocked, and a page opened late can still
answer.

**Approach 2: hold at PreToolUse for questions and PermissionRequest for the rest, only while a page
watches (the prototype).** Measured: the PreToolUse hold hides the question from the terminal, and an
undecided PreToolUse sends the question round again on PermissionRequest. It blocks the terminal and
needs a notion of "watching" (visibility, presence, a stale page) that Approach 1 does not.

### Where the setting is held

**In `global.db` (recommended, and the architect's ruling):** Tower's own state, written only by Tower,
survives restarts, follows the person across devices. **`~/.codev/config.json`:** hand-edited, so Tower
writing it risks clobbering a person's edits. **The browser's storage:** per device, contrary to "one
setting per person".

### How the steps map onto porch (decided: Option B, C1)

**Option A: one project, a PR per step.** Porch records each PR (`pr_history`); steps 1–3 would merge
on the owner's word outside porch's `pr` gate and without the review phase's 3-way review; the gate and
review come once, at the end. One builder carries context across steps.

**Option B: this project is step 1; steps 2, 3, 4 are their own issues citing this spec (recommended,
and chosen by the owner on 2026-12-09: #2141, #2142, #2143).**
Each step gets the full protocol (its own plan, its own 3-way PR review, its own `pr` gate). Step 1 is
used for real while step 2 is planned, and what is learned shapes step 2's plan. The cost is a new
builder's context per step, which this spec and the thread file carry.

## Open Questions

### Critical (blocks progress), decided

- **C1. How the steps map onto projects. Decided by the owner at spec-approval, 2026-12-09: Option B.**
  This project builds step 1; step 2 is #2141, step 3 is #2142, step 4 is #2143, each citing this spec.
  The requirements for steps 2–4 stay in this spec as the
  starting contract for their issues, which settles now what step 1 must leave room for (the wire
  contract, the reporter's shape, the setting); each later issue's own spec may refine them, citing
  this one, with what step 1 taught.

### Important (shapes design), decided here and approved with the spec

1. **Asks are held whether or not a page watches** (R9.3). Decided on the measurement that the terminal's
   dialog stays usable; the alternative, holding only while a page watches, gives up the late-opened
   phone page and gains nothing measurable.
2. **Hold limit 30 minutes** (R9.4). Long, because a hold blocks nothing; a limit exists only so a
   forgotten ask does not stay live on a page for days.
3. **System reminders are stripped, not drawn** (R4.4). The prototype drew them as closed message cards; the
   terminal never shows them, and they can carry loaded instructions.
4. **The step-4 automation runs on a maintainer's machine** (R11.4), spending a handful of `haiku` turns
   of that person's subscription per Claude Code release. The owner may prefer it run by hand only.
5. **Enter on an empty box sends nothing** (R8.2), unlike the prototype; the "Press Enter in the
   terminal" button (R8.11) is the explicit way.

### Nice-to-know

1. Whether a reply interrupted mid-stream is recorded at all (R6.9 covers both); the contract check will
   say.
2. Whether Claude Code offers a full-screen (alternate screen) mode that some people turn on; R6.2 covers
   it, and the check can measure it.
3. When the default should become on (R2.3): after step 1 has been used for real.

## Test Scenarios

**Tower, unit level:** the allowlist over the marker fixture (SC1.5), including `isMeta`, system
reminders in prompts and tool results (well formed, nested, unterminated, stray), unknown types, fields
and blocks, cut limits and their marks; the record reader (initial window from the end of a 50 MB file,
tailing, a read ending mid-line, a complete non-JSON line, a file that shrinks or is replaced with
`reset`, stale cursors, resuming by cursor, `/clear` switching sessions, the `record` field's
containment check with symbolic links, and the discovery fallback); the fit check's three outcomes; the
setting route and its broadcast; the live-card extractor over captured screens (the turn's mark, the
bullet found below it, tool labels and Claude Code's own labels skipped, boundary rows, a markdown table
kept, unwrapping, the held text continued by overlap, a non-continuing reading adding nothing, the
64 KiB cap, the alternate screen and an unmarked mirror giving the fallback, marker strings on every
non-reply row, the fallback's status parsing and its absence); [S2] line delivery under the lock (both
orders, `busy` at 2 s, no unserialized write, operator ceiling, delivery declining, framing, input
signal and `submit`, one line per connection, `composer-busy` and `not-ready` from captured screens, no
text in logs); the hand-back report after a Stop (composer holds the page's line → `handedBack`;
holds other text → `composerBusy` only; never a write); the ask broker (SC2.13; settle once; page,
terminal, cancel, limit, Tower stop; 409 after settle; setting off returns at once); the reporter script
in ask mode against a stub Tower (decision printed only on a valid reply; nothing on each failure; input
cut and marked) and in async mode (never prints).

**Page, unit level:** the item model from fixture entries (message ids spanning entries, origins, every
item kind of R5.1), message parsing (the frame, task notifications, outgoing sends with verdicts), Hide
messages, markdown safety (raw HTML, link schemes, images), each tool renderer and the 20-line size fold,
Collapse all, the teamwork word's choice (stable per turn, the same on every page), queued-line bookkeeping
(enqueue, dequeue, popAll, a page's own Sent line), the swap anchoring logic; [S2] every key of R8.2,
storage caps, expiry and never-kept patterns, clear actions, storage failure, the result handling of
R8.8.

**Browser (Playwright), dashboard fixture with a stub stream:** setting off → nothing new; the switch and
its memory; every item drawn; Hide messages; long-session paging and follow-bottom; the live card and the
swap at desktop and phone sizes with the three reader positions; the fallback alone; the misfit banner;
accessibility (axe-core) and the phone layout; all of it again through the prefix stand-in.

**Browser against a scratch Tower and a real Claude Code (`--model haiku`, a handful of turns):** the
conversation of a real turn with tool calls; `/clear`; a long reply with the live card's latency
(SC1.14); a line queued at the terminal; a permission waiting in the terminal; through the prefix
stand-in. [S2] a line typed and run; Stop before and after output; asks allowed, denied, answered,
approved from the page; answered at the terminal first; Esc mid-hold; two pages; the setting off.

**Release contract check:** the scripted session of R11.3, per step's items, run before release.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A Claude Code update changes the record's format | High over time | Medium | Runtime fit check falls back to the terminal and says so (R11.2); release contract check per Codev release and, from step 4, per Claude Code release (R11.3–R11.4) |
| A Claude Code update stops drawing the dialog during a PermissionRequest hold, so holding blocks the terminal | Low | High | Release check asserts it; at runtime a hold whose dialog is not on screen is released 2 s in, whatever else the screen shows, and holding stops for that version after three (R9.6) |
| The live card shows something that is not the reply | Medium | Medium | Region and confidence rules (R6.3, R6.6); marker-string tests on every other row (SC1.11); plain text only; fallback when unsure |
| The live card shows a reply with a missing middle | Low | High (misleads) | Tower holds the text and only extends it by overlap; a reading that does not continue it adds nothing (R6.4); no text from the alternate screen or an unmarked mirror (R6.2) |
| A line lands while Claude Code redraws its input box, and Enter is lost | Low | Low | The composer check before writing (R8.6); "Claude Code has not taken this line yet" with "Press Enter in the terminal" (R8.11) |
| Something private in the record reaches the page | Low | High | Allowlist, not filter (R4); marker fixture over every byte sent (SC1.5); system reminders stripped |
| The swap jumps a reader's place, worst on a phone | Medium | Medium | Anchoring rules and their measurement at two sizes (R6.8, SC1.13) |
| Large records make the view slow | Medium | Medium | Read from the end; 300-item windows; one shared reader per record (R3.3, R5.11) |
| A line from the box splits a delivery | Low | High | Per-terminal lock with wait-then-abandon; tests in both orders (R8.6, SC2.3) |
| A stale or second page answers an ask the person meant to answer in the terminal | Low | Medium | Either side may answer; first wins; the card shows the recorded outcome and where it was answered (R9.4–R9.5) |
| Page and Tower versions differ (stale cached page) | Very low | Medium | `hello.protocol`; no `line` before Tower confirms (R8.9) |
| Codev Cloud buffers the stream | Low | High | Same transport as the event stream already used through the cloud (R12.2); prefix tests (SC1.16) |
| A line merges with text left in Claude Code's input box (an early interrupt's hand-back, or someone typing at the terminal) | Medium | Medium | Lines are written only into an empty input box (R8.6); clearing it is the person's explicit action, never Tower's (R7.3); tested (SC2.3, SC2.8) |

## References

- Issue #2136 (this project); issue #2122 and its write-up `codev/experiments/2122-chat-wrapper/notes.md`
  on branch `builder/experiment-2122` (questions 1, 3, 4, 6, 7 and the Recommendation)
- Issue #2120 and its held spec `codev/specs/2120-local-input-line-for-tower-s-w.md` on branch
  `builder/spir-2120` (R2–R6 carried over in R8)
- Measurements for this spec: `codev/experiments/2136-conversation-view-measurements/` (runs 1–4)
- Issue #2128 (state after an interrupt); Issue #2066 (record directory encoding); Issue #2083 (harness
  identification); Issue #1361 (mirror seeded torn)
- Spec 1595 (lifecycle reporter, agent state); Spec 1313, #1365, #1664 (mailbox, render gate, submit lock);
  Spec 2093 (owner live input); Spec 2041 (Machine Manager, prefix stand-in); Spec 653 (several PRs per
  project)
- Claude Code hooks reference (`transcript_path`, PermissionRequest and PreToolUse decisions), quoted in
  experiment 2122's `results/docs-quotes.md`
