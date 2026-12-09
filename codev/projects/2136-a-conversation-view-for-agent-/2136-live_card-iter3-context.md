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


### Iteration 2 Reviews
- codex: REQUEST_CHANGES — Live-card extraction is strong, but the swap key remains frozen at the first partial screen reading and can replace a card with the wrong recorded block.
- claude: APPROVE — All four iteration-1 findings are genuinely fixed in code (single 500 ms read loop, broadened fail-closed tool labels, window-before-ready ordering, guarded callbacks), R6 is faithfully implemented, and the capture-driven tests for SC1.10–SC1.12 are non-vacuous; only proportionality and robustness nits remain.

### Builder Response to Iteration 2
# Phase 4 (live_card), iteration 2: response to the reviews

Codex: REQUEST_CHANGES (1 point). Claude: APPROVE, with 4 non-blocking comments. The builder took
every point, including Claude's four, and disputes none.

## Codex

### The swap key froze at the card's first reading (R6.8) — changed

The reviewer is right. The key was computed from the first anchored reading and recomputed only while
it was empty. A first reading of `⏺ I` left the key as "I", so any other text block of the turn that
starts with "I" would end the card. R6.8 says the key is "the card's first 200 normalised characters".

`send()` now recomputes the key from the held text after every reading, until the key has 200
characters (`SWAP_PREFIX_CHARS`). After that it is fixed, because the held text only grows at its end.

The same cause reached one more place, which the builder fixed too. Since iteration 1, every recorded
block of the turn was remembered for the "recorded before any reading found it" check, including a
block a text card had already taken. A later reply whose first reading was a short prefix of that
block ("I" after "I will read the file first.") was then taken as already recorded and never got a
card. Now only blocks that no text card took are remembered; the fallback taking a block still counts.

Tests, in `tracker.test.ts`, "the swap key grows with the card (R6.8)":
- The first reading is `⏺ I` and the card then grows past 200 characters. "I will read the file
  first." does not end it, and its own reply does.
- After card 1 was swapped for "I will read the file first.", a new reply whose first reading is `⏺ I`
  becomes card 2.

Mutation check: with the old line put back, each of the two tests fails, and only that test.

## Claude (APPROVE): its four comments, all taken

1. **A page that throws turned extraction off for every page of the agent.** Every event to a stream
   now goes through `deliver(sink, event)`. A stream that throws is logged once at ERROR, and the
   other streams, and that same stream's later events, are still sent. `guard` now only covers the live
   card's own work (the reading, the mark, the held text, the swap, the give-up timer). A failure there
   still turns extraction off for that agent, so its cards show the fallback (R6.6).
   - The stream-failure tests are now "a page whose stream throws", with four tests: one per place a
     stream is sent to (a card's text, the swap's end, the give-up's end, the open cards on `ready`).
     Each asserts the other pages keep their text and their ends.
   - The `guard` tests now use faults inside the live card: `screenOf` throwing during a reading, and
     an entry whose content is not an array in the swap.

   Writing the reading test found a real bug, fixed here: a reading that threw before it scheduled the
   next one stopped all readings of that agent, so the card never got its closing line. The read timer
   now schedules after every reading; when the reading already scheduled one, this does nothing.
2. **`no-prompt` gave up the mark after one reading.** It now uses the same `MARK_TRIES` budget as
   `part-frame` and `no-input-box`. Test: "the turn's mark: waits for the turn's prompt when the first
   reading still shows the turn before". The first reading shows the finished previous turn and the
   prompt echo is drawn a frame later; the card gets the reply's text and nothing of the earlier turn.
   With the old line, this test fails.
3. **`CSI ? 2 J` (DECSED) did not advance `redrawGeneration`.** The erase handler is now registered for
   the `?` prefix too. `session-screen-generations.test.ts` asserts that `CSI ? 2 J` advances it, and
   that `CSI ? 1 J` and `CSI ? K` do not.
4. **A non-MCP tool name with a space is not matched.** No capture draws one, so the rule is not widened
   on a guess. Widening it would also take replies opening with Title Case words for labels. The shape
   is now documented in `TOOL_LABEL`'s comment as known and unmatched, and phase 9's contract check
   asserts the label form.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
