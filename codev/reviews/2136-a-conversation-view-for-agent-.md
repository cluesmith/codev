# Review: A conversation view for agent terminals (Claude Code first), step 1

## Summary

This project builds step 1 of Spec 2136, "read the conversation". With one owner setting on, each Claude
Code architect and builder tab in the dashboard can show its session as a conversation the page draws:
the person's prompts, the agent's replies as markdown, tool calls as cards, and messages between agents
closed to one line. A live card shows the reply while it is being written. The view is read only, and
the terminal is one click away. Tower reads Claude Code's session record through an allowlist and
streams it, and reads the reply in progress off its own screen mirror. Everything works under Codev
Cloud's path prefix. A release contract check asserts, against each Claude Code release, everything the
view relies on.

The work was done in nine plan phases on one branch. Every [S1] criterion is met; SC1.28, the owner's
scratch Tower, ran at the `pr` gate (see below). Steps 2 to 4 are issues #2141, #2142 and #2143.

## Spec Compliance

The owner decided C1 as Option B at spec-approval: this project's acceptance is the [S1] criteria.
Amendments A (test and photograph the dashboard's one dark theme only) and B (one conversation stream per
pane) were approved with the plan (main-178).

- [x] SC1.1 Off by default, and off means today (phases 3, 7, 9). Tower's counters stay at zero with the
      setting off (`stream.test.ts`); a view scenario; the real-Tower suite. Phase 7 added the
      architect's condition (1): with the setting off, and on a non-Claude tab with it on, the terminal
      mounts once with the same props and size and no element of the view is in the page
      (`App.agent-pane-off.test.tsx` and the browser scenario "Off means today for the terminals").
- [x] SC1.2 One setting, held by Tower (phases 1, 9). It is a row in `owner_settings` (migration v28, see
      Deviations), applied in a second browser context showing another workspace within 2 s, and no
      config file is written (`spec-2136-setting.e2e.test.ts`, real-Tower suite).
- [x] SC1.3 Per-tab switch (phases 3, 7, 9; amended with R2.6 at review). A page in Conversation mode
      never resizes the PTY, and switching to Terminal resizes it at most once, by Tower's resize count
      (`pty-session-resize.test.ts`, `tower-websocket.test.ts`, `Terminal.covered.test.tsx`, view
      scenarios, real-Tower suite).
- [x] SC1.4 Only Claude Code agents (phases 3, 9). Two architects and a builder get the switch; a shell
      and a `codex` agent do not.
- [x] SC1.5 Nothing beyond the allowlist leaves Tower (phases 2, 3). Marker strings in every field the
      allowlist drops; raw bytes checked (`allowlist.test.ts`, `spec-2136-stream.e2e.test.ts`).
- [x] SC1.6 Messages, present and closed by default (phases 5, 6, 9).
- [x] SC1.7 Renderers and markdown (phases 6, 9). The 20-line size rule is checked over every string
      field of 13 tools, and the cut marks over every string field of 14 tools' inputs (see Challenges).
- [x] SC1.8 Long sessions (phases 2, 7, 9). On the 50 MB fixture the first window is 261 items and
      654,706 bytes; the byte bound is reached before the item bound. Reading it took 4 MiB of the
      52.6 MB file and 9.5–12.3 ms over three runs. The real-Tower suite asserts the latest 300 items
      drawn within 2 s of turning the view on, with at most 1 MB sent before the first paint, the view's
      code included. The test asserts both bounds but does not log the measured values.
- [x] SC1.9 Sessions follow (evidence): the stream's `session` event came 101 ms after Enter on `/clear`.
- [x] SC1.10 The live card shows the reply (phase 4): six real captures replayed through the tracker.
- [x] SC1.11 The live card leaks nothing else (phase 4): 24 privacy variants and an alternate-screen
      capture.
- [x] SC1.12 The fallback stands alone (phases 4, 8, 9). The real-Tower suite runs a second Tower with
      `CODEV_CONVERSATION_LIVE_EXTRACTION=off`.
- [x] SC1.13 The swap does not jump (phases 8, 9), at 1280×800 and 390×844, for all three reader
      positions.
- [x] SC1.14 Live latency, real session (evidence, `haiku`): from the terminal painting the reply to the
      first text card, 1,086 ms (bound 1.5 s); from the record receiving the reply to the card being
      replaced, 88 ms (bound 1 s).
- [x] SC1.15 Start-up, waiting asks, queued lines (phases 5, 8, 9 and evidence). In the real session the
      stream reported needs-input 5 ms before the dialog was first read off the screen, and the enqueue
      reached the stream.
- [x] SC1.16 Through the prefix (phase 9). Every page scenario of phases 6 to 8 runs again on a real Tower
      through the prefix stand-in, with no request outside `/t/<tower>/`, no status of 400 or above
      other than 499, and no content-policy violation. Violations are collected Node-side, so a reload
      does not lose one.
- [x] SC1.17 Fit check and record edge cases (phases 2, 3, 8, 9). On the real Tower, "Try again" on a
      misfit hands back the terminal again, which is correct because the record still holds the misfit
      line. The page scenario that expects the view to come back runs on the stub only.
- [x] SC1.18 Accessibility (phases 8, 9): axe-core in the dark theme only (Amendment A).
- [x] SC1.19 Phone (phases 8, 9).
- [x] SC1.20 Release contract check (evidence): PASS on Claude Code 2.1.341, rerun on the final build after round 2 made the `system-reminder` item stricter. The report is below.
- [x] SC1.21 Suites green. Porch's checks passed in every phase. In phase 9 they had to run with Node
      26.3.1 first on PATH, because under 26.15 `stand-in-relay.test.ts` raises 7
      `ERR_INTERNAL_ASSERTION` from its own fake Tower (issue #2161, not this branch). apps/web: type
      check clean and vitest 1,465 passed. Playwright: 76 passed in Chromium and 117 in all three
      browsers before the review-phase fix; with it, the live spec passed 27 of 27 in Chromium.
      Real-Tower suite: 42 passed and 3 skipped, in 7.0 min on the final tree with the review-phase
      fix (the skips are the two fixture-only SC1.17 tests, and SC1.26, which needs
      `CONVERSATION_SCREENSHOTS`). The dashboard e2e suites passed with the setting off (see
      Deviations, phase 7).
- [x] SC1.22 Reconnecting (phases 2, 3, 7, 8, 9). The prefix stand-in's `dropAll` drops the stream while
      entries and a live card arrive. "At most one conversation stream" became one stream per pane
      (Amendment B): on desktop an architect and a builder are on screen at once.
- [x] SC1.23 Defaults per item kind; Expand all and Collapse all (phases 5, 6, 9).
- [x] SC1.24 One column, the person on the left (phases 6, 9), in the dark theme only (Amendment A).
- [x] SC1.25 The teamwork word (phases 5, 8, 9). Tower's `state` now carries `turnStart`, so the word holds
      for the turn on every page and after a reconnect.
- [x] SC1.26 Screenshots through the prefix (evidence): `2136-a-conversation-view-for-agent-/conversation-view-1280x800.png`
      and `conversation-view-390x844.png` beside this file. They were taken by the real-Tower suite
      through the prefix stand-in with invented text only, in the dark theme (Amendment A). The view's
      code has not changed since they were taken.
- [x] SC1.27 One live-card run on a large model (evidence): `--model opus` on the command line resolved to
      `claude-opus-5-5`, on Claude Code 2.1.341. A 2,599-word reply took 50.7 s from the terminal first
      painting it to the record holding it. Meanwhile the stream carried 103 `live` events, 100 of them
      showing text. Build: the phase 9 working tree, committed 26 minutes later as c639276a8. The run's
      script does not count words; the count was taken afterwards from the scratch run's own session
      record.
- [x] SC1.28 A scratch Tower for the owner, on port 4871 with its own state, HOME and socket
      directories, the view on, a fixture workspace and a stand-in conversation; the architect was told
      how to open it. Started on 9f678de4a (2026-12-10 08:45 UTC). Preparing it found a fault in the
      live card (see "Found preparing SC1.28"), so it was restarted on a05e8e32f, the head that fixes
      it. On the owner's word it was connected to the cloud's staging site, and the owner looked at the
      view there (2026-12-10): the architect relayed a screenshot of it working and no objection, as
      evidence that the look happened and not as an approval. No later commit changes the view's own
      code; the merges of main change the terminal beside it. The trial through the real Codev Cloud relay was run in two parts (below).

### SC1.20: the contract check report

Final build (the stream's bound included, after the architect's second integration review), plain run,
`haiku`, Claude Code 2.1.341, 2026-12-10 05:57 UTC: **PASS**. It replaces the 01:15 UTC run, which
predated round 2's stronger `system-reminder` item: that item now needs a sample in the texts Tower
passes, and this run had one (one text, one reminder checked, none on the stream).

| Item | Relied on | Result | Detail |
|---|---|---|---|
| record-location | The record is `<Claude home>/projects/<encoded cwd>/<session id>.jsonl` | PASS | found where resume and the view look |
| transcript-path | Every hook input's `transcript_path` names that record | PASS | 1 hook inputs of the session checked |
| record-json | Every record line is one JSON object | PASS | 261 of 261 lines parsed |
| entry-ids | Every user, assistant and system entry has `uuid` and `timestamp` | PASS | 72 of 72 |
| assistant-shape | Every assistant entry has `message.id`, `message.role` and a list of blocks | PASS | 24 of 24 |
| message-id-spans | One assistant message is written as several entries sharing `message.id` | PASS | 6 messages span several entries |
| thinking | Thinking is recorded as a `thinking` block, with `thinkingDurationMs` on an entry | PASS | thinking blocks: yes; entries with thinkingDurationMs: 6 (assistant) |
| origin-typed | A typed prompt is a user entry whose `origin.kind` is `human` (or absent) | PASS | origin.kind: human |
| origin-delivered | A delivered message is recorded as the person's typing (`origin.kind` `human` or absent) | PASS | user entry, origin.kind: human |
| pasted-content | A long delivered message is inside `<pasted_content>` tags | PASS | inside the tags |
| local-command | A slash command's echo is a user entry with `<command-name>` and `<command-args>`; its output a `system` `local_command` entry whose string `content` is `<local-command-stdout>` | PASS | 2 echoes (/compact, /clear), 1 local_command entries |
| local-command-caveat | Where `<local-command-caveat>` appears | INFO | 2 entries hold it (user isMeta) |
| turn-duration | A turn ends with a `system` `turn_duration` entry | PASS | system subtypes seen: compact_boundary, stop_hook_summary, turn_duration |
| compaction | Compaction writes a `compact_boundary` entry, then a user entry with `isCompactSummary` | PASS | boundary at line 238, summary at line 240 |
| task-notification | A background task's notification is `<task-notification>` with `<summary>`, not the person's origin | PASS | 2 notifications, 2 with <summary>; origins: task-notification; as user entries |
| interrupt-markers | Esc leaves `[Request interrupted by user for tool use]` during a tool and `[Request interrupted by user]` during text | PASS | for tool use: found; during text: found |
| queue-shape | A `queue-operation` entry has `timestamp` and no `uuid` | PASS | 8 queue entries |
| queue-enqueue | A line queued mid-turn is an `enqueue` with its text as `content` | PASS | operations seen: enqueue, popAll, enqueue, dequeue, enqueue, dequeue, enqueue, dequeue |
| queue-popall | Up pulls queued lines back: `popAll` | PASS | 1 popAll |
| queue-taken | A queued line Claude Code takes leaves by `dequeue`, or by `remove` with a `queued_command` attachment (its `prompt` and `origin.kind`) | PASS | taken by dequeue |
| result-no-output | A command with no output: its tool_result carries `content` | PASS | text (31 characters) |
| result-error | A tool call that errors: its tool_result carries `content` | PASS | text (65 characters), is_error |
| result-interrupted | A tool call interrupted with Esc: its tool_result carries `content` | PASS | text (436 characters), is_error |
| result-image | An image-only result (Read of a PNG): its tool_result carries `content` | PASS | parts [image] |
| subagent | A sub-agent's call (`Task` or `Agent`) and its result are in the record | PASS | Agent; result parts [text] |
| permission-mode | Which entry types carry `permissionMode` (step 3 relies on it) | INFO | 22 entries: permission-mode, user |
| system-reminder | Claude Code writes `<system-reminder>`, in texts Tower passes too; there its tags balance, and none of a reminder reaches the stream | PASS | 42 record entries hold the tag; 1 passed texts hold it (0 unbalanced), in 1 entries, 1 of them on the stream; 1 reminders checked, 0 on the stream |
| fit | Tower's runtime fit check found nothing it could not read (no `misfit` on the stream) | PASS | no misfit |
| screen-bullet | A reply is drawn from a bullet (`⏺`/`●`), its rows indented two spaces | PASS | 1554 bullet readings, 294 with an indented row under |
| screen-tool-label | A tool call is labelled with the bullet, its name and `(` | PASS | 536 readings |
| screen-status | The status line shows `thinking` while Claude Code thinks, and `↓ N tokens` | PASS | 254 status readings: 74 with thinking, 131 with tokens |
| screen-composer | The composer sits between two rules | PASS | 1240 rule readings |
| screen-live-card | The reply is drawn on the normal screen below the turn's mark: Tower's live card shows its text, and the recorded reply replaces it | PASS | 20 text readings in all, 12 matching the long reply's start; replaced by the record: yes |

The evidence run (`--evidence --model opus`, on the phase 9 tree before the merge of main) passed every item
then present and gave the SC1.9, SC1.14, SC1.15 and SC1.27 numbers above. Each of the four `tool_result`
`content` items passed. The architect's 07:26 UTC ruling had asked for a stop if any of them failed.
2.1.341 is recorded as passing in `claude-contract-versions.ts`.

Every run used scratch Towers (ports 14338–14340) with their own state, socket and home directories, and
`--model` on the command line. Port 4100 was never touched. Each run checked that the `model` key in
`~/.claude/settings.json` was unchanged.

### Costs measured

- **Dashboard bundle** (phase 7): the main chunk was 1,289.64 kB (gzip 382.13 kB) before and is
  1,301.47 kB (gzip 386.28 kB) after. The view's own lazy chunk is 60.17 kB (gzip 18.32 kB) plus
  7.35 kB of CSS. No view code is fetched while the setting is off. markdown-it and DOMPurify were
  already in the main bundle (the Decisions view uses them).
- **`/api/state`** (phase 7, the architect's condition (4) on serving `harness` whether the setting is on
  or off). Scratch Tower with 2 architects, 3 builders and a shell; 400 sequential GETs after 40
  warm-ups; medians. Before: 2.04 and 1.83 ms with the setting off, 2.00 ms with it on. After: 2.21/2.06
  and 2.10/1.92 ms with it off (two runs), 2.17 and 2.08 ms with it on. The setting-on path did not
  change and moved by the same ~0.1 ms, so the difference is run-to-run noise.
- **The first window on the 50 MB record**: see SC1.8.
- **The live card on the wire** (a bound, not a measurement; Claude's note in phase 4, round 3): each
  `live` event carries the card's whole text so far. With at most 2 events a second and the text capped
  at 64 KiB (R6.5), one card costs a page at most about 128 KiB a second while a long reply streams.
- **What Tower holds for a page that stops reading** (the architect's integration reviews, 2026-12-10):
  at most 1 MiB (`CONVERSATION_STREAM_QUEUE_BYTES`), plus a window only while that window is still in the
  queue.
  - **The rule.** Before each tick's first write, and before each nudge, Tower compares what it still
    has queued for the page (`writableLength`) with the bound. Past it, Tower ends the stream: it
    destroys the response, which frees what it held, and logs one line of numbers and no text. The page
    reconnects by cursor (R3.7) and gets its open cards whole. A stream that keeps stalling keeps being
    ended; nothing is queued past this.
  - **Why 1 MiB.** The largest card is sent whole twice a second, so 1 MiB is about 8 s of a page not
    reading. That covers a tab switch, a collection pause or a tunnel's brief stall. Worst case, with
    every stream stalled at once: 64 × (1 MiB + one tick), plus a window for each stream still being
    sent one.
  - **Why a window is allowed on top, and only while queued.** An entry is never split, and prompt and
    reply text are not cut, so one window can pass any fixed bound. Counting it would end a slow page's
    stream on every reconnect, forever, downloading the window each time. The allowance ends at the first
    check that finds the queue at or under 1 MiB. Without that, the first version let a page that had
    read a large window and stalled later queue the window's size again on top of the 1 MiB (the
    architect's second integration review).
  - **Measured** (`stream.test.ts`, a raw socket that reads the opening and then nothing). On this Mac:
    - With a small opening, Tower ended the stream after 29 of the largest cards (about 1.9 MB sent; the
      kernel's buffers took the rest). Its queue at the end was 1,050,296 bytes against a bound of
      1,048,576. Before each tick it never passed the bound, and after a write never more than one card
      (65,635 bytes) past it.
    - With a 4 MiB window read in full, then a stall: ended at 1,050,304 against 1,048,576, not at the
      window plus 1 MiB.
    - Stalled 64 KiB into a 6 MiB window: small writes on top kept the stream, and only 1 MiB more
      beyond the window ended it (after 17 cards, at 7,348,940 against 7,340,945).
    - On Windows (run 48486831748) the same stall left 10 bytes in Tower's queue: the kernel took the
      6 MiB window whole, as one write, while the page had read 64 KiB. So there the allowance never
      applies, and the stream ended at 1 MiB (1,056,368 against 1,048,576, after 17 cards). Where a
      window waits for a stalled page is the platform's: in Tower's queue on macOS and Linux, in the
      kernel on Windows; either way it is one window per stream.
    - A page that reads kept its stream through a 2 MiB window and 4 MiB of cards.
- **Tower's CPU while streaming** (two streams and a live card for a minute, and, at the architect's
  ask, four streams on one record). Measured on 2026-12-10 at 02:10 UTC on the final head, 464df020e:
  Tower was recompiled, so its reader opens the record for each read. The 1-minute load was 15 to 17
  on 18 cores.

  | Minute | Tower's CPU time | Share of one core |
  |---|---|---|
  | Quiet: two conversation streams open, no turn | 0.32 s in 60 s | about 0.5% |
  | Streaming: two streams, one live card growing a paragraph every 700 ms | 0.56 s in 61 s | about 0.9% |
  | Streaming: four streams on the same record and card | 0.64 s in 60 s | about 1.1% |

  So a streaming card added about 0.24 s of CPU a minute, and two more pages on it added 0.08 s. The
  registry shares one reader per record, so the per-read open is one per poll (every 150 ms), however
  many pages follow. Streams 1 and 2 received 200 live events each; streams 3 and 4, which joined
  mid-reply, received 112 each. All four ended `recorded`.

  The method:
  - a scratch Tower with its own HOME, state and socket folders, and port 4871;
  - `scripts/conversation-replay.mts` driving a stand-in agent through 200 paragraphs;
  - `curl` clients holding the agent's conversation stream;
  - Tower's own CPU time read with `ps -o cputime` at both ends of each window. The first streaming
    window starts 2 s after the first paragraph; the four-stream window starts 3 s after the two new
    streams join.

  This is one run, at centisecond resolution. Neither client was a page, so the dashboard's own event
  stream is not in it. An earlier run, on the build from before the reader fix, gave the same quiet and
  two-stream numbers (0.32 s and 0.55 s).
- **The covered terminal's blur on phones** (phase 8): 390×844 at 3× pixels with the CPU slowed 4×, while
  output streams into the covered terminal and the conversation scrolls, two runs each. With and without
  the blur the frame p50 was 8.5–8.7 ms and p95 about 17 ms, with no frame over 50 ms. CPU throttling
  slows only the main thread, so this shows the blur adds no main-thread work. It does not measure a real
  phone's GPU.

## Deviations from Plan

Wording: "the architect accepted" or "ruled" below is used only where the architect answered in words, and
the time is given. "My own choice" marks what the architect said was mine to decide ("yours to decide;
record them in the PR as your own", 08:07 UTC).

### Across phases

- **Nine phases, as approved.** The plan was revised from seven to nine at plan review; that is the
  approved plan, not a deviation.

### Phase 1: setting_and_wire

- **Migration v26 became v27, then v28.** The approved plan says v26. Merging main (a4333b516) found
  Spec 2104's `workspace_imports` also at v26, and the Tower on main already holds marker 26 as 2104's,
  so this step would have been skipped there and the table never made. The architect ruled in words
  (2026-12-10 00:27 UTC): v27, the plan's v26 superseded, and whichever of this branch and spir-2125
  (also v27) merges second takes the next number. Spec 2125 merged first (e2558407d), so `owner_settings`
  is v28 and `GLOBAL_CURRENT_VERSION` is 28. A database at 27 gets this step alone; one at 26 gets v27,
  then v28 (`spec-2136-migration-v28.test.ts`). Main was still at v27 at the merges of 2026-12-11
  (428a542dd, fed7c4d15). The agent-profiles project (spir-2178, unmerged) also numbers a step v28:
  this branch is first and keeps it, and that one renumbers (the architect's word, 2026-12-10).
- The item count became an exact `ConversationItemCounter` after Codex's review (it had been an upper
  bound per entry). Phase 5's model is property-tested against it.
- Wire details settled in the types: content always arrives as blocks; text withheld for an unbalanced
  reminder is its own `withheld` block; tool-result parts other than text and image are `unknown`; queue
  entries carry a Tower-given `uuid`.

### Phase 2: record_reader. Allowlist additions, found while building

Both were ruled by the architect in words, with conditions, and are marked "found while building" in R4.1,
R4.2, R8.10, R11.1 and R11.2.

- **`queued_command` attachments pass** (04:34 UTC). A line queued at the terminal and taken in mid-turn
  is recorded as queue `remove` plus an `attachment` of type `queued_command`, both outside R4.1 as
  approved. Without them, mid-turn prompts and notifications would vanish and every such session would be
  a misfit. `queued_command` is the only attachment type passed (named test). Queue `remove` passes its
  `operation` and `content` only. A queued line is never drawn twice, including across a reconnect
  between the enqueue and the attachment.
- **`content` passes on `system` `local_command` entries only** (05:02 UTC). Slash-command output is
  drawn closed by default. Fixtures are invented only, because real output can carry account names and
  usage figures.
- **A `tool_result` without `content` is a misfit.** I made this choice in the phase 2 fix (c2d47f9ab),
  after Codex's review. My rebuttal first said the architect had accepted it when the architect had not
  answered; I reworded it. The architect then ruled in words (07:26 UTC): it stays a misfit, because the
  spec makes `content` part of the block and drift should fail loudly. The condition was that the contract
  check assert `content` for a command with no output, an erroring call, an interrupted call and an
  image-only result (all four PASS on 2.1.341). Claude's reviewer argued the other way: an absent
  `content` could be read as an empty result and drawn, rather than handing the whole session to the
  terminal. In this workspace's records all 65,470 tool results carry `content`.
- **My own addition:** a conversation entry without its `uuid` or `timestamp` is a misfit. The page
  relies on `uuid`, and none of this workspace's records lacks either.

### Phase 3: conversation_stream (additive wire changes)

- `session` carries `verified` and `version`, because a record found after `hello`, or a new session, may
  name another version.
- `ConversationEntriesPage.misfit`. An unreadable record or launch session is
  `misfit { reason: 'record-unreadable' }` and ends the stream; it is never an empty conversation.
- The entries route's error codes.

### Phase 4: live_card (my own choices, each with the capture that shows why)

1. **The mark is on the turn's prompt echo, not "the row just above the input box".** In every capture
   that row is empty at the turn's start, and the reply's bullet is later drawn above it. Only what a
   turn's start draws may sit between the echo and the rule; otherwise no mark is set.
2. **A reply also ends at a `  ⎿` row, at a tool or Claude Code label whose bullet is off, and at the mode
   line.** A running tool's bullet blinks; the architect asked for a test from a real capture in both
   bullet states, and `live-captures.test.ts` has it.
3. **Unwrapping joins a row when the next word would reach or exceed the edge.** R6.5 says "exceeds", but
   2.1.340 wraps 7 of the 248 wraps in the captures with the word fitting exactly.
4. **A reading is used only when it shows a whole frame** (between `CSI ?25l` and `CSI ?25h`). About 40%
   of PTY chunk ends fall inside a frame.
5. **`redrawGeneration`** on the mirror (an erase, reset or resize) voids the mark as a seed does.
6. **`live-end recorded` reaches each stream after that stream has sent the replacing entry.**
7. After a swap, the fallback card returns only after 2 s with no new reply. Readings are at least 500 ms
   apart.

### Phase 5: page_model (my own choices)

One user entry is one item, so an entry carrying several messages is one message item headed by its first
("and N more"). One message's text blocks join wherever they fall (the counter's rule). popAll's "Returned
to Claude Code's input box" is model state, not an item. A prompt with no origin is the person's. Moving
the fold control clears per-item overrides. Queued lines sit after every other item, oldest first.

### Phase 6: page_drawing (my own choices)

A single line break inside a paragraph is kept as a break (markdown-it's `breaks`). A closed reply's line
is its first line as it reads ("Summary", not "## Summary"). Messages' bodies are drawn as markdown. Task
notifications open to their fields by name. Slash commands and "Compacted" have the quiet look. The
compaction summary is preformatted: it is injected user text, not R5.4's recorded agent text. An option's
description sits below its label. Grep's closed line shows its `path` when given. The architect ruled on
the early screenshots in words (12:17 UTC), and those rulings were applied in phase 8: B(1) the
delivery verdict and sender never truncate; B(2) a message's closed line uses the proportional font;
B(3) phone rows of 44 px are deliberate (R14.4, SC1.19); B(4) the open/close marker passes 4.5:1 as a
control.

### Phase 7: page_stream_and_switch

- **Tower serves `harness` on `/api/state` whether the setting is on or off.** Plan point 3 had it served
  only while the setting is on. With the setting off, the page could then not tell which tabs run Claude
  Code, but R2.4 puts "Turn on the conversation view" on each of them. The architect ruled in words
  (12:21 UTC): build (b). The spec decides, and plan point 3 gives way. The conditions:
  1. No added work per request. The harness comes from the mailbox's identification, which holds the
     command in memory and memoises the file reads for 5 s per terminal.
  2. SC1.1 holds as written.
  3. Step 3's test was updated.
  4. `/api/state` was measured before and after (Costs measured, above).

  An identification that throws serves `null`, with one warning per terminal (Claude's carried note from
  phase 3).
- **Every architect and builder tab renders through `AgentPane`, whatever its harness or the setting.** The
  plan had only Claude Code tabs do so, and only while the setting is on. But swapping the component when
  the setting or harness arrives would remount the terminal (a reconnect and a replay), against R2.6. The
  architect accepted the reason in words (12:56 UTC), with two conditions:
  1. A test that, with the setting off, the terminal mounts once with the same props and size. Built:
     `App.agent-pane-off.test.tsx` and a browser scenario, both seen failing under a remount.
  2. The existing terminal and dashboard suites pass unchanged with the setting off. apps/web's terminal
     specs run again, unchanged, in a Playwright project `terminal-in-agent-pane`. The dashboard suites
     cannot run from a builder worktree (Tower refuses to activate one), so `dashboard-e2e.yml` was
     dispatched on the branch (run 48308960266, at 2cae001fc). Results: main config 61 passed and 4
     skipped; decisions 18 passed; peers 17 passed; machine-manager 75 passed and 2 skipped. These are
     the same counts and skips as main's latest nightly (48258839496).
- In Conversation mode, R2.4's control sits under the cover; the view's header carries the same switch
  and Turn off. The covered terminal's blur stays (the plan asks for it); see Costs measured.
- A failing setting read after a gap leaves the page `unreadable` until the person presses "Try again".
  It is never read as off, and there is no automatic retry.
- A cut past the 20th option or todo row shows only after "Show all", as its value does.

### Phase 8: page_live_and_cards

- **`state` carries `turnStart`** (additive), so the teamwork word holds for the turn on every page and
  after a reconnect. Old pages ignore it; a page reading an older Tower falls back to `since`.
- **`live-end not-recorded` gains a required `after`**, the newest entry Tower had read (an addition to
  R13.1). Tower keeps a session's frozen cards and sends them to every stream that joins, so a card never
  recorded survives a reconnect (R6.9).
- **WebKit holds the newest bytes of a fetched stream until more arrive** (Playwright's WebKit 26.4 on
  macOS). A `live-end` written right behind its 7 KB entry reached the page only with the next 15 s ping,
  and a `state` written 3 ms after a `live` event never arrived in 4 of 10 runs. The page's own
  `reader.read()` never saw the bytes, so the page cannot fix it. Tower's fix has two parts. First, every
  frame of one tick goes out as one corked write. Second, an SSE comment follows 50 ms after the last
  frame (at first, after the first of a burst: see "Found by a WebKit retry"). Node 26 sends a corked response's last chunk before the corked data, so `end()` uncorks fully
  first. Each part has a test that fails without it. Reports of iPhones receiving small SSE events late
  suggest Safari does the same; I have not verified that in Safari itself.
- **`X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`** on the conversation stream and
  on Tower's existing `GET /api/events`, which lacked them. The architect ruled this in words (15:08 UTC).
  It is one shared `EVENT_STREAM_HEADERS`, with a test on each stream. The `/api/events` part is a small
  adjacent fix. Codev Cloud's relay to the browser is not in this repository and how it buffers is
  untested; the architect has asked for a trial through the real relay before the PR (SC1.28). Both
  parts of that trial have since run, and nothing was held; see "The Codev Cloud trial" below.
- **Small adjacent fix:** `session-screen-generations.test.ts` (phase 4) used `/tmp` without an entry in
  `scripts/tmp-residue-allowlist.json`; it was added as `opaque`.
- Cross-browser harness: `isMobile` is passed only to Chromium and WebKit (Firefox cannot emulate a
  mobile browser). WebKit on macOS moves focus with Option-Tab. Firefox 1511 and WebKit 2272 were
  installed by hand in a scratch browsers path, without touching the shared cache.

### Phase 9: prefix_e2e_and_contract

- **The real-Tower drivers live in `packages/codev/src/agent-farm/__tests__/e2e/`**
  (`conversation-tower-driver.ts`, `conversation-record.ts`, `conversation-screen.ts`). The plan had
  them in the apps/web scenario directory, but they use the prefix stand-in and Tower's helpers. As is
  that directory's convention, they are outside every `tsc` run; I type-checked them with a throwaway
  config, and they pass.
- **Page hooks for the driver**, all data attributes with no visible change: `data-entries`,
  `data-newest` and `data-record-found` on `.cv-view`, and `data-tab-id` on each right-pane tab.
- **The suite's Towers get `CODEV_CLAUDE_BIN`** pointing at a stand-in that answers only `--version` and
  `auth status --json`. After the merge, main's sign-in gate (Spec 2104) ran the real `claude` on PATH
  under the scratch HOME, and every real-Tower test failed.
- **The contract check ends with `/compact` and then `/clear`**, because Claude Code 2.1.341's `/cost`
  writes no `local_command` entry. The tool-interrupt turn runs `sh slow.sh`, because Claude Code refuses
  a bare `sleep 30`. Task notifications are counted among user entries only.
- **A `system-reminder` item was added after the iteration 2 review** (b52464d03, from Claude's comment).
  R11.1 names the convention, and the check had no item for it. A renamed tag would strip nothing, raise
  no misfit, and let reminder text through while the check passed. No consult round has seen this commit.
  It touches only the contract script, which passed on the final build.
- **The scratch Tower's state and socket directories can no longer be overridden by a caller's
  `towerEnv`** (1f22f05bc, the architect's scratch-Tower rule of 00:54 UTC, #2166). No caller passed one.
- **The release protocol** (`codev/protocols/release/protocol.md`) gained a pre-release step: run
  `claude-contract-check`, keep its report with the release evidence, and commit the version the script
  adds. `codev-skeleton/` has no release protocol, so there is nothing to mirror.

### Fixes the real Tower found (phase 9)

- **The live tracker took `UserPromptSubmit` for a line queued mid-turn, or for a task notification, as a
  new turn,** so the reply on screen never got a card. Claude Code 2.1.341 reports it in both cases. Now
  a `turn-started` during a reported turn that has not ended keeps the turn (`Turn.reported`).
- **A card never recorded was placed after the newest entry read when it froze** (5 s after the turn's
  end). So a prompt recorded in those 5 s put the stale reply below it (R6.9). It is now placed after the
  newest entry recorded by the turn's end, including one read later. Known limit: during those 5 s the
  open card is still drawn at the bottom, so it moves up once when it freezes.
- **No-mirror mark retry.** Tower creates a terminal's mirror on its first byte of output. When a turn's
  start was reported before any output, the tracker's first reading found no mirror and gave up on the
  mark, and the whole turn showed only the fallback. This failed about 1 run in 15. A reading with no
  mirror now spends one of the four tries.

Each has a mutation-checked tracker test.

### Fixed in the review phase

- **A card that only ever showed the fallback no longer freezes as "Claude Code did not record this
  reply".** Such a card holds no reply text. It ends `not-recorded` when its turn's remaining work was
  tools, or the turn was interrupted before any text, even though the record holds everything. Freezing
  it claimed a lost reply that never existed. Claude's reviewer raised this in phase 5, round 2. I
  carried "the page drops it" to phase 8 in the thread and in three rebuttals, but phase 8 kept the card
  and pinned that with a unit test; it was found again while writing this review. Now:
  - the page drops such a card on `not-recorded`, with no swap and nothing announced;
  - Tower still sends the end to the streams open, so a page built before this change does the same;
  - Tower does not keep the card for streams that join, and the stub Tower matches.

  The tests:
  - `tracker.test.ts`: "a card that only ever showed the fallback ends for the streams open, and is
    never sent to one that joins";
  - `streams.test.ts`: "`not-recorded` drops a card that only ever showed the fallback";
  - a browser scenario in `live.scenarios.ts`, run by both drivers.

  Each unit test fails with its half of the fix reverted. The `LiveCard` test that pinned the old
  drawing is removed. R6.9 says the page "keeps the card, frozen, marked …". I read its subject, "a reply
  that is never recorded", as not covering a card that never held a reply. The architect read it the
  same way, in words (2026-12-10 01:32 UTC). The conditions: the spec is not edited, and the PR lists
  it as a reading the owner can overrule. **The wire is unchanged.** Tower sends the same
  `live-end { reason: 'not-recorded', after }` as for any card ended unrecorded, which is true because no
  recorded block replaced the card. The page decides by the card's own last `live` event
  (`mode: 'fallback'`).

- **The record reader held the record open, which Windows punishes.** The first Windows run of the
  branch (48450077876) failed six of its own tests: every test that replaces the record by a rename
  got `EPERM`. On Windows a file that is held open cannot be replaced by a rename, and the reader kept
  its handle on the record for as long as anyone followed it. So, on Windows, Tower following a record
  would make any program's rename over that record fail. The handle bought nothing: a replaced file's
  remaining bytes are dropped anyway.
  - **The fix:** the reader settles on the file once, checks it (R3.1) and keeps only its identity.
    Each later read (the tail, a catch-up from a cursor, a cursor's line check) opens the path, goes on
    only while it is that same file, and closes it again. A file swapped in between the look and the
    read is not read; the next poll resets for it.
  - **The test:** "holds the record open only while it reads, never between reads" counts the
    process's descriptors (`/dev/fd` here, `/proc/self/fd` on Linux CI). It fails on the old reader
    (15 against 14) and passes on the new one. The conversation server tests pass, 411 of 411.
  - The second Windows run (48454155034, on 464df020e) passed four of the six and failed two others:
    "a window read from a file replaced meanwhile…" and "never reads a file swapped in between its
    opening and the check". Each stages a rename over the record while the reader has it open, which
    Windows refuses: the race they check cannot happen there. They now run on POSIX only, named so in
    the test file. The peer-pipeline flake (below) failed again in the same run. The third run
    (48460702670, on 73640d2b9) passed: 13,484 tests, none failed, peer-pipeline included. Every run
    since is listed in the PR body; the last before the fix found preparing SC1.28, 48499191399 on
    9f678de4a, passed at the first attempt (13,901 tests, none failed), and the PR body names the run on
    the head that carries the fix.
  - **What the skipped race leaves on Windows** (the architect asked, 2026-12-10 02:52 UTC), measured:
    1. **Claude Code only appends to a record.** On this worktree's own eight session records (Claude
       Code 2.1.340, 13 compactions, 71 MB), each file was born at its first entry's second and kept one
       inode; a replacement by rename would show a later birth and a new inode. The contract check does
       not assert this yet. So a writer refused because Tower has the record open is theoretical: only a
       program other than Claude Code that replaces the record by rename could meet it.
    2. **A read holds the record for microseconds.** A poll opens the record only when it has grown, for
       one read: 6 to 12 µs median, under 0.1 ms p99, 0.7 ms at most here (macOS, a 10 MB record, ~2 KB
       entries); 58 µs median, 0.12 ms p99 and 0.13 ms at most on the Windows runner (run 48460702670,
       the same test's figure from its report). That is under 0.1% of each 150 ms poll while Claude Code writes, and nothing
       while it is idle. The window read when a page connects holds it 5 to 9 ms, once.
    3. **When Tower's read loses the race, it recovers.** A file replaced between the reader's look and
       its read is not read, and the next poll resets onto the new file. A new test, run on Windows too,
       stages this with a rename just before the open, and fails without the identity check. A file gone
       at a read drops its followers as designed (R3.9); the stream finds it again at its next session
       check, within 1 s (the existing test "removed: … found again", run on Windows). On Windows only,
       a read refused because another program holds the record without read sharing would end the stream
       with `record-unreadable` and the banner's Try again. That has not been seen.

- **A page reading the conversation sized the agent's terminal (R2.6, amended at review).** The cloud
  trial (below) found it: the terminal under the view stayed mounted and sent its size to Tower, so a
  phone open on the agent narrowed the terminal for every page, and Claude Code's redraw cost every page
  its live card. The architect ruled (2026-12-10 02:28 UTC): a covered terminal imposes no size, and
  switching to Terminal fits it and sends its size once, applied only if it differs. R2.6 and SC1.3 are
  amended in the spec with a dated note, and the PR puts it first for the owner to overrule.
  - **The page:** `Terminal` takes `covered`; while it is set, none of the four places that send a size
    sends one (the socket's opening, the first fit, xterm's resize, Refresh). The terminal stays
    connected, receives output and keeps its screen, so switching is still immediate. Uncovered, it fits
    while still counted as covered, then sends one `resize` flagged `onlyIfChanged`. `AgentPane` sets it
    while the view covers the terminal, and also while the setting is first read for a Claude Code tab
    remembered as Conversation. Otherwise a page would size the terminal once on arrival, before the
    setting said to cover it: the stub Tower's SC1.3 and SC1.17 caught that race. A tab remembered as
    Terminal, another harness, and a setting that is off or unreadable all size the terminal as today.
    `covered` is passed only when set, so an uncovered terminal still gets exactly a bare Terminal's
    props (phase 7's condition, which `App.agent-pane-off.test.tsx` pins and which caught it).
  - **Tower:** a `resize` flagged `onlyIfChanged` at the terminal's current size is not applied, so it
    neither counts nor makes the agent redraw (`tower-websocket.ts`; the flag is documented on
    `ControlMessage`). An unflagged resize is applied as before, so a page opening in Terminal mode, or
    an older page, behaves as today.
  - **The tests:** `Terminal.covered.test.tsx` (never covered, as today; covered, no size on opening or
    on resize; uncovered, one flagged size; covered again, nothing): its two covered tests fail on the
    old `Terminal`. `tower-websocket.test.ts`: a flagged resize at the same size is skipped, an
    unflagged one applied, a flagged different one applied. The stub Tower's socket applies the same
    rule. SC1.3 and SC1.17's scenarios now assert no resize while covered and at most one when shown.
    `AgentPane.test.tsx` pins when the terminal counts as covered, including while the setting is read;
    that test fails without the loading half. The real-Tower suite has the trial's case: a desktop
    page and a phone page (390×844) on one agent, both in Conversation mode, while a reply streams six
    paragraphs. From the phone's arrival to the reply's end, Tower's resize count stays 0 and the
    terminal 80×24, and both cards stream every paragraph and are then replaced by the recorded reply.
    The phone then switches to Terminal: one resize, to the phone's width. A second phone page opening
    on the tab it remembers as Terminal sizes the terminal as today. It passes; with the old `Terminal`
    built into the dashboard it fails, the desktop page alone having resized the terminal twice.

### Found preparing SC1.28 (2026-12-10, at the `pr` gate)

- **A page that left mid-reply came back to "Claude Code did not record this reply" beside the recorded
  reply.** Only a page's stream reads the record for the swap (R6.8). When the last page left mid-turn,
  Tower kept the card; the turn ended and the reply was recorded with no stream to read it; 5 s later
  the card ended `not-recorded`, and Tower sent it, frozen, to every page that opened later in the
  session. The page then showed the formatted reply and, beside it, a partial copy saying it was never
  recorded: false. Closing or locking a phone mid-turn is enough. Found by using the scratch Tower:
  three such cards after my own look at it, then reproduced with two curl streams and no resize (turn
  14: the first stream left at paragraph 10; the second, opened 13 s after the turn ended, got the
  recorded reply, all 40 paragraphs, and the frozen 10-paragraph card).
  - **The fix, the architect's preference (deferring, not dropping):** when the 5 s run out with no
    stream open, Tower has read nothing, so it decides nothing. The card waits, undecided. The next
    stream that joins settles it once its window has been through the swap. The reply recorded: the
    window replaced the card, which is never sent. Not recorded, and the window reaches back to the card
    (nothing earlier in the record, or its oldest entry no newer than the card, or a resume by cursor,
    whose earlier entries already went through the swap): it ends `not-recorded`, frozen, which is then
    true. A window that starts after the card, or no record to read: Tower still cannot tell, and the
    card goes, sent to no one.
  - **Bounded:** Tower reads the screen only while a stream is open, so no card starts while none is.
    What waits is at most the cards open when the last page left, held until the next page joins or the
    session changes. A page that never comes costs that turn's cards, each capped as any card is.
  - **Wire:** unchanged. The stream passes its window's `hasEarlier` to the tracker
    (`LiveAttachment.recorded`, an optional third argument).
  - **Tests:** `tracker.test.ts`, "a card whose 5 s run out with no page open" (seven tests: recorded
    while away; never recorded, settled by a window that reaches back, then by one with nothing earlier,
    then by a resume; a window that starts after the card; no record; a page open when the 5 s run out
    still freezes it then; no card starts with no page open, and a new session forgets the waiting one).
    Four fail on the old tracker, the headline one included. The existing test "a card never recorded is
    sent again, frozen, to a stream that joins later" pinned the old behaviour: its returning page now
    brings a window. Two browser scenarios in `live.scenarios.ts`, both drivers, desktop and phone: a page
    closed mid-reply and opened after the turn ended shows the recorded reply and no "did not record";
    the same with the reply never recorded shows the card frozen and marked. Run on the real Tower with
    the old tracker built, the first fails at both sizes. The drivers gain `leave()` and `comeBack()`.

### Added in the review phase

- **`packages/codev/scripts/conversation-replay.mts`**, for the trial through the real Codev Cloud relay
  (the architect asked for it, 2026-12-10 01:42 UTC). The trial may start no real Claude session, and the
  suite's driver runs only inside Playwright. The script plays a conversation into a scratch Tower that
  is already running:
  - it turns the view on and makes a fixture workspace whose architect is the echo stand-in;
  - it writes an invented record and reports the session;
  - it streams turns of numbered paragraphs through Claude Code's drawn screen, then records each reply;
  - it reuses the suite's own screen and record writers (the stand-in's script is now exported from the
    driver).

  The architect's three conditions are met:
  - it is not in the published package (`npm pack --dry-run` lists only the four install scripts from
    `scripts/`);
  - it refuses port 4100, the default `~/.agent-farm` (at, inside, holding, or through a link), the
    person's home, and a HOME whose `.claude` is the person's (`scripts/lib/replay-target.mts`, five
    tests). It also reads the key from the given state folder, so a Tower with another state folder
    answers 401, as tried;
  - it writes only under the scratch HOME. On a scratch Tower here, nothing for its workspaces appeared
    under the real `~/.claude`.

  Tried on a scratch Tower (port 4871). Paragraph 1 reached the stream 0.50 s after it was drawn (bound
  1.5 s). The formatted reply replaced the card 0.14 s after the record received it (bound 1 s). A
  40-paragraph reply, longer than the screen, arrived whole and in order.

### The Codev Cloud trial, part 1 (2026-12-10)

(Part 2, through staging's real edge, follows this part's results.)

Run by codev-cloud's builder spir-47 on this Mac:
- the cloud's real server (develop 03ef32a), a production build with production's content policy;
- a scratch Tower from 365ac24cd, connected under a test account, its tunnel through a relay that could
  be cut;
- Chrome 158, headless;
- each turn watched through the cloud prefix and, as a baseline, straight to Tower.

The results, in its words, summarised:
- **Content policy: pass.** Zero violations, zero requests outside the prefix, over 430 requests, three
  turns, two cuts and "Show earlier".
- **The stream is not held back: pass.**
  - The first paragraph was on the card 501 to 507 ms after it was drawn (bound 1.5 s; direct 500 to
    505).
  - The formatted reply was in the card's place 72 to 150 ms after the record (bound 1 s).
  - The cloud added a median of 1 ms per paragraph.
  - The stream headers arrive unchanged, with no compression.
- **Reconnect: pass.**
  - Cut 1, 4 s mid-reply: the page reconnected 0.5 s after the tunnel was back, and the card came back
    whole, with no gap and no repeat. Every history item appeared once.
  - Cut 2, held across the turn's end: the page was live 14.8 s after the tunnel came back, and the
    formatted reply was there once.
  - Up to 15 s after a long outage is the backoff as designed (R2.7: 1 s doubling to 15 s). It is not
    changed here.
- **Phone, 390×844: the layout passes, but the live card showed only the fallback, never text.** The same
  happened straight to Tower. Settled by measurement as **the replay's drawing, not Tower's reader**:
  - The screen writer the suite and the replay share wrote the turn's prompt as one line. Into a
    48-column terminal that 63-character prompt was wrapped by the terminal itself, so its second row
    began with text. Tower's mark (R6.3) takes only empty, indented or status rows between the input
    box and the prompt, so it found none, and with no mark the card stays on the fallback.
  - Claude Code wraps the echo itself and indents the later rows. The real 40-column capture `long-40`
    shows it, and the reader already passes on that capture (SC1.10's test, narrower than the phone's
    48).
  - The writer now wraps the prompt the same way (`promptRows`). A test compares it with the capture,
    row for row.
  - On a scratch Tower resized to 48×51, the card then streamed all 12 paragraphs, in order, and ended
    `recorded`.
  - The suite's own prompts are short and never wrapped, which is why its phone scenarios passed.
- **Found for the architect, outside this spec:** `afx tower connect --service http://127.0.0.1:<port>`
  is silently made `https` (`tower-cloud.ts`; only `http://localhost` stays `http`), and then fails
  with a bare "fetch failed". The architect filed it as issue 2170.
- **A page in Conversation mode still sized the terminal.** Its terminal stayed mounted under the view
  (R2.6), fitted the pane, and sent its size to Tower when its socket opened, on every fit, and whenever
  the pane's size changed. So a phone that only read the conversation narrowed the terminal for every
  page and made Claude Code redraw. That followed R2.6 as approved ("does not change the terminal's size"
  on switching) and SC1.3. The architect ruled to change both, and it is built: see "Fixed in the review
  phase".

### The Codev Cloud trial, part 2: staging's real edge (2026-12-10)

Run by codev-cloud's builder spir-47 on the owner's word, 03:02 to 03:07 UTC:
- Tower, page and replay at b0245930b (before the R2.6 change, which the trial does not touch);
- a scratch Tower connected to staging (`cloud-staging.codevos.ai/t/<slug>/`) under a throwaway account,
  removed from staging after;
- Chrome 158, headless.

The results:
- **The stream is not held by the edge: pass.**
  - The first paragraph was on the card 542 to 576 ms after it was drawn (bound 1.5 s; direct 502 to
    504; the phone 536).
  - The swap came 121 to 132 ms after the record (bound 1 s; direct 82 to 84; the phone 53).
  - Staging added a median of 40 ms per paragraph. The worst was 841 ms for one paragraph of 40 (the
    next worst 73); outside the cut, the worst was 92 ms.
  - Paragraphs arrived one at a time, with a median gap of 515 ms, as direct. The only bunch was the
    paragraphs held during the cut.
- **Headers: pass.** The page and the stream came over HTTP/2: `text/event-stream`,
  `no-cache, no-transform`, `X-Accel-Buffering: no`, no `Content-Encoding`. Idle for 40 s, the stream's
  pings came 15.05 s apart, each with its flush comment.
- **Content policy: pass.** 0 violations and 0 requests outside the Tower's prefix, desktop and phone.
- **Reconnect mid-reply: pass.** The tunnel was cut for 4 s at paragraph 10, with TLS end to end. Tower's
  tunnel connected again 6.7 s after the cut, and the page's stream 0.6 s after that. The 12 paragraphs
  drawn in the gap came on reconnect: the reply was whole, nothing came twice and nothing was out of
  order.
- **Phone, 390×844: pass.** The live card streamed all 40 paragraphs, in order, in text mode, with no
  overflow and no console line. The earlier phone finding is fixed.

Neither the cloud nor Codev is at fault, and no change is proposed. Not covered by either part: a real
model's pace, a real phone, and production's edge (Cloudflare in front of Railway there; staging has none,
as the cloud's architect understands it).

### Merged main at the `pr` gate (2026-12-11)

428a542dd (372 commits), then fed7c4d15. The view's own code did not change. Three conflicts:
- `pty-session.ts`: `resizeCount`'s counter beside main's repaint-nudge fields (#2199).
- `Terminal.tsx`: the `conversationControl` prop beside main's clipboard note (#2149). The toolbar's
  select hint, which PR #2205 removed, stays removed.
- The terminal fixture: main changed the fake socket this branch had moved to `fake-pty-socket.ts`, so
  its changes went there (the replay ends with the line typed so far; `window.__term`).

One thing Git could not flag: `Terminal` now registers an OSC handler, which the xterm stand-in in
`Terminal.covered.test.tsx`, new on this branch, did not have. Its seven tests failed until it did.

PR #2213 (Spec 2202, one window holds a terminal's size) rewrites the sizing that R2.6's amendment uses,
and was not merged yet. This branch does not wait for it (the architect's word, 2026-12-11): its
covered-size logic and `onlyIfChanged` stay. Whichever merges second reconciles them, so that a covered
terminal is a window that does not take the size; R2.6's tests here are the guard for that merge.

### Found by a WebKit retry (2026-12-11, at the `pr` gate)

On 338ffe8bc's dispatched Dashboard E2E run (48717123114), "SC1.13 the swap keeps the paragraph…" (phone,
WebKit) failed once, its card not drawn in 5 s, and passed on retry. It was a fault in Tower, not the test.
- **Cause.** The comment that frees what WebKit holds was timed from a burst's first frame, so it could
  follow a later frame by a millisecond or two, and then be held along with it. The page got that frame
  with the next one, or the 15 s ping.
- **Measured** in Playwright's WebKit 26.4 on macOS, with a small server of Tower's own rule. A comment
  right behind a frame: 218 of 1,200 frames held. 50 ms behind: 0 of 1,200. Tower's rule, with two frames
  48 or 49 ms after the first: 56 of 1,200 held; with the wait restarted by every frame, 0 of 2,400 (those
  and two other timings).
- **Fix.** Each frame restarts the wait, in `stream.ts` and in the stub Tower. A test times the comment
  from the last frame; before the fix it read 49 ms where 200 was set.
- **Not shown:** that this is what the CI run hit. It kept no trace, and here, before the fix, the test
  passed 40 of 40 repeats (160 of 160 with the three beside it). It is the one cause found that fits.

### Not done from the plan

- Nothing. (Tower's CPU while streaming, first reported here as not done, was
  measured on 2026-12-10: see Costs measured.)

## Consultation Feedback

Two lanes ran in every round: Codex (`gpt-5.6-sol`) and Claude. This project's `.codev/config.json`
narrows `porch.consultation.models` to `codex` and `claude`, so there is no Gemini lane. There was no
`CONSULT_ERROR` and no missing output. A review ran in every plan phase: porch reports "review per step: on,
set at init", because the project started before per-step review became opt-in.

Porch closed four phases at its three-round ceiling with REQUEST_CHANGES outstanding. In each, the last
round's fixes were made after that round:

| Phase | Commit |
|---|---|
| setting_and_wire | 51b96c195 |
| record_reader | c2d47f9ab |
| live_card | 76151dba9 |
| page_drawing | e81cb81a9 |

Under the architect's instruction (09:45 UTC, standing from 14:15 UTC), each was reviewed in the next
phase's first round, named in its review context. What the reviewers said is recorded under that round
below, and was reported to the architect. Two commits have had no consult round:

- b52464d03 (the contract check's `system-reminder` item, after phase 9's last round);
- the review-phase fix below.

The PR review will see both.

Each line gives the reviewer's concern and its disposition: **Addressed** (changed), **Rebutted** (why
not) or **N/A**. "Not answered at the time" marks a minor note the round's response did not take up;
what happened to it is stated.

### Specify Phase (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: Ask arbitration race: R9.4's "any later event" lets the ask's own async PermissionRequest report release the new hold; concurrent and sub-agent asks undefined. → **Addressed**: R9.4 lists releasing vs never-releasing signals, correlates by tool+input, session or screen; concurrent asks settled independently; SC2.13 (3f1e9c1f7).
- **Concern**: Record parsing and resets undefined (partial final line, malformed line, truncation or replacement duplicating items, stale cursor). → **Addressed**: added R3.4–R3.7 (complete lines only, non-JSON skipped and counted, `reset` on shrink or replace, items keyed by `uuid`, stale cursor 409, reconnect by cursor); SC1.17, SC1.22.
- **Concern**: `<system-reminder>` stripping must fail closed on malformed, nested or unterminated blocks. → **Addressed**: R4.4 defines the exact scan; any imbalance withholds the whole text; SC1.5 covers the cases.
- **Concern**: Transcript-path check ("inside a directory named `projects`") is ambiguous and ignores symlinks. → **Addressed**: R3.1 requires containment after resolving links, directly under `<Claude home>/projects/<dir>/`, file named for the session; discovery fallback gets the same check; SC1.17.
- **Concern**: R6.9 (unrecorded card stays) conflicts with R13's `live-end` reasons `not-recorded`/`turn-ended`. → **Addressed**: `live-end` is now `recorded` (card removed for the item) or `not-recorded` (frozen and marked); `turn-ended` dropped.
- **Concern**: Step 3's sub-agent route returns all entries, unpaged and uncapped. → **Addressed**: R5.10 and R13.3 page sub-agent steps like the main conversation.
- **Concern**: C1 (project scope) is unresolved and must be decided at the approval gate. → **N/A**: the owner's decision, presented at spec-approval as intended; the owner chose Option B (step 1 only; steps 2–4 became #2141–#2143).
- **Concern**: Step 4's version detection is underspecified (trigger, dedup, retry, filing failure). → **Addressed**: R11.4 adds a daily job, one check per new version, next-day retry, one issue per failing version deduplicated by title; SC4.1.
- **Concern** (cut): under Option B, move the step 2–4 implementation detail to their own specs. → **Rebutted**: kept; it fixes what step 1 must leave room for (wire contract, reporter, setting), and the issue asks this spec to settle every step.

#### Claude — REQUEST_CHANGES
- **Concern**: R6.6 contradicts R6.2/R6.4/SC1.10; on the alternate screen the indent rule could emit earlier tool output as reply text (a privacy hole). → **Addressed**: R6 rewritten: text only from an anchored reading, held by Tower and extended by a ≥3-row overlap; alternate screen, seeded mirror or late page → fallback; SC1.11 adds an alternate-screen capture.
- **Concern**: R9.6's guard needs absent dialog markers AND "running … hooks", so a UI change could wedge the terminal for 30 min. → **Addressed**: a hold is released if no dialog markers show 2 s in, whatever else is on screen; three such releases stop holding for that version.
- **Concern**: R6.3's prompt anchor has no source in step 1 (Tower never sees the prompt text). → **Addressed**: Tower marks the mirror when the reporter's `UserPromptSubmit` arrives and the reply is searched from that mark; the ordering is added to R11.1.
- **Concern**: R3.3 (record read only while a page streams) vs R9.4's record-based detection when no page is open. → **Addressed**: R3.3 also reads while an ask is held; nothing read for an ask leaves Tower.
- **Concern**: Stream reconnection behaviour unspecified. → **Addressed**: R3.7 (backoff, resume by cursor, `reset` on change, live card re-sent), R13.1 `?after=`, SC1.22; also R3.8, one stream per page.
- **Concern**: R4.3's 64/16 KiB cuts are invisible to the reader. → **Addressed**: each cut marked with its size; page shows "Cut here: … more in the terminal" with Open terminal.
- **Concern**: The ask path's `input` (R13.1/R13.6) is unbounded. → **Addressed**: R9.2 cuts ask input like record input; an ask with cut input offers only Deny and Open terminal (R9.7).
- **Concern**: R13.5's broadcast scope: a workspace-scoped stream would miss changes made in another workspace; SC1.2 should use two workspaces. → **Addressed**: event stream verified Tower-wide; route served under every workspace base and at the root; SC1.2 uses two workspaces.
- **Concern**: No criterion is marked automated vs evidence, though ~10 need the owner's real Claude Code. → **Addressed**: every SC marked (auto) or (evidence); evidence runs on a scratch Tower with `--model haiku` and is recorded in the review, never in CI.
- **Concern** (cut): R6.6's box-drawing clause protects nothing and rejects every reply that contains a markdown table. → **Addressed**: cut; tables are kept (SC1.10).
- **Concern** (cut): R7.3's composer-clearing arm is too intricate; keep only "open the terminal". → **Addressed** (in substance): Tower never clears the box itself; the page offers an explicit **Clear it**; a line is written only when the render gate finds the box empty (R8.6).
- **Concern** (cut): R8.4's 11-pattern credential table; four would do. → **Rebutted**: kept; it is carried over unchanged from #2120's reviewed spec, table tests are cheap, and cutting drops shapes people paste (AWS ids, Google keys, JWTs, bearer headers).
- **Concern** (observation): the risk table lacks a line landing during a composer redraw. → **Addressed**: risk row added.
- **Concern** (observation): SC1.14's 1.5 s budget is thin given the two-reading rule. → **N/A**: moot; the two-reading rule went with the R6 rewrite.
- **Concern** (observation): R5 does not say whether items show a time. → **Addressed**: R5.9: a quiet time line after 10 min; each item's time in its tooltip and accessible name.
- **Concern** (observation): 17 vs 19 entry types reconcile; #2120's spec could not be read from the worktree. → **N/A**: informational, no action requested.

### Plan Phase (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: One stream per pane (two per desktop page) violates R3.8/SC1.22. → **Addressed** (via gate): made Amendment B, with the one-stream-per-page alternative and its files written out; the owner approved Amendment B at plan-approval (4c3cac09b).
- **Concern**: Light-theme halves of SC1.18/1.24/1.26 waived rather than built. → **Addressed** (via gate): made Amendment A, with a scoped light-theme alternative written out; the owner approved Amendment A (dark only).
- **Concern**: One `cursor` cannot serve both "Show earlier" and reconnect; no forward `after()` reader. → **Addressed**: `cursor` (after last) and `earliest` (first entry) defined; phase 2 adds a bounded, race-free `after()`; past one window → `reset` and a new window.
- **Concern**: Deduplicating items by entry `uuid` discards valid items. → **Addressed**: entries deduplicated before expansion; every item gets a stable compound id.
- **Concern**: Phase 7's prefix suite omits most page behaviour SC1.16 requires. → **Addressed**: scenarios written once against a `ConversationDriver`, run with a stub every PR and on a real Tower through the prefix stand-in in phase 9.
- **Concern**: Byte cap must measure encoded bytes; one oversized entry is undefined. → **Addressed**: bound on each entry's UTF-8 `JSON.stringify` as sent; entries never split; newest always sent; bound 640 KiB.
- **Concern**: Phases 5 and 6 too large for atomic implementation. → **Addressed**: page split into four phases (model, drawing, stream and switch, live and cards); nine phases in all.
- **Concern**: Capture scrubbing (username, home, e-mail, org) narrower than the privacy constraint. → **Addressed**: three layers: neutral environment, byte/row scan that refuses on identity, e-mail or home-path hits, and a full human read recorded in the thread.
- **Concern** (cut): CPU measurement and the "main chunk within 1 KiB" target are not acceptance requirements. → **Addressed**: both are now measurements recorded in the review, not bounds.

#### Claude — COMMENT
- **Concern**: SC1.8's "1 MB before first paint" is undefined and at risk; dashboard assets are served uncompressed. → **Addressed**: window bound lowered to 640 KiB; phase 9 measures every byte from switch to first paint, view chunk included.
- **Concern**: Phase 4 depends on PTY captures that do not exist and need live Claude Code. → **Addressed**: "Prerequisite" section: record first; states what the phase delivers without them and that the builder tells the architect it is blocked.
- **Concern**: Nightly Firefox/WebKit run not wired; `web-browser` job's 15-min bound. → **Addressed**: phase 9 adds an apps/web step installing chromium, firefox, webkit; phase 8 measures the job and raises the bound to 25 min if over 10.
- **Concern**: `issue-2126-migration-v25.test.ts` also pins 25 at :145. → **Addressed**: added to the plan.
- **Concern**: An older Tower 400s the whole report on unknown `record`; retry without it. → **Addressed**: script resends once without `record` on a 400, tested; risk row updated.
- **Concern**: `apiUrl` (lib/api.ts:25) is not exported. → **Addressed**: exported in phase 7.
- **Concern**: Record why artifact-canvas `renderMarkdown` is not reused. → **Addressed**: phase 6 records the reason (`html: true` by design, #1042); module header will say so.
- **Concern**: Builder traps: vite `/api` proxy vs fixture stub; `registerMarker` is cursor-relative. → **Addressed**: stub as `configureServer` pre-middleware; marker offset computed cursor-relative from the same frame, typings checked, tests for cursor below/on/above.
- **Concern**: `dropAll()` drops every socket, muddying SC1.22. → **Addressed**: `dropAll(pathFilter?)` drops the conversation stream alone.
- **Concern**: Optimistic targets (bundle within 1 KiB); name files that change if one-stream-per-page is ruled. → **Addressed**: bundle figure made a measurement; Amendment B names the files.

### Setting and Wire Phase (`setting_and_wire`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: `conversationItemCount()` is a per-entry upper bound; entries merged by `message.id` mean 300 counted can draw far fewer (R5.11/SC1.8). → **Addressed**: exact, order-independent `ConversationItemCounter` joining text/thinking blocks by `message.id`, with `peek`; tests (2ce46773b). Queued-line overcount remained (raised round 2).

#### Claude — APPROVE
- **Concern**: `local_command` counted as an item but its entry carries nothing drawable. → **N/A** (escalated): the output lives in a field R4.2 did not pass; raised with the architect, who ruled at 05:02 UTC; type gained `content` in round 2 (c68c22fda).
- **Concern**: Placing `permissionMode`/`isCompactSummary`/`isApiErrorMessage` on single entry types is an unstated assumption. → **Rebutted**: checked against this workspace's records; placement matches; no change.
- **Concern**: `withheld` is a block type, not the plan's mark (reviewer advised keeping it). → **N/A**: kept as a block; no change asked.
- **Concern**: Reporter resends on any 400 (e.g. `AT_IN_FUTURE`) and the resend can be cut by the 1500 ms deadline. → **Addressed**: comment added where it resends (2ce46773b).
- **Concern**: `reportedUnreadable` is a module-level latch with no reset; two tests order-dependent. → **Disposition not recorded** in round 1; the same note was raised again in round 3 and addressed then (51b96c195).
- **Concern**: GET answers 500 on a corrupt row; phase 7's hook must treat non-200 as off without retry-looping. → **Addressed** in phase 7, differently: a failed read is `unreadable`, never read as off, with "Try again" and no retry loop (6f1cda381).

### Setting and Wire Phase (`setting_and_wire`, Round 2)

#### Codex — REQUEST_CHANGES
- **Concern**: Counter counts every `enqueue` as one and `dequeue`/`popAll` as zero, so dequeued lines still count. → **Addressed**: direction-aware (forward/backward) queue accounting, `remove` op added; per-case tests plus a 200-history forward/backward property test (c68c22fda).

#### Claude — APPROVE
- **Concern**: `ConversationSystemEntry` has no drawable field for `local_command`. → **Addressed**: system entry carries `content` (`local_command` only), per the architect's ruling (c68c22fda).
- **Concern**: Three counter-vs-model divergences: slash command + output, `thinkingDurationMs` with no block, text with no `message.id`. → **N/A**: deferred to phase 5's agreement test; first two later fixed on codex's round-3 point (51b96c195).
- **Concern**: Cached setting value misses another process's write. → **Addressed**: stated in the store's comment (c68c22fda).
- **Concern**: POST at Tower's root 404s while under a workspace it 405s. → **Addressed**: both answer 405 with `Allow: GET, PUT`; scratch-Tower test checks both (c68c22fda).

### Setting and Wire Phase (`setting_and_wire`, Round 3)

*Fixes landed in 51b96c195 after this final round (porch force-advanced the phase); Claude reviewed that commit in record_reader round 1 and codex raised nothing on it.*

#### Codex — REQUEST_CHANGES
- **Concern**: Composite items double-counted: slash command + `local_command` output, and compaction boundary + summary, each two instead of one. → **Addressed**: `conversationPairPart` pairs the halves as one item in both directions; property test (51b96c195).
- **Concern**: "Thought for N s" counted from thinking blocks, not `thinkingDurationMs`. → **Addressed**: the duration also makes the thought item (51b96c195).

#### Claude — APPROVE
- **Concern**: Counter joins all text blocks of a `message.id`; plan's model joins only consecutive ones (`[text, tool_use, text]`). → **Addressed** (decision): the counter's rule is the rule; phase 5's model follows it and its agreement test includes that case.
- **Concern**: `Access-Control-Allow-Methods` omits PUT for Tower's first PUT route. → **Rebutted**: the page's requests are same-origin, and PUT routes already exist (Spec 1940).
- **Concern**: `reportedUnreadable` latch has no reset seam. → **Addressed**: moved onto the store, one per store; test checks it logs once (51b96c195).
- **Concern**: Spec R4.1/R4.2 still lack the `remove`, `withheld`, `system.content` amendment. → **N/A**: deferred to phase 2 per the architect's ruling (made in 95b263fe2).
- **Concern**: `HEAD` on the setting route falls through to 404. → **Not answered at the time**; left unchanged (the page sends only GET and PUT).

### Record Reader Phase (`record_reader`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: Replacement reset not reentrancy-safe: a listener calling `window()` during `reset` opens the file again and leaks a descriptor. → **Addressed**: new file opened and positioned before followers are told, old fd closed after; open-descriptor count test (410bd1f7f).
- **Concern**: `version` not cleared after replacement or truncation. → **Addressed**: reset clears it and the next window relearns it; three-version test (410bd1f7f).
- **Concern**: `local_command` with missing `content` accepted, contrary to amended R11.2. → **Addressed**: now a misfit; test corrected (410bd1f7f).
- **Concern**: Malformed line logged once per reader, not once per session. → **Addressed**: latch moved to the registry, keyed by session; re-acquire test (410bd1f7f).

#### Claude — APPROVE
- **Concern**: A queue entry without `timestamp` makes the whole session a misfit; no measurement covers queue lines. → **Rebutted**: kept; measured 11,429/11,429 queue lines carry `timestamp`, none a `uuid`; added to phase 9's contract check.
- **Concern**: `before()` takes no limit, so R13.2's `limit` cannot be honoured with a correct cursor. → **Addressed**: `before(cursor, limit)`, bad limit throws; test (410bd1f7f).
- **Concern**: `decodeCursor` rejects a negative `dev`. → **Addressed**: `/^-?\d+$/` plus round-trip case (410bd1f7f).
- **Concern**: `follow()` re-parses the span the tail parsed (double counts) and reads fully before a `too-far` refusal. → **Rebutted**: behaviour kept (catch-up must parse to decide; read bounded first); `RecordCounts` doc now says per line read.
- **Concern** (nit): `'attachment'` is dead in `NOT_CONVERSATION_TYPES`. → **Addressed**: removed.
- **Concern** (nit): a withheld `local_command` classifies as a slash-command output. → **Rebutted**: kept; phase 5 uses the same function, so both sides agree.
- **Concern** (on 51b96c195): a summary-before-boundary pair counts 2; an id-less assistant entry with duration + thinking block counts 2. → **Rebutted**: neither occurs in this workspace's records (329/329 summaries follow their boundary; all 133,679 assistant entries have an id); no change.

### Record Reader Phase (`record_reader`, Round 2)

#### Codex — REQUEST_CHANGES
- **Concern**: Reader reopens the accepted path without re-checking containment; a symlink swapped in later could make Tower read outside `projects/`. → **Addressed**: every open followed by containment, path-identity and dev/ino checks (no race); registry takes `claudeHome`; six tests (3a6c6e5cd).

#### Claude — APPROVE
- **Concern**: `toBeLessThan(200)` wall-clock assertion is a CI flake risk. → **Rebutted**: it is the plan's SC1.8 Tower-half bound; measured 9.5–12.3 ms, over 10× margin under load.
- **Concern**: `follow()` pays an 8 MB synchronous read before the `too-far` refusal. → **N/A**: no change; noted for phase 3's measurements.
- **Concern**: Truncate-and-regrow inside one 150 ms poll goes undetected. → **N/A**: spec-literal (R3.5); Claude Code only appends; recorded as a known corner for the PR.
- **Concern**: `permissionMode` read on user entries only; step 3 relies on it. → **N/A**: added to phase 9's contract-check list.
- **Concern**: Registry log latches grow for Tower's lifetime. → **Rebutted**: one short string per version/reason/session; no change.

### Record Reader Phase (`record_reader`, Round 3)

*Fixes landed in c2d47f9ab after this final round (porch force-advanced the phase); reviewed in conversation_stream round 1.*

#### Codex — REQUEST_CHANGES
- **Concern**: A `tool_result` with no `content` is read as empty instead of a misfit (R4.3, R11.2). → **Addressed**: now a misfit; empty string or list still passes; measured 65,470/65,470 results carry `content` (c2d47f9ab). The architect later ruled in words to keep it.

#### Claude — APPROVE
- **Concern**: A zero-length line spends R3.4's once-per-session warning. → **Rebutted**: R3.4 says exactly that; Claude Code writes no blank lines, so one is itself a format change worth the warning.
- **Concern**: `before()` after a reset can adopt an old entry's `version`. → **Addressed**: only a window read from the tail learns the version; test (c2d47f9ab).
- **Concern**: A newline-free record is held whole in `pending` and re-concatenated each poll. → **Rebutted**: Claude Code writes each line in one append; bounded by the file's size.

### Conversation Stream Phase (`conversation_stream`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: Tail-poll failures are logged but followers never told, so a stream on a deleted or unreadable record pings forever on stale data. → **Addressed**: reader emits `failed` and drops followers; ENOENT → `session {recordFound:false}`, keeps looking; else misfit `record-unreadable` and end; tests (36df05c3f).

#### Claude — APPROVE
- **Concern**: Per-stream store listeners trip `MaxListenersExceededWarning` past ~10 streams. → **Addressed**: one listener pair on `ConversationStreams` fans out; twelve-stream test (36df05c3f).
- **Concern**: `verified: false` sent when the version is merely unknown; flips on an `?after=` reconnect. → **Addressed** (reconnect case): reader learns the version on opening; `announce` falls back to `knownVersion`; stays `false` only when no line names a version (36df05c3f).
- **Concern**: `misfit {reason:'record-unreadable'}` overloads R11.2's event; suggest a typed reason union. → **Addressed** (partly): `CONVERSATION_RECORD_UNREADABLE` constant exported and documented; full union not made (other reasons are log-only).
- **Concern**: `reset {reason:'cursor-stale'}` also stands in for `follow`'s `too-far`. → **Not answered at the time**; left unchanged (the page treats both as a reset with a new window).
- **Concern** (on c2d47f9ab): a missing `tool_result.content` sends the whole session to the terminal; treat absent as `[]`. → **Rebutted**: not changed; the architect ruled in words (07:26 UTC) to keep the misfit, on condition phase 9 checks four likely-absent cases and the PR states Claude's argument.
- **Concern** (nits, no action asked): unreachable `refused === 'invalid'` branch; shared log line for attach exhaustion and I/O; `towerDeps` keeps first logger; unbounded `LAUNCH_SESSION_ID`. → **N/A**: first three kept with reasons (guard, distinct codes, one Tower); `LAUNCH_SESSION_ID` not addressed.

### Conversation Stream Phase (`conversation_stream`, Round 2)

*No rebuttals file; dispositions from the thread (104c3b276) and later commits.*

#### Codex — APPROVE
- No concerns raised (APPROVE).

#### Claude — APPROVE
- **Concern**: `harnessOfTerminal` runs unguarded on `/api/state`; a throw fails the whole workspace's state while the setting is on. → **Addressed** in phase 7: `servedHarness` serves null with one warning per terminal (6f1cda381).
- **Concern**: `loggedPollFailure` never cleared after `failFollowers`, so a second failure episode logs nothing. → **Addressed** in phase 7: warns once per failure episode (6f1cda381).
- **Concern**: `session`'s new `version`/`verified` go beyond the plan's wire list. → **N/A**: carried to the PR's wire-contract diff.
- **Concern**: The tail's `entries` event has no item or byte bound. → **N/A**: noted for the page side; no change recorded.
- **Concern**: `versionAtTail` on a newline-free chunk parses a partial line; add a comment. → **Rebutted**: does not apply; the chunk ends at the tail, a line boundary.

### Live Card Phase (`live_card`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: R6.1's "at most every 500 ms per agent" not enforced (mark retries at 50 ms, partial-frame at 40 ms, concurrent first reads). → **Addressed**: one read loop per agent, ≥500 ms between any reads; mark gets 4 readings; spy test on `mirrorReads` (e7fc06115).
- **Concern**: Tool labels recognised only for capitalised names; unfamiliar labels and their output could leak as reply text. → **Addressed**: `TOOL_LABEL` matches any word running into `(` plus the MCP form, failing closed; 7 tests in both blink states; mutation-checked (e7fc06115).
- **Concern**: On reconnect, a card already replaced by the new window is sent stale, then ended. → **Addressed**: `ready()`: open cards sent only after the window passes through the swap; FIFO release; real-stream test (e7fc06115).

#### Claude — COMMENT
- **Concern**: Unguarded async/timer callbacks in `tracker.ts` could become unhandled rejections and `exit(1)` Tower. → **Addressed**: `guard()` on every async/timer path and `LiveCards` listeners; logs once and falls back (e7fc06115; tests 1190e7ff7).
- **Concern**: `key === ''` means both "fallback card" and "text card with empty key". → **Addressed**: swap takes a card on `held === null` or a matching key (e7fc06115).
- **Concern**: `LiveCards.onLifecycle` unguarded inside `store.emit` can abort later listeners. → **Addressed**: covered by the guarded wrapper; `/api/state` `harnessOfTerminal` carried to phase 7.
- **Concern**: `seen` and `pendingEnds` unbounded. → **Addressed**: `seen` pruned at each turn start; a new window flushes a stream's pending ends; test (e7fc06115).
- **Concern**: `COMPOSER_RULE` depends on array position in another module. → **Addressed**: named `COMPOSER_RULE_PATTERN` export.
- **Concern**: `FALLBACK_GRACE_MS` only indirectly tested. → **Addressed**: direct test added.
- **Concern**: Fallback-only `not-recorded` semantics must reach phase 8 and the PR. → **N/A**: carried in the thread for phase 8 and the PR.

### Live Card Phase (`live_card`, Round 2)

#### Codex — REQUEST_CHANGES
- **Concern**: Swap key frozen at the first partial reading (e.g. "I"), so an unrelated block can end the card (R6.8). → **Addressed**: key recomputed each reading until 200 chars; also only untaken blocks count as "recorded before read"; two mutation-checked tests (405ebd74e).

#### Claude — APPROVE
- **Concern**: `guard` disables extraction for the whole agent when one page's sink throws. → **Addressed**: per-sink `deliver()`; `guard` limited to the card's own work; also fixed a reading-stops-forever bug found by the new test (405ebd74e).
- **Concern**: `'no-prompt'` abandons the mark after one reading while other cases retry 4×. → **Addressed**: uses the `MARK_TRIES` budget; test (405ebd74e).
- **Concern**: `CSI ? 2 J` (DECSED) does not advance `redrawGeneration`. → **Addressed**: handler registered for the `?` prefix; test (405ebd74e).
- **Concern**: A non-MCP tool name containing a space is read as reply text. → **Rebutted**: not widened (no capture draws one; widening misreads Title Case replies); shape documented in `TOOL_LABEL`; phase 9 asserts the label form.
- **Concern** (trivial): `LiveCards.on()` passes a logger that discards the underlying error text. → **Not answered at the time**; round 3 then made every live-card log carry only the error's class and code (R4.6, 76151dba9), so the error text stays out by rule.

### Live Card Phase (`live_card`, Round 3)

*Fixes landed in 76151dba9 after this final round (porch force-advanced the phase); on the architect's instruction they were reviewed in page_model round 1, where Claude found them sound and codex found an `openUnseenTurn` stale-window bug, fixed in phase 5 (cbe958ca5).*

#### Codex — REQUEST_CHANGES
- **Concern**: `describeError()` logs `err.message`, which can carry live-card or screen text (R4.6). → **Addressed**: logs only the error's class and a plain-identifier code; tests throw errors carrying the reply; mutation-checked (76151dba9).

#### Claude — REQUEST_CHANGES
- **Concern**: A turn whose start Tower never saw (setting turned on mid-turn, Tower restart) gets no card at all, not even the fallback (R6.1–R6.3). → **Addressed**: `openUnseenTurn()` opens an unmarked fallback turn from `activitySince`; one test per trigger (76151dba9).
- **Concern** (minor): SC1.12's no-turn half untested. → **Addressed**: the tests above.
- **Concern** (minor): `guard('swap')` disables extraction on an unrelated record-shape failure. → **Rebutted**: kept; any failure in the card's own work leaves its state unknown, and the fallback is the only safe card.
- **Concern** (minor): `CSI 0 J` not advancing `redrawGeneration` is explained only in a test name. → **Addressed**: reasoning added beside the handlers in `session-screen.ts` (76151dba9).
- **Concern** (observation): re-sending the whole `live.text` up to 2/s can cost several MB per page; worth recording in the review's costs. → **Not answered at the time**; recorded under Costs measured in this review (a bound, not a measurement).

### Page Model Phase (`page_model`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: `sendVerdict()` misses `afx send --all` outcome lines (`Delivered to N builder(s)`, `Scheduled for N builder(s)`), so a broadcast's card shows no verdict → **Addressed**: the four broadcast lines are read with their counts, and any failure marks the card an error; tests (cbe958ca5).
- **Concern**: `splitFrames()` takes the first line of 8+ `#` inside a message body as the footer, cutting the message short → **Addressed**: a pasted whole frame is one message; elsewhere only Tower's exact 31-`#` footer closes a frame, and quoted frames are counted (cbe958ca5).
- **Concern**: (on 76151dba9) `openUnseenTurn()` opens a fallback card after the first window already held the turn's reply, which can never replace it → **Addressed**: `lastReplyAt` makes such a turn start as after a swap (fallback after the 2 s grace) (cbe958ca5).

#### Claude — COMMENT
- **Concern**: `sendVerdict` misses the `--all` outcome lines → **Addressed**: same fix as Codex's first point (cbe958ca5).
- **Concern**: `layoutConversation` returns only a total `hiddenMessages`, so "Messages hidden (N)" cannot be drawn where the messages were (R5.3) → **Addressed**: one `hidden-messages` row per run, each with its own count (cbe958ca5).
- **Concern**: (nit) an entry that is half of a slash or compaction pair drops any `tool_result` blocks it carries → **Addressed**: results are now collected from every user entry before the pair check; test (cbe958ca5).
- **Concern**: (nit) a prompt of only whitespace becomes a `prompt` item with no parts → **N/A**: left to phase 6's drawing, which draws nothing for it (e91d4bed7, per the thread).
- **Concern**: (observation) text that follows a tool call is drawn with the message's first text → **Rebutted**: deliberate (the counter's rule); noted in the thread so phase 6 does not "fix" it.
- **Concern**: (on 76151dba9) also log the error message's length, to help diagnosis → **Rebutted**: a length says little; the class and code are what a maintainer can act on.
- **Concern**: (on 76151dba9) an unseen turn left ended blocks a second unseen turn → **Rebutted**: unreachable while the reporter sends `turn-started`, and opening one would show a false card during #2128's lag.

### Page Model Phase (`page_model`, Round 2)

#### Codex — APPROVE
- No concerns raised (APPROVE).

#### Claude — APPROVE
- **Concern**: (note) `wholeFrame` would read two frames pasted end to end as one message → **Addressed**: a comment in `messages.ts` now says so, and why no path produces it (e91d4bed7, in phase 6).
- **Concern**: (cosmetic) with Hide messages on, a time line that spans a hidden run lands below the `hidden-messages` row → **Rebutted**: judged in phase 6 and kept as `[hidden, time, item]`, because the time line dates the item below it.
- **Concern**: (observation) a fallback-only card with no later reply freezes as "did not record this reply" even when everything was recorded → **Addressed in the review phase**: carried to phase 8 as "the page drops it" but not done there (phase 8 pinned the opposite in a test). Found while writing this review and fixed: see Deviations, "Fixed in the review phase".

### Page Drawing Phase (`page_drawing`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: R5.5's 20-line rule is skipped for AskUserQuestion answers, ExitPlanMode plans, WebFetch prompts and Bash descriptions → **Addressed**: new `ClippedPlain`/`ClippedMarkdown` apply it there and to the sub-agent result; six tests (0e3d4a28b).

#### Claude — APPROVE
- **Concern**: R4.3/R4.4's "Open terminal" is missing beside cut marks and withheld notes, and the withheld wording differs from R4.4 → **Addressed**: `OpenTerminal.tsx` puts the button beside every such note, with the spec's sentences word for word; `ConversationList` requires `openTerminal` (0e3d4a28b).
- **Concern**: the stub Tower's `setting` is shared by the whole process while Playwright specs run in parallel → **N/A**: deferred to phase 7, the setting's first user; done there, keyed per browser context by cookie (6f1cda381).
- **Concern**: the `checks.ts` contrast check measures nested text against the row's background, which is wrong for code blocks and inline code → **Addressed**: each text is measured over its own background layers; SC1.24 now includes inline code (0e3d4a28b).
- **Concern**: `apps/web/__tests__` is outside `tsconfig.json`, so this phase's tests are not type-checked → **Addressed** (partly): `__tests__/conversation` was added; 12 errors already in 5 other test files were left, to be named in the PR (0e3d4a28b).
- **Concern**: message bodies are drawn as markdown while prompts and notifications are plain text → **Rebutted**: a deliberate choice (messages between agents are markdown prose), to be named in the PR.
- **Concern**: (nit) `notificationFields` strips any `<tag>…</tag>` pair from a notification → **Addressed**: it reads only the leading `<name>value</name>` pairs; test (0e3d4a28b).
- **Concern**: (nit) `formatBytes` labels 1024-based sizes KB/MB → **Addressed**: decimal units, with a boundary test (0e3d4a28b).
- **Concern**: (nit) `fixture-driver.ts` repeats the `baseURL` set in `playwright.config.ts` → **Rebutted**: the driver makes its own browser context, so it names its origin; phase 9's driver does the same.

### Page Drawing Phase (`page_drawing`, Round 2)

#### Codex — REQUEST_CHANGES
- **Concern**: `TodoTool` shows its result only when `isError` is set → **Addressed**: `ToolResultView` is always drawn; a test checks a successful result (c3254c7a1).
- **Concern**: the 20-line rule still misses WebSearch queries, AskUserQuestion options and TodoWrite content → **Addressed** at the helper level: `InputValue` clips every input value, and option and todo lists clip by item and by item text (c3254c7a1).
- **Concern**: a successful AskUserQuestion answer is reduced to text, dropping image, withheld or unknown parts → **Addressed**: a shared `wholeTextResult` check; any other answer goes through `ToolResultView`; test (c3254c7a1).

#### Claude — APPROVE
- **Concern**: (R4.3) cuts at `plan`, `questions[i].question`, WebFetch `prompt`, `todos[i].content`, `pattern` or `path` draw no cut mark → **Addressed**: each renderer declares the paths it marks, `ToolBody` lists the rest, and a 43-case test requires exactly one mark per cut (c3254c7a1).
- **Concern**: (nit) `returned` is missing from `FoldKind`/`KIND_DEFAULTS`, so `expectTable` would crash on a `popAll` → **Addressed** in the scenario: `expectTable` handles the note and names any other unknown kind; SC1.23 now includes a `popAll` (c3254c7a1).
- **Concern**: (nit) the compaction summary is drawn preformatted, not as markdown → **Rebutted**: deliberate, because it is injected user text, not R5.4's recorded agent text; noted for the PR.

### Page Drawing Phase (`page_drawing`, Round 3)

#### Codex — REQUEST_CHANGES
- **Concern**: `SubagentTool` never draws the full `description` (R5.10) → **Addressed**: drawn whole under "Description", with the size rule and its cut mark; test (e81cb81a9, after this round; porch then force-advanced at iter 3; reviewed in page_stream_and_switch round 1).
- **Concern**: a multi-line WebFetch URL skips the 20-line rule → **Addressed**: `UrlValue` makes a link only of a whole, single-line, allowed URL; any other goes through `InputValue` (e81cb81a9).

#### Claude — APPROVE
- **Concern**: `UrlValue` and `subagent_type` still skip the size-rule helper → **Addressed**: both now go through `InputValue`; a size-rule test over every field found 3 more fields, which now use `ClippedInline` (e81cb81a9).
- **Concern**: the shared Edit/Search views claim cut paths they never draw (`edits` on Edit, `old_string` on MultiEdit, `glob` on Glob) → **Addressed**: each view declares its paths per call, Glob and Grep got separate views, and the odd shapes joined the cut test (e81cb81a9).
- **Concern**: `wholeTextResult` returns `''` for an empty result, so an empty Answer or Result field is drawn → **Addressed**: it returns null, and "No output." is shown; test (e81cb81a9).
- **Concern**: (nit) `PART_WITHHELD_TEXT` is declared below its use in `Other.tsx`; it belongs with the sentence constants in `OpenTerminal.tsx` → **Not answered at the time**; left where it is (`Other.tsx`).

### Page Stream and Switch Phase (`page_stream_and_switch`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: (on e81cb81a9) AskUserQuestion headers, option labels and unknown todo states do not declare their cut paths, so a cut mark lands at the bottom, not beside the value (R4.3) → **Addressed**: the three paths are declared and marked beside their values; placement test (e2a7d8b00).
- **Concern**: the setting can stay stale if the page is hidden before the first SSE response, because the refresh that follows is ignored → **Addressed** (more broadly): `useSSE` reports `afterGap` and the store re-reads after any gap; tests (e2a7d8b00, 5a0e82d8f).

#### Claude — APPROVE
- **Concern**: `.cv-body` is declared twice for two unrelated elements → **Addressed**: the view's wrapper is renamed `cv-view-body` (e2a7d8b00).
- **Concern**: any `hello` resets the backoff, so a Tower that says `hello` then drops is retried every second → **Addressed**: the backoff resets only after the stream lived 15 s past `hello`; test (e2a7d8b00).
- **Concern**: Hide messages and the fold position are per-`FeedView` state, so two panes can disagree → **Addressed**: one store per page in `usePrefs.ts`, shared by every view; test (e2a7d8b00).
- **Concern**: in Conversation mode, R2.4's floating control sits inside the `inert` terminal → **Rebutted**: the view's header offers the same switch and "Turn off"; named in the PR as a deviation.
- **Concern**: the blur on the covered terminal costs GPU work on phones → **Rebutted**: the plan asks for it, so it stays; measured in phase 8 (no main-thread cost; the GPU was not measured).
- **Concern**: three new root-level test files are outside `check-types` → **Addressed**: `tsconfig.json` now includes the spec-2136 root tests and `setup.ts` (e2a7d8b00).
- **Concern**: `ConversationAgentDirectory.memo` is never pruned → **Addressed**: expired entries are swept at most once per `AGENT_MEMO_MS`; test (e2a7d8b00).

### Page Stream and Switch Phase (`page_stream_and_switch`, Round 2)

#### Codex — REQUEST_CHANGES
- **Concern**: `ConversationSettingStore.load()` shares an in-flight read, so the refresh after a gap can reuse a read begun before it; a test pinned this → **Addressed**: `load(begunNow)` starts a fresh read once the one in flight answers; tests for off→on and for a failed read (0a7e53243, 3701371ee).

#### Claude — APPROVE
- **Concern**: (note for the PR) a cut in an option or todo past the 20th row shows only after "Show all" → **N/A**: consistent, since the value is hidden too, and it predates this phase; to be named in the PR, unchanged.

### Page Stream and Switch Phase (`page_stream_and_switch`, Round 3)

#### Codex — APPROVE
- No concerns raised (APPROVE).

#### Claude — APPROVE
- **Concern**: a failed read after a gap leaves the page `unreadable` until the person presses "Try again" → **N/A**: no automatic retry was added; recorded for the PR (thread).
- **Concern**: `resetConversationSettingStore()` is an unreferenced test-only export → **Addressed**: removed (0d4120fbe).

### Page Live and Cards Phase (`page_live_and_cards`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: `confirmCards()` drops a card that ended while disconnected without counting a swap, so the reader can jump and "Reply complete" is not announced (R6.8, R14.1) → **Addressed**: such cards now count as a swap; unit tests and an SC1.13 scenario on desktop and phone (35046a315).
- **Concern**: `liveEnd()` replaces `swapped.ids` with one id, so several card ends in one React batch lose the earlier ids → **Addressed**: ids accumulate, capped at 16 (35046a315); the cap was removed in round 2 (0cf051ef2).

#### Claude — APPROVE
- **Concern**: `swapped.ids` keeps only the newest id → **Addressed**: same fix as Codex's second point (35046a315).
- **Concern**: a swap in the same update as the view becoming shown restores the saved place, and nothing says why → **Addressed**: intended; a comment in `ScrollKeeper.tsx` now explains it (35046a315).
- **Concern**: (readability) the box-drawing range written as literal characters reads like a three-character set → **Addressed**: rewritten with `\u2500`–`\u257F` escapes, the block named (35046a315).
- **Concern**: put the measured Playwright run time (62 s) in the PR → **N/A**: carried to the thread's PR list; the job's 15-minute timeout stays.

### Page Live and Cards Phase (`page_live_and_cards`, Round 2)

#### Codex — REQUEST_CHANGES
- **Concern**: a `not-recorded` end while disconnected is not replayed, so the card is deleted at reconnect and "Reply complete" announced, against R6.9 → **Addressed**: Tower keeps a session's frozen cards and replays them to new streams; `live-end not-recorded` gains `after` (0cf051ef2).
- **Concern**: `SWAPS_KEPT = 16` still loses swap ids past 16 → **Addressed**: cap removed, and ids are cleared on a session change without counting a swap; test with 42 ids (0cf051ef2).

#### Claude — APPROVE
- **Concern**: a never-recorded card that ends during a drop is swapped, not frozen, so the reader is moved to an unrelated reply and hears "Reply complete" → **Addressed**: same fix as Codex's first point (0cf051ef2).
- **Concern**: `swapped` is never reset by `session()` or a reset's window → **Addressed**: a session change clears the ids and leaves the revision as it is (0cf051ef2).

### Page Live and Cards Phase (`page_live_and_cards`, Round 3)

#### Codex — APPROVE
- No concerns raised (APPROVE).

#### Claude — APPROVE
- **Concern**: after a Tower restart, open cards are dropped at reconnect as if recorded, announcing "Reply complete" and moving the reader to an unrelated reply → **Addressed**: a card gone at reconnect counts as a swap only if the reconnect brought entries (1be695c56).
- **Concern**: the tracker forgets frozen cards only on `session-started`, so a session change found by `refresh()` replays the old session's card → **Addressed**: any report naming another session clears the old cards, frozen ones included; test (1be695c56).
- **Concern**: (nit) the doc comment on `BOX` is duplicated → **Addressed**: merged (1be695c56).
- **Concern**: (nit) `conversation.type-test.ts` does not pin `after` as required on `not-recorded` and absent on `recorded` → **Addressed**: type test added (1be695c56).
- **Concern**: list `after` on `live-end` among the PR's contract changes → **N/A**: carried to the PR (the thread lists it as an addition to R13.1).
- *Not a reviewer concern*: ba729ab4b (on a phone, a one-line reply's row holds its 44 px control) fixes a bug found in the architect's screenshots after this round.

### Prefix, E2E and Contract Phase (`prefix_e2e_and_contract`, Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: `claude-contract-check.mts` writes `failure.message` into the contract report, so filesystem errors carry home-directory paths into kept release evidence → **Addressed**: errors pass through `reportable()`, which keeps only a stop's first line or an error's kind and code (def13306e).

#### Claude — APPROVE
- **Concern**: `violationsIn` loses CSP violations from earlier documents after a reload or a visit to another Tower path (SC1.16) → **Addressed**: violations are collected on the Node side through `context.exposeBinding`, per browser context (def13306e).
- **Concern**: the STOP sentence for a `tool_result` without `content` is only a log line, so it never reaches `contract-report.md` → **Addressed**: it is now in the item's detail (def13306e).
- **Concern**: the release step says to add the passing version by hand, which `recordPassingVersion` already does → **Addressed**: the step now says the script adds it and to commit that change (def13306e).
- **Concern**: no tsc run type-checks the real-Tower drivers (`packages/codev` excludes `**/__tests__/**`) → **Rebutted**: that is the directory's convention; the builder checked them by hand with a throwaway config. Left as is.
- **Concern**: the fixture records name Claude Code 2.1.340, not the passing 2.1.341, so the real-Tower suite always runs `verified: false` → **Rebutted**: harmless, because the stub suite covers `verified: true`. Left as is.

### Prefix, E2E and Contract Phase (`prefix_e2e_and_contract`, Round 2)

#### Codex — APPROVE
- No concerns raised (APPROVE).

#### Claude — COMMENT
- **Concern**: the release contract check asserts nothing about `<system-reminder>` (R11.1); a renamed tag would strip nothing and leak reminder text while the check passes → **Addressed**: a new `system-reminder` item, which passed on 2.1.341 (b52464d03).
- **Concern**: (trivia) the script header's list of the run folder's contents omits `live-trace.json` and `hook-inputs.jsonl` → **Addressed**: header corrected (b52464d03).
- **Concern**: (trivia) SC1.8's byte count includes event-stream and `/api/state` traffic, making the 1 MB limit stricter than the criterion → **N/A**: the reviewer said it was not worth changing; left as is.
- *Not a reviewer concern*: 1f22f05bc applies the architect's #2166 scratch-Tower rule; it was committed before this round's review. Round 1's two left items stay unchanged; this round's Claude review says both "check out".

### PR Review (Round 1, on PR #2172 at 04a9287c0)

Both lanes ran with an empty diff: GitHub could not build one while the PR conflicted with main, so each
reviewed from the files on disk.

#### Codex — REQUEST_CHANGES
- **Concern**: the PR conflicts with main → **Addressed**: main merged in. The two conflicts were test
  infrastructure from bugfix-2055 (the PDF viewer), both resolved as unions: `playwright.config.ts`
  ignores both `FILE_VIEWER_SUITE` and `CONVERSATION_SUITE`, and the prefix stand-in takes both `towers`
  and main's `csp`. Main is still at migration 26, so v27 stands.
- **Concern**: SC1.28 is unchecked → **Rebutted**: SC1.28 is the owner's own look, on the final build.
  The architect asked that no Tower be started for it while they ask the owner which device he will
  use; the cloud trial's two parts may serve as that look. It stays open for the owner, as the PR says.

#### Claude — REQUEST_CHANGES
- **Concern**: (blocker) the PR conflicts with main, maybe at migration v27 → **Addressed**: as above; it
  was not the migration.
- **Concern**: `AgentPane`'s `sizeless` assumes the harness is known at the first render → **Addressed**:
  the comment now says so, and what happens when it is not. A tab whose harness Tower names only later
  (an agent just started) sizes its terminal once when it mounts, as before. Holding the size for an
  unknown harness would leave a terminal Tower never identifies unsized.
- **Concern**: the conversation stream ignores backpressure, while a live card can send 64 KiB twice a
  second → **N/A here**: the same as `/api/events`, and bounded by the 64-stream cap; added to Follow-up
  Items. *Since fixed in this PR, at the architect's integration review (round 2).*
- **Concern**: (nit) the replay's guard refuses a state folder holding the default, but not a HOME holding
  the person's home (`--home /Users`) → **Addressed**: it is refused now, with a test for a parent folder
  and the root of the person's drive. The first version of that test used `/`, which on Windows is the
  current drive's root (`D:` on the runner) rather than the person's (`C:`); Windows run 48468186734
  caught it.
- **Concern**: the PR body leaves out two follow-ups (the 12 pre-existing apps/web test type errors, and
  the real-Tower fixtures naming 2.1.340) → **Addressed**: added to the PR's Known limitations.
- **Concern**: SC1.28 must use the final head → **Agreed**: noted for whoever runs it.
- *Not a concern*: the reviewer notes that `Connection: keep-alive` is forbidden on HTTP/2. Tower serves
  over `node:http`, so it is correct here.

### PR Review (Round 2, on 250e4b984, with the diff)

Run by hand at the architect's direction, because porch holds the `pr` gate. The context file
(`2136-review-iter2-context.md`) sent both lanes to the eleven commits no round had seen, the covered
terminal and the record reader first. The architect's integration review came in during the round.
The full answers are in `2136-review-iter2-rebuttals.md`.

#### Codex — REQUEST_CHANGES
- Codex finds the covered terminal and the record reader sound.
- **Concern**: the contract check's `system-reminder` item passes on nothing. `written > 0` counted
  entries Tower never passes, so a tag renamed only in the texts Tower passes would leave no sample
  → **Addressed**: the item also needs at least one passed text holding a reminder, and at least one
  reminder's words checked. Rerun on 2.1.341 at the architect's second integration review, on the final
  build: PASS, with one passed text holding a reminder, one reminder checked and none on the stream
  (SC1.20's report).

#### Claude — APPROVE
- **Note**: the reader's header overstated: a window holds its handle across its chunks →
  **Addressed**: header corrected, and a window read is now timed in the test (1.2 ms median, 1.7 ms at
  most, for a 414 KB record on this Mac).
- **Note**: `flushInitialBuffer`'s covered guard had no unit test → **Addressed**: tests with a replay
  and an empty one, covered and not. The covered test fails without the guard.
- **Note**: a pane resized and restored while covered could leave a stale screen, since Tower skips the
  same-size resize → **Addressed at the cause**: a covered terminal is no longer refitted as its pane
  changes. The mount's and the replay's fits stay, and uncovering fits it once. A test fails without
  the gate.
- **Note**: `recordsOpened` was never asserted → **Addressed**: one open per grown read, none for 200
  idle polls.

#### The architect's integration review — REQUEST_CHANGES
- **Concern**: the stream ignores what `res.write()` returns. A page that stops reading made Tower
  queue without bound: up to 128 KiB a second per stream, across 64 streams, on the owner's only way in
  → **Addressed** in this PR (Costs measured: the rule, why 1 MiB, why a window does not count).
  - Tower's half (`stream.test.ts`): a raw socket that stops reading. The stream is ended with the
    bound's numbers, its queue never passing the bound, and its place under the cap released. Back by
    cursor, it gets the missed reply once and the card whole. A page that reads keeps its stream.
  - The page's half (real Tower, "the stream bound"): the prefix stand-in stops reading Tower's answer
    and Tower ends the stream. When the stall clears, the page reconnects. It gets `reset` and the
    latest window, since what it missed is more than a window. Paged back to the start, the history
    shows once, all 72 calls once, and the card whole.
  - Found while testing: a reader that is not reading learns of the end only after the bytes still
    unread. So through a stalled tunnel the page finds out when the stall clears, or after 45 s of
    silence. Tower's memory is freed at once either way.

#### The architect's integration review on a05e8e32f — REQUEST_CHANGES (outside the product)
- **Concern**: the release step ran `pnpm claude-contract-check` with no build. The script loads the
  build (the reader's rules, the screen's, and the scratch Tower's entry), so from a fresh checkout it
  died on a missing module instead of running the check → **Addressed** in this PR:
  - the release step now runs `pnpm install` at the root, then `pnpm build` in packages/codev, before
    the check; the testing guide and the script's usage say the same;
  - the script stops at its first statement with one line naming the first missing file and
    `pnpm build`. Node resolves every static import before the first statement runs, so everything
    that reaches `dist/` is now loaded after the check with `await import()`, `lib/claude-session.mts`
    included (`scripts/lib/require-build.mts`). The Tower's entry is named by the helper that starts
    it (`TOWER_ENTRY` in `lib/scratch-claude-tower.mts`, which turns the Machine Manager off), because
    Spec 2041's scan reads any script that names the built Tower as one that starts it. My first push,
    8caf7ee77, named it in the check and its test and failed that scan; I had run only my own test
    file. Its Windows run was cancelled.
  - a build older than the checkout is refused too, since the merge of main on 2026-12-11. At first it
    was not checked (a file's time is not what it was built from), with a note to use the build stamp
    of PR #2187 (the batch PR) once it was on main. It is, so `requireBuild` asks
    `scripts/build-stamp.mjs check` after the missing files, and its test edits a source after the stamp;
  - tests (`scripts/lib/__tests__/require-build.test.ts`): the script and its helpers, copied to a
    folder with no build, exit 1 with exactly that line, no missing-module error and no other output.
    The old script, run the same way, died on `ERR_MODULE_NOT_FOUND`. With the build present, the
    script got past the check and loaded every module; I gave it a flag error so it stopped before
    starting a Tower.
  - No product code changed, so SC1.28's scratch Tower stays on a05e8e32f, at the architect's word.

#### The architect's integration review on de5553fe5 — REQUEST_CHANGES
- **Concern**: the record reader's cost grows with the square of a line's length, reading backward, and
  the tail reads a growth at once and keeps an unfinished line without bound, all on Tower's one event
  loop. Nothing freezes today (the longest real line is about 1 MiB); a line of tens of MiB would
  → **Addressed** in this PR:
  - **Linear.** Both ways, a line's pieces are kept as they are and joined once, when its other end is
    found. The tail's growth is read 256 KiB at a time, each read opening the record and closing it.
  - **One cap:** `RECORD_LINE_MAX_BYTES`, 8 MiB. The longest line in this worktree's own records is
    1.1 MiB, and the largest image Claude takes is 5 MB. Past it a line is not joined or parsed, nothing
    of one still being written is kept, and an entry of its own stands in its place, in the window and
    the tail alike: "Too large to show here: shown only in the terminal", with Open terminal. The entry
    reuses the `unknown` block, with an additive `reason: 'too-large'`.
  - **What that costs the person:** a line past the cap is not parsed, so Tower cannot tell what kind it
    is. One the view would never have drawn (an API request's body, say) shows the item too.
  - **Tests** count bytes copied, the largest buffer, the longest text parsed and the reads, never time.
    All failed on the old reader, which copied 4.3 MB to read one 64 KiB line; ten deliberate breakages
    of the new one are each caught. One thing they cannot see: that a window drops a line's pieces once
    past the cap, rather than holding them to the line's start.
  - **Measured once** (this Mac, a 32 MiB line): a window 1,302 ms before, 17 ms after; the tail meeting
    it 256 KiB at a time, 882 ms before, 7 ms after. A 7 MiB line, under the cap: 68 ms, then 10 ms.

## Lessons Learned

### What Went Well

- **Measuring before specifying.** The long-reply measurement on a large model (35–37 s for 1,976 words,
  81.7 s for 3,728) moved the live card into step 1. The read-only step would otherwise have left the page
  silent for up to a minute and a half.
- **Recording real screens first.** The phase 4 captures (real Claude Code 2.1.340, `haiku`, scratch
  Tower) showed four things a written fixture would have got wrong: where the mark must sit, the
  blinking bullet, wraps at the exact edge, and frames split across PTY chunks.
- **One set of page scenarios, two drivers.** The scenarios ran on a stub Tower on every PR and on real
  Towers through the prefix in phase 9. The real run found three tracker bugs the stub could not.
- **The contract check paid for itself before it shipped.** Its first runs found that `/cost` no longer
  writes a `local_command` entry, and that `UserPromptSubmit` fires for queued lines.
- **Mutation checks on review fixes.** Nearly every fix was seen failing with the fix reverted, which kept
  review rounds from re-opening the same point.

### Challenges Encountered

- **The 20-line size rule and the cut marks, field by field.** Phase 6 used all three review rounds, and
  phase 7's first round, on fields one at a time: each fix named the fields the reviewer had found, and
  the next round found more. This was resolved by testing the rule over every instance:
  - every string field of 14 tools' full inputs carries exactly one cut mark (43 cases);
  - every string field of 13 tools set to 21 lines shows line 21 only after "Show all".

  That test found three fields no reviewer had named.
- **Porch's three-round ceiling.** It closed phases 1, 2, 4 and 6 with the last round's fixes unreviewed.
  Each time, the next phase's review context named those commits (51b96c195, c2d47f9ab, 76151dba9,
  e81cb81a9), and the reviewers' findings on them were reported to the architect. The architect gave that
  instruction at 09:45 UTC and made it standing at 14:15 UTC.
- **WebKit's buffering of event streams** (Deviations, phase 8).
- **Real Claude Code on this machine.** The account changed mid-day, and older builders stopped at an
  account dialog. Every real run used a driver that sends a key only on a screen it has positively
  identified. It stopped once at an unrecognised folder-trust screen without sending a key, and its
  identification was then tightened.
- **Load.** This Mac's load was high (about 23 at the plan gate), so full suites ran one at a time.
  Porch's unit check took 6 to 11 minutes per run.
- **Local test environment.** This Mac's Node 26 defines its own `globalThis.localStorage`, which shadows
  jsdom's. apps/web's vitest passes locally only with `NODE_OPTIONS=--no-experimental-webstorage` (CI runs
  Node 22). Under Node 26.15, `stand-in-relay.test.ts` fails as noted under SC1.21.

### What Would Be Done Differently

- When a reviewer finds one instance of a rule broken, write the test that checks the rule over every
  instance first. This would have saved about three review rounds in phases 6 and 7.
- Write nothing in the worktree while a consult lane runs, not even an untracked note. In phase 4 an
  append to `.builder-state.md` set off the working-tree tripwire in both reviews.
- Wait for a ruling in words before writing that the architect accepted anything (phase 3).
- Bring the real-Tower driver up earlier, against the first page phase, rather than in the last phase. It
  found tracker bugs from phase 4 five phases later.
- Use the feature as its person will before the gate: open it, close it mid-reply, come back. Every
  scenario in nine phases kept a page open through a turn's end, and twenty minutes on the scratch Tower
  found a false "did not record" that none of them could.

### Methodology Improvements

- **Porch could carry a force-advanced phase's unreviewed commits into the next phase's review context
  itself.** It was done by hand four times here, under a standing instruction.
- **Porch overwrites a builder's brief at `<phase>-iter<N>-context.md`.** A documented place for the
  builder's own notes beside porch's file would avoid the clash.
- **The contract check is step 4's to automate (#2143).** Until then, the release protocol's step is the
  only thing that runs it.

## Architecture Updates

- Routed: cold, `codev/resources/arch.md`. **The Conversation View (Spec 2136)** (phase 9): the setting,
  how the agent and record are found, the reader, the allowlist and misfits, the stream, the live card,
  the page, and the Claude Code contract, with known limitations. Also the new routes in the route
  tables and `conversation-view-setting` in the SSE event table.
- Routed: cold, `codev/resources/arch.md`. **Event streams and buffering** (this review):
  `EVENT_STREAM_HEADERS` on both of Tower's event streams; WebKit holding a stream's newest bytes; the
  conversation stream's cork and nudge; Node 26's corked `end()`; `/api/events` has the headers but not
  the cork and nudge; Codev Cloud's relay untested.
- Routed: cold, `codev/resources/arch.md`. **`owner_settings` (migration v28)** among the global.db
  tables (this review), and why it was renumbered from v26, then v27.
- Routed: cold, `codev/resources/arch.md`, the live card's paragraph: a card whose 5 s run out with no page
  open waits, undecided, for the next stream's first entries (found preparing SC1.28).
- `codev/resources/testing-guide.md` (phase 9): the scenario harness, its two drivers and the
  conversation Playwright config.
- Hot tier: no change. `arch-critical.md` holds its 10 facts and nothing here is a cross-cutting fact
  every builder needs up front. The conversation view is one subsystem, and the event-stream fact
  matters only to someone writing a new event stream, who will find it in arch.md.

## Lessons Learned Updates

All routed to cold `codev/resources/lessons-learned.md`, as `[From 2136]` entries:

- Security: another workspace's Claude Code records are private to it, even for structure and counts.
- Architecture: pass an undocumented format through to a page by building each entry afresh from named
  fields, and fail loudly (a misfit) on drift; check the format per release.
- Process: measure the owner's open question before specifying around it.
- Process: write "the architect accepted" only for what the architect answered in words.
- Process: migration numbers collide across parallel branches; the branch merging second renumbers after
  checking what a live Tower holds.
- Testing: a rule that reads a blinking screen element must be tested on both frames.
- Architecture: a verdict of "absent" needs the thing to have been read; defer it to the first read after
  when the reader is attached only on demand (found preparing SC1.28).
- Testing: run the same page scenarios through two drivers, a stub on every PR and the real Tower through
  the prefix.
- Testing: a test agent named `claude` makes Tower run the machine's real Claude Code; point
  `CODEV_CLAUDE_BIN` at a stand-in.
- UI/UX: run streaming UI in WebKit before calling it done.
- Protocol Orchestration: porch writes its own `<phase>-iter<N>-context.md` over a builder's brief.

Not added, because they are already there: "audit every field when a reviewer finds one" and "wait for every
lane before changing the tree" (both From 2045), and "run `porch next` first after a round" (From 1951).
Hot tier: no change. `lessons-critical.md` holds its 10 lessons, and none of these outranks one of them.

## Flaky Tests

- `packages/codev/src/agent-farm/__tests__/peer-pipeline.test.ts` › "a backlog of held mail › drains
  in order against R's own limit with C's raised, none refused" failed on this branch's Windows runs
  48450077876 and 48454155034: `expected [] to have a length of 30 but got +0`, after 27.6 s. It passed
  on run 48460702670. On run 48468186734 three of its tests failed: that one, "… against C's per-pair
  limit …" (`expected [] to have a length of 29 but got +0`) and "one relay call in flight per peer ›
  twenty sends at once go in acceptance order" (`expected false to be true`). This branch touches
  no peer code. The same file failed on bugfix-2161's Windows run 48442124202 ("a fresh send refused
  for rate …"), and passed on other branches' runs. Left running, not skipped.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-823-builder-attribution.test.ts` › "N=3 — attribution
  renders for three sibling architects" failed once and passed on retry in the Dashboard E2E run
  48717123114: `route.fetch: Target page, context or browser has been closed`. Other branches' threads
  record the same (bugfix-2160, bugfix-2161). This branch does not touch it. Left running, not skipped.

Two failures that are not flaky, and not from this branch:

- `packages/codev/src/agent-farm/servers/__tests__/canvas-relay.test.ts` › "matches the same file spelled
  differently…" failed every time on this Mac while `TMPDIR` was under `/var/folders`, which is a
  symbolic link to `/private/var`. Main fixed it (PR #2162, merged into this branch).
- `stand-in-relay.test.ts` raises 7 `ERR_INTERNAL_ASSERTION` under Node 26.15 (issue #2161). It passes
  under Node 26.3.1.

Also, `AgentPane.test.tsx` failed once locally when vitest ran with one `--localstorage-file` shared by every
worker under Node 26. That was the local Node setting, not the test; with
`--no-experimental-webstorage` it passes, as on CI.

## Follow-up Items

- Steps 2, 3 and 4: issues #2141 (type and answer from the page), #2142 (the rest of the surface) and
  #2143 (the contract check runs itself).
- The agent-state store restarts its turn time on every `turn-started`, and Claude Code reports one for a
  line queued mid-turn, so the elapsed time restarts then. The live tracker keeps its own turn. The store
  is shared, so this is not changed here.
- After Esc, which fires no hook, a new prompt counts as the same turn until the interrupt's entry is
  read. Step 2's Stop (R7.2–R7.5, #2128) is where this belongs.
- `/api/events` has the buffering headers but not the cork and nudge; its WebKit behaviour is untested.
- `/api/events` does not wait for `drain` either: a stalled client's events queue in Node's buffer. Its
  events are small, unlike the conversation stream's live card, which is now bounded (Costs measured).
- A light theme: SC1.18, SC1.24 and SC1.26 apply to it once the dashboard has one (Amendment A).
- packages/codev's type check excludes `__tests__`, so type errors there go unseen. The ones in files
  this branch touched are fixed. (apps/web's 12, reported here at first, main fixed: #2151.)
- The real-Tower suite's fixture records name Claude Code 2.1.340, so it runs `verified: false`. The stub
  suite covers `verified: true`.
- A file truncated and regrown within one 150 ms poll is not detected as a reset. R3.5's signals are size
  and identity, and Claude Code only appends.
