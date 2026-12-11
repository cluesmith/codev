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
