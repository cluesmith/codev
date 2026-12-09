### Iteration 1 Reviews
- codex: REQUEST_CHANGES — The live-card implementation is strong and well tested against real captures, but mirror polling violates R6.1 and tool-label detection can expose tool content as reply text.
- claude: COMMENT — Phase 4 is complete, faithful to R6 and exceptionally well tested against real captures; the main gap is crash containment in the tracker's async/timer callbacks, which Tower's exit(1)-on-unhandled-rejection policy turns into a disproportionate failure for a feature whose floor is meant to be the fallback.

### Builder Response to Iteration 1
# Phase 4 (live_card), iteration 1: response to the reviews

Codex: REQUEST_CHANGES. Claude: COMMENT. Every point was taken and changed; none is rebutted.

## Codex

### 1. Mirror reads not held to "at most every 500 ms per agent" (R6.1) — changed

The reviewer is right: the turn's mark retried every 50 ms (up to 20 times), a reading inside a frame
retried every 40 ms (3 times), and a page attaching during the mark's read could start its own.

Now one loop per agent does every read of the mirror (`tracker.ts`, `schedule`/`tick`). Each read
starts at least `LIVE_READ_MS` (500 ms) after the one before it, whatever it was for. One reading
serves both purposes: it sets the turn's mark if the turn still wants one, and it updates the card if
a page streams the agent. A reading inside a frame is used for neither, and the next comes 500 ms
later. The mark gets `MARK_TRIES` = 4 readings, about 2 s from the turn's start; after that the turn
shows the fallback. `reading` and a single timer mean a page attaching mid-read starts nothing.

The six real captures pass unchanged with the slower retries. In every capture the prompt echo is
still the marked row a whole frame later.

Tests (`tracker.test.ts`, "reading the mirror (R6.1)"):
- A spy on `screen.read` records every read's start through a turn that begins inside a frame, a page
  opening 10 ms into the mark's read, and a reply drawn inside a frame. It asserts that consecutive
  reads start at least 500 ms apart, that `mirrorReads` equals the number of reads, and that the
  reply still becomes a card.
- With no input box ever drawn, the mark is given up and the turn shows the fallback.

### 2. Tool labels recognised only for capitalised names (R6.3, R6.7) — changed

`TOOL_LABEL` is now `^(?:[⏺●]| ) (?:[^\s(]+|[^()]+ \(MCP\))\(`. It matches any first word running
straight into `(`, whatever its letters, and any MCP form `server - tool (MCP)(`. It fails closed: a
reply whose first word runs into `(` (`⏺ f(x) is…`) is taken for a label and shown as the fallback.
The doc comment says so.

Tests:
- `tracker.test.ts`, "an unfamiliar tool's label (R6.7)", 7 tests. `my_lookup_tool(`, `lookup.v2(`
  and `claude-in-chrome - navigate (MCP)(` are each drawn with the bullet on and off, between two
  replies, with their input and result rows. No event carries any of their text, and each reply is
  its own card. A label alone after the prompt gives only the fallback.
- `extract.test.ts`: the rule over unfamiliar names, a reply that only mentions a call, a reply
  starting with `(`, and the fail-closed case.

Mutation check: with the old rule, the four non-MCP cases and the alone-after-the-prompt case fail.
The MCP cases pass under both rules, because the old rule already had that form.

### 3. A reconnecting page sent a card its window already replaced — changed

`LiveAttachment` gains `ready()`. `attach` registers the stream as joining, and it is sent nothing.
The stream calls `ready()` after `announce` has written the window, and only then is it sent the
cards still open. The window's entries reach the swap first (`recorded(entries, window)`), so a card
they replaced is never sent to that page.

In the same path, the stream's `release()` now writes its held events first-in-first-out, including
events emitted while they are being written. Before, a card's end emitted while held tail entries
were written could jump ahead of events still held.

Test: `stream.test.ts`, "a reply recorded while no page was open is never sent as a card to the page
that opens next (R6.8)". It uses a real `ConversationStreams`, a real `LiveCards` and a real
`SessionScreen`:
1. Page A opens and gets a text card.
2. A closes, and the matching reply is appended to the record.
3. Page B opens. Its window holds the reply, and B never receives that card's `live` or `live-end`.

Mutation check: calling `ready()` before the window fails this test. There is also a tracker-level
test ("a stream that opens…"), and the stream wiring test now asserts that the window reaches the
cards before `ready`.

## Claude

### 1. A throw in the tracker's callbacks could take Tower down — changed

Every asynchronous and timer path now runs under `guard(where, work)`:
- the reading (the read's fulfilment and rejection both, and `schedule`);
- the give-up timer;
- the swap (`recorded`);
- sending the open cards on `ready`.

A failure is logged at ERROR, once for each place, with the error's name and message and never with
screen text. It also turns extraction off for that agent, so its cards show the fallback (R6.6). The
`LiveCards` listeners (lifecycle, state, setting) are wrapped the same way, which covers point 3. Tests:
- a sink that throws once: one ERROR line, no screen text in it, later readings add no text, and the
  run goes on;
- a lifecycle listener that throws: logged, and a listener registered after it on the store still
  hears the notice.

### 2. `key === ''` stood for both "fallback" and "text with an empty key" — changed

The swap now takes a card on `held === null` (the fallback, which holds no text) or a matching key. A
text card whose key is still empty is no longer ended by any text of its turn; its key is computed
again as its text grows.

### 3. `onLifecycle` unguarded inside `store.emit` — changed

Covered by point 1's `guarded` wrapper for the live card's own listeners. The `/api/state`
`harnessOfTerminal` hardening stays carried forward to phase 7, as the thread records.

### 4. Two sets without a bound — changed

- `seen` is now a map from uuid to record time. At each turn's start it drops entries older than both
  the turn and every open card's span; reading such an entry again does nothing.
- `pendingEnds`: a window (`recorded(entries, true)`, which is the first window or a new one after
  `reset`) now sends every end still waiting for that stream. Its replacing entry is either in the
  window or older than all of it, so the page can reach it. Test: "a stream's new window sends every
  end still waiting for it".

### 5. Minor — changed

- `COMPOSER_RULE` now imports the named `COMPOSER_RULE_PATTERN`, which `gate-profiles.ts` exports
  and uses as the first of its region-end patterns. It no longer depends on array position.
- `FALLBACK_GRACE_MS` has a direct test: no new card for 2 s after a swap, then the fallback.
- The fallback-only `not-recorded` card note is in the thread for phase 8, and it will go into the PR.

## Also fixed

- The package's type check excludes `__tests__`. Checked with a scratch config, the test files this
  branch touched had type errors: `stream.test.ts` lacked the directory's `workspaces` dependency and
  had a bad cast, and `screens.ts` used `findLastIndex`, which the ES2022 target lacks. All are fixed.
  Errors in test files this branch did not change are left as they are on `main`.
- The tree-change warning in both reviews names `.builder-state.md`. That was the builder's untracked
  notes file, appended once after the lanes started. No reviewed file changed.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
