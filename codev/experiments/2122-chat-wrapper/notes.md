# Experiment 2122: A wrapper around the agent terminal (the conversation drawn by the page), for Claude Code

**Status**: Complete (awaiting the experiment-complete gate) · **Date**: 2026-12-08

Brief: GitHub issue #2122 (seven questions, a prototype, four rules, and a closing recommendation
between exactly two roads). Harness in scope: **Claude Code only**.

## Goal

**Question.** How hard is it to stop showing an agent's raw terminal in Tower's dashboard and show
a **wrapper** instead (the conversation drawn by the page, with the page's own input, the terminal
behind it only as a fallback), for Claude Code? The answer serves a decision between two roads:
**(1) wrap fully**, or **(2) leave the terminal and patch it**.

**Candidates** (from the issue), for where the conversation comes from:

- **(a)** the terminal app stays as it is in its PTY; the page draws from what Claude Code already
  records and reports: the session transcript file (`~/.claude/projects/<cwd>/<session>.jsonl`)
  and the lifecycle hooks Tower already installs;
- **(b)** Claude Code run headless, structured both ways (`claude -p --input-format stream-json
  --output-format stream-json`), no terminal app;
- **(c)** the Claude Agent SDK.

### Hypotheses (written before anything was built, run or measured)

These are predictions. Each one has a criterion that can fail, scored in Results without changing
the criterion.

- **H1, completeness of (a).** For a scripted session, the transcript file holds every element the
  terminal app shows: the person's prompts, assistant text, tool calls with their input, tool
  results, sub-agent work, and the inter-agent messages delivered into the session; it does **not**
  hold assistant text as it streams (a text block appears only once it is complete). Thinking is
  present in some form (whole or summarised). The hooks add what the transcript lacks: that a
  permission prompt or question is on screen right now, and when a turn ends.
- **H2, lateness of (a).** Each element appears in the transcript no more than **1 s** after the
  terminal app first paints it (median ≤ 0.5 s, worst ≤ 1 s, over the elements of the scripted
  session), **except** assistant text, which the transcript gets only when its block is complete:
  its lateness is about the time the block took to stream.
- **H3, completeness of (b).** Headless stream-json with partial messages streams assistant text
  as it is generated (first text visible earlier than in (a) by most of the block's duration),
  plus tool calls, tool results, thinking and sub-agent messages; permission prompts and questions
  reach the host as structured requests it can answer itself.
- **H4, sign-in.** (a) and (b) both complete a turn on a subscription sign-in with no API key in
  the environment, and nothing in Anthropic's published Claude Code documentation forbids either
  when the person runs their own unmodified `claude`. (c) is steered by the documentation to API
  keys and is dropped as a production road (architect's ruling: paper only unless text allows it).
- **H5, interactive (a).** Of the twelve interactive items in question 3, the wrapper over (a)
  handles **at least six itself** (no terminal needed): permission prompts, the question tool,
  plan approval, Esc to interrupt, input queued while the agent works, and `/clear` `/compact`
  and model and mode switches typed as commands. It must fall back to the terminal for slash-
  command menus, the `@` file picker, image paste, and the trust and sign-in screens.
- **H6, mail.** On a fixture session, inter-agent mail (afx messages, task notifications, system
  reminders) takes at least **30%** of the conversation's rendered height in the terminal today,
  and at most **10%** in the wrapper, where each item is one closed line that opens on demand.
  No change to the mailbox, the render gate or the per-terminal lock is needed for (a).
- **H7, input.** The typing experiment's input box (#2116, candidate A) carries over: every key
  paints locally, a draft survives a reload and a dropped connection, and nothing is sent without
  a fresh Enter.
- **H8, the prototype.** Candidate (a) can be carried to the issue's bar behind `?view=chat` in
  **at most 1,500 lines** of prototype code (client and server together): a real turn with tool
  calls, a permission prompt answered from the wrapper, a question answered, an interrupt, a
  collapsed afx message opened, a switch to the raw terminal and back with nothing lost, and a
  phone-sized viewport (390 × 844) with no sideways scrolling.

Prior, stated now so it can be overturned: the expected recommendation is road (1) with candidate
(a) first, for Claude Code only, because (a) leaves every terminal-dependent path (mailbox, gate,
interrupt, attach, resume, shellper) as it is.

### Success criteria → verdicts

| Verdict | Requires |
|---|---|
| (a) is complete enough | H1 holds for every element kind except streaming text |
| (a) is timely enough | H2's bounds hold |
| (b) streams | H3 holds: text deltas arrive before the block completes, prompts arrive as requests |
| Sign-in | H4 holds for (a) and (b) on the subscription sign-in, quoted from current docs |
| Wrapper handles the interactive surface | H5: ≥ 6 of 12 items handled without the terminal |
| Mail collapses | H6: ≥ 30% today, ≤ 10% in the wrapper, mailbox untouched |
| Input carries over | H7: all three checks pass in a real browser |
| Prototype in budget | H8: every listed behaviour shown, ≤ 1,500 lines |

A bound missed in any measured case fails that verdict; the write-up then says where.

### Definitions (fixed now)

- **Element**: one user prompt, one assistant text block, one thinking block, one tool call, one
  tool result, one delivered inter-agent message.
- **First paint** (for H2): the first moment the terminal app's screen, as an `@xterm/headless`
  emulator rebuilds it from the PTY bytes, contains a distinctive substring of the element (the
  tool's argument, the text's first 24 visible characters). Transcript time: when a watcher on the
  file first reads the line holding the element.
- **Rendered height** (for H6): today, the rows the element occupies in the terminal's buffer once
  the session is over; in the wrapper, the CSS pixel height of its card, closed, over the
  conversation's total height. Both on the same fixture and the same viewport width.
- **Handles itself** (for H5): the person sees the item in the wrapper and can complete it without
  opening the raw terminal; a keystroke the wrapper sends into the PTY on their behalf counts.

## Scope

In: the issue's seven questions; candidate (a) as a flagged prototype on this branch; (a) and (b)
measured on the same scripted session; (c) on paper (sign-in and terms) and only probed far enough
to say what it adds over (b).

Out: Codex and Gemini's CLI (paper only, for question 7); shipping anything; load; any real
conversation, account name, machine path, usage or quota figure in a fixture, screenshot or log.

## Approach

Everything ran against a **scratch Tower** (`harness/scratch-tower.sh`, port 14320): its own home
directory, state directory, socket directory and ports, the Machine Manager off (the setting is
still called `siteManager` until #2126 lands), remote messaging off, and a stop that waits for
every process to exit. The live Tower was never stopped, restarted or touched.

Claude Code itself runs on the person's real home directory, because that is where its sign-in
lives (under a scratch home it reports itself signed out). It is the person's own unmodified
binary, launched by the scratch Tower in a scratch workspace with `--model haiku`,
`--setting-sources project,local` and the auto-updater off. Its hooks are in the scratch
workspace's own `.claude/settings.json` and report to port 14320 only. Nothing of the experiment's
edits, moves, links or deletes anything under `~/.claude`. It reads only the fixture sessions'
transcripts, in the scratch workspace's own folder there, as candidate (a) does by design. Claude
Code writes those transcripts as it always does; they are listed at the end for the owner.

1. **Question 1, candidate (a).** `harness/probe-a.mjs` drives the scratch architect through three
   scripted turns over Tower's terminal websocket. The turns cover reads, a shell command with a
   permission prompt, a sub-agent, and the question tool. It rebuilds the screen in
   `@xterm/headless` and records each screen with its time. It also tails the transcript file and
   records the moment each line arrives. `harness/analyze-a.mjs` pairs each transcript element with
   its first paint on screen.
2. **Question 1, candidate (b).** `harness/probe-b.mjs` runs the same three turns headless:
   `claude -p --input-format stream-json --output-format stream-json --verbose
   --include-partial-messages`. It runs once without a permission prompt tool, and once with
   `--permission-prompt-tool stdio` (turns 1 and 3 only). It records event types and timings, never
   the text.
3. **The prototype**, behind `?view=chat`, is driven in headless Chromium by
   `harness/e2e-chat.mjs`. The browser connects through the typing experiment's delay proxy, so the
   connection can really be dropped. Every screenshot goes through a mask that covers terminal rows
   that could show the account, and home-directory paths.
4. **Question 4, mail.** `harness/mail-fixture.mjs` runs a mail-heavy session in the scratch
   architect: a background task, three `afx` messages sent through Tower's real send route, and the
   task's notification. It counts the terminal rows each item takes. Then
   `harness/measure-mail-wrapper.mjs` opens the same session in the chat view and measures the card
   heights.
5. **Question 2 (sign-in) and the paper parts of 6 and 7**: the documentation was read live on
   2026-12-08 and quoted verbatim in `results/docs-quotes.md`. Tower's code was read for what
   depends on the terminal app.

**Model use.** Every model turn was Haiku, and sessions ran one at a time.

| Run | Model turns |
|---|---|
| probe-a (run twice; the first run's results were lost to a harness fault) | 6 |
| probe-b (3 turns, then 2 with the prompt tool) | 5 |
| Browser checks, run 1 (permission, question, plan, interrupt, a queued line, mail) | 6 |
| Browser checks, run 2 (an interrupt prompt merged with the mention, image, `/compact`) | 3 |
| Browser checks, run 3 (interrupt, image) | 2 |
| Browser checks, interrupt reruns at three timings, after the two corrections | 3 |
| Mail fixture | 5 |
| **Total when the write-up first went to review** | **30** |
| Interrupt rerun at two timings, after the review's fix to the interrupt (below) | 2 |
| **Total** | **32** |

The browser checks' own count is `turnsUsed` in `results/raw/e2e.json` (16 = 6 + 3 + 2 + 3 + 2).
An earlier version of this table left out the three reruns and said 27.

Slash commands that make no model call (`/clear`, `/model haiku`, `/exit`) are not counted.

## Environment and reproduction

- Claude Code 2.1.339, auto-updater off throughout; Codev at this branch (4.0.0 plus the
  prototype); macOS; Playwright 1.59 with its own Chromium; Node from the repository.
- Build: `pnpm --filter @cluesmith/codev-web build && (cd packages/codev && npx tsc && pnpm copy-dashboard)`.
- `bash codev/experiments/2122-chat-wrapper/harness/scratch-tower.sh start` (prints the wrapper
  and terminal URLs), then any harness with `--port 14320`, then `scratch-tower.sh stop`. The
  first start of a new run folder shows Claude Code's folder-trust screen. When the folder
  configures hooks, that screen preselects "No, exit": answer it in the terminal.
- Unit tests: `pnpm --filter @cluesmith/codev-web exec vitest run src/experiments/chat` and, in
  `packages/codev`, `npx vitest run src/agent-farm/servers/experiments`. On Node 26 the dashboard's
  tests need `NODE_OPTIONS=--localstorage-file=<a scratch file>`: Node's own, unset `localStorage`
  global shadows jsdom's, and without it 97 of the dashboard's existing tests fail (all 1,032 pass
  with it). Unrelated to the experiment.
- Under `env -i`, Claude Code needs `USER` to find its sign-in (the keychain lookup is by account
  name). The scratch launcher sets it.
- Tower's launch scaffolds Codev into the scratch workspace (CLAUDE.md, `codev/`, the architect
  role). The scratch architect therefore behaves as a real Codev architect: it reached for
  `codev check pr` when a fixture message said a PR was ready. Every such tool call was refused.

## Results

### Question 1: where the conversation comes from

Same three scripted turns for (a) and (b). (c) was not run; see the last paragraph.

| Element | (a) transcript file + hooks | (b) `claude -p`, stream-json both ways |
|---|---|---|
| Person's prompt | Yes. Tagged as typed by a person or injected (`origin.kind`: `human`, `task-notification`). In the file 0.11–0.13 s after Enter. | The host writes it itself. |
| Assistant text | Whole blocks only. In the file 0.14–0.29 s after the terminal app first painted it (short Haiku blocks). | **Streams**: 72 `text_delta` events over 3 blocks. A 449-character block took 0.77 s from first delta to block end. |
| Thinking | The block is recorded **with empty text**, plus `thinkingDurationMs`. | Block start and end plus `thinking_tokens` counts; the `thinking_delta` events carry **no text**. |
| Tool call | Yes, full input. In the file 0.11–1.24 s after first paint: Claude Code writes the turn's entries in batches. | Yes, and its input streams (`input_json_delta`). |
| Tool result | Yes, full. Richer than the terminal app, which folds results ("ctrl+o to expand"); none of 5 results was readable on screen. | Yes (`user` events with `tool_result`). |
| Sub-agent | Its Agent call and final result are in the main file. Its own steps are in a separate file per sub-agent (`<session>/subagents/agent-*.jsonl`), which the prototype does not read. | Its messages arrive whole on the same stream, tagged with the parent tool call, plus `task_started` / `task_progress` / `task_updated` / `task_notification` events. |
| Task notification | A user entry with `origin.kind: task-notification`; 0.11 s after the terminal. | A `system` `task_notification` event. |
| A permission prompt or question waiting now | **Not in the file.** The tool call is written only after it is answered. The hooks supply it: `PermissionRequest`, and `PreToolUse` for AskUserQuestion. The hooks can also answer it. | Only with `--permission-prompt-tool stdio`, then as a `control_request` `can_use_tool`. Without the flag, a Bash call is **refused** (recorded as `permission_denied`), and AskUserQuestion is unusable: the model said it could not ask (seen in the run; the probe records event types, never text). |
| Working or idle | Tower's lifecycle hooks (agent state). | The `result` event ends a turn. |

**Lateness of (a)**, by H2's definition (scored below). The transcript line is compared with the
first screen on which the element appears.

| Measure | Value |
|---|---|
| Elements painted on screen | 13 of 20 |
| Not painted | 2 thinking blocks (no text exists), 5 tool results (folded by the terminal app) |
| Median | **0.14 s** |
| Worst | **1.24 s**: an Agent call, written together with the turn's text |
| Prompts | 0.11–0.13 s after Enter |
| Text blocks | 0.14–0.29 s |
| Tool calls | 0.11–1.24 s (the question tool 0.11 s, a shell command 0.26 s, reads 0.45 and 0.88 s, the Agent call 1.24 s) |

The page adds Tower's 150 ms file poll and the network. Measured end to end, a delivered `afx`
message's card was drawn 0.24 s after Tower's send route returned.

Three corrections to the first analysis are recorded in `harness/analyze-a.mjs`; none changes the
definition of first paint.

- A screen counts only when it shows one **more** occurrence than the screen before the turn did.
  The scrollback held an identical earlier session, and the scripted prompt itself contains the
  shell command it asks for.
- Prompts are timed from Enter, since a prompt is on screen while it is typed.
- Tool calls are found by the terminal app's own labels. It draws "Reading 2 files…" and
  "Bash command", not the argument.

The raw dump stays in the scratchpad; only `results/raw/a-timing.json` is committed.

**What each cannot show.**

- (a): text as it streams; thinking text (not recorded); the terminal app's own passing state
  (spinner, token count, menus, pickers, the start-up screens); a dialog until a hook reports it.
- (b): thinking text, likewise. It has no terminal app at all, so every surface the terminal app
  draws would have to be rebuilt by the host.

**(c) the Agent SDK** is, in its own documentation, "A library that runs the Claude Code binary".
It drives the same loop that (b) drives by hand, and adds typed callbacks (`canUseTool`, hooks in
process). It shows nothing (b) does not, so it was not run; question 2 settles it.

### Question 2: sign-in

Quotes are verbatim in `results/docs-quotes.md`, with links: the Agent SDK overview, Legal and
compliance, headless mode, the hooks reference, SDK user input, and the consumer terms.

| | Works on the person's subscription? | Do the published terms allow it? |
|---|---|---|
| (a) | **Yes, measured.** Every fixture turn ran on the person's own sign-in, with no API key in the environment. | **Nothing found against it, and it adds nothing new.** It is the person's own unmodified `claude`, interactive, in a terminal, as Codev runs it today. Reading the session file and running hooks configured in the workspace are documented features (the hooks reference gives `transcript_path` to every hook). The wrapper adds no automated access of its own: it reads a file Claude Code writes and passes on the person's own keystrokes and answers. Codev never touches a credential. |
| (b) | **Yes, measured.** `apiKeySource: "none"`, and every turn completed. | **Not established.** Headless mode *implies* `-p` uses the subscription login outside bare mode (it says only that bare mode does not). Legal and compliance does not "prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". But the SDK overview presents "the CLI as a subprocess with the `-p` flag" as the same agent loop as the SDK, and "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication". And the consumer terms bar accessing the services "through automated or non-human means, whether through a bot, script, or otherwise", "Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it". A Codev that starts every agent as a `-p` process and writes its input from a program reads more like that than one that shows the person's own terminal session. This is a reading, not a ruling: road (1) with (b) would need Anthropic's word first. (Codev's consult already runs the installed `claude` on the subscription login, in short reviews; this experiment did not assess that.) |
| (c) | Not run. | **No, for Codev's case**: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. … Use the API key authentication methods … instead." **Dropped.** |

### Question 3: everything interactive (candidate (a), the prototype)

The issue lists 13 items; H5 said "twelve", a miscount, and is scored against the 13 below.
"Tested" means driven in the browser against a real Claude Code turn. Detail is in
`results/raw/e2e.json`.

| # | Item | In the wrapper? | How | Tested |
|---|---|---|---|---|
| 1 | Permission prompts | **Shown and answered**: Allow; Allow, don't ask again; Deny; "Answer in terminal" | `PermissionRequest` hook in the workspace's `.claude/`. It blocks, Tower holds the request, and the page answers. With no page watching, the hook returns at once and the terminal app shows its own dialog, as today. If a page is watching but nobody answers, the terminal dialog appears after 120 s. | Allow: yes. The card appeared 1.3 s after the prompt was sent (model time included), and Allow ran the command. Deny: through the same path on the plan card ("Keep planning"). With no page watching, the terminal app showed its own dialog (probe-a, the mail fixture). **Built, not tested:** "Allow, don't ask again" (it returns the hook's `permission_suggestions` as `updatedPermissions`, a field none of the quoted pages documents), "Answer in terminal", and the 120 s timeout. |
| 2 | The question tool | **Shown and answered** | `PreToolUse` hook on AskUserQuestion returns `allow` plus `updatedInput.answers`. | Yes: "No" was chosen and the model said so. |
| 3 | Plan approval | **Shown and answered**: the plan is drawn; Approve / Keep planning | `ExitPlanMode` arrives through `PermissionRequest`. | Yes, "Keep planning": no file was edited. Approve was not tried. |
| 4 | Slash commands and their menus | **Commands typed in full: yes. Menus and pickers: terminal.** | The line goes into the PTY as typed. | `/clear`, `/model haiku`, `/compact`. |
| 5 | `@` file picker | **No picker; a path typed in full works** | Claude Code attaches `@src/fixture.ts` from the submitted text. | Yes: the reply quoted the file's first line, with no tool call. |
| 6 | Esc to interrupt | **Yes** (Stop button; Esc in an empty box) | Esc into the PTY, plus two corrections the page must make (below). | Yes, three timings; two of them again after the review's fix. |
| 7 | Input queued while the agent works | **Runs, but unseen while it waits** | Claude Code queues the line itself (`queue-operation` entries) and runs it after the turn, also after an interrupt. The page shows it once it runs; while it waits it is invisible, because the prototype drops queue entries. | Yes. |
| 8 | `/clear` | **Yes** | The `SessionStart` hook reports the new transcript path; the view follows it. | Yes. |
| 9 | `/compact` | **Yes**: drawn as a closed "Compacted" card holding the summary | | Yes. |
| 10 | Model switch | **Typed with an argument: yes. The picker: terminal.** | | `/model haiku`. |
| 11 | Mode switch | **Yes**: a Mode button sends Shift+Tab | The label is the `permissionMode` recorded on the latest prompt, so it updates only at the next turn. The terminal's status line shows the change at once. The cycle in 2.1.339 is manual → accept edits → plan → auto → manual. | Yes: two presses, and the next turn was recorded as `plan`. |
| 12 | Image paste | **Yes, after a fix** | Uploaded to Tower exactly as the terminal's own image paste does. The path goes in a paste of its own: Claude Code attaches an image only when a paste holds nothing but the path. The first attempt sent it inside the typed line; the model then tried to Read the file, which needed permission. | Yes: the image block was recorded and the reply was "Red". |
| 13 | Trust and sign-in screens at start | **Terminal only** | They come before any hook or session file, so the page cannot see them. It shows "No conversation yet; if Claude Code is asking something at start, answer it in the terminal" with a button. | The trust screen, in the harness. |

**Two things Esc needs that were found only by trying it.**

1. Claude Code runs no Stop hook on an interrupt. Tower's state stays "working" until Claude Code's
   own 60 s idle notice, and that also affects today's dashboard status. The page now treats
   activity that began before its own Stop as over: Idle 0.3 s after Stop. That correction lives
   in the page, so a reload loses it: reloaded right after an interrupt, the page says "Working…"
   again until the idle notice (`results/chat-desktop.png`, `results/chat-phone.png`). The fix
   belongs in Tower (Recommendation).
2. Stopped **before any output**, Claude Code writes no marker and puts the prompt back in its own
   input box, hidden behind the wrapper. Before the fix, the next line from the page was appended
   to it, and the two went out as one prompt. The page now watches Claude Code's input box on
   screen (the last row that starts with `❯`) every 250 ms for up to 4 s after Stop. If the prompt
   shows there, it clears that box (Ctrl+U and Backspace per line) and returns the text to its own
   box, above anything typed since. Stopped after output began, Claude Code writes
   `[Request interrupted by user]`, drawn as "Interrupted", and the box stays empty.

   The first version decided from the transcript, 1.5 s after Stop: "a prompt with nothing after
   it". The review showed that could misfire, since the transcript lags by up to 1.24 s (question
   1); a late reply would have been wrongly handed back. Measured after the fix: Stop at 0.3 s,
   Claude Code's box empty, the text back in the page's box, Idle in 0.49 s; Stop at 4 s, the
   marker, Idle in 0.29 s. (The first version had also passed its checks: at 0.3 s, with Idle in
   1.9 s, and at 1.5 s and 4 s.)

**A third thing worth having.** The page counts Claude Code's `UserPromptSubmit` hook. If a sent
prompt is not taken within 3 s, it says so and offers to press Enter. In this experiment no Enter
was lost once the two corrections above were in: 4 lines checked, 0 lost. The guard is cheap,
because a key typed into a terminal app that is redrawing can be dropped.

Handled in the wrapper: **8 of 13 fully** (1, 2, 3, 6, 8, 9, 11, 12). **4 in part**: slash
commands, `@` paths and model by name work when typed in full (their menus and pickers stay
terminal-only), and a queued line runs but cannot be seen until it does. **1 terminal-only**: trust
and sign-in. (The first version of this write-up counted the queued line as handled fully, 9 of 13;
the review pointed out that "the person sees the item" fails while it waits.)

### Question 5: input

The typing experiment's input store and send framing were reused unchanged (`inputStore.ts` and
`sendLine.ts`, copied from `builder/experiment-2116` with a provenance header). Measured in
Chromium through the delay proxy:

| Check | Result |
|---|---|
| Key to paint in the box with 300 ms added one-way delay | median **0.5–0.7 ms**, worst 6.3 ms (three runs of 22 keys; the last is in `e2e.json`). The box never waits on the link. |
| Draft survives a reload | **Yes**. |
| Connection dropped (every connection reset and refused for 6 s), then Enter | **Nothing sent.** The box says "Not connected, so nothing was sent. Your text is still here: press Enter again once reconnected." The text was kept while offline and after the reconnect, and **it was not sent after the reconnect**. |
| Nothing sent without a fresh Enter | **Holds**: the only path to the PTY is Enter, or a button press, in the box. |

On top of the 2116 box, the chat input adds:

- a pasted image is uploaded, its path is put in the box, and it is sent as its own paste;
- the submit confirmation described in question 3;
- an early interrupt hands the prompt back to the box;
- Esc in an empty box interrupts, and Enter in an empty box goes to the terminal (to confirm a
  dialog the page cannot see).

### Question 6: what depends on the terminal app

Read from Tower's code at this branch. "Unchanged" means the path never learns the wrapper exists.

| Depends on the terminal app | (a) wrapper over the terminal | (b) / (c) no terminal app |
|---|---|---|
| `afx send`, its mailbox, render gate and per-terminal lock (Spec 1313, #1365, #1664) | **Unchanged.** Mail is still typed into the PTY by Tower; the wrapper only reads what Claude Code recorded. Proven: a message sent through `/api/send` showed as a card 0.24 s later. | **Rewrite delivery for this harness.** A delivered message becomes a stream-json user message written to the process's stdin. The gate has no screen to read; see question 4. |
| `afx interrupt` (an Esc into the PTY, Spec 1273) | **Unchanged.** The wrapper's Stop is the same Esc. Both need the two corrections in question 3, and Tower's own state already shows the first one. | A `control_request` `interrupt` on stdin (the SDK's `interrupt()`): a new path in Tower. |
| `afx refresh` / `self-refresh` (types `/clear` raw into the PTY, then re-orients) | **Unchanged.** The wrapper follows the new session through `SessionStart`. | No terminal to type `/clear` into: end the process and start a new session. That is a different reset with its own ordering rules (Spec 1470). |
| `afx attach` (a terminal client on shellper's socket) | **Unchanged**: the same PTY. | Nothing to attach to. It would need a read-only stream viewer, or `claude --resume` in a terminal, which would put two processes on one session. |
| The VS Code terminal (a pseudoterminal over Tower's websocket) | **Unchanged.** VS Code keeps the terminal; it gets the wrapper only through its own webview, the same client in another frame. | Nothing to show in a terminal. A webview is required. |
| Builders resuming a conversation (`claude --resume <uuid>` in the PTY) | **Unchanged.** | `claude -p --resume <id>` resumes headless from the same transcript format, so one session can move between modes. Tower's spawn and resume paths would gain a second launch shape per harness. |
| shellper keeping sessions alive across a Tower restart | **Unchanged.** Claude Code lives in the shellper PTY. After a restart the page reconnects and replays the transcript from the file. Tested: a page reload, and a switch to the terminal and back, with nothing lost. Not run here: a Tower restart with shellper keeping the session (the scratch Tower's stop ends its sessions); that part is reasoned from how (a) works. | **Breaks.** The headless process's stdio belongs to whoever spawned it, so a Tower restart closes stdin and ends the session. It needs shellper to host a piped process and keep its pipes, a new shellper mode. Running `-p` inside a PTY instead would put JSON through a line discipline (raw mode needed; canonical mode cuts lines at 4 KiB). |

Candidate (a) changes nothing on this list. Candidate (b) touches every row, for one harness, and
each row is a path with years of incident fixes behind it.

### Question 4: mail

**The fixture session** (`harness/mail-fixture.mjs`, 5 model turns):

1. The person asks for a background shell task.
2. Three `afx` messages from fictional builders arrive: a PR ready, a gate ready, a blocker. They
   go through Tower's real `/api/send` route (mailbox, render gate, per-terminal lock), and Tower
   answered `delivered: true` for each (`towerReplies` in `results/raw/mail-terminal-100.json`).
   The messages are invented, their numbers included.
3. The task's notification arrives.

The architect replied to each message. When it reached for `codev check pr`, the harness refused
the tool.

| | Terminal today (100 columns) | Wrapper (chat column worth 101 terminal columns) |
|---|---|---|
| Each `afx` message | 8, 9 and 7 rows | one closed line, 25 px. Opened: 141 px for a four-line message (the browser check's card in `e2e.json`; open heights were not measured on this fixture) |
| The task notification | 1 row | one closed line, 25 px |
| Mail's share of the conversation | **25 of 88 rows: 28.4%** | **The cards alone (H6's definition): 100 of 1,028 px, 9.7%** (7.4% at phone width). With the gap each card brings, which is what "Hide mail" gives back: 123 px, 12.0% (9.1%) |
| With "Hide mail" | (no equivalent) | 0% |

Screenshots of the same session: `results/chat-switched-to-terminal.png` (the terminal, from the
first switch check; `e2e.json` holds a later rerun of that check, on a newer session) and
`results/mail-wrapper-desktop.png` / `results/mail-wrapper-phone.png` (wrapper). The first version
of this write-up gave only the 12.0% figure and scored it against H6's bound; H6's definition is
the cards' own height, so 9.7% is the scored figure (the card-only share was computed afterwards
from the recorded heights, `cardsShareFromRounded`; the harness now records it directly).

**What the numbers say.**

- Each message shrinks from 7–9 rows to one line.
- The share falls less than that suggests, for two reasons. The wrapper's conversation is shorter
  too: tool output is folded, and proportional type fits more per line. And most of the screen the
  mail "costs" is the agent's **replies** to it: 32 rows here, counted by hand in the screen dump
  (`replyRows`), more than the mail itself. A card cannot collapse a reply, because a reply is
  conversation.
- The share depends on the fixture's mix; per-item size is the steadier measure.

**Kinds of mail, and where each is collapsed.**

- `afx` messages: parsed from the frame Tower writes (`### [FROM VERB → TO | time] ###` … `####`).
  Claude Code records it inside `<pasted_content>` tags, because Tower delivers by paste.
- Task notifications: `<task-notification>`, summarised from its `<summary>`.
- System reminders: `<system-reminder>`. None reached the conversation in these fixtures; the
  parser is unit-tested.
- Held-mail notices: on the sender's side. An agent's own `afx send` is drawn as an outgoing card,
  "To architect: …", with Tower's verdict ("held (busy:composer-redraw), delivers when the prompt
  is clear"), parsed from the tool result; unit-tested. The recipient sees nothing until delivery,
  as today.

**The mailbox rules stay intact under (a).** The prototype never writes to the PTY on a message's
behalf. Mail goes in exactly as before: mailbox first, then the render gate, then the per-terminal
lock. The wrapper only reads what Claude Code recorded.

**What the gate would read without a terminal app ((b) or (c)).** Today it reads the screen:

- whether the composer region is stable (#1664: only a human at the line holds mail);
- for apps without that profile, whether the whole screen has settled;
- the input settle (`busy:recent-input`).

With no screen, each signal needs a structured replacement:

1. *Mid-turn or not* comes from the stream: a `result` event ends a turn. Claude Code queues a
   stdin message that arrives mid-turn on its own (the headless transcript carries the same
   `queue-operation` entries), so delivery mid-turn is safe.
2. *A human at the line* becomes "the person has a non-empty draft in the wrapper's box". The
   page would have to report its draft state to Tower; today the draft never leaves the device.
3. The per-terminal lock becomes a per-process stdin writer lock.

The result is simpler and more exact than reading a screen. It is also a second gate, for this
harness only, beside the screen gate every other harness keeps.

### Question 7: how hard

**Prototype size** (all lines; in brackets, without comments and blank lines):

| Part | When the bar was first met (the commit sent to review) | After the review's fixes |
|---|---|---|
| Server: `chat-wrapper.ts` plus the hook `answer-hook.cjs` | 519 (417) | 539 (428) |
| Client: model, mail parsing, stream, input, view, wrapper, interrupt check, CSS | 1,145 (947) | 1,186 (973) |
| Edits to `App.tsx`, `Terminal.tsx`, `tower-routes.ts` | +74 / −8 (56) | the same |
| **Written for this experiment** | **1,738 (1,420)** | **1,799 (1,457)** |
| Reused unchanged from #2116 (`inputStore.ts`, `sendLine.ts`) | 217 (148) | the same |
| Not counted: unit tests | 84 | 212 |
| Not counted: harness scripts | 1,542 | 1,552 |

The first version of this write-up said 1,714: it was counted before the last two changes (the
Claude Code check and the connecting notice).

**Production estimates.** These are judgement, not measurement: one builder, and about three to
four times the prototype's code once the missing parts listed below and their tests are added.
Ranges, because the parts not prototyped are the larger ones.

| | What it takes | Size, with tests | Time |
|---|---|---|---|
| (a), Claude Code | **Server**: fold the hook into the lifecycle reporter Tower already installs, rather than adding a second hook; the ask broker, with arbitration between several open pages; sub-agent files; session switches and resume; several architects; tests. **Client**: real markdown; a renderer per tool (Edit as a diff, Bash output, Read); long sessions; sub-agent drill-down; showing queued lines; accessibility; a setting instead of a URL flag; tests. **Plus** a contract check: a scripted Haiku session, like `probe-a`, run against each new Claude Code release, that fails loudly when a relied-on field moves. | **4,000–6,000 lines** | **3–5 weeks**, as SPIR in 3–5 phases |
| (b) | Everything in (a)'s client; every terminal-app surface rebuilt (slash menus, pickers, start-up screens: these still need a terminal for setup); Tower supervising headless processes; a piped mode in shellper; a second mail gate; new interrupt, refresh, attach and resume paths; a VS Code webview; Windows. | **3× (a) or more** | **2–3 months** |
| (c) | (b) plus API-key billing. | (b) | Not a road (question 2). |

**What breaks when Claude Code updates.** Fields and behaviours relied on, and whether they are
documented.

*Documented:*
- Hook events and their input (`session_id`, `transcript_path`, `hook_event_name`, `tool_name`,
  `tool_input`, `permission_suggestions`).
- The `PermissionRequest` decision (`behavior`, `updatedInput`); `PreToolUse` `permissionDecision`
  and `updatedInput`. Answering AskUserQuestion this way is documented for the SDK's
  `canUseTool`; the hook form was tested, not quoted.
- Content blocks inside `message.content`, which mirror the Messages API (`text`, `tool_use`,
  `tool_result`, `thinking`, `image`).
- For (b): `--output-format stream-json --verbose --include-partial-messages`.

*Undocumented, relied on by (a):*
- The transcript's location and its entry format: `type`, `uuid`, `timestamp`, `isSidechain`,
  `isMeta`, `isCompactSummary`, `origin.kind`, `permissionMode`, `thinkingDurationMs`,
  `message.id` (one message written as several entries), and `subtype` (`local_command`,
  `turn_duration`, `stop_hook_summary`).
- Conventions inside user text: `<command-name>`, `<command-args>`, `<local-command-stdout>`,
  `<local-command-caveat>`, `<task-notification>` and `<summary>`, `<system-reminder>`,
  `<pasted_content id="…">`, `[Request interrupted by user]`.
- The sub-agent file layout.
- `updatedPermissions` in a `PermissionRequest` decision ("Allow, don't ask again"): in none of the
  quoted pages, and untested.
- The input box's look on screen: the last row starting with `❯` (the interrupt check).
- Keystroke behaviour:
  - Esc interrupts;
  - an early interrupt hands the prompt back to the input box;
  - Ctrl+U and Backspace clear it;
  - the Shift+Tab cycle order;
  - a lone pasted image path becomes an attachment;
  - Enter submits;
  - bracketed paste.
- The hooks reference says the transcript "is written asynchronously and may lag". No statement
  was found on its format's stability.

*Undocumented, relied on by (b):*
- `--input-format stream-json` (only mentioned in passing).
- The control protocol: `control_request` `initialize`, `can_use_tool`, `interrupt`.
- `--permission-prompt-tool stdio`.
- System event subtypes: `task_*`, `thinking_tokens`, `permission_denied`.

*Seen in this experiment:* no change, since 2.1.339 was pinned throughout. But the transcript
already holds entries the page must never draw or receive: request shapes, prompt snapshots with
the loaded instructions, an account's organisation, hook commands. So the server passes only
conversation entries, and of those only the block types and fields the page draws; anything unknown
is dropped, and the page falls back to the terminal when it cannot draw. (The first version passed
content blocks whole; the review caught it. The allowlist is now unit-tested.)

**Each further harness** (paper only: the brief scoped the experiment to Claude Code, and nothing
was run against Codex or Gemini's CLI). Each needs three things:

1. A record of the conversation: a session file it writes, or an event stream.
2. A way to see and answer approvals and questions from outside: a hook, or a protocol.
3. Its turn state. Tower already gets this per harness for agent state.

The client's item model, cards, input box and mail parsing are shared, since the mail frames are
Tower's own. The per-harness part is the parser, the approval channel and the interactive-item
map: roughly the server half of (a), 1–2 weeks each when the harness offers all three. Where a
harness has no outside approval channel, its wrapper would show the conversation, but approvals
stay in the terminal. Whether Codex and Gemini's CLI offer each of the three is the first thing to
check, and this experiment did not check it. Meanwhile every other harness shows its terminal, as
the prototype does: it wraps only terminals Tower identifies as Claude Code.

## Hypotheses scored (criteria unchanged)

Where a hypothesis's own words are explicit, they decide. Where they are ambiguous, the stricter
reading is scored and the other is given.

| | Verdict | Result |
|---|---|---|
| H1, (a) complete | **Fails** | Thinking text is not recorded at all, only an empty block and its duration; H1 predicted it in some form. And a sub-agent's own steps are in a separate file per sub-agent, not in "the transcript file" (its call and final result are in the main file). Everything else holds: prompts, text as whole blocks (as predicted), tool calls, results fuller than on screen, delivered mail (the mail fixture's cards were drawn from it), and the hooks supply the dialogs and turn ends. (b) lacks thinking text too, so this does not favour (b). |
| H2, (a) timely | **Fails, narrowly** | Median 0.14 s (bound 0.5 s). Worst **1.24 s** (bound 1 s): one Agent call, written together with the turn's text. Every other element was within 0.9 s. |
| H3, (b) complete | **Fails** | Thinking is named in H3 and its text is absent (`thinking_delta` events carry none). The rest holds: text and tool input stream; tool results and sub-agent messages arrive whole on the stream; permission prompts and questions reach the host as `can_use_tool` requests, but only with `--permission-prompt-tool stdio`, an undocumented value; without it `-p` refuses them. |
| H4, sign-in | **Holds for (a); not established for (b)** | Both ran on the subscription with no API key. For (a), nothing found against it, and the wrapper adds no automated access. For (b), the consumer terms' clause on "automated or non-human means" and the guidance that developers' products "should use API key authentication" leave it open: a question for Anthropic, not for a reading. (c) is steered to API keys: dropped. |
| H5, interactive | **Holds on its bound; two item predictions wrong** | 8 of 13 handled fully (bound: 6), 4 in part, 1 terminal-only. Image paste was predicted to need the terminal and does not. Plan approval was answered with "Keep planning"; Approve was not tried. |
| H6, mail | **Fails on the terminal bound; the wrapper bound holds** | Terminal today 28.4% of rows (bound ≥ 30%). Wrapper 9.7% by H6's definition, the cards' own height (bound ≤ 10%); 12.0% if each card's gap is counted. Mailbox, gate and lock untouched: holds. |
| H7, input | **Holds** | Key to paint 0.5–0.7 ms median, worst 6.3 ms, with 300 ms added delay; the draft survives a reload; nothing sent while offline or after the reconnect; only Enter sends. |
| H8, prototype | **Fails on size, by file lines** | Every listed behaviour was shown in a real browser. 1,738 lines were written when the bar was first met (1,799 after the review's fixes), against 1,500. H8 did not say how lines are counted: without comments and blank lines it is 1,420 (1,457), inside the bound. |

### The verdicts

| Verdict | Outcome |
|---|---|
| (a) is complete enough | **No**, on thinking text and sub-agent steps, which live in separate files |
| (a) is timely enough | **No**, by 0.24 s in the worst of 13 elements |
| (b) streams | **Yes** for text; prompts only with an undocumented flag; no thinking text |
| Sign-in | **Yes for (a)**; open for (b) |
| Wrapper handles the interactive surface | **Yes**, 8 of 13 fully |
| Mail collapses | **Partly**: each message becomes one line and the wrapper is inside its bound, but the terminal share was below the predicted 30% |
| Input carries over | **Yes** |
| Prototype in budget | **No** by file lines; yes without comments and blanks |

Why the four misses do not block road (1):

- Thinking text is absent from every candidate, so no candidate is "complete" in H1's sense.
- Sub-agent steps are a reader of a second file away: the file sits in a fixed place beside the
  main one.
- 1.24 s is one Agent call in one batch write; the person meets it as a card appearing a second
  late, not as anything lost.
- The terminal share was lower than predicted, but each message still goes from 7–9 rows to one
  line. The owner's complaint is about clutter, and per-item size is what the wrapper changes.
- The size bound was a guess about effort, and the miss is 16%.

The reason for road (1) is question 6, read from Tower's code: (a) leaves every terminal-dependent
path unchanged, and (b) rewrites each of them. None of the misses touches that.

## What worked, and what didn't

**Worked.**

- Hooks in the workspace's own `.claude/settings.json`, answering Claude Code's own dialogs from
  the page, while the terminal app keeps its dialog as the fallback. A person at the terminal sees
  no change. With no page watching, the hook returns at once.
- An allowlist over the transcript: unknown entries and fields never leave Tower.
- Leaving the terminal mounted under the page. Switching to it and back loses nothing, and the
  transcript replays on reload.
- The typing experiment's input box, unchanged.

**Didn't, until changed; each found only by running it.**

1. Claude Code runs no Stop hook on an interrupt, so the state stayed "working" for a minute. The
   page's correction does not survive a reload.
2. Stopped before output, Claude Code hands the prompt back to its own hidden box, and the next
   line was appended to it.
3. A pasted image path inside a typed line is not attached.
4. The terminal draws the mail header as a markdown heading; Claude Code wraps delivered mail in
   paste tags.
5. In the harness: the folder-trust screen preselects "No, exit" when the folder has hooks, and
   without `USER` the sign-in is not found.

The first two would have shipped as bugs from a reading of the docs alone.

**Found by the review** (two outside reviewers, Codex and Claude; the Gemini lane timed out). Fixed
on this branch:

- The interrupt hand-back decided on a fixed 1.5 s timer over a transcript that lags by up to
  1.24 s. It now reads Claude Code's input box on screen, and was re-measured live (2 turns).
- The server passed content blocks whole; it now passes only the block types and fields the page
  draws.
- A question answer was always shaped for `PreToolUse`, even when the ask came on
  `PermissionRequest`; the shape now follows the hook (unit-tested, not met live).
- A handed-back prompt was silently dropped when the page's box already held text; it now goes
  above that text.

Corrected in this write-up: the turn total (27, now 30 + 2), the prototype size (1,714, now 1,738),
the mail share against H6's own definition (12.0%, now 9.7%), the scoring of H1, H3, H4 and H5, a
character count (450, now 449), the open card's height (from the browser check, a four-line
message), and claims that had no recorded source (Tower's delivery replies and the reply rows are
now in the raw file; the restart path is marked as reasoned).

Not changed, with the reason:

- A reviewer read the prompt lateness as measured from paint. It is measured from Enter:
  `analyze-a.mjs` sets a prompt's reference time to Enter, because a prompt is on screen while it is
  typed.
- A reviewer read the fixture's blocker message ("fails after about 400 rows … pages of 200") as a
  quota figure. It is invented fixture text about a fictional import job, not anyone's usage.

**Not done.**

- The sub-agent's own steps are not drawn (they are in a separate file).
- Markdown beyond inline code is not rendered.
- A line queued while the agent works is invisible until it runs.
- Approve on a plan, "Allow, don't ask again", "Answer in terminal" and the 120 s timeout were not
  tried.
- The trust screen was not exercised through the page.
- No other harness was run.

## Recommendation

**Road (1), wrap fully, with candidate (a), for Claude Code first.** Every other harness keeps
its terminal meanwhile, as the prototype already does.

Why (a):

- It is the only candidate that leaves every path in question 6 untouched: the mailbox, the gate,
  interrupt, refresh, attach, VS Code, resume, shellper.
- It runs on the person's own sign-in in the most ordinary way. (b)'s standing under the terms is
  open (question 2), and (c) is off the subscription.
- It meets the owner's ask: each `afx` message becomes one line that opens on demand, and "Hide
  mail" removes them.
- (b) buys streaming text, at the price of rebuilding all of question 6 for one harness.

**Order.**

1. The conversation, read-only, with mail cards and "Hide mail", behind a per-person setting. The
   terminal stays one click away. This is the owner's motivation, at the least risk.
2. The input box and answering from the page: permissions, questions and plans through hooks
   folded into Tower's lifecycle reporter; interrupt with its two corrections; the submit
   confirmation.
3. Image paste, the mode button, slash commands typed in full, the start-up card.
4. A contract check against each Claude Code release, so a moved field fails a test rather than a
   person's view.

**What stays terminal-only:** slash-command menus and argument pickers, the `@` picker itself, the
trust and sign-in screens, and anything the terminal app draws that it does not record.

**Cost of road (1)** (judgement; question 7): Claude Code about 4,000–6,000 lines with tests,
**3–5 weeks** for one builder. Each further harness 1–2 weeks if it offers a conversation record,
an outside approval channel and its turn state; otherwise a read-only wrapper with approvals in the
terminal. Standing cost: the transcript format is undocumented, so the contract check is not
optional.

**Road (2), leave the terminal and patch**, costed for comparison. These patches go beyond the two
in #2119, which belong on either road:

| Patch | What it does | Cost (judgement) |
|---|---|---|
| P1 | The local input line from #2116. | A medium SPIR by #2116's own write-up: about 600 client lines exist, Tower adds 150–250 with tests. 1–2 weeks |
| P2 | A "needs you" bar over the terminal: a permission, question or plan from the same hooks, answered with buttons. | 1–2 weeks; Claude Code first |
| P3 | Shorter mail on screen: deliver a one-line pointer that the agent opens with a command, whose output the terminal app folds. Changes what every agent must do; costs a tool call and a permission rule per message; unmeasured. | 1–2 weeks |
| P4 | A mail pane beside the terminal, read from the mailbox Tower already keeps. Does not shrink the terminal. | about 1 week |
| **All four** | | **4–7 weeks**; P1 and P4 serve every harness at once, P2 is per harness, P3 changes every agent |

Road (2) costs about as much as road (1) in total, and more of it serves every harness. But it does
not meet the owner's ask: the mail and the agent's replies to it still fill the terminal, unless P3
changes how agents receive mail.

**On either road:** Tower's agent state stays "working" for up to a minute after an interrupt.
Observed here; consistent with Claude Code running no Stop hook on an interrupt. The lifecycle
reporter can end the turn on the interrupt itself. A BUGFIX candidate for the architect to file;
it would also remove the page's own correction, which a reload loses.

## Next steps

- If road (1) is chosen: a SPIR for step 1 of the order above. Start from `chat-wrapper.ts` (the
  allowlist, the ask broker), the client model in `apps/web/src/experiments/chat/`, and
  `harness/e2e-chat.mjs` as the browser test to keep.
- The interrupt-state fault above, as a BUGFIX.
- Before any further harness: check whether it offers the three things in question 7.

## Fixture data left on this machine (the owner's to remove)

Claude Code wrote these during the experiment's own sessions. Nothing of the experiment deleted or
moved them.

- `~/.claude/projects/-private-tmp-c2122-14320-ws-claude/`: every session in it is a fixture.
  That is 10 session files at the end of the experiment, four with `subagents/` folders, and a
  `memory/` folder Claude Code made there.
- `~/.claude/plans/stateful-wibbling-rose-of-059848ff-6aa5-466b-b11b-c74b9e944c2b.md`: the plan
  from the plan-approval check.
- The scratch run folder `/tmp/c2122-14320/` (the scratch Tower's home, state, workspace and the
  uploaded test image under `/tmp/codev-paste/`). It is kept after `scratch-tower.sh stop`;
  `stop --clean` removes the run folder.

## Code on this branch

Experiment code only; nothing is wired in without `?view=chat`.

- `packages/codev/src/agent-farm/servers/experiments/chat-wrapper.ts`: stream, ask broker,
  allowlist. Registered with one line in `tower-routes.ts`.
- `apps/web/src/experiments/chat/`: `ChatWrapper`, `ChatView`, `ChatInput`, `useChatStream`,
  `transcriptModel`, `mail`, `interrupt` (the screen check), `chat.css`, `inputStore` / `sendLine`
  (from #2116), and `transcriptModel.test.ts`.
- `packages/codev/src/agent-farm/servers/experiments/chat-wrapper.test.ts`: the allowlist and the
  hook reply shapes.
- `apps/web/src/components/Terminal.tsx`: an `onApi` prop, the wrapper's handle on the terminal.
  `App.tsx`: the flag.
- `codev/experiments/2122-chat-wrapper/harness/`: `scratch-tower.sh`, `answer-hook.cjs`,
  `probe-a.mjs`, `analyze-a.mjs`, `probe-b.mjs`, `e2e-chat.mjs`, `mail-fixture.mjs`,
  `measure-mail-wrapper.mjs`, `screen.mjs`, `script.mjs`, and `delay-proxy.mjs` (from #2116).
- `codev/experiments/2122-chat-wrapper/results/`: `docs-quotes.md`, `raw/*.json` (timings, counts
  and event shapes, no conversation text), and screenshots (masked).
