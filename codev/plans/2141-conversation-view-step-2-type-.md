# Plan: Conversation view, step 2: type and answer from the page

**Specification**: [codev/specs/2141-conversation-view-step-2-type-.md](../specs/2141-conversation-view-step-2-type-.md),
step 2 of approved [Spec 2136](../specs/2136-a-conversation-view-for-agent-.md). "R8.6" and "SC2.3" are
Spec 2136's numbers; "C1" and "detail 3" are this step's spec's.

## For the owner

**What ships first.** The box, working on the phone: type a line and press Send while the agent is idle
or working; see it as Sent, then Queued or taken; press Stop. That is everything in this plan's phases.

**Recommended: two pull requests.** This plan is the first. Answering permissions, questions and plans on
their cards (R9) is the second, in an issue of its own. Three reasons:

1. Typing reaches you first, and is useful without the rest. Until then an ask still shows "Claude Code is
   asking in the terminal", with Open terminal, as today.
2. What R9 can offer is not known yet. The measurement that R9.0 requires decides it, and may change R9.
3. Porch merges a project once, at its end. Two pull requests in one project would hold typing back until
   answering is finished; two projects would not.

**If you prefer one pull request:** the phases under "The second pull request" follow phase 7 here, and
typing waits for them.

**Five small changes to the approved spec** (C1–C5, at the top of this step's spec) come with this plan.
The one you will see is a **Send button** (C5). The others make typing reliable while the agent works (C1)
and keep Stop and the other buttons from pressing keys into something you cannot see (C2–C4).

**One run of a real Claude Code comes first** (phase 1), before the box is built: it decides how a long
line is written into Claude Code, so that a long dictated prompt reaches the agent as your words and not
as "pasted text", and which asks the second pull request can answer. The architect gets its exact commands
and cost before it starts.

**Before the merge**, your own phone is the test no suite replaces: an iPhone's keyboard over the box
(phase 3). The architect gets a scratch Tower to open on it.

## Executive Summary

The approved transport (the spec's Approach 1): a line is one frame on the terminal's own connection. Tower
writes it into Claude Code's box under the lock every other writer takes, and only when it sees the box
empty. Nothing about the terminal changes: not its size, not who holds it, not what a person typing there
sees.

The order is the shortest path to the box in use, after the one measurement it depends on (phase 1):
Tower's half of a line (phase 2), the box on the page (phase 3), Stop (phase 4). After phase 4 the headline
works end to end. Phase 5 makes the page say "stopped" when it is. Phase 6 adds history, drafts and the
menu guard. Phase 7 runs it all again on a real Tower through Codev Cloud's path prefix, extends the
contract check, and collects the evidence.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "measurements", "title": "Measured on a real Claude Code: asks, framing, Esc"},
    {"id": "line_delivery", "title": "Tower writes a line into Claude Code's box, safely"},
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
`input/` means `servers/conversation/input/` (new); `cv/` means `apps/web/src/conversation/`;
`scenarios/` means `apps/web/playwright/conversation/`.

### Phase 1: Measured on a real Claude Code: asks, framing, Esc

**Dependencies**: None. **Starts only on the architect's word** on the run's exact commands, model,
directories and cost (sent with this plan).

#### Objective

The facts the rest depends on, from one scratch session of a real Claude Code: which asks reach the
PermissionRequest hook under `--dangerously-skip-permissions` (R9.0, the spec's detail 10); how a line from
the box is recorded, as a paste and typed, and whether a trailing `@path` keeps its Enter (detail 11); what
Esc does early, mid-reply, with a line queued, and at 40 columns (R7.3, R7.5). Nothing of the box is built
before this.

#### Files to Create / Modify

- `codev/experiments/2141-type-and-answer-measurements/measure.mts`, `probe-hook.cjs` (new): the session.
  Keys only on screens it identified first (the empty composer, this run's own folder-trust question, Esc
  at a dialog one of its own prompts asked for); anything else stops it with no key sent. The probe hook
  notes which hooks ran, for which tool, in which mode, never the tool's input; for two turns it answers a
  question and denies a plan after 4 s, to see that a hook's answer is taken in this mode.
- `packages/codev/scripts/lib/scratch-claude-tower.mts`: an option to launch Claude Code with
  `--dangerously-skip-permissions` in place of `--permission-mode default`.
  `packages/codev/scripts/lib/claude-session.mts`: `startUp` takes the footer that marks the ready
  composer (in this mode it reads "bypass permissions on", not "? for shortcuts").
- `codev/experiments/2141-type-and-answer-measurements/README.md` (new): method and results, counts, kinds
  and times only.
- `codev/specs/2141-…md`: the outcome of details 10 and 11 recorded under them (which branch holds); no
  requirement changes.

#### Deliverables

- [ ] The run, its results and the README.

#### Acceptance Criteria

- [ ] Details 10 and 11 each name the branch that holds, with the measurement behind it.
- [ ] `~/.claude/settings.json`'s `model` key unchanged (checked by the script); nothing under
      `~/.claude` edited by it; the run folder removed afterwards.

#### Test Plan

The run is the test. If Claude Code shows a screen the script does not know (the bypass warning, a usage
limit, an account dialog), it stops with no key sent and the architect is told.

### Phase 2: Tower writes a line into Claude Code's box, safely

**Dependencies**: Phase 1 (the framing)

#### Objective

A page can send `line-hello` and `line` on a terminal's connection; Tower writes the line only into an
empty box, under the lock, and answers with one result. Nothing on the page yet.

#### Files to Create / Modify

- `packages/types/src/conversation-input.ts` (new), re-exported from `index.ts`: R13.7's payloads as amended
  (`LinePayload`, `LineResultPayload`, `LineStatus`, `KeyPayload`, `KeyResultPayload`, `KeyStatus`),
  `LINE_MAX_BYTES` (64 KiB), and `cleanLine(text)`: every control character but newline and tab removed,
  `\r\n` and `\r` as newline, with how many it removed; null when nothing but white space is left (detail
  3). Both sides use it (the page before sending, Tower before writing). `packages/types/src/websocket.ts`: the six frame types join
  `ControlMessage`'s union.
- `input/composer.ts` (new): `readComposer(session, agent, now)` → `empty`, `{ text }`, `none` or
  `unsettled`, from the screen mirror, synchronously: the spec's detail 8. `unsettled` when output is
  unparsed (`SessionScreen.peek()` null), the cursor is hidden (`SessionScreen.cursorHidden` not `false`,
  the test `live/contract.ts`'s `isWholeFrame` already makes), or the terminal had input within
  `INPUT_SETTLE_BEFORE_WRITE_MS` (300 ms, `mailbox-delivery.ts:723`). Otherwise the gate's own
  `classifyBuffer`, called as it is: clean → `empty`; `user-text` → `{ text }` (the rows
  `locateComposerRegion` bounds); anything else → `none`. Also `workingOnScreen(reading)` (detail 9): the
  status line (`STATUS_LINE`), "esc to interrupt", or an ask dialog's markers. Nothing in `render-gate.ts`
  or `mailbox-delivery.ts` changes.
- `servers/session-submit.ts`: `submitLineToSession(sessionId, hold, { waitMs })`, the third kind of holder
  (R8.6). It joins the chain at once, so a delivery behind it declines and an operator behind it waits
  under its own unchanged ceiling; waits at most `waitMs` (2,000) for what is ahead, operators included;
  on expiry runs nothing and answers `busy`, its link still following what it waited for, so a later
  writer is not let past; otherwise runs `hold()`, async, and releases when it settles. It is not counted
  in `pendingOperators`. `submitToSession` and `trySubmitToSession` are unchanged.
- `input/deliver-line.ts` (new): `deliverLine(session, agent, text)`. Inside the hold: read the composer
  every 50 ms for at most 1 s (C1); `empty` → write; at the deadline, the last settled reading answers
  (`composer-busy`, `not-ready`), or `busy` when none was settled. Framing as phase 1 decided (detail 11):
  R8.6's (`message-write.ts`'s constants and `framePieces`: one line of at most 256 bytes with no tab, one
  write; anything else, one bracketed paste), or typed pieces with Claude Code's newline key; a trailing
  `@` word gets one space; Enter as its own write. `watchBypasses` across the write →
  `interrupted`; a write that returns false → `not-writable` before the first byte, `dropped` after.
- `packages/codev/src/terminal/pty-session.ts`: `lineTyped()`: the owner's-time count and the end of
  composing (which fires `submit`), without writing; called once, after the lock is released. The pieces
  themselves go through `write(data)`, so they advance the input signal as typing does.
- `input/line-channel.ts` (new): one connection's state. `line-hello` → `input-ready`; `line` → validated
  (id, text, at most 64 KiB, `cleanLine` not null, a Claude Code agent by the directory step 1 uses,
  `conversation/agents.ts`: detail 6), refused as `rejected` otherwise or while one is pending, else
  `deliverLine`, then `line-result`. Logs ids, lengths and statuses only.
- `servers/tower-websocket.ts`: hands those frames to the channel. **They are dispatched outside the
  handler's existing `try`**, whose `catch` writes the raw frame into the terminal as input: an error in
  the channel must never type JSON into Claude Code. They never reach `input()`, so never the size holder.

#### Deliverables

- [ ] The frames, the lock's third holder, the composer reading, the delivery, the channel.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.3, whole: both orders of line and delivery; a lock held past 2 s; an operator behind a line;
      framing; typing signal and `submit` after release; a second pending line rejected; captured screens.
- [ ] SC2.19 (detail 8), SC2.22 (control characters), SC2.25 for lines (detail 6), SC2.26 (detail 7);
      SC2.4's and SC2.17's unit halves.

#### Test Plan

- `servers/__tests__/session-submit-line.test.ts` (new; controlled clock): every pair with a delivery and an
  operator, both orders; expiry writes nothing and lets nobody past; a delivery declines while a line is
  queued and while it writes; an operator behind the longest line waits less than its 2 s ceiling; the
  chain and counters drain to zero.
- `input/__tests__/composer.test.ts` (new): over the live captures (`conversation/live/__tests__/captures/`,
  through its existing `harness.ts`; about 400 KB in all), fed one byte at a time and read after every byte
  (SC2.19): every settled reading equals the reading of the whole frame it sits in, so a settled reading is
  never `empty` where the box holds text, nor `{ text }` or `none` where it is empty. Readings classify only
  when settled, which keeps this to seconds. The `permission` capture's dialog and every first-run fixture
  read `none`.
- `input/__tests__/deliver-line.test.ts` (new): a capture replayed on a fake clock, a line at every second
  of it: always `written`; a box holding text: always `composer-busy`, nothing written; a screen that never
  settles: `busy`. Framing byte for byte at 256 and 257 bytes, with a newline, with a tab, with paste
  markers, at 64 KiB.
- `input/__tests__/line-channel.test.ts` (new) and `servers/__tests__/tower-websocket-line.test.ts` (new):
  `input-ready` before `pong`; one result per line, in order; `rejected` for a shell, a codex agent, an
  agent not identified, control characters alone and a second pending line; a channel that throws types
  nothing; a line, refused or written, leaves the size holder's report unchanged; nothing of a line's text
  in any log call.
- `packages/types` unit: `cleanLine`.

### Phase 3: The box on the page, at phone width

**Dependencies**: Phase 2

#### Objective

The owner's request: a box at the bottom of the conversation that sends while the agent is idle or
working, on a phone with the keyboard up.

#### Files to Create / Modify

- `cv/input/lineChannel.ts` (new): the page's end of the connection: `send(text)`, one line in flight and
  the rest waiting (R8.7), results, whether lines may be sent now (`ready`, `checking`, `not-connected`,
  `unsupported`, decided by the order of `input-ready` and `pong`, R8.9), and `reconnect()`. A store the
  components subscribe to. A drop settles the line in flight as unknown and returns the waiting ones
  (details 1 and 2).
- `apps/web/src/components/Terminal.tsx`: an optional `lineChannel` prop. With it: on each open socket,
  `line-hello` then `ping`; the four answering frames and the connection's state go to the channel; and
  `reconnect()` tries again afresh when the connection is down or waiting, and does nothing on an open one
  (unlike Refresh, which takes the size). Without it, no change. `AgentPane.tsx` makes one channel per
  agent tab and gives it to both.
- `cv/input/InputBox.tsx`, `cv/input/keys.ts` (new): the box, six rows at most, **Send** (C5),
  `enterkeyhint="send"`, 16 px text (Safari zooms the page below that); R8.2's keys as one pure function
  of the key, the box and the composition state; R8.1's focus rule. Reconnects on Enter or Send, on
  becoming visible, and on the browser's `online`.
- `cv/input/pending.ts`, `cv/items/SentLine.tsx` (new): the page's own lines at the end of the list:
  Sending…, Waiting to send, Sent ("N control characters removed" under it when any were), and gone when
  the record shows them, by detail 4's rules, placeholders included; a refused one goes back to the box or
  the history, with R8.8's notice. `cv/ConversationList.tsx` draws them;
  `cv/ConversationView.tsx` puts the box under the state line.
- `cv/input/useKeyboardInset.ts` (new): how much of the view's bottom the keyboard or Safari's toolbar
  covers (from `window.visualViewport` against the view's own rectangle), as padding on the view **only**.
  The dashboard's own layout, still `100vh`, is not touched, so no terminal changes size.
- `cv/conversation.css`; `cv/__tests__/` for each module.
- `apps/web/playwright/fixture/fake-pty-socket.ts`: answers `line-hello`, `ping` and `line` as a scenario
  scripts them (`__ptyLines`). `scenarios/driver.ts`: an `InputDriver` (open a tab at a size, type, what
  the connection was sent, script a result, drop the connection, cover the bottom of the page);
  `scenarios/fixture-driver.ts` implements it over `conversation-pane.html`, which already mounts the real
  `AgentPane` and `Terminal`. `scenarios/input.scenarios.ts` (new), run by
  `apps/web/playwright/conversation-input.spec.ts` (new).
- `apps/web/playwright.config.ts` (`CONVERSATION_SPECS`) and `.github/workflows/dashboard-e2e.yml:112`: the
  new spec joins the Firefox and WebKit runs; the Chromium project already runs every spec on each PR.

#### Deliverables

- [ ] The box, sending, on a phone and a desktop.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.1; SC2.5 (page half); SC2.16 at 0 and 300 ms; SC2.18; SC2.21; SC2.23; SC2.24's matching;
      SC2.17's page half (no `resize` or `take` while typing and sending).
- [ ] With the setting off, and on a codex tab, the terminal's connection carries no new frame.

#### Test Plan

- Unit (vitest, apps/web): `keys.test.ts` (every row of R8.2's table, with `isComposing` and `keyCode`
  229); `lineChannel.test.ts` (ready, older Tower, one in flight, drop, reconnect, nothing sent without a
  press); `pending.test.ts` (SC2.24: taken as a prompt, as a queued line then a prompt, as a command, by
  a new session; two equal lines in order; a pasted line in paste tags and as a placeholder; never taken).
- Playwright, phone (390×844, touch) and desktop: the headline (idle and working agent); every refused
  result's notice and where the text goes; IME composition through CDP, as `ime-replace.spec.ts` does; a
  covered bottom (a stubbed `visualViewport`) with the box, Send and the newest item in view; the
  connection given up, then Send; focus on a desktop tab and not on a phone's; no sideways scroll; axe.

### Phase 4: Stop, the hand-back and the line not taken

**Dependencies**: Phase 3

#### Objective

The person stops the agent from the page, gets a line back that was stopped before it began, and can help
a line Claude Code did not take.

#### Files to Create / Modify

- `input/line-channel.ts`, `input/keys.ts` (new): `key` frames, for a Claude Code agent only (detail 6).
  `escape`: Esc alone, with no Enter, through `submitUnlessRecognisedScreen` (`recognised-screen.ts`)
  under the operator's ceiling (C2), and only when a settled reading shows Claude Code working (C3,
  `workingOnScreen`); then, for 4 s, `readComposer` until it holds text, sent as the second `key-result`
  (`composerBusy`, and `handedBack` when the text, white space aside, is this connection's last line:
  R7.3). `enter`: only when the box holds that last line, or Claude Code's placeholder for it when it was
  pasted (C4). `clear-composer`: only when the box holds text: Ctrl+U, then Backspace per remaining line,
  one operator submission. Refusals are `not-ready` or `busy` (detail 5); `shift-tab` (step 3's) is
  `rejected`.
- `cv/input/StopButton.tsx` (new): shown while the agent works; "Stopping…" until the state changes or 4 s
  pass (C3). Esc in an empty box does the same. Detail 5's words for each refusal.
- `cv/input/InputNotice.tsx` (new): the hand-back's notice with **Clear it** and **Open terminal**;
  "Not stopped: …"; "Claude Code has not taken this line yet" 3 s after `written` with no sign of it and
  no turn started (R8.11), with **Press Enter in the terminal**.

#### Deliverables

- [ ] Stop, hand-back, Clear it, Press Enter.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.20 (C2–C4), SC2.25 for keys. The automated half of SC2.8: the line handed back, refused until
      cleared, never cleared by Tower itself. SC2.7's and SC2.24's "not taken" half.

#### Test Plan

- `input/__tests__/keys.test.ts`: over captured screens: Esc on the account dialog and each first-run
  screen writes nothing; Esc at an idle Claude Code (the captures' last frames) writes nothing; Esc while
  a reply streams or a tool runs is one byte, with no Enter; `enter` with another text in the box, an
  empty box or a dialog writes nothing, and with the line or its placeholder writes one Enter;
  `clear-composer` on an empty box, one line and three; the 4 s watch.
- Playwright, both sizes: Stop's life cycle; two presses, one frame; the hand-back; a refused line while
  the box is held; "not taken yet" appearing, and not appearing when the turn started.

### Phase 5: The agent's state leaves working on an interrupt (#2128)

**Dependencies**: Phase 4 (and useful alone: the dashboard and `afx status` read the same state)

#### Objective

R7.5: within 2 s of an interrupt, with or without output, the served state is not `working`. #2128 is open
and nobody has it; without it Stop would leave the page saying "Coordinating" for up to a minute.

#### Files to Create / Modify

- `servers/agent-state/interrupt-watch.ts` (new): armed when an Esc or Ctrl+C reaches a Claude Code
  terminal through Tower while its agent is `working`: the page's Stop, `afx interrupt` and
  `afx send --interrupt` (`tower-routes.ts`), and a lone Esc or Ctrl+C typed in a browser terminal
  (`tower-websocket.ts`); each of those only notifies the watch after its own write, which is unchanged.
  For 5 s the watch reads the mirror every 250 ms. Two settled readings in a row with the composer on
  screen, Claude Code not working on screen (`workingOnScreen`), **and** a positive sign (the interrupt's
  own row under the turn's prompt, as phase 1 records it, or the prompt back in the box) end the turn.
  No sign: nothing changes. Time alone never ends it.
- `servers/agent-state/store.ts`: `interrupted(workspacePath, agentId, sessionId, at)`: idle, and a
  `turn-ended` notice, only while the same session is still in the same turn and no later report has come.
  A late hook from the interrupted turn is older than it, so is ignored as any stale report is.
- `servers/conversation/live/tracker.ts`: on the record's interrupt marker it already reads, also calls
  the store: an Esc that never passed through Tower (`afx attach`).

#### Deliverables

- [ ] The watch, the store's entry point, the marker.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] SC2.9's automated half: on captured interrupts (with output, before output, at 110 and 40 columns),
      the state leaves `working` within 2 s of the Esc on the capture's own clock, and an Esc the turn
      survives leaves it `working`.

#### Test Plan

- `servers/agent-state/__tests__/interrupt-watch.test.ts` (new), over captures recorded with
  `claude-live-captures` (extended with `stop-early`, `stop-text`, `stop-text-40`, `stop-queued`, through
  its existing privacy scan and the full read). **That recording is a second run of a real Claude Code,
  proposed to the architect when this phase starts.** `store.test.ts`: ordering, another session, a
  report in between, background work.

### Phase 6: History, drafts and the menu guard

**Dependencies**: Phase 3

#### Objective

R8.3, R8.4, R10.1 and R10.2.

#### Files to Create / Modify

- `cv/input/history.ts` (new): R8.3's record, caps, expiry, the retry after dropping the oldest, the
  in-memory fallback with its one notice; both clear actions, which touch only this prefix.
- `cv/input/neverKept.ts` (new): R8.4's patterns, each a named row.
- `packages/types/src/conversation-input.ts`: `CLAUDE_MENU_COMMANDS`, R10.2's list, shared with the
  contract check.
- `cv/input/InputBox.tsx`, `InputNotice.tsx`, `cv/ConversationView.tsx`: Up and Down, the draft, the `/`
  and `@` hint, the menu guard, and the two clear actions (with R8.4's sentence) in View options.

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

### Phase 7: On a real Tower through the prefix, and the contract check

**Dependencies**: Phases 2–6

#### Objective

Everything above on a real Tower, through Codev Cloud's path prefix; the release check for what this step
relies on; the evidence.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/e2e/claude-stand-in.mjs` (new): a program named `claude` that
  draws Claude Code's box as the captures show it, with the same redraw brackets; takes keys; records
  prompts, queue entries and interrupt markers; posts lifecycle reports. `conversation-tower-driver.ts`
  implements `InputDriver` with it.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2141-input.test.ts` (new), run by
  `packages/codev/playwright.conversation.config.ts` (`CONVERSATION_SUITE` in
  `packages/codev/playwright.config.ts` becomes a list naming both files):
  every input scenario through the prefix stand-in, plus the criteria only a real Tower can show.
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
- [ ] Evidence for the review: SC2.6 (key to paint at 0 and 300 ms), and on the architect's word (a
      third run of a real Claude Code) SC2.7, SC2.8, SC2.9, SC2.27 and the contract check.

#### Test Plan

As above. `dashboard-e2e.yml` and `windows.yml` (`-f suites=true`: this touches the terminal path)
dispatched on the branch and linked in the PR.

## The second pull request (an issue of its own): answering asks

Not built here. Phase 1's measurement decides, by the spec's detail 10, which kinds of ask it covers (it
may be none). Its outline, so the size is known:

1. **The broker**: `POST /api/agent-lifecycle/ask`, held asks, what ends a hold (R9.3–R9.6), SC2.13.
2. **The reporter's ask mode** and its one blocking hook entry (R9.1, R9.2), SC2.12.
3. **The cards**: permission, question, plan (R9.7, R9.8) over the `ask` events and the `answer` route.
4. **Real Tower, contract check and evidence**: SC2.10, SC2.11.

## Success criteria → tests

| Criterion | Phase | Where |
|---|---|---|
| SC2.1 keys | 3, 6 | `keys.test.ts`; `input.scenarios.ts` (both drivers) |
| SC2.2 history, draft | 6 | `history.test.ts`, `neverKept.test.ts`; `input.scenarios.ts` |
| SC2.3 delivery | 2 | `session-submit-line.test.ts`, `deliver-line.test.ts`, `line-channel.test.ts` |
| SC2.4 never logged | 2, 7 | `line-channel.test.ts`; `spec-2141-input.test.ts` |
| SC2.5 disconnected | 3, 7 | `lineChannel.test.ts`; `input.scenarios.ts`; `spec-2141-input.test.ts` |
| SC2.6 key to paint | 7 | evidence, in the review |
| SC2.7 queued, not taken | 4, 7 | `input.scenarios.ts`; evidence |
| SC2.8 Stop | 4, 7 | `input/__tests__/keys.test.ts`; `input.scenarios.ts`; evidence |
| SC2.9 state after interrupt | 5, 7 | `interrupt-watch.test.ts`; evidence |
| SC2.14 menu guard, hint | 6 | `input.scenarios.ts` |
| SC2.15 prefix, contract | 7 | `spec-2141-input.test.ts`; the contract report |
| SC2.16 Sent within 1 s | 3 | `input.scenarios.ts` |
| SC2.17 size | 2, 3, 7 | `tower-websocket-line.test.ts`; `input.scenarios.ts`; `spec-2141-input.test.ts` |
| SC2.18 keyboard up | 3 | `input.scenarios.ts`; the owner's phone |
| SC2.19 settled readings | 2 | `composer.test.ts`, `deliver-line.test.ts` |
| SC2.20 Stop and keys refused | 4 | `input/__tests__/keys.test.ts`; `input.scenarios.ts` |
| SC2.21 connection given up | 3 | `lineChannel.test.ts`; `input.scenarios.ts` |
| SC2.22 control characters | 2, 3 | `packages/types` unit; `deliver-line.test.ts`; `input.scenarios.ts` |
| SC2.23 dropped mid-line | 3 | `lineChannel.test.ts`; `input.scenarios.ts` |
| SC2.24 what taken means | 3, 4 | `pending.test.ts`; `input.scenarios.ts` |
| SC2.25 Claude Code only | 2, 4 | `line-channel.test.ts`, `input/__tests__/keys.test.ts` |
| SC2.26 timing and the lock | 2 | `session-submit-line.test.ts`, `deliver-line.test.ts` |
| SC2.27 framing on a real Claude Code | 1, 7 | the measurement; the contract report |
| SC2.10–SC2.13 | the second PR | — |

## Build, packaging and CI

- No new dependency, no database change, no new HTTP route.
- The input scenarios run on every PR (`web-browser` job); the real-Tower suite nightly and by the builder
  before the PR; Firefox and WebKit nightly and once before the PR.
- The box joins the view's lazy chunk: a page with the setting off never fetches it.

## Costs measured (recorded in the review)

- A line's time from `line` to `line-result`, idle and while a reply streams; how often a second look was
  needed (C1); the longest the lock was held for a line. The view chunk's size before and after. The interrupt watch's reads: none unless an
  interrupt was sent.

## What is atomic, and what survives a restart

- A line is one hold of the lock: its text and Enter, or nothing. A Tower restart mid-line drops the
  connection: the page says it may not have been sent (detail 1).
- Everything Tower holds is memory. On the device: history and draft, under one prefix.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A long dictated line reaches the model as pasted text | Medium | High | Phase 1 measures it before phase 2 builds the framing; the spec's detail 11 says what happens either way |
| The measurement cannot run (sign-in, a usage limit, the bypass warning) | Low | High: phase 2's framing waits | It stops with no key sent; the architect is told; the rest of phase 2 does not depend on it |
| An iPhone behaves unlike the stubbed viewport | Medium | High | The owner's phone on a scratch Tower before the merge; phase 3 is early enough to rework |
| #2128's screen sign is missing at some size | Medium | Medium | Today's behaviour then (a minute), and C3 keeps Stop safe; captures at 110 and 40 columns; the record's marker as the second sign |
| The stand-in `claude` drifts from the real one | Medium | Medium | Drawn from captures; the contract check and evidence runs are the real thing |
| Conflicts with #2226 (the switch) and #2210 (Refresh) | High | Low | Merged in as they land; the box is in files of its own |
| The lock's new holder changes a delivery's or operator's timing | Low | High | `submitToSession` and `trySubmitToSession` untouched; every pair tested in both orders |

## Documentation Updates

`codev/resources/arch.md`, `codev/resources/testing-guide.md` (phase 7). The review routes lessons. Nothing
in `codev-skeleton/`.
