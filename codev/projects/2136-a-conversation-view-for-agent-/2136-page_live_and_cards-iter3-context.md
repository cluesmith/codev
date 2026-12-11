### Iteration 1 Reviews
- codex: REQUEST_CHANGES — The phase is broadly complete, but swap bookkeeping is lossy and can violate scroll anchoring and accessibility announcements.
- claude: APPROVE — Phase 8 fulfils R6/R7.1/R9.9/R10.3/R11.2/R14.1 with exact spec wording, strong unit and browser coverage of SC1.12–SC1.13, SC1.15, SC1.17–SC1.19, SC1.22 and SC1.25; the two Tower-side changes are justified and tested; only minor non-blocking notes.

### Builder Response to Iteration 1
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


### Iteration 2 Reviews
- codex: REQUEST_CHANGES — The reconnect fix improves recorded swaps, but still loses not-recorded cards and remains arbitrarily lossy beyond 16 batched swaps.
- claude: APPROVE — Both iteration-1 findings are fixed in the code with non-vacuous tests I verified, the proxy-header ruling is implemented once and tested on both streams, and phase 8's deliverables are complete; only a narrow R6.9-after-a-drop gap is worth recording for the PR.

### Builder Response to Iteration 2
# Phase 8 (`page_live_and_cards`), iteration 2: responses

**Reviews:**
- Codex: REQUEST_CHANGES, 2 points. Both are fixed.
- Claude: APPROVE, 2 notes. They are the same two cases.

I checked each point against the code first. Each fix has a test that I saw fail without it.

## Codex 1: a card never recorded is lost at a reconnect (fixed: Tower keeps it and sends it again)

Agreed. Iteration 1 had named this as a limit. Claude's first note is the same case and adds a worse consequence: the
page took the card's going for a swap, so `findReply` fell back to the newest reply. A reader inside the card was
moved to an unrelated reply and heard "Reply complete". R6.9 says the page keeps the card until the session
changes, so Tower has to keep it too.

**Change:**
- **Tower** (`live/tracker.ts`):
  - It keeps the session's frozen cards: each card's last `live` and its `live-end not-recorded`.
  - It sends them to every stream that joins, before the open cards.
  - It does not forget an agent's tracker while that tracker holds a frozen card.
  - A new session forgets them, as the page drops them.
- **The event** (`packages/types/src/conversation.ts`): `live-end not-recorded` now carries `after`, the newest
  entry Tower had read when the card froze.
  - `after` is required for `not-recorded`, which makes the type a union, so there is no second rule for a
    missing value.
  - A page places a card it never saw freeze exactly as it places one it did. It now uses Tower's `after` in both
    cases; its own "newest entry held" rule is gone.
  - Placement is computed by uuid at each render (`model/cards.ts`). A page that receives the named entry only
    later still draws the card after it.
- **The page** (`streams.ts`):
  - A frozen card that Tower sends again stays exactly as it was, with no moment of being unfrozen.
  - An open card that froze while the page was away freezes when Tower sends it.
  - `confirmCards` therefore removes only cards that were recorded while the page was away. Its comment no longer
    names the limit.
- **The stub Tower** (`playwright/fixture/stub-tower.ts`) and the fixture driver do the same, so the browser
  scenario goes through the replay.
- **The contract:** R13.1 lists `live-end` as `{ id, reason }`. `after` is an addition made inside step 1, before
  anything has shipped. It is named in the PR and the review.

**A limit that remains:** Tower reads the record only through its streams. When no stream is open at the moment a
card freezes, `after` is the newest entry read before the last stream closed. An entry recorded while no page
was open is therefore drawn below the card. A page that had stayed open would have drawn it above the card.

**Tests:**
- `tracker.test.ts`:
  - new: "a card never recorded is sent again, frozen, to a stream that joins later, even once every stream has
    left";
  - new: "a new session forgets the frozen cards";
  - the three tests that compared a `not-recorded` event exactly now carry `after` (null, or the interrupt
    entry's uuid).
- `streams.test.ts`:
  - new: "a card that froze while the page was away freezes when Tower sends it again; a frozen card sent again
    stays as it was; neither is a swap";
  - the freeze test now checks that the page uses the entry Tower names.
- `live.scenarios.ts`, new: "R6.9 a card that froze while the stream was away is still there after the reconnect,
  and on a page opened later, in its place". It runs on desktop. The card is still frozen and marked, it is drawn
  before the prompt that followed it, and nothing is announced.

**Mutations** (each one fails the test written for it; the `after` one also fails the freeze test):
- Tower does not send frozen cards to a joining stream;
- Tower forgets the tracker while it holds a frozen card;
- Tower keeps frozen cards across a session change;
- the page lets `live` reset a frozen card;
- the page uses its own newest entry instead of Tower's `after`;
- the stub does not send frozen cards. The browser scenario then fails at "Claude Code did not record this reply".

## Codex 2: the 16-id cap loses swaps (fixed: no cap; the ids are cleared with the session)

Agreed: 16 was an arbitrary number. `ScrollKeeper` needs every id swapped since its last render, and any number
of cards can end between two renders.

**Change** (`streams.ts`):
- `SWAPS_KEPT` is gone, and `swapped.ids` names every card swapped in this session.
- A session change clears the ids and leaves the revision as it is. A session's end is not a swap, so nothing is
  anchored as one and nothing is announced.
- This also settles Claude's second note: the ids were never cleared on a session change.

**Cost:** one short id per reply recorded while the page is open. The page's entry log is itself uncapped, is
copied on every append, and holds the entry of each of those replies. The id list adds less than the log
already holds.

**Tests:** `streams.test.ts`, "cards ended before the page draws again are all named in the swap, however many; a
new session clears them, not a swap".
- 40 cards end in one read, and all 42 ids are named.
- A new session leaves `{ ids: [], revision }` with the revision unchanged.
- Mutations: putting the cap of 16 back fails this test, and so does not clearing at a session change.

## Claude: APPROVE, with two notes

1. Codex's first point: fixed as above.
2. `swapped.ids` was never pruned: fixed as above.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration

### Scope of this review (written by the builder)

Iteration 3 adds one commit, **0cf051ef2**, the fixes for iteration 2's findings described above:
- `packages/types/src/conversation.ts`: `ConversationLiveEndEvent` is now a union, with `after` required on
  `not-recorded`;
- `live/tracker.ts`: the session's frozen cards, kept and replayed at `ready`;
- `apps/web/src/conversation/streams.ts`: `liveCard`, `liveEnd`, `swappedAlso`, and the session change;
- tests and fixture: `tracker.test.ts`, `streams.test.ts`, `stub-tower.ts`, `fixture-driver.ts`,
  `live.scenarios.ts` (`frozenAcrossDrop`).

The phase as a whole is `git diff 06c993ebc~1 0cf051ef2` (excluding `codev/`).
