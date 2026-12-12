# aspir-2141: conversation view, step 2 (type and answer from the page)

## 2026-12-11: specify

- The architect's brief: the spec file is a short statement that this is step 2 of approved Spec 2136,
  with any change to it flagged at the top; then the plan; then **hold** for the owner's word on the plan.
  First thing to ship: the box, working end to end at phone width. R9 (asks) after. Nothing that runs a
  real Claude Code starts before the architect's word on exact commands, model, directories and cost.
- Read: Spec 2136 and its review, step 1's code, the per-terminal lock, the render gate, the size holder
  (Spec 2202), #2146's dialog guard, the lifecycle reporter.
- Found while reading, now in the spec:
  - Issue 2141's own comment (typing must not take the terminal's size) is answered by the approved
    transport: `line` and `key` are control frames, and only data frames, `resize` and `take` reach the
    size holder. SC2.17 asserts it.
  - R8.6's single look at Claude Code's box can land inside a redraw (about 40% of PTY pieces end in
    one): C1 makes it look between redraws, for up to a second.
  - Stop must not write Esc into the account dialog (#2146): C2. A second Esc at an idle Claude Code
    opens its rewind list, unseen: C3.
  - Under the view, a terminal connection that gave up after six tries has no way back on a phone (its
    Refresh button is covered). Spec detail 2.
  - Claude Code records a long delivered message inside `<pasted_content>` tags. R8.6 writes every long
    or multi-line line as a paste, so a long dictated prompt may reach the model as pasted text. To be
    measured (open question 2).
- Spec review (codex, claude): both REQUEST_CHANGES. Answered in place: part two (R9) is now decided for
  every outcome of the measurement (detail 10); the framing of a long line likewise (detail 11); "settled
  reading" defined by state (detail 8); Stop only when Claude Code shows working (C3, detail 9); Press
  Enter only when the box holds that line (C4); SC2.22-SC2.27 added. Not taken: reusing the mailbox's
  composer-stability clock (#1664) for lines, which is time-based and cannot be tested byte by byte.
- Merged origin/main for PR 2222 (the signalling fix); the two excluded test files are safe again.

## 2026-12-11: plan

- Plan written: nine phases. Phase 1 is one session of a real Claude Code (measurement plus the captures
  later phases replay), on the architect's word. Then Tower's half (the lock's line holder and a settled
  reading; the delivery), the page's half (the channel with no visible change; the box at phone width),
  Stop, #2128, history and guards, the real-Tower suite and contract check.
- Recommended to the owner: two pull requests as two projects (porch merges a project once, at its end);
  answering asks gets its own issue after the measurement.
- Plan review (codex, claude): both REQUEST_CHANGES, all taken. The main ones: every key and line decides
  on a reading taken in the same synchronous step as its write; `store.interrupted()` closes the turn so a
  late report cannot set it working again; a small `TerminalLink` in the main chunk so the input code stays
  in the view's lazy chunk; typed framing capped by the 0.8 s write bound; SC2.19 gets ground truth from
  the box's timeline in phase 1's captures.
- Found: `tower-websocket.ts`'s message handler types any frame whose handling throws into the terminal
  as raw input. The new frames are dispatched outside that `try`, with a test.
- Holding for the owner's word on the plan and the architect's word on phase 1's session. `porch done`
  for the plan waits for that word, so porch does not move to implement.

## 2026-12-11: phase 1, the measurement (on the architect's word, while the plan is with the owner)

- Script 1 (the measurement, `--dangerously-skip-permissions`) stopped at start-up on Claude Code's
  bypass-permissions warning: the scratch run leaves the owner's user settings out, and those carry
  `skipDangerousModePermissionPrompt`. No key sent. The architect's word: the same key in the scratch
  workspace's own settings (done in `measure.mts`), not yet rerun.
- Script 2 (five captures) ran its 5 turns but saved nothing: its privacy scan found the account's plan
  name in a 40-column redraw of the start banner. The guard worked.
- During it Claude Code showed "You're now using usage credits · Your weekly limit resets …": every
  turn is paid from usage credits. Both scripts are held until the owner decides (decision main-236).
- Fixed without running Claude Code: the scrubber is its own module (`scripts/lib/capture-scrub.mts`)
  with tests over invented bytes. It replaces values across frame boundaries, across colour and cursor
  sequences, a plan's words on their own, and the usage notices (time and zone included, also when cut
  short with …). Anything it cannot replace is still found in the drawn rows, and nothing is saved.
- Left behind: two folder-trust entries in `~/.claude.json` (`/private/tmp/c2136-14341/sample-project`,
  `/private/tmp/c2136-14342/sample-project`), untouched.

## 2026-12-11: plan approved (main-235), measurement run (main-236: go on with usage credits)

- `porch done` for the plan after the owner's word; the architect's additions D1–D3 folded into the
  spec (its second table, SC2.28–SC2.29) and the plan (phases 5, 6, 8). origin/main merged with
  PR #2228 (terminal by default, one conversation icon): no conflict.
- Bypass warning: Claude Code ignores `skipDangerousModePermissionPrompt` in a project's own settings;
  it takes it from the `--settings` file, merged for the run only into the reporter's file in the run
  folder. No key ever went to the warning.
- **A fault of mine, reported:** 2.1.345 writes the question dialog's footer in lower case; script 1 did
  not recognise it and sent 12 presses of Ctrl+U/Backspace into it (scratch session, nothing chosen).
  Fixed: unknown dialog footers stop the script with no key; the box is cleared only when Tower's reading
  says it holds typed text.
- **Detail 10: first branch, all three kinds** (permission under an ask rule, question, plan reach
  PermissionRequest, dialog drawn during the hold, the hook's answer taken). Part two = its own project.
- **Detail 11: second branch.** A 1,119-byte six-line paste is recorded in `<pasted_content>`; typed in
  100-byte pieces 15 ms apart with LF for new lines it is recorded as typed. Lines are typed; tab or
  over ~5,000 bytes stays a paste with the note.
- Esc: the turn's prompt goes back into the box, nothing recorded, no Stop hook, Tower serves "working"
  6 s on: #2128 on every such turn. With a queued line, Esc interrupts and the queued line runs.
- Script 2 needed three runs: the scrubber missed the notice drawn word by word with absolute cursor
  moves and in diff-redraw pieces. Now replaced by pieces-in-order matching, with tests; a refused
  capture is kept in the run folder for `--rescrub`. Third run clean; 353 rows read; five captures saved.
- Turns since the owner's word: script 1 20, script 2 10 (plus 5 before the hold): over the ~24 named,
  because of my two faults above.

## 2026-12-11: phase 2, the lock's line holder and the box's reading

- origin/main merged at the start (PR #2227, issue 2210: Refresh asks Tower for a real redraw): no
  conflict, nothing in this step changes.
- `holdSessionToRead(sessionId, kind, hold, { waitMs })` in `session-submit.ts`: joins the chain at once,
  waits at most 2 s for what is ahead (operators too), then answers `busy` having run nothing, its link
  still waiting for what it waited for. `'line'` is not counted as an operator; the view's keys hold as
  `'operator'`. `submitToSession`'s bookkeeping moved into two helpers it now shares (`claimOperator`,
  `joinChain`), behaviour unchanged (104 existing lock tests pass).
- `readBox(session, now)` and `lookForSettledBox(session, until, act, clock)` in
  `conversation/input/composer.ts`. **Plan deviations:** no `agent` argument (only Claude Code terminals
  take lines, detail 6, so the box is always read with its one profile); `lookForSettledBox` calls `act`
  with the settled reading in the same synchronous step, rather than returning it for the caller to act
  on after an `await`.
- **Found building it, decided by me (spec detail 8 amended):** Claude Code draws every dialog (an ask,
  the first-run screens, the account dialog) with the cursor hidden and leaves it hidden while it waits.
  Under detail 8 as written, a dialog would never give a settled reading, and every line or Stop during
  one would answer `busy` instead of naming the screen (Desired State, C2, detail 5, SC2.20). So a
  reading with the cursor hidden counts when it shows one of those screens. It can only refuse: no box.
- **Found in the captures (spec detail 9 notes it, phase 6's to handle):** while text sits in Claude
  Code's box mid-reply, it shows neither the status line nor "esc to interrupt", so that screen does not
  read as working. And the `stop-queued` capture's Esc landed after its turn had ended (the script waited
  for a quiet screen first): it is an Esc at an idle Claude Code, useful for C3.
- Tests: the holder on a fake clock (12); the box over all eleven captures read after every byte of each
  cursor-shown stretch, under a second (each box text read is the typed or delivered text or its start;
  the timelines; working while a turn runs and not after Esc; the permission dialog), the first-run and
  account-dialog recordings named, the settle rules, `lookForSettledBox` (69); `cleanLine` (8).
  Trusting half-drawn frames fails 17 of them.

## 2026-12-11: phase 3, Tower writes a line sent on the terminal's connection

- After a context refresh at the phase boundary; nothing lost (state file read in full).
- `conversation/input/deliver-line.ts`: `deliverLine(session, text)`, one `'line'` hold. Inside it,
  `lookForSettledBox` for at most 1 s; on the first settled reading, in the same step: text → `composer-busy`,
  no box → `not-ready`, not writable → `not-writable`, empty → the first piece is written; then the rest,
  Enter, and `written` (or `interrupted` if an operator passed the lock after the first byte, `dropped` if a
  later write failed). `lineTyped()` once the hold has ended, for `written` and `interrupted` only.
- Framing as phase 1 measured: typed in 100-byte pieces 15 ms apart, LF for a new line, Enter 80 ms after
  the last piece. Pasted (R8.6's bracketed paste) when the line holds a tab or is over **4,700 bytes**:
  the longest line that types within 0.8 s at that pace when UTF-8 cuts every piece to 97 bytes (spec
  detail 11 said "about 5,000"; amended to the number). The rule is `lineIsPasted` in the types package,
  so the page's "Reaches Claude Code as pasted text" note (phase 5) uses the same function. A trailing `@`
  word gets one space.
- `conversation/input/line-channel.ts`: one per connection. `input-ready` sent synchronously; one
  `line-result` per `line`, **in order**: a second line while one is pending is rejected, but its answer
  goes out after the first's (R13.7 says "in order"). Refusals and logs as the plan says; a malformed id is
  answered with id 0.
- `tower-websocket.ts`: `line-hello` and `line` are recognised before the handler's `try`, whose `catch`
  types an undecodable frame as raw input; they never reach `input()`. **Plan detail:** the agent is
  identified by terminal id alone (`ConversationAgentDirectory.agentOfTerminal`, new), because the
  terminal's connection can come by `/ws/terminal/:id`, a route that names no workspace.
- `PtySession.lineTyped()`: `onLiveInput` and `stopComposing()`, no write.
- Not changed, noted: a frame with the control prefix whose JSON does not parse is still typed into the
  terminal by the existing fallback ("for simpler clients"). A line frame never gets there (it parses, or
  it is not one), so I left that behaviour alone.
- Logs carry ids, lengths, statuses and times, never text. One exception, by design and off by default:
  `AF_LOG_INPUT_SIGNAL` prints every keystroke's bytes verbatim (`PtySession.logInputSignal`), and a line's
  pieces go through the same `write()`, since they must count as typing.
- Tests: framing byte for byte; pacing, refusals, the look and the first byte in one step; against a
  delivery (both orders), a lock held 3 s (`busy` at 2 s, nothing let past), an operator behind the
  longest typed line (Esc after its Enter, no bypass), one whose ceiling passes it (`interrupted`), and the
  4 s bound; a line offered at every 100 ms of all eleven captures (about 1,500 offers, 3 s): never written
  where the timeline says text, `composer-busy` on the handed-back prompt, `not-ready` only on the
  permission dialog, **no `busy` at all** (C1's second look works on these recordings). Channel (26),
  websocket (11), `agentOfTerminal`, `lineTyped`, `lineIsPasted`.
- **For phase 6, found in the captures:** the README's Esc table says the prompt came back to the box in
  `stop-text`, but the `stop-text` recording ends "Interrupted · What should Claude do instead?" with the
  box empty; `stop-early`'s did hand its prompt back. So the hand-back depends on when the Esc lands, and
  the tests have both.

## 2026-12-11: phase 4, the page's line channel on the terminal's connection

- After a context refresh at the phase boundary; nothing lost (state file read in full).
- `apps/web/src/components/terminalLink.ts` (main chunk, no imports): a `TerminalLink` the `Terminal` lends
  its connection to: `send(frame)` (false when not open), `listen` (the connection's state, `connecting` |
  `open` | `waiting` | `down`, and only the frames that answer the box: `input-ready`, `pong`,
  `line-result`, `key-result`), `reconnect()`.
- `Terminal.tsx`: an optional `link` prop, read through a ref; given or taken away it neither remounts nor
  reconnects (tested). Without a link nothing changes.
- `conversation/input/lineChannel.ts` (lazy chunk): the store the box will use. `checking` → `ready` on
  `input-ready`, `unsupported` on a `pong` with nothing before it, `not-connected` with no open connection
  or no answer in 5 s (a late answer still counts). One line in flight, the rest waiting; ids from 1 on
  each connection; control characters removed and counted (`cleanLine`); 64 KiB checked. A drop: the line
  in flight `unknown`, the waiting ones `not-sent`, nothing sent again without a press. `send` on no
  connection asks for a fresh one and sends nothing (SC2.21's channel half); `wake()` is for phase 5's
  visible/online triggers. The view creates it from its link; `data-lines` on `.cv-view` says its readiness
  (nothing drawn).
- **Plan details changed, and why:**
  - **The channel says `line-hello` and `ping`, through the link, not the Terminal.** The channel is in the
    lazy chunk and may load after a connection opened; if the Terminal said hello, its answers could arrive
    before anyone listened. This way the channel never misses them, and a terminal whose view never loaded
    sends nothing new at all.
  - **The link is lent only while the view is mounted**, not to every Claude Code tab with the setting on:
    `App.agent-pane-off.test.tsx` (step 1's "off means today") requires a tab never turned to its
    conversation to get exactly a bare terminal's props. It caught my first version.
- **Decisions of mine (for the PR body):**
  - A line not `written` takes back the lines waiting behind it (`not-sent`), so no line reaches Claude Code
    ahead of one sent before it. The spec says "Lines match in the order sent" but not this case.
  - A line's result is awaited at most 10 s (Tower answers within about 4 s, detail 7); then it is
    `unknown`, as on a drop, and the connection is taken as stale. Without it a half-open socket after a
    phone sleeps would show "Sending…" forever.
  - `reconnect({ stale: true })` replaces an open connection that answered nothing (hello 5 s, line 10 s),
    so the plan's "the next Send reconnects" works on a half-open socket; plain `reconnect()` does nothing
    on an open or opening one, as planned.
- **Adjacent fix:** Refresh while a socket was still opening made a second socket beside it (both live, the
  first one's output also written to the screen). Refresh and the link now share `connectAfresh()`, which
  lets the opening socket go first (handlers removed, closed). Tested.
- Fixture: the fake PTY socket records every control frame (`controls`) and answers the box's frames as a
  Tower that takes lines, or as `window.__ptyLines[path]` scripts. `TerminalTraffic` gains `controls`.
- Tests: channel (27), Terminal's link (13, incl. the Refresh fix), AgentPane (4 new); Playwright
  (`channel.scenarios.ts`, run by `conversation-view.spec.ts`): setting off, codex tab and an unflipped
  Claude Code tab send no frame of the box's; turned on mid-session, the one connection carries
  `line-hello`, `ping` and nothing else (no resize, take or reconnect).
- Environment note: on this machine's Node 26, apps/web's jsdom suites need
  `NODE_OPTIONS=--no-experimental-webstorage` (Node's own `localStorage` shadows jsdom's); CI runs them on
  Node 22. Pre-existing, not changed here.

### Note: the refresh after phase 4 did not run (2026-12-11)

Porch handed a context-refresh task at the page_channel → box_on_the_phone boundary. I filtered its output
down to task subjects and so never saw the two `afx self-refresh` commands; a boundary refreshes once, and
the skill says not to retype them, so this boundary went without a refresh. Nothing was lost: the state
file and this thread carried the work on through a later summary. Lesson for me: read porch's task output
whole at a boundary.

## Phase 5: box_on_the_phone (2026-12-11)

The box under the state line, sending on the phase 4 channel; each sent line drawn as the person's prompt.

- New in `apps/web/src/conversation/input/`: `keys.ts` (R8.2 as one pure function, IME included),
  `pending.ts` (detail 4's matching), `notices.ts` (R8.8/R8.9 wording), `InputBox.tsx`, `SentLine.tsx`,
  `boxPrompts.tsx`, `useKeyboardInset.ts`.
- Decisions:
  - Only `written` lines are matched to the record (detail 4: "after written"), plus `unknown` ones, so
    detail 1's notice goes when the record shows the line.
  - D3's "does not change shape": the recorded prompt of a line the box sent keeps "Sent" (a uuid →
    control-characters-removed map in context) and does not gain "Typed while Claude Code was working".
    After a reload the page no longer knows which prompts were its own, so the word is gone then.
  - A queued line is drawn as the page's line, "Queued", in place of the record's queued item, never
    twice.
  - Line keys are unique page-wide, not per channel: a channel replaced (the link lent again) cannot
    confuse its lines with the old one's.
  - History is in memory for now, so R8.8's "press ↑ to get it back" holds; phase 8 adds storage, caps and
    the never-kept rules.
  - Stop is drawn and disabled; phase 6 gives it `onStop`.
  - R8.1 focus: a tab opened in Conversation mode on a fine pointer focuses the box, but the box never
    takes focus from a control in its own tab. Issue #2226's scenario (the icon keeps focus after a
    keyboard flip, and its arrow opens the panel) caught the first version, which stole it.
  - A refusal reports the state at the press: the wake it starts moves the channel to `checking` at
    once (Playwright caught "Connecting" where "Not connected" was meant).
- Adjacent fix, `ScrollKeeper.tsx`: a reader at the bottom stays at the bottom on any update, and
  when the scroller's own height changes (ResizeObserver). Before, only new content re-pinned, so the
  keyboard's padding (or a growing box) left the newest item under the box. The full suite passes with it.
- Test fixtures: the fake terminal socket gains `ptyGone` (close 4404, so the terminal gives up),
  `__ptyDrop`, `resultDelayMs` and `answeredAt`; a script set before the page loads is kept. The
  `InputDriver` (driver.ts) and `FixtureInputDriver`; `input.scenarios.ts` run by
  `conversation-input.spec.ts`, which joins CONVERSATION_SPECS and the Firefox/WebKit CI step.
- Checked: tsc (app and tests), apps/web vitest 101 files / 1626 tests, Playwright full suite 115 passed,
  input spec 22/22 in Chromium. Firefox/WebKit not run here: the installed builds are other revisions and
  installing is a download, so CI's dashboard-e2e job runs them.

## Phase 6: stop (2026-12-11)

Stop, the hand-back, Clear it, and the line Claude Code has not taken, end to end.

- **The architect's request after step 5, done first:** Send and Stop are compact icon buttons (an up
  arrow, a square), 36 px on a desktop and 44 px on touch, still in fixed places (D1), so on a 390 px
  phone the box gets about 265 px instead of about 210. Their accessible names and titles stay "Send" and
  "Stop". "Stopping…" is Stop's busy state (`aria-busy`, a hollow pulsing square, still with reduced
  motion), never words, plus a hidden status line for screen readers. The same buttons on a desktop.
  Nothing else was added on screen. The owner's phone test is the architect's to arrange (after merge and
  install, on the real Tower); nothing was built for it.
- Tower: `input/keys.ts` (new). `pressKey`: one `'operator'` hold; `decideKey` decides on the settled
  reading in the same synchronous step as the first key's write. `watchHandBack`: after a Stop that was
  written, settled readings for 4 s until the box holds text. `line-channel.ts` takes `key` frames:
  `shift-tab` and anything else not R13.7's are `rejected` (bad id → id 0), and so is a terminal that is
  not Claude Code's. It keeps the connection's last line written (`written` or `interrupted`) for Press
  Enter and the hand-back, and sends a second `key-result` (`composerBusy`, `handedBack`) when the watch
  sees text. `tower-websocket.ts` closes the channel with the socket, which ends a watch.
- Types: `KeyRefusal` on `key-result` (`refusal`, with `not-ready`), `STOP_WATCH_MS` (4 s), and
  `PASTE_PLACEHOLDER`, now one pattern for the page's record matching and Tower's Press Enter.
- Page: `lineChannel.press(key, onHandBack)` → Tower's answer, `unknown` (connection lost or silent: it
  may have been pressed), or `not-sent`. `StopButton.tsx` (Send and Stop), `InputNotice.tsx` (Clear it,
  Open terminal, Dismiss; on a phone the buttons take a row of their own, together). `notices.ts` gains
  detail 5's words. The `composer-busy` refusal offers Clear it too, as R8.8 says. "Not taken yet" is
  on the line's own item (R8.11 says "the line's item"; the plan had put it in the notice).
- Decisions:
  - **Stop with text in Claude Code's box: refused (`box-holds-text`)**, with Clear it and Open terminal.
    Phase 1 left this case for phase 6 to decide. I checked the `draft-while-working` capture again:
    with text in the box mid-reply, Claude Code draws neither its status line nor "esc to interrupt". So
    the screen cannot tell a working Claude Code from an idle one, and C3 allows Esc only where the
    screen shows it working. This adds one refusal and one sentence to detail 5's list.
  - Stop into an ask's dialog writes Esc (detail 9 counts the dialog as working; it cancels the ask).
  - Stopping ends at once on a refusal (nothing was written). On `written` or `unknown` it lasts until
    the state changes or 4 s.
  - Clear it writes Ctrl+U, then Backspace+Ctrl+U for each further row of the box, 15 ms apart, at most
    50 rows (inside a line's 0.8 s budget). Phase 1 measured that Ctrl+U takes back one row of the box.
  - Press Enter and the hand-back compare with the connection's last line, white space aside; a pasted
    line also matches the placeholder. A placeholder in the box was never captured, so that match rests
    on the pattern the record shows. Phase 9's contract check can confirm it.
  - "Not taken yet" is silenced by a turn start since the line was SENT: `turnStart` moved on, or, from
    a Tower without it, idle → working. That covers a turn-start report that reaches the page before
    `written` does.
  - Stop is enabled whenever the served state says working. On a connection that is not ready the press
    sends nothing, says so ("Not stopped: not connected. Press again once reconnected."), and asks the
    terminal for a fresh connection, as Send does (SC2.21).
- Tests: `input/__tests__/keys.test.ts` (40): the decision table; C2's screens (first-run and account
  dialogs) write nothing for any of the three keys; Stop pressed every 100 ms across every capture writes
  Esc only inside a turn, and is refused in each capture's last second; the permission dialog; a draft
  mid-reply; a second Stop after the first; the races (the turn ends, or the box clears, while a key
  waits behind a held lock); Clear it on one row and on several; Stop behind a line; busy on the lock and
  when no reading settles; the watch on `stop-early` (handed back, or someone else's text) and on
  `stop-text` and `stop-queued` (nothing in 4 s). Line channel: key frames (a watch that throws
  included). Socket: 3 (a key is never typed and never the size holder's, SC2.17; not Claude Code's;
  the socket closing ends the watch). Page: the channel's keys, notices (new file), not-taken in pending.
  Playwright, both sizes unless noted: Stop's life cycle with SC2.28 while stopping, the 4 s release
  (desktop), refusals, the hand-back with a line refused until Clear it, and not-taken with Press Enter,
  not shown when a turn started.
- A finding for the captures' readers: their served states do not show the turn Claude Code runs for a
  queued line once the first turn ends (`stop-queued`, `queued-and-message`). The Stop test takes those
  turns from the record's own prompts.
- Checked: tsc (types, Tower, web app and tests); Tower conversation + socket tests 210/210 after the
  last change (645 across `servers/conversation/` before it); web unit 102 files, 1647 passed (1 skipped,
  pre-existing); Playwright in Chromium, every spec with the terminal-in-agent-pane project, 124/124
  (the input spec alone 31/31); screenshots at both sizes in tmp/step6-screens/ (untracked). Firefox and
  WebKit run in CI's dashboard-e2e job only. Next: phase 7 (#2128's interrupt watch).

## Phase 7: interrupted_state (2026-12-11)

#2128 (still open): the served state leaves `working` after an interrupt, from a sign on Claude Code's
screen, never a timer.

- `agent-state/interrupt-watch.ts` (new). Armed after an Esc or Ctrl+C reaches a Claude Code terminal
  through Tower while its agent is in a turn: the page's Stop (line channel, after `written`),
  `afx interrupt` (the ESC route), `afx send --interrupt` (immediate and delayed ^C) in
  `tower-routes.ts`, inside each locked write right after its key; a lone `\x1b` or `\x03` from any
  window in `tower-websocket.ts`. It reads the mirror every 250 ms; two settled readings in a row that
  show the box, no working sign, and a positive sign end the turn at the interrupt's time. It gives up
  after 5 s (extended by another interrupt of the same turn).
- **The signs, one per case (#2128 asks the PR to say):** after output began, Claude Code's
  `∷ Interrupted · What should Claude do instead?` row under the turn's prompt (`INTERRUPTED_ROW`,
  2.1.345, `contract.ts`); before any output, the turn's prompt back in the box, compared with the
  prompt as echoed above the box when the watch was armed (`readAboveBox`, `composer.ts`). An interrupt
  row above the turn's prompt is an earlier turn's (stop-text-40 has one) and does not count.
- `store.ts`: `interrupted(ws, agent, session, at)`: idle since `at`, a `turn-ended` notice, only while
  that session is in a turn begun no later than `at` (`inTurnAtInterrupt`, one rule for the watch and the
  store). It closes the turn (`closedTurnAt`): the same session's tool-activity, needs-input and
  turn-ended are `stale` whatever their hook time, until a turn-started later than `at` or any
  session-started. A background-work hold is not interrupted.
- **Plan deviation:** the tracker, on the record's interrupt marker, arms the watch instead of calling
  the store. With a line queued, Claude Code records the interrupt and runs the queued line at once
  (phase 1); the record alone would serve idle while it works. The screen decides.
- **Adjacent fix (for the PR body):** the rule covers `needs-input` too. Spec 1595 measured that an ask
  declined with Esc ends the turn with no hook and no idle notice, so `afx interrupt` (or a Stop) on an
  ask left the agent `needs-input` until its next prompt. Not captured on 2.1.345: if Claude Code does
  not draw the interrupt row after a declined ask, nothing changes. A dialog on screen is never a box,
  so the watch cannot act while the ask is up (tested on the permission capture).
- Captures (SC2.9's automated half): stop-early (prompt back), stop-text and stop-text-40 (interrupt
  row) leave working 750 ms after the Esc. **stop-queued shows no sign** (its Esc lands on an idle
  Claude Code after the queued line's turn): a state still served working stays so. An Esc the turn
  survives (long-110 mid-turn) and a draft mid-reply (draft-while-working: no working sign drawn) leave
  it working. Mutations checked: without the interrupt-row sign 6 tests fail; with any box text taken
  as the sign the draft test fails.
- Known limits: an Esc Tower never saw (`afx attach`) with no page streaming the agent keeps today's
  behaviour; if output is still unparsed when armed and Claude Code's hand-back is parsed first, the
  prompt is not known and the before-output case keeps today's behaviour; a person editing the
  handed-back prompt within the watch likewise.
- Tests: interrupt-watch (26), store (+13), composer readAboveBox (6), line channel (2), socket (2),
  tracker (1), routes (2 new, 3 extended). Build and the full unit suite green before the needs-input
  extension (691 files, 16305 tests); after it, the affected suites 28 files, 1240 tests.

## Phase 8: history_and_guards (2026-12-11)

History and draft kept on the device (R8.3, R8.4), the menu guard and the `/` and `@` hint (R10.1,
R10.2), and the two clear actions behind View options (D2).

- New: `apps/web/src/conversation/input/history.ts` (the record, caps, expiry, the 512 KiB total, the
  retry after dropping the oldest records, memory after that), `neverKept.ts` (R8.4's table, one named row
  per shape). `packages/types`: `CLAUDE_MENU_COMMANDS` (the spec's nine, for phase 9's contract check) and
  `menuCommand`. `AgentPane` passes the tab id to the view; the view keeps one `TypingHistory` per tab.
- Decisions:
  - Sizes are a string's `length` (UTF-16 code units), the 8,000-character entry cap included; a record's
    size counts its key. A record over 64 KiB loses its oldest entries first, its draft last.
  - Every write reads the record fresh (two windows on one tab), and also sweeps every record for
    expiry and the 512 KiB total. A walk reads the record when it starts and keeps that list until it
    ends. Storage that stops answering mid-visit: the walk keeps what was last read.
  - A refused write is retried once after dropping the records written longest ago, as many as free the
    record's own size. Then the box works from memory for the page's life and says "This browser is not
    keeping your typing history." once per box, as its own dismissible note, not in the notice slot (a
    refused line's notice would hide it).
  - The draft is saved 400 ms after it stops changing, and at once when the page goes away (`pagehide`)
    or the box unmounts. A draft that becomes credential-shaped removes the kept one.
  - The never-kept prefix rule ("at the start or after anything but a letter, digit, `_` or `-`") applies
    to every row, as written: `db_password=…` is not caught. A leading space means the character ' '.
  - The menu guard reads the line trimmed and case-blind (` /Model ` is held); with arguments it is sent.
  - **Deviation from R10.1's wording:** the `/` and `@` hint is drawn above the box's row, beside the
    paste note, not under the box. Under it, the box would move up as its first character is typed. The
    row stays put (tested).
  - Clear this tab's history and draft also empties the box (the draft is the box's text). Clear all
    also forgets the in-memory lines of every box in the page; other tabs' boxes keep the text they show.
  - The menu's sentence: lines and draft are kept on this device; text starting with a space or shaped
    like a password, key or token is not kept: "a guard against common shapes, not a guarantee".
- Test strings for the credential shapes are joined at run time so no line of a test file looks like a
  credential to a secret scanner.
- Checked: tsc (app and tests); apps/web vitest 105 files, 1704 tests (new: history 27, neverKept 26,
  menuCommand 3); the input spec 43/43 in Chromium (9 new scenarios, phone and desktop where they say);
  the full Playwright suite 136 passed. Mutations: without the `pagehide` flush the reload scenario
  fails; without dropping the oldest records before the retry the storage-full scenario fails.

## Phase 9: real_tower_and_contract (2026-12-11)

Every scenario of the box on a real scratch Tower through the Codev Cloud prefix stand-in (SC2.15), the
criteria only a real Tower shows, the contract check's input items, and the docs.

- New: `e2e/claude-stand-in.ts` (a program named `claude` that draws with step 1's `ClaudeScreen` and
  takes keys as Claude Code does: typed text, a bracketed paste and its placeholder over 800 characters,
  LF as a new line, Enter at idle begins a turn and mid-turn queues, Esc with the interrupt row after
  output or the hand-back before it, Ctrl+U, Backspace; told what to draw through a commands file, its
  state written after each draw), `e2e/conversation-input-driver.ts` (`TowerInputDriver`, and
  `standInCommand`, the wrapper script that runs the stand-in under tsx), `e2e/spec-2141-input.test.ts`,
  `e2e/conversation-suite.ts` (step 1's `siteFor`, `mark` and `expectClean`, moved so both suites share
  them), `apps/web/playwright/conversation/device.ts` (the device methods, moved out of the fixture
  driver so both input drivers share them).
- The prefix stand-in now passes Tower's side of a WebSocket frame by frame, so a test can delay
  Tower's frames to a socket in order (or hold them until a drop), reset a socket and refuse its
  reconnects for a while, or close it with 4404 after the last whole frame. The browser's side is
  piped as before. `TowerPaneDriver` gained `anotherWindow`, a second device of another size, the
  socket record of lines, keys and results, and an architect command of the suite's choosing.
- **Deviations from the plan:** the stand-in is `.ts` run by tsx, not `.mjs` (it draws with the TS
  `ClaudeScreen`, one drawer); it writes no record and posts no reports: the driver does both, as step 1's
  drivers do, so a scenario's own record entries are not written twice. The input driver has its own file.
- `ClaudeScreen` changes for step 1 too: the box draws its text; the idle mode line says "? for shortcuts"
  where it said "esc to interrupt" (Claude Code 2.1.345's, from the captures); while the box holds text
  there is no status line and the mode line is bare, mid-turn too (measured in phase 1: with text in its
  box Claude Code draws no sign of working; Tower's Stop relies on it, and the first run caught the
  stand-in drawing a working screen over text). Step 1's suite passes with them.
- Stub-only scenarios, each with its reason in the suite's `FIXTURE_ONLY` (and a test that each name
  exists, once): every refusal in turn (`not-writable`, `dropped`, `interrupted`, `rejected` come from no
  screen; the screen's `busy`, `composer-busy`, `not-ready` have a real test); a Tower without support;
  the axe check (its notice comes from a scripted `composer-busy`); the served state still working 4 s
  after a Stop (on a real Tower the interrupt watch ends the turn within a second); four Stop refusals on
  one screen and Press Enter refused then written on one screen (each has a real test from its own
  screen). Everything else runs as written.
- Real-Tower-only tests: SC2.17 (a desktop window holds the size while a phone sends, stops and clears;
  size, resize count and holder unchanged); SC2.5 whole (reset drop with reconnects refused 4 s, typing
  kept, reload keeps the draft, nothing reaches the stand-in until a fresh Enter); SC2.4 whole (a marker
  in three lines, a short one at idle, then mid-turn one with a tab (a paste) and a long one typed in
  pieces, found in neither Tower's log nor `global.db` and its journal); line refusals from the screen (busy on frames that never finish, composer-busy over text typed
  at the terminal, not-ready under a permission dialog; Clear it on a box emptied meanwhile says so);
  Stop's refusals from four screens with no Esc reaching the stand-in; Press Enter after a lost Enter
  (refused on other text, written on the line); Stop before and after output with the served state idle
  within 2 s; control characters (a tab line arrives as one paste, no Esc or Ctrl+C acts; Tower rejects a
  control-only line and any line or key to a codex terminal or a shell, on a socket of the test's own).
  SC2.6's key-to-paint runs with `CONVERSATION_EVIDENCE=<dir>`.
- Adjacent fixes in step 1's tests, found by running them beside step 2: three locators of the view's
  "Reply complete" announcer matched the box's "Stopping…" region too (now the `aria-live` one, as the
  cards scenario already had); the keyboard-reach check counted disabled controls (Send with nothing
  typed, Stop at idle), which take no focus by design; the R2.6 test's driver is typed as the real
  Tower's (it was `ConversationDriver`, a type error Playwright does not check). The focus scenario now
  hides the view with the other Claude Code tab, which shares its pane in both drivers (a real dashboard
  puts the codex builder in the other pane).
- Contract check (`claude-contract-check.mts`, helpers in `lib/claude-session.mts`): after `/clear`, on the
  new record, lines and keys through the page's own frames: `input-ready`; a short line, one of six lines
  (~1,100 bytes), one ending `@slow.sh`, and one over 4,700 bytes, each recorded as detail 11 says
  (SC2.27); whole frames at idle; a Stop at idle refused; a line mid-turn enqueued and taken; the working
  screen; Stop during text (interrupt row, marker, served idle within 2 s); Stop before output, twice
  (hand-back; then Tower leaving it 3 s, a line refused `composer-busy`, Clear it; then Press Enter and the
  line taken); a paste's placeholder (`PASTE_PLACEHOLDER`), Press Enter refused on it, Clear it; the safe
  menu commands opened and closed with Esc (never `/model`, `/login`, `/logout`; one that opens no menu
  here is reported, not failed: the list errs safe). `--evidence` adds SC2.7, SC2.8 and SC2.9 through
  the page in a headless Chromium on the scratch Tower.
- Docs: arch.md (typing and Stop under the conversation view), testing-guide.md (the suite, the stand-in,
  the contract check's new part).

### Contract check, first run on real Claude Code (2026-12-11, the architect's word)

One run, Haiku by the command line, scratch Tower with its own run folder, Claude Code 2.1.346. It
stopped partway, at 280 s, and was not repeated without a new word.
- Screens: the session reached the empty composer directly; no limit, account, sign-in, update or credit
  screen at any point; the folder-trust question did not appear (the scratch path was already trusted
  from an earlier step 1 run on that port). Model key `fable` before and after.
- Step 1's items all passed. Step 2's, 13 of 14 passed: input-ready; a short line, six lines (998
  bytes, recorded as typed), `@slow.sh` (whole), a 5,370-byte paste (inside `<pasted_content>`); whole
  frames at idle; Stop at idle refused not-working; a line mid-turn enqueued and taken; the working
  screen; Stop during text (interrupt row, marker, served idle 756 ms); Stop before output (hand-back,
  `composerBusy` and `handedBack`, served idle 756 ms, first attempt); the stopped line left in the box
  3 s, a line refused `composer-busy`, Clear it emptied the box; a second hand-back, Press Enter
  written and the line taken.
- Failed, the check's own input: the placeholder item pasted about 950 characters, which Claude Code
  draws as text. Tower pastes only lines over 4,700 bytes; the item now pastes 64 rows, over that.
- Stopped at the menu commands: `/config` opens a settings panel below the echo `❯ /config`, and the
  check read the echo as the box still holding the command, so it saw no menu, sent no key, and timed out
  waiting for the idle screen. The menu is now identified by its footer below the echo (checked on the
  saved screen). The guard words were also too broad: the panel lists "Continue automatically at usage
  limit" as a setting; they are now a dialog's phrases.
- Not reached: the other menu commands, step 1's evidence timings, the page evidence (SC2.7-SC2.9).
- Cost: 26 Haiku replies, about 2 cents at API rates. 2.1.346 not added to the versions file (no full
  pass). Afterwards: scratch Tower and session stopped, run folder removed, no strays.
- The architect gave word for a second run, once, adding: Esc is the only key in a settings panel, sent
  only once its footer identifies it; and the owner's settings files are compared before and after.

### Merge, suites on the merged head, the second contract run (2026-12-12)

- Merged origin/main (the shellper queuing output instead of dropping it, issue 2234): clean, no
  conflicts. On the merged build: the unit tests 696 files passed; both conversation suites through a real
  Tower 94 passed, 15 skipped (the fixture-only cases, each named with its reason, and step 1's).
- SC2.6 key to paint (headless Chromium, real key events, keydown to the second animation frame, 220 keys
  each): median 5.1 ms, p95 8.8 ms at 0 ms added one-way delay; median 5.4 ms, p95 8.6 ms at 300 ms.
- Second real Claude Code run (the architect's word, once; added: Esc the only key in a settings panel,
  sent once its footer identifies it; the owner's settings files compared before and after). Stopped at
  125 s on my own guard: the placeholder paste of 64 rows came to 4,662 bytes, under the 4,700 the guard
  required, and I had not evaluated it before the run. It threw before the paste was sent. 44 pass, 0 fail,
  2 info: all of step 1, and every input item through Press Enter. Not reached: the placeholder, the menu
  commands (so no settings panel was opened), step 1's evidence timings, the page evidence. No dialog of
  any kind; model key, settings.json checksum unchanged; no ~/.claude.json top-level key added or removed,
  and the values that changed are caches and counters the Mac's other sessions changed in the 25 minutes
  before too. About 2.6 cents. No third run, by the architect's word.
- The paste is now built up to its length (79 rows, 5,757 bytes, measured by running it).
- Lesson: a guard written for an irreplaceable run is evaluated before the run, not trusted. A one-line
  `node -e` would have shown 4,662.

### PR first, by the architect's ruling (2026-12-12)

- The architect's ruling: the pull request first, without the third real run. The stand-in pass and the
  one real run come after the PR is up and before any merge.
- CI's dashboard-e2e run on the last head failed one test on Linux: R8.1, desktop size, focus "inactive"
  on every retry (passes on the Mac; Windows run green). Cause, in my driver: the real-Tower driver clicks
  the right pane's tabs to mount them, and on a slower machine the view focuses its box first, so the
  click takes the focus away. Reproduced locally by making the driver wait for the box's focus before its
  clicks (failed as on CI); fixed by putting the focus back where the page had put it after the driver's
  own clicks (passes in that order and in the usual one).
- Review written; three lessons routed to lessons-learned.md (Testing). The unfinished start of the
  stand-in pass (`scratch-claude-tower.mts`'s stand-in option) is set aside as a patch, out of this head,
  for after the PR.

### PR #2242 up; review round 1 (2026-12-12)

- PR #2242 opened from the drafted body; CI on 2215aaa74 (dashboard-e2e, Windows) still running then.
- Consultation: Codex REQUEST_CHANGES with no code defect. Its three points are all merge preconditions:
  the stand-in pass and the real run, the owner's iPhone test, and CI. Claude APPROVE with two small,
  correct points, both fixed in place:
  - `session-submit.ts`'s header said Stop always passes a `'line'`. The view's Stop is a holder that
    waits `waitMs` and then answers `busy`; only `--interrupt` passes.
  - `AgentPane`'s `TerminalLink` lived in a `useMemo`. It now lives in state keyed on the terminal's id,
    because a discarded memo would rebuild the line channel and drop a line in flight.
- Claude also noted that no real run sent a slash command with arguments through the page. That check is
  added to the stand-in pass and the real run before the merge.
- apps/web unit tests on the fix: 1739 passed, 1 skipped (Node 26 here needs
  `NODE_OPTIONS=--no-experimental-webstorage`, as noted above).

### CI on 2215aaa74; the stand-in pass green (2026-12-12)

- CI on 2215aaa74 came back red twice:
  - dashboard-e2e: R8.1 (desktop) still failed on Linux, `toBeFocused` "inactive" on every retry. Putting
    the focus back after the driver's tab clicks raced the view taking it while the clicks ran. The
    driver now mounts tabs with a dispatched click event, which runs the tab's handler and moves no
    focus, so the driver's own mounting cannot touch what R8.1 reads.
  - Windows unit tests: `hot-tier.test.ts` (from main, #2238) split `lessons-critical.md` on `'\n'`, so a
    CRLF checkout never found the rule line. builder/aspir-2225's Windows run failed the same way. The
    architect: the one-line fix (`split(/\r?\n/)`) goes in this PR, and aspir-2225 gets the identical
    line, so the two merge cleanly whichever lands first.
- The stand-in pass, against `claude-stand-in-scripted.ts` (a scripted Claude Code that draws the screen,
  writes the record and runs the hooks), took four runs:
  1. Tower would not start the architect: it asks `claude auth status --json` first. The scratch Tower
     now puts a `claude` shim on its PATH that answers only `--version` and `auth status`.
  2. The first turn never ended for the check. The stand-in ran `async` hooks without waiting, so
     PostToolUse's report reached Tower after Stop's and set the ended turn working again. Stop now waits
     for the turn's hooks still running, and a tool result is followed by a pause, as a model call
     would give.
  3. Three paste items failed. Two came from the stand-in: a paste's line breaks arrive as CR and were
     not taken as new lines, and a paste end marker split across two reads was never seen. The third
     was the check's own fault, and the real run would have hit it too: `boxRow` looked for the prompt
     sign followed by a space, and a screen row comes with its trailing spaces trimmed. On an empty box
     it found an earlier prompt's echo instead, and took that for the paste's placeholder before the
     paste was drawn. It now also takes the prompt sign alone as the box's row. The same fix makes the
     menu item's "no box below the footer" see an empty box.
  4. PASS: the whole check to its end, 47 items passed, the menus last, the slash command with arguments
     (`/compact …`) among them. The run folder was removed and no processes were left.

### The third real run, and what it found (2026-12-12)

- On the architect's word, one real run (2.1.346, Haiku). All guard inputs were evaluated beforehand: the
  line sizes against `LINE_TYPED_MAX_BYTES`, the terminal paste's size, the stop words against every
  prompt the check sends and the known panel phrases, and the menu footers. One stop word was added
  (`run /login`).
- 45 passed, 1 failed, then it stopped at 289 s in the page evidence. About 3 cents at API rates.
  Settings unchanged; no new folder-trust entry; two new session records. Not reached: SC2.8/SC2.9
  before output on the page, and the menus.
- New on real Claude Code: the slash command with arguments, step 1's evidence timings, SC2.7, SC2.9
  after output.
- FAIL `input-paste-placeholder`, the check's fault. 2.1.346 draws the box's sign with a no-break space
  and redraws only changed cells, so the box reads `❯` + no-break space + `[Pasted text #3 +78 lines]`.
  An echo of a past prompt has a plain space. `boxRow` matched only the sign and a space, so it read an
  echo. The stand-in now draws its box as 2.1.346 does (pass 5 drew only the empty box so and still
  passed: the session's reader trims a lone no-break space; pass 6, every box row so, failed as the real
  run did). `boxRow` takes any white space, and the wait asks Tower's classifier for text in the box first.
- STOP at SC2.8, a product fault in Tower's line channel. After a Stop that writes, Tower watches the box
  for 4 s for a hand-back. A Stop during text, then within 4 s a line and a Stop that Claude Code handed
  back: the first Stop's watch saw that hand-back too and answered it late, "holds text". On the page
  that notice replaced the right one 23 ms after it appeared. A person stopping twice within 4 s gets
  the same. Fix: each terminal counts turns at its box (a Stop written, a line's delivery begun, from any
  connection), and a Stop's watch holds only while its turn is the last. Unit tests (three failed before
  the fix) and a real-Tower page test that records every notice from the second Stop until the first
  Stop's watch is over, and Tower's answers by key.
- The page test failed first against Tower without the fix, at the check right after the second Stop: the
  page showed "holds text". With the fix it passes. Stand-in pass 7 passed every item; Tower's log has only
  the right hand-back answers.
- Both conversation suites through a real Tower: 94 passed, 16 skipped. CI on faa920d1f green: dashboard-e2e
  (R8.1 now passes on Linux) and Windows (the hot-tier fix).
- The architect's word is needed for one more real run, to cover the menus and the page evidence that run
  3 did not reach.

### Real run 4 (2026-12-12, 20:55-20:58Z)

- On the architect's word, after both fixes. Guards evaluated first, as before. The new `boxRow` was also
  replayed on run 3's real screen: it reads `[Pasted text #3 +78 lines]` (2.1.346 places the words with
  cursor moves and puts its "paste again to expand" hint two rows lower).
- 46 passed, 0 failed, 2 info. Everything before the menus passed on real Claude Code, among it the
  placeholder item and, on the page, SC2.8/SC2.9 before output. Tower's log: no late answer from an
  earlier Stop.
- It stopped at the menus. `/config` opened and its footer identified it ("esc to close"). One Esc, the
  same raw path as the Esc that interrupted text earlier in the run, drew nothing in 8 s; the panel
  stayed open, and the check sent no further key. No keyboard-mode change around the panel. Why the
  panel ignored it is open; the stand-in closes on the first Esc, so the rehearsal can't show it.
- On the Mac: two new session records; settings and `~/.claude.json`'s keys unchanged; no new trust entry;
  about 3 cents. Reported to the architect, with a recommendation (find out from Claude Code's own code how
  the panel takes Esc; `/config` last among the menus) and no second Esc without their word.
- The architect agreed: read 2.1.346's code for how the panel takes Esc; `/config` last; never a second key
  into a panel. Reading did not settle it: the native build ships compiled bytecode, only strings readable.
  Answered from our code: the page refuses a bare menu command before anything is written, and nothing
  done through the page depends on the check's Esc (Tower writes no page key into a menu screen).

### Real run 5, the last for this PR (2026-12-12, 21:09-21:12Z)

- On the architect's word, `/config` last among the menus; guards evaluated first, as before.
- 46 passed, 0 failed, 2 info. Everything before the menus passed again on real Claude Code.
- Menus: `/resume`, `/permissions`, `/mcp`, `/hooks` each identified by footer and closed by one Esc.
  `/agents` is no menu on 2.1.346 ("The /agents wizard has been removed."), so the page's refusal of a bare
  `/agents` now says something untrue (harmless; the architect's call whether to drop it). `/config`: one
  Esc drew nothing in 8 s, as in run 4; no second key; the run stopped there.
- On the Mac: two new session records; settings and `~/.claude.json`'s keys unchanged; no trust change;
  about 3 cents. Run folder removed; nothing left running.
- Named as not verified on real Claude Code in the review and the PR body: Esc closing `/config`, and
  `/agents` as a menu. 2.1.346 stays out of the versions file. Staying at the pr gate.
- The architect: the real runs are closed. `/agents` stays on the menu list (older versions open a menu for
  it; refusing a bare `/agents` writes nothing), so no follow-up. Staying at the pr gate.

### Verify: the PR's head running (2026-12-12, 22:59-23:10Z)

- The human approved the pr gate (relayed by the architect, head 5c04cc8); porch approve, then verify.
- No `afx dev` command is configured for this repo, and installing the head would replace the codev the
  Mac's main Tower runs, so the head ran from its own build: `pnpm build` of b8957dfc1 (5c04cc8 plus
  porch's two status.yaml commits), its Tower on scratch ports with its own run folders, never 4100.
- `pnpm claude-contract-check --port 14339 --evidence --stand-in`: PASS, 47 items, to the end. The page in
  Chromium: a line typed and sent, a line queued mid-turn shown Queued then as the prompt (SC2.7), Stop
  after output with the interrupt row (959 ms), Stop before output with the hand-back notice, a line onto
  it refused composer-busy, Clear it, Press Enter taken again; the menus, `/config` last, each closed.
  (SC2.7 read "Sent" only at 9,008 ms: the stand-in queues faster than the check's first look, so "Sent"
  was caught only in the 2 ms before the prompt; real runs 4 and 5 showed Sent, Queued, prompt in order.)
- Spec 2141's page tests through the head's real Tower (`spec-2141-input.test.ts`, TOWER_TEST_PORT=14104):
  44 passed, 12 skipped (the stub-only cases, each named), among them the two Stops within the watch.
- Real Claude Code was not run again: the architect closed the real runs after run 5.
- Nothing left running; the run folder removed.
