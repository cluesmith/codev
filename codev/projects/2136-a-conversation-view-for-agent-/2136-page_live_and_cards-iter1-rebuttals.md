# Phase 8 (`page_live_and_cards`), iteration 1: responses

Reviews: Codex REQUEST_CHANGES (2 points), Claude APPROVE (4 notes). Both of Codex's points are fixed. I
checked each against the code first, and each fix has a test that I saw fail without it. Claude's first
note is Codex's second point. Its other notes are fixed or carried to the PR.

## Codex 1: a card that ended while the page was away is dropped without counting as a swap — fixed

Agreed. The code was as described. `confirmCards()` removed the cards Tower did not send again without
touching `swapped`. ScrollKeeper therefore took the general path: a reader inside the card lost the
card's row and jumped, and `useReplyComplete` never fired.

**Change** (`apps/web/src/conversation/streams.ts`): the cards dropped at a reconnect's first `state` now
go as a swap, named in `swapped.ids` with the revision bumped. Their replies came with the entries since
the cursor, which Tower sends before the open cards and the `state`.

**Tests:**
- `streams.test.ts`:
  - the reconnect test now asserts the swap (revision and id);
  - a later `state` does not count another swap;
  - a new test: a reconnect that finds every card sent again counts no swap.
- `live.scenarios.ts`, new scenario "SC1.13 a reader inside a card whose reply was recorded while the
  stream was away keeps the paragraph, and hears 'Reply complete'", at desktop and phone. Without the
  fix it fails at the announcement. With the announcement check removed, it fails at the anchoring:
  the paragraph moved 1263 px on desktop and 1458 px on the phone, against a limit of one line, 19.5 px.

**Limit, stated in the code's comment:** a card that ended *unrecorded* while the page was away cannot be
told from one that was recorded, because Tower sends neither again. It goes as a swap too, instead of
staying frozen (R6.9). The page has nothing to tell the two apart by, and the case needs a drop during
the end of a reply that Claude Code never records.

## Codex 2 (and Claude 1): `swapped.ids` keeps only the newest id — fixed

Agreed. Tower ends every card a window's entries replace in one tick (Claude points to `tracker.ts`).
Two `live-end recorded` events in one read reached React as one render, which named only the second
card, so a reader inside the first lost the anchoring.

**Change:** `swapped.ids` now accumulates the latest ids, bounded at `SWAPS_KEPT` (16), through one helper
used by both `liveEnd` and `confirmCards`. ScrollKeeper is unchanged: it already anchors on whichever
named card the reader was in.

**Test:** `streams.test.ts`, "cards ended before the page draws again are all named in the swap, the
latest kept":
- two ends in one read name both cards;
- 19 ends keep the latest 16.

It fails with the old one-id assignment.

No browser scenario was added for two cards ending in one tick. The scenarios run against any driver,
and phase 9's real Tower gives the driver no way to end two cards in one tick. The browser behaviour
that depends on the ids (anchoring on the named card the reader is in) is the SC1.13 path the
scenarios already cover.

## Claude's other notes

- **2. A swap in the same update as the view becoming shown restores the saved place.** Intended.
  `ScrollKeeper.tsx` now says why: the snapshot was taken hidden, and the place saved when the view was
  last shown is the reader's.
- **3. `/[─-╿]/u` reads as a three-character set.** Rewritten as `/[─-╿]/u`, with the block
  named in a comment.
- **4. The measured run time in the PR.** Carried. The thread's PR list has it: 73 tests in 62 s with
  2 workers, so the web-browser job's timeout stays at 15 minutes.

## Results after the fixes

- apps/web vitest: 90 files, 1452 passed.
- `check-types`: clean.
- Playwright Chromium: 75 passed in 63 s.
- Firefox and WebKit (the conversation specs): 76 passed.

## Also in iteration 2: the architect's ruling on proxy headers (in words, 15:08 UTC)

The architect ruled: add `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform` to the
conversation stream's response, with a test on the headers. Tower's existing event stream
(`GET /api/events`) has the same exposure, so it gets them in the same commit, as a small adjacent fix.

**Change:** a new `packages/codev/src/agent-farm/servers/event-stream-headers.ts` holds
`EVENT_STREAM_HEADERS`, which both streams write. One definition, so the two cannot drift apart.

**Tests:**
- `stream.test.ts`, "the response head": the headers as served over HTTP;
- `tower-routes.test.ts`: the same headers on `GET /api/events`.

Both fail with the old headers.
