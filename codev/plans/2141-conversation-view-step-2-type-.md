# Plan: Conversation view, step 2: type and answer from the page

**Specification**: [codev/specs/2141-conversation-view-step-2-type-.md](../specs/2141-conversation-view-step-2-type-.md),
step 2 of approved [Spec 2136](../specs/2136-a-conversation-view-for-agent-.md). "R8.6" and "SC2.3" are
Spec 2136's numbers; "C1" and "detail 3" are this step's spec's.

## For the owner

**What ships first.** The box, working on the phone: type a line and press Send while the agent is idle
or working; see it as Sent, then Queued or taken; press Stop. That is everything in this plan's phases.

**Recommended: two pull requests.** This plan is the first. Answering permissions, questions and plans on
their cards (R9) is the second, in an issue of its own (**#2230**, after this one merges). Three reasons:

1. Typing reaches you first, and is useful without the rest. Until then an ask still shows "Claude Code is
   asking in the terminal", with Open terminal, as today.
2. What R9 can offer is not known yet. The spec's detail 10 decides it from the measurement in phase 1,
   and it may be nothing.
3. Porch merges a project once, at its end. Two pull requests in one project would hold typing back until
   answering is finished; two projects would not.

**If you prefer one pull request:** answering is planned in full after phase 1's measurement (what it
builds depends on it), comes back to you as an addition to this plan before any of it is built, and runs
after phase 9. Typing then waits for it.

**Five small changes to the approved spec** (C1–C5, at the top of this step's spec) come with this plan.
The one you will see is a **Send button** (C5). The others make typing reliable while the agent works (C1)
and keep Stop and the other buttons from pressing keys into something you cannot see (C2–C4).

**One session of a real Claude Code comes first** (phase 1), before the box is built. It decides how a
long line is written into Claude Code, so that a long dictated prompt reaches the agent as your words and
not as "pasted text"; which asks the second pull request can answer; and it records the screens the tests
replay. The architect gets its exact commands and cost before it starts. One more such session comes
before the pull request, for the evidence.

**Before the merge**, your own phone is the test no suite replaces: an iPhone's keyboard over the box
(phase 5). The architect gets a scratch Tower to open on it.

**Approved by the owner 2026-12-11** (decision main-235): the plan, C1–C5, two pull requests. The
architect's additions D1–D3 (the spec's second table) are folded in below: Send and Stop keep fixed
places (phases 5 and 6), no new header button or terminal-tab control (phases 5 and 8), and a sent line is
drawn as the person's prompt from the start (phase 5).

## Executive Summary

The approved transport (the spec's Approach 1): a line is one frame on the terminal's own connection. Tower
writes it into Claude Code's box under the lock every other writer takes, and only when it sees the box
empty. Nothing about the terminal changes: not its size, not who holds it, not what a person typing there
sees.

The order is the shortest path to the box in use, after the one session it depends on (phase 1). Tower's
half comes first: the lock's new holder and a settled reading of Claude Code's box (phase 2), then the
delivery of a line (phase 3). The page follows: the line channel, with no visible change (phase 4), the box
itself (phase 5) and Stop (phase 6). After phase 6 the headline works end to end. Phase 7 makes the page
say "stopped" when it is. Phase 8 adds history, drafts and the menu guard. Phase 9 runs it all again on a
real Tower through Codev Cloud's path prefix, extends the contract check, and collects the evidence.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "measurements", "title": "Measured on a real Claude Code: asks, framing, Esc, and the captures"},
    {"id": "holder_and_reading", "title": "The lock's line holder and a settled reading of Claude Code's box"},
    {"id": "line_delivery", "title": "Tower writes a line sent on the terminal's connection"},
    {"id": "page_channel", "title": "The page's line channel on the terminal's connection"},
    {"id": "box_on_the_phone", "title": "The box on the page, at phone width"},
    {"id": "stop", "title": "Stop, the hand-back and the line not taken"},
    {"id": "interrupted_state", "title": "The agent's state leaves working on an interrupt (#2128)"},
    {"id": "history_and_guards", "title": "History, drafts and the menu guard"},
    {"id": "real_tower_and_contract", "title": "On a real Tower through the prefix, and the contract check"}
  ]
}
```

## Phase Breakdown

Paths are relative to the repository root. `servers/` means `packages/codev/src/agent-farm/servers/`;
`input/` means `servers/conversation/input/` (new); `live/` means `servers/conversation/live/`; `cv/` means
`apps/web/src/conversation/`; `scenarios/` means `apps/web/playwright/conversation/`.

### Phase 1: Measured on a real Claude Code: asks, framing, Esc, and the captures

**Dependencies**: None. **Starts only on the architect's word** on the session's exact commands, model,
directories and cost (sent with this plan).

#### Objective

The facts the rest depends on, and the recordings its tests replay, from one sitting of a real Claude Code
on scratch Towers:

- **Measured** (`--dangerously-skip-permissions`, as this workspace's agents run): which asks reach the
  PermissionRequest hook (R9.0, detail 10); how a line from the box is recorded, pasted and typed, and
  the typing pace that records as typed (detail 11); whether a trailing `@path` keeps its Enter; what Esc
  does early, mid-reply, with a line queued and at 40 columns, and which hooks run after it (R7.3, R7.5).
- **Recorded** as live-card captures (`claude-live-captures`, its privacy scan and a full read of every
  row before commit): `stop-early`, `stop-text`, `stop-text-40`, `stop-queued`, and `draft-while-working`
  (text typed into the box while a reply streams, a line queued, the box cleared). Each capture's
  expected file gains the **box's timeline** from the script's own keys: when the box held text and when
  it was empty, which is SC2.19's ground truth.

Nothing of the box is built before this.

#### Files to Create / Modify

- `codev/experiments/2141-type-and-answer-measurements/measure.mts`, `probe-hook.cjs` (new): the measuring
  session. Keys only on screens it identified first (the empty composer, this run's own folder-trust
  question, Esc at a dialog one of its own prompts asked for); anything else stops it with no key sent. The
  probe hook notes which hooks ran, for which tool, in which mode, never the tool's input; for two turns it
  answers a question and denies a plan after 4 s, to see that a hook's answer is taken in this mode.
- `packages/codev/scripts/lib/scratch-claude-tower.mts`: an option to launch Claude Code with
  `--dangerously-skip-permissions` in place of `--permission-mode default`.
  `packages/codev/scripts/lib/claude-session.mts`: `startUp` takes the footer that marks the ready
  composer (in this mode it reads "bypass permissions on", not "? for shortcuts").
- `packages/codev/scripts/claude-live-captures.mts`: the five scenarios above, and the box's timeline in
  each expected file. `live/__tests__/harness.ts`: `Expected` gains the optional timeline.
- `live/__tests__/captures/`: the five captures (after the full read).
- `codev/experiments/2141-type-and-answer-measurements/README.md` (new): method and results, counts, kinds
  and times only.
- `codev/specs/2141-…md`: under details 10 and 11, the branch that holds, with the measurement; no
  requirement changes.

#### Deliverables

- [ ] The session, its results, the README and the captures.

#### Acceptance Criteria

- [ ] Details 10 and 11 each name the branch that holds; detail 11 names the typing pace, if typed.
- [ ] The captures pass the privacy scan, and every row was read before commit.
- [ ] `~/.claude/settings.json`'s `model` key unchanged (checked by both scripts); nothing under
      `~/.claude` edited; the run folders removed afterwards.

#### Test Plan

The session is the test. On a screen a script does not know (the bypass warning, a usage limit, an
account dialog), it stops with no key sent, and the architect is told.

### Phase 2: The lock's line holder and a settled reading of Claude Code's box

**Dependencies**: Phase 1 (the captures)

#### Objective

The two primitives every later write rests on: a way to hold the per-terminal lock while reading the
screen, bounded; and a reading of Claude Code's box that is only trusted on a whole frame.

#### Files to Create / Modify

- `packages/types/src/conversation-input.ts` (new), re-exported from `index.ts`: R13.7's payloads as amended
  (`LinePayload`, `LineResultPayload`, `LineStatus`, `KeyPayload`, `KeyResultPayload`, `KeyStatus`),
  `LINE_MAX_BYTES` (64 KiB), and `cleanLine(text)`: every control character but newline and tab removed,
  `\r\n` and `\r` as newline, with how many it removed; null when nothing but white space is left (detail
  3). Both sides use it. `packages/types/src/websocket.ts`: the six frame types join `ControlMessage`'s
  union.
- `servers/session-submit.ts`: `SubmissionKind` gains `'line'`, and `holdSessionToRead(sessionId, kind,
  hold, { waitMs })` the async holder (R8.6, detail 7). It joins the chain at once, so a delivery behind it
  declines and an operator behind it waits under its own unchanged ceiling. It waits at most `waitMs`
  (2,000) for what is ahead, operators included. On expiry it runs nothing and answers `busy`, its link
  still following what it waited for, so no later writer is let past. Otherwise it runs `hold()` and
  releases when that settles. A `'line'` holder is not counted in `pendingOperators`; Stop and the other
  keys hold as `'operator'` (phase 6). An operator's ceiling may pass a line, as it may a delivery, so Stop
  always works; a line's hold is bounded under 2 s (detail 7), so this happens only if that bound breaks,
  and `watchBypasses` then reports the line `interrupted`. The module's header is amended to match: it
  lists this holder, and says why it, alone, reads the screen under the lock (bounded, and the only way
  the reading and the write are one step). `submitToSession` and `trySubmitToSession` are unchanged.
- `input/composer.ts` (new): `readBox(session, agent, now)`, synchronous, the spec's detail 8: `unsettled`
  when output is unparsed (`SessionScreen.peek()` null), the cursor is hidden (`cursorHidden` not `false`,
  `live/contract.ts`'s `isWholeFrame`), or the terminal had input within `INPUT_SETTLE_BEFORE_WRITE_MS`
  (300 ms, `mailbox-delivery.ts:723`). Otherwise one reading of the frame: `recognisedScreenDetail` (C2's
  screens), `classifyBuffer` as it is (clean → `empty`; `user-text` → `{ text }`, the rows
  `locateComposerRegion` bounds; anything else → `none`), and `working` (detail 9: `STATUS_LINE`, "esc to
  interrupt", an ask dialog's markers). `lookForSettledBox(session, agent, deadline)`: reads every 50 ms
  until a settled reading or the deadline. Lines and keys use this one notion of settled; nothing in
  `render-gate.ts`, `recognised-screen.ts` or `mailbox-delivery.ts` changes.

#### Deliverables

- [ ] The types, the holder, the reading.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.19 (detail 8); SC2.26's lock half (detail 7); SC2.22's `cleanLine` half.

#### Test Plan

- `servers/__tests__/session-submit-hold.test.ts` (new; controlled clock): a line holder against a delivery
  and an operator, both orders; expiry writes nothing and lets nobody past; a delivery declines while a
  line waits and while it holds; an operator behind a 1.9 s hold is not bypassed, behind a hold that
  overruns it is, and `watchBypasses` says so; chain and counters drain to zero.
- `input/__tests__/composer.test.ts` (new), SC2.19, over every capture (about 400 KB, step 1's six and phase
  1's five): output is fed whole up to each stretch where the cursor is shown, then **one byte at a time
  through that stretch**, reading after each byte (inside a hidden stretch every reading is `unsettled`
  by definition, so cutting there tests nothing; this keeps the run to seconds). Each settled reading is
  checked against the capture's ground truth: the box's timeline where phase 1 recorded one (text held:
  never `empty`; empty: never `{ text }` or `none`), and the frame the capture's expected file names
  elsewhere. The `permission` capture's dialog and every first-run fixture read `none`, with C2's
  screens named.
- `packages/types` unit: `cleanLine` (each control character, `\r\n`, a line of only control characters).

### Phase 3: Tower writes a line sent on the terminal's connection

**Dependencies**: Phase 2; phase 1 (the framing)

#### Objective

A page can send `line-hello` and `line` on a terminal's connection; Tower writes the line only into an
empty box, under the lock, and answers exactly once. Nothing on the page yet.

#### Files to Create / Modify

- `input/deliver-line.ts` (new): `deliverLine(session, agent, text)`, one `'line'` hold. Inside it,
  `lookForSettledBox` for at most 1 s (C1); on the first settled reading, **in the same synchronous step
  as that reading**: `empty` → the first piece is written; `{ text }` → `composer-busy`; `none` →
  `not-ready`. No settled reading by the deadline → `busy`. Framing as phase 1 decided (detail 11): R8.6's
  (`message-write.ts`'s constants and `framePieces`: at most 256 bytes and no tab, one write; anything
  else, one bracketed paste), or typed pieces at the measured pace, with Claude Code's newline key. Typed
  framing is used only up to the size that writes within detail 7's 0.8 s at that pace; a longer line is
  pasted, with the box's note (the spec's detail 11 gains that sentence). **Phase 1 decided: typed**, in
  100-byte pieces 15 ms apart, each new line as LF; a line holding a tab, or over about 5,000 bytes,
  pasted with the note. A trailing `@` word gets one space. Enter as its own write. `watchBypasses` across the write → `interrupted`; a write that returns
  false → `not-writable` before the first byte, `dropped` after.
- `packages/codev/src/terminal/pty-session.ts`: `lineTyped()`: the owner's-time count and the end of
  composing (which fires `submit`), without writing; called once, after the lock is released. The pieces
  go through `write(data)`, so they advance the input signal as typing does.
- `input/line-channel.ts` (new): one connection's state. `line-hello` → `input-ready`, **sent
  synchronously, before any await**, so it always precedes the `pong` of the `ping` after it. `line` →
  validated (id, text, at most 64 KiB, `cleanLine` not null, an agent the directory step 1 uses,
  `conversation/agents.ts`, identifies as Claude Code: detail 6), refused as `rejected` otherwise or while
  one is pending, else `deliverLine`. **Exactly one `line-result` per `line`**: the delivery runs in a
  `try`/`catch`/`finally`; an error before the first byte answers `rejected`, after it `dropped`, and is
  logged with the line's id. Logs ids, lengths and statuses only, never text.
- `servers/tower-websocket.ts`: hands those frames to the channel. **They are dispatched outside the
  handler's existing `try`**, whose `catch` writes the raw frame into the terminal as input: an error in
  the channel must never type JSON into Claude Code. They never reach `input()`, so never the size holder.

#### Deliverables

- [ ] The delivery, the channel, the dispatch.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.3, whole: both orders of line and delivery; a lock held past 2 s; an operator behind a line;
      framing; typing signal and `submit` after release; a second pending line rejected; captured screens.
- [ ] SC2.22 (control characters), SC2.25 for lines (detail 6), SC2.26 (detail 7); SC2.4's and SC2.17's
      unit halves.

#### Test Plan

- `input/__tests__/deliver-line.test.ts` (new): each capture replayed on a fake clock, a line offered at
  every 100 ms of it: `written` only where the box's timeline says empty, `composer-busy` where it holds
  text (`draft-while-working`), `not-ready` on the dialog, nothing written otherwise; a screen that never
  settles: `busy` after 1 s. The box changing between the look and the write cannot happen (one
  synchronous step), and a test pins that no `await` separates them. Framing byte for byte at 256 and 257
  bytes, with a newline, a tab, paste markers, a trailing `@` word, at 64 KiB, and at the typed limit.
- `input/__tests__/line-channel.test.ts` (new) and `servers/__tests__/tower-websocket-line.test.ts` (new):
  `input-ready` before `pong`; one result per line, in order; `rejected` for a shell, a codex agent, an
  agent not identified, control characters alone and a second pending line; a delivery that throws, before
  and after its first byte, answers once and types nothing, with no unhandled rejection; a malformed frame
  types nothing; a line, refused or written, leaves the size holder's report unchanged; no line text in
  any log call.

### Phase 4: The page's line channel on the terminal's connection

**Dependencies**: Phase 3

#### Objective

The page can send lines and keys and read their results on the covered terminal's own connection, with no
change anyone can see, and none at all with the setting off or on another harness.

#### Files to Create / Modify

- `apps/web/src/components/terminalLink.ts` (new, small, in the main chunk): a `TerminalLink`: send a
  control frame, hear control frames and the connection's state, `reconnect()`. No input logic.
- `apps/web/src/components/Terminal.tsx`: an optional `link` prop, read through a ref, so giving one to a
  mounted terminal (the setting turned on later) neither remounts it nor reconnects. With a link: on each
  open socket, `line-hello` then `ping`; the answering frames and the state go to the link; `reconnect()`
  tries afresh when the connection is down or waiting, and does nothing on an open one (unlike Refresh,
  which takes the size). Without one, no change.
- `apps/web/src/components/AgentPane.tsx`: for a Claude Code tab with the setting on, one link per
  terminal, given to `Terminal` and to the lazy view.
- `cv/input/lineChannel.ts` (new, in the view's lazy chunk): built on the link: `send(text)`, one line in
  flight and the rest waiting (R8.7), results, whether lines may be sent now (`checking`, `ready`,
  `not-connected`, `unsupported`: `input-ready` before `pong` is ready, `pong` alone is an older Tower,
  R8.9; neither within 5 s is `not-connected`, and the next Send reconnects). A drop settles the line in
  flight as unknown and returns the waiting ones (details 1 and 2). A store the components subscribe to.
- `apps/web/playwright/fixture/fake-pty-socket.ts`: answers `line-hello`, `ping`, `line` and `key` as a
  scenario scripts them (`__ptyLines`).

#### Deliverables

- [ ] The link, the channel, the fixture's frames.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.21 and SC2.23 at the channel; SC2.5's page half.
- [ ] With the setting off, and on a codex tab, the terminal's connection carries no new frame; turning
      the setting on with the terminal open does not reconnect it; the main chunk grows only by the link.

#### Test Plan

- `cv/__tests__/lineChannel.test.ts` (new): ready, older Tower, neither, one in flight, the queue, drop
  with a line in flight and lines waiting, reconnect, nothing sent without a press.
- Playwright (`scenarios/channel.scenarios.ts`, new): setting off and codex tab send nothing new; the
  setting turned on mid-session: one connection, no `resize` or `take`.

### Phase 5: The box on the page, at phone width

**Dependencies**: Phase 4

#### Objective

The owner's request: a box at the bottom of the conversation that sends while the agent is idle or
working, on a phone with the keyboard up.

#### Files to Create / Modify

- `cv/input/InputBox.tsx`, `cv/input/keys.ts` (new): the box, six rows at most, **Send** (C5), and Stop's
  place (D1: the row's layout is fixed; Stop is always drawn, disabled while the agent is idle; its
  behaviour comes in phase 6), `enterkeyhint="send"`, 16 px text (Safari zooms the page below that); R8.2's
  keys as one pure function of the key, the box and the composition state; R8.1's focus rule. Reconnects
  on Enter or Send, on becoming visible, and on the browser's `online`. The box exists only inside the view,
  in a tab the person turned to Conversation (D2); nothing is added to the view's header or a terminal tab.
- `cv/input/pending.ts` (new): the page's own lines, matched to the record by detail 4's rules,
  placeholders included. **Each is drawn with the prompt item's own component from the moment it is sent**
  (D3: on the left, the prompts' background), with Sending, Waiting to send, Sent or Queued as a small word
  on it ("N control characters removed" beside it when any were); when the record shows the line, the same
  item takes the recorded prompt's place without changing shape. A refused one goes back to the box or the
  history, with R8.8's notice. `cv/ConversationList.tsx` draws them; `cv/ConversationView.tsx` puts the box
  under the state line.
- `cv/input/useKeyboardInset.ts` (new): how much of the view's bottom the keyboard or Safari's toolbar
  covers (from `window.visualViewport` against the view's own rectangle), as padding on the view **only**.
  The dashboard's own layout, still `100vh`, is not touched, so no terminal changes size.
- `cv/conversation.css`; `cv/__tests__/` for each module.
- `scenarios/driver.ts`: an `InputDriver` (open a tab at a size, type, what the connection was sent,
  script a result, drop the connection, cover the bottom of the page); `scenarios/fixture-driver.ts`
  implements it over `conversation-pane.html`, which already mounts the real `AgentPane` and `Terminal`.
  `scenarios/input.scenarios.ts` (new), run by `apps/web/playwright/conversation-input.spec.ts` (new).
- `apps/web/playwright.config.ts` (`CONVERSATION_SPECS`) and `.github/workflows/dashboard-e2e.yml:112`: the
  new spec joins the Firefox and WebKit runs; the Chromium project already runs every spec on each PR.

#### Deliverables

- [ ] The box, sending, on a phone and a desktop.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.1; SC2.5 (page half); SC2.16 at 0 and 300 ms; SC2.18; SC2.21; SC2.23; SC2.24's matching;
      SC2.17's page half (no `resize` or `take` while typing and sending); SC2.28 for idle and working;
      SC2.29.

#### Test Plan

- Unit (vitest, apps/web): `keys.test.ts` (every row of R8.2's table, with `isComposing` and `keyCode`
  229); `pending.test.ts` (SC2.24: taken as a prompt, as a queued line then a prompt, as a command, by a
  new session; two equal lines in order; a pasted line in paste tags and as a placeholder; never taken).
- Playwright, phone (390×844, touch) and desktop: the headline (idle and working agent); every refused
  result's notice and where the text goes; IME composition through CDP, as `ime-replace.spec.ts` does; a
  covered bottom (a stubbed `visualViewport`) with the box, Send and the newest item in view; the
  connection given up, then Send; focus on a desktop tab and not on a phone's; no sideways scroll; axe;
  D1: the bounding boxes of the box, Send and Stop measured idle and working at 390×844 and 1280×800, equal;
  D3: a sent line's bounding box and background from Sending to its recorded prompt, equal; D2: the header's
  and a terminal tab's controls, unchanged.

### Phase 6: Stop, the hand-back and the line not taken

**Dependencies**: Phase 5; phase 1 (how a pasted line shows in the box)

#### Objective

The person stops the agent from the page, gets a line back that was stopped before it began, and can help
a line Claude Code did not take.

#### Files to Create / Modify

- `input/keys.ts` (new), `input/line-channel.ts`: `key` frames, for a Claude Code agent only (detail 6),
  each one `'operator'` hold (phase 2). Inside it, `lookForSettledBox` for at most 1 s, and the decision
  and the write **in the same synchronous step as the settled reading**, so a turn that ends, a dialog
  that opens or a box that changes before the write is seen:
  - `escape`: Esc alone, with no Enter, only when the reading shows Claude Code working (C3) and not one
    of C2's screens; then, for 4 s, `readBox` until the box holds text, sent as a second `key-result`
    (`composerBusy`, and `handedBack` when that text, white space aside, is this connection's last line:
    R7.3).
  - `enter`: only when the box holds the connection's last line: its text, or Claude Code's placeholder
    for it when it was pasted (C4).
  - `clear-composer`: only when the box holds text: Ctrl+U, then Backspace per remaining line.
  - Refusals are `not-ready` or `busy` (detail 5); `shift-tab` (step 3's) is `rejected`. A box whose text
    cannot be matched to the line (a long typed line, wrapped or scrolled out of the box) is not that
    line: Press Enter answers `not-ready`, with Open terminal, and the hand-back's notice says only that
    the box holds text.
- `cv/input/StopButton.tsx` (new): always in its place (D1), enabled while the agent works; "Stopping…"
  (within Stop's own width) until the state changes or 4 s pass (C3). Esc in an empty box does the same.
- `cv/input/InputNotice.tsx` (new): the hand-back's notice with **Clear it** and **Open terminal**;
  detail 5's refusals; "Claude Code has not taken this line yet" 3 s after `written` with no sign of it and
  no turn started (R8.11), with **Press Enter in the terminal**.

#### Deliverables

- [ ] Stop, hand-back, Clear it, Press Enter.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.20 (C2–C4), SC2.25 for keys. The automated half of SC2.8: the line handed back, refused until
      cleared, never cleared by Tower itself. SC2.7's and SC2.24's "not taken" half.

#### Test Plan

- `input/__tests__/keys.test.ts` (new), over the captures: Esc on the account dialog and each first-run
  screen writes nothing; Esc at an idle Claude Code (each capture's last frames) writes nothing, also while
  the served state says working; Esc while a reply streams or a tool runs is one byte, with no Enter;
  **races**: the turn ends while Stop waits behind a line, and the box changes while Press Enter or Clear
  it waits: each decided on the reading taken with the write; `enter` with another text in the box, an
  empty box or a dialog writes nothing, and with the line or its placeholder writes one Enter;
  `clear-composer` on an empty box, one line and three; the 4 s hand-back watch on the `stop-*` captures.
- Playwright, both sizes: Stop's life cycle; two presses, one frame; the hand-back; a refused line while
  the box is held; "not taken yet" appearing, and not appearing when the turn started; SC2.28 while
  stopping (the row's bounding boxes unchanged).

### Phase 7: The agent's state leaves working on an interrupt (#2128)

**Dependencies**: Phase 6; phase 1 (the `stop-*` captures and the hooks after Esc). Useful alone: the
dashboard and `afx status` read the same state.

#### Objective

R7.5: within 2 s of an interrupt, with or without output, the served state is not `working`. #2128 is open
and nobody has it; without it Stop would leave the page saying "Coordinating" for up to a minute.

#### Files to Create / Modify

- `servers/agent-state/interrupt-watch.ts` (new): armed when an Esc or Ctrl+C reaches a Claude Code
  terminal through Tower while its agent is `working`: the page's Stop, `afx interrupt` and
  `afx send --interrupt` (`tower-routes.ts`), and a lone Esc or Ctrl+C from any terminal connection
  (dashboard, VS Code: `tower-websocket.ts`). Each only tells the watch, after its own write, which is
  unchanged. The watch reads the mirror every 250 ms: two settled readings in a row showing the box, not
  working on screen, **and** a positive sign (the interrupt's row under the turn's prompt, as phase 1
  records it, or the prompt back in the box) end the turn at once. It gives up after 5 s (a loaded
  machine draws late); no sign, nothing changes, and time alone never ends a turn.
- `servers/agent-state/store.ts`: `interrupted(workspacePath, agentId, sessionId, at)`: idle, and a
  `turn-ended` notice, only while the same session is still working and no later report has come. **It
  closes the turn**: until a `turn-started` with a later hook time, the same session's `tool-activity`,
  `needs-input` and `turn-ended` reports change nothing, however late they arrive and whatever their hook
  time, so the interrupted turn's own stragglers cannot set it working again. A new session, or a new
  prompt, opens it again.
- `live/tracker.ts`: on the record's interrupt marker it already reads, also calls the store. That covers
  an Esc Tower never saw (`afx attach` writes to the shellper directly), while a page streams that agent;
  with no page streaming, such an Esc keeps today's behaviour, and the review says so.

#### Deliverables

- [ ] The watch, the store's entry point and its watermark, the marker.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.9's automated half, over the `stop-*` captures: where a capture shows the sign within 1.5 s of
      the Esc, the state leaves `working` within 2 s of it, on the capture's own clock; where it shows
      none, the state stays `working`, and the review names the capture. An Esc the turn survives leaves it
      `working`.

#### Test Plan

- `servers/agent-state/__tests__/interrupt-watch.test.ts` (new), over the `stop-*` captures, each input
  path arming it.
- `store.test.ts`: ordering; another session; a report in between; background work; and **delayed
  reports**: the interrupted turn's `tool-activity`, `needs-input` and `turn-ended`, arriving after the
  interrupt with hook times before and after it, change nothing; the next `turn-started` does.

### Phase 8: History, drafts and the menu guard

**Dependencies**: Phase 5

#### Objective

R8.3, R8.4, R10.1 and R10.2.

#### Files to Create / Modify

- `cv/input/history.ts` (new): R8.3's record, caps, expiry, the retry after dropping the oldest, the
  in-memory fallback with its one notice; both clear actions, which touch only this prefix.
- `cv/input/neverKept.ts` (new): R8.4's patterns, each a named row.
- `packages/types/src/conversation-input.ts`: `CLAUDE_MENU_COMMANDS`, R10.2's list, shared with the
  contract check.
- `cv/input/InputBox.tsx`, `InputNotice.tsx`, `cv/ConversationView.tsx`: Up and Down, the draft, the `/`
  and `@` hint, the menu guard, and the two clear actions (with R8.4's sentence) behind the one options
  button issue #2226 leaves in the view's header, in its shape (D2).

#### Deliverables

- [ ] History, draft, guard, hint, clear.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.2 against real browser storage; SC2.14; SC2.1's history rows.

#### Test Plan

- Unit: caps and expiry at their edges; each pattern with a match and a near miss; a leading space.
- Playwright: Up and Down from the first and last line; a draft across a reload; two windows on one tab;
  storage full and refused; each clear action leaving every other key alone; `/model` held, `/model haiku`
  sent; the hint.

### Phase 9: On a real Tower through the prefix, and the contract check

**Dependencies**: Phases 2–8

#### Objective

Everything above on a real Tower, through Codev Cloud's path prefix; the release check for what this step
relies on; the evidence.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/e2e/claude-stand-in.mjs` (new): a program named `claude` that
  draws with `conversation-screen.ts`'s own `ClaudeScreen` (its prompt rows, reply rows, composer region
  and frame brackets: one drawer, not two), and adds what that cannot do: take keys, queue a line typed
  while it works, stop on Esc with the interrupt row, write prompts, queue entries and interrupt markers to
  its record, and post lifecycle reports. `conversation-tower-driver.ts` implements `InputDriver` with it.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2141-input.test.ts` (new), run by
  `packages/codev/playwright.conversation.config.ts` (`CONVERSATION_SUITE` in
  `packages/codev/playwright.config.ts` becomes a list naming both files): every input scenario through
  the prefix stand-in, plus the criteria only a real Tower can show.
- `packages/codev/scripts/claude-contract-check.mts`: items for R11.1's input and interrupt facts, sent
  through the page's own frames: a line is taken idle and mid-turn, short, long, of several lines and
  ending in `@path`, and recorded as detail 11's chosen framing says (SC2.27); the settled-reading and
  working-on-screen facts (cursor brackets, the status line, "esc to interrupt"); Esc during text and
  before output, with the hand-back; Clear it; the menu commands that are safe to open (never `/model`,
  `/login`, `/logout`).
- `codev/resources/arch.md` ("The Conversation View": typing and Stop), `codev/resources/testing-guide.md`.

#### Deliverables

- [ ] The suite, the contract items, the docs.

#### Acceptance Criteria

- [ ] SC2.15: every input scenario through the prefix, with no request outside it and no policy violation.
      SC2.17 whole (a desktop window holds the size, a phone types and stops: same size, same holder).
      SC2.5 whole (the delay proxy's reset). SC2.4 whole (Tower's logs and database searched for a line).
- [ ] Evidence for the review: SC2.6 (key to paint at 0 and 300 ms), and on the architect's word (the
      second session of a real Claude Code) SC2.7, SC2.8, SC2.9, SC2.27 and the contract check.

#### Test Plan

As above. `dashboard-e2e.yml` and `windows.yml` (`-f suites=true`: this touches the terminal path)
dispatched on the branch and linked in the PR.

## The second pull request (#2230): answering asks

Not built here. Phase 1's measurement decided, by the spec's detail 10, that it covers all three kinds
(permissions under an ask rule, questions, plans); its plan is written in #2230, against that result. Its outline, so the size is known:

1. **The broker**: `POST /api/agent-lifecycle/ask`, held asks, what ends a hold (R9.3–R9.6), SC2.13.
2. **The reporter's ask mode** and its one blocking hook entry (R9.1, R9.2), SC2.12.
3. **The cards**: permission, question, plan (R9.7, R9.8) over the `ask` events and the `answer` route.
4. **Real Tower, contract check and evidence**: SC2.10, SC2.11.

## Success criteria → tests

| Criterion | Phase | Where |
|---|---|---|
| SC2.1 keys | 5, 8 | `keys.test.ts`; `input.scenarios.ts` (both drivers) |
| SC2.2 history, draft | 8 | `history.test.ts`, `neverKept.test.ts`; `input.scenarios.ts` |
| SC2.3 delivery | 2, 3 | `session-submit-hold.test.ts`, `deliver-line.test.ts`, `line-channel.test.ts` |
| SC2.4 never logged | 3, 9 | `line-channel.test.ts`; `spec-2141-input.test.ts` |
| SC2.5 disconnected | 4, 5, 9 | `lineChannel.test.ts`; `input.scenarios.ts`; `spec-2141-input.test.ts` |
| SC2.6 key to paint | 9 | evidence, in the review |
| SC2.7 queued, not taken | 6, 9 | `input.scenarios.ts`; evidence |
| SC2.8 Stop | 6, 9 | `input/__tests__/keys.test.ts`; `input.scenarios.ts`; evidence |
| SC2.9 state after interrupt | 7, 9 | `interrupt-watch.test.ts`, `store.test.ts`; evidence |
| SC2.14 menu guard, hint | 8 | `input.scenarios.ts` |
| SC2.15 prefix, contract | 9 | `spec-2141-input.test.ts`; the contract report |
| SC2.16 Sent within 1 s | 5 | `input.scenarios.ts` |
| SC2.17 size | 3, 4, 5, 9 | `tower-websocket-line.test.ts`; `channel.scenarios.ts`; `input.scenarios.ts`; `spec-2141-input.test.ts` |
| SC2.18 keyboard up | 5 | `input.scenarios.ts`; the owner's phone |
| SC2.19 settled readings | 1, 2 | phase 1's captures and timelines; `composer.test.ts` |
| SC2.20 Stop and keys refused | 6 | `input/__tests__/keys.test.ts`; `input.scenarios.ts` |
| SC2.21 connection given up | 4, 5 | `lineChannel.test.ts`; `input.scenarios.ts` |
| SC2.22 control characters | 2, 3, 5 | `packages/types` unit; `line-channel.test.ts`; `input.scenarios.ts` |
| SC2.23 dropped mid-line | 4, 5 | `lineChannel.test.ts`; `input.scenarios.ts` |
| SC2.24 what taken means | 5, 6 | `pending.test.ts`; `input.scenarios.ts` |
| SC2.25 Claude Code only | 3, 6 | `line-channel.test.ts`, `input/__tests__/keys.test.ts` |
| SC2.26 timing and the lock | 2, 3 | `session-submit-hold.test.ts`, `deliver-line.test.ts` |
| SC2.27 framing on a real Claude Code | 1, 9 | the measurement; the contract report |
| SC2.28 fixed places (D1) | 5, 6 | `input.scenarios.ts` (both sizes) |
| SC2.29 sent line as a prompt (D3), no new controls (D2) | 5, 8 | `input.scenarios.ts` |
| SC2.10–SC2.13 | the second PR | — |

## Build, packaging and CI

- **Install and build**: the worktree has no `node_modules`; `pnpm install --offline` (from the local
  store, no download; if a package is missing it stops and the architect is asked), then the build. No new
  dependency, no database change, no new HTTP route.
- **Types** build first, as today; the new module is re-exported, and Tower and the page both import it
  (#1189's boundary tests unchanged).
- **Dashboard**: the input code is in the view's lazy chunk; only `terminalLink.ts` joins the main chunk.
- **CI on every PR**: unit (packages/codev, apps/web), the input scenarios in the `web-browser` job.
  **Nightly**: the real-Tower suite through the prefix, and Firefox and WebKit; each also run before the PR.
- **Windows**: `windows.yml` with `-f suites=true`, linked in the PR.

## Costs measured (recorded in the review)

- A line's time from `line` to `line-result`, idle and while a reply streams; how often more than one look
  was needed (C1); the longest the lock was held for a line and for a key.
- The main chunk's size before and after (the link), and the view chunk's.
- The interrupt watch's reads: none unless an interrupt was sent, at most 20 after one.

## What is atomic, and what survives a restart

- A line is one hold of the lock: the reading that allows it and its first byte in one synchronous step,
  then its pieces and Enter, or nothing. A key is the same, with one write. A Tower restart mid-line drops
  the connection: the page says it may not have been sent (detail 1).
- Everything Tower holds is memory, the interrupt's closed turn included (after a restart, the next report
  decides, as today). On the device: history and draft, under one prefix.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A long dictated line reaches the model as pasted text | Medium | High | Phase 1 measures it before phase 3 builds the framing; detail 11 says what happens either way |
| The session cannot run (sign-in, a usage limit, the bypass warning) | Low | High: framing and captures wait | It stops with no key sent; the architect is told; phase 2's holder and types do not depend on it |
| An iPhone behaves unlike the stubbed viewport | Medium | High | The owner's phone on a scratch Tower before the merge; phase 5 is early enough to rework |
| #2128's screen sign is missing at some size | Medium | Medium | Today's behaviour then (a minute), and C3 keeps Stop safe; captures at 110 and 40 columns; the record's marker as the second sign |
| The stand-in `claude` drifts from the real one | Medium | Medium | It draws with step 1's `ClaudeScreen`, itself drawn from captures; the contract check and the evidence session are the real thing |
| Conflicts with #2226 (the switch) and #2210 (Refresh) | High | Low | Merged in as they land; the box is in files of its own, and `Terminal.tsx` gains one prop |
| The lock's new holder changes a delivery's or operator's timing | Low | High | `submitToSession` and `trySubmitToSession` untouched; every pair tested in both orders; the hold's bound tested |

## Documentation Updates

`codev/resources/arch.md`, `codev/resources/testing-guide.md` (phase 9); `session-submit.ts`'s header
(phase 2). The review routes lessons. Nothing in `codev-skeleton/`.
